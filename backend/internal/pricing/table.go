// Package pricing turns BeefTV official compute's published price rows into estimates before a
// generation is submitted. It is the only place BeefTV computes a price; the
// bill stays authoritative.
package pricing

import (
	"encoding/json"
	"math"
	"strings"
)

// Table keeps the field names of one inline pricing row returned by BeefTV
// official compute's /v1/models endpoint, so a stored model profile reads like its source.
type Table struct {
	Mode                string             `json:"mode"`
	Kind                string             `json:"display_kind,omitempty"`
	Unit                string             `json:"unit,omitempty"`
	PerRequest          *float64           `json:"per_request_cny,omitempty"`
	PerSecond           map[string]float64 `json:"per_second_cny,omitempty"`
	VideoInputPerSecond map[string]float64 `json:"video_input_per_second_cny,omitempty"`
	HDRPerSecond        map[string]float64 `json:"hdr_per_second_cny,omitempty"`
	ReferenceImage      *float64           `json:"reference_image_cny,omitempty"`
	FreeReferenceImages int                `json:"free_reference_images,omitempty"`
	Image               *ImageTable        `json:"image_price_table,omitempty"`
	VideoSeconds        []VideoSecondRate  `json:"video_official,omitempty"`
	VideoTokens         []VideoTokenRate   `json:"video_token_rates,omitempty"`
	InputPerMillion     *float64           `json:"input_cny,omitempty"`
	Invoice             *Invoice           `json:"invoice_billing,omitempty"`
	ReserveCNY          *float64           `json:"reserve_cny,omitempty"`
	// ReferenceInvoice comes only from the older /v1/models video quote.
	ReferenceInvoice *ReferenceInvoice `json:"reference_invoice,omitempty"`
	// VideoMode/MinReferenceSeconds describe the video billing mode carried by
	// video_pricing quotes; they are internal to local fallback estimation.
	VideoMode           string `json:"-"`
	MinReferenceSeconds int    `json:"-"`
}

type ImageTable struct {
	Output              map[string]map[string]float64 `json:"output"`
	Reference           *float64                      `json:"reference,omitempty"`
	FreeReferenceImages *int                          `json:"free_reference_images,omitempty"`
	LowTierMaxPixels    int64                         `json:"low_tier_max_pixels,omitempty"`
	TierMode            string                        `json:"tier_mode,omitempty"`
	DefaultQuality      string                        `json:"default_quality,omitempty"`
	DefaultSize         string                        `json:"default_size,omitempty"`
	AutoQuality         string                        `json:"auto_quality,omitempty"`
}

// VideoSecondRate is BeefTV official compute's per-second conversion of a video token price.
type VideoSecondRate struct {
	Resolution string  `json:"resolution"`
	Output     float64 `json:"output_per_second_cny"`
	Input      float64 `json:"input_per_second_cny"`
}

// VideoTokenRate is a price per million video tokens; Input applies when the
// request carries a reference video.
type VideoTokenRate struct {
	Resolution string  `json:"resolution"`
	Output     float64 `json:"output_cny"`
	Input      float64 `json:"input_cny"`
}

// Invoice marks a model charged up front and settled after the bill.
type Invoice struct {
	Reservation float64 `json:"reservation_cny"`
}

type ReferenceInvoice struct {
	USDCNY     float64 `json:"usd_cny"`
	ReserveUSD float64 `json:"reserve_usd"`
}

// Normalize validates one catalog row. Rows with a malformed or missing price
// are rejected as a whole so a partial row never prices a request.
func Normalize(raw json.RawMessage) (*Table, bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, false
	}
	var table Table
	if json.Unmarshal(raw, &table) != nil {
		return nil, false
	}
	return table.normalized()
}

func (t Table) normalized() (*Table, bool) {
	t.Mode = strings.TrimSpace(t.Mode)
	t.Kind = strings.TrimSpace(t.Kind)
	t.Unit = strings.ToLower(strings.TrimSpace(t.Unit))
	if t.Mode != "per_request" && t.Mode != "video_tokens" && t.Mode != "tokens" {
		return nil, false
	}
	if !validPrice(t.PerRequest) || !validPrice(t.ReferenceImage) || !validPrice(t.InputPerMillion) || t.FreeReferenceImages < 0 {
		return nil, false
	}
	var ok bool
	if t.PerSecond, ok = resolutionPrices(t.PerSecond); !ok {
		return nil, false
	}
	if t.VideoInputPerSecond, ok = resolutionPrices(t.VideoInputPerSecond); !ok {
		return nil, false
	}
	if t.HDRPerSecond, ok = resolutionPrices(t.HDRPerSecond); !ok {
		return nil, false
	}
	for i := range t.VideoSeconds {
		rate := &t.VideoSeconds[i]
		rate.Resolution = videoResolution(rate.Resolution)
		if rate.Resolution == "" || !positive(rate.Output) || !finite(rate.Input) || rate.Input < 0 {
			return nil, false
		}
	}
	for i := range t.VideoTokens {
		rate := &t.VideoTokens[i]
		rate.Resolution = videoResolution(rate.Resolution)
		if rate.Resolution == "" || !positive(rate.Output) || !finite(rate.Input) || rate.Input < 0 {
			return nil, false
		}
	}
	if t.Image != nil {
		image, ok := t.Image.normalized()
		if !ok {
			return nil, false
		}
		t.Image = image
	}
	if t.Invoice != nil && !positive(t.Invoice.Reservation) {
		return nil, false
	}
	if !validPrice(t.ReserveCNY) {
		return nil, false
	}
	if t.Invoice == nil && t.ReserveCNY != nil && positive(*t.ReserveCNY) {
		t.Invoice = &Invoice{Reservation: *t.ReserveCNY}
	}
	if t.ReferenceInvoice != nil && (!positive(t.ReferenceInvoice.USDCNY) || !positive(t.ReferenceInvoice.ReserveUSD)) {
		return nil, false
	}
	if t.PerRequest == nil && len(t.PerSecond) == 0 && len(t.VideoSeconds) == 0 && len(t.VideoTokens) == 0 &&
		t.Image == nil && t.InputPerMillion == nil && t.Invoice == nil {
		return nil, false
	}
	return &t, true
}

func (image ImageTable) normalized() (*ImageTable, bool) {
	if !validPrice(image.Reference) || (image.FreeReferenceImages != nil && *image.FreeReferenceImages < 0) || image.LowTierMaxPixels < 0 {
		return nil, false
	}
	output := map[string]map[string]float64{}
	for quality, tiers := range image.Output {
		quality = strings.ToLower(strings.TrimSpace(quality))
		if quality == "" {
			return nil, false
		}
		prices := map[string]float64{}
		for tier, price := range tiers {
			tier = strings.ToUpper(strings.TrimSpace(tier))
			if tier == "" || !positive(price) {
				return nil, false
			}
			prices[tier] = price
		}
		if len(prices) > 0 {
			output[quality] = prices
		}
	}
	if len(output) == 0 {
		return nil, false
	}
	image.Output = output
	image.TierMode = strings.ToLower(strings.TrimSpace(image.TierMode))
	image.DefaultQuality = strings.ToLower(strings.TrimSpace(image.DefaultQuality))
	image.AutoQuality = strings.ToLower(strings.TrimSpace(image.AutoQuality))
	image.DefaultSize = strings.TrimSpace(image.DefaultSize)
	return &image, true
}

// FromVideoQuote reads the older video quote that /v1/models returns
// (videoPricing). It covers a connection whose price catalog read failed.
func FromVideoQuote(quote map[string]any) *Table {
	if len(quote) == 0 {
		return nil
	}
	raw, err := json.Marshal(quote)
	if err != nil {
		return nil
	}
	var value struct {
		Mode                string            `json:"mode"`
		MinReferenceSeconds int               `json:"min_reference_seconds"`
		ReserveCNY          *float64          `json:"reserve_cny"`
		ReferenceImage      *float64          `json:"reference_image"`
		FreeReferenceImages int               `json:"free_reference_images"`
		ReferenceInvoice    *ReferenceInvoice `json:"reference_invoice"`
		Rates               map[string]struct {
			Output         float64 `json:"output"`
			ReferenceVideo float64 `json:"reference_video"`
			HDR            float64 `json:"hdr"`
		} `json:"rates"`
	}
	if json.Unmarshal(raw, &value) != nil || value.MinReferenceSeconds < 0 || value.MinReferenceSeconds > 30 {
		return nil
	}
	if value.Mode == "previs_tokens_and_render" {
		if value.ReserveCNY == nil || !positive(*value.ReserveCNY) {
			return nil
		}
		return &Table{
			Mode:    "per_request",
			Kind:    "3d",
			Invoice: &Invoice{Reservation: *value.ReserveCNY},
		}
	}
	if len(value.Rates) == 0 {
		return nil
	}
	table := Table{Kind: "video", ReferenceImage: value.ReferenceImage, FreeReferenceImages: value.FreeReferenceImages, ReferenceInvoice: value.ReferenceInvoice, MinReferenceSeconds: value.MinReferenceSeconds}
	switch value.Mode {
	case "seconds", "combined_seconds":
		table.Mode = "per_request"
		table.VideoMode = value.Mode
		table.PerSecond = map[string]float64{}
		table.VideoInputPerSecond = map[string]float64{}
		for resolution, rate := range value.Rates {
			if !finite(rate.Output) || rate.Output <= 0 || !finite(rate.ReferenceVideo) || rate.ReferenceVideo < 0 || !finite(rate.HDR) || rate.HDR < 0 {
				return nil
			}
			if value.Mode == "combined_seconds" && rate.HDR != 0 {
				return nil
			}
			table.PerSecond[resolution] = rate.Output
			if value.Mode != "combined_seconds" || rate.ReferenceVideo > 0 {
				table.VideoInputPerSecond[resolution] = rate.ReferenceVideo
			}
			if rate.HDR > 0 {
				if table.HDRPerSecond == nil {
					table.HDRPerSecond = map[string]float64{}
				}
				table.HDRPerSecond[resolution] = rate.HDR
			}
		}
	case "kling_v4_seconds":
		table.Mode = "per_request"
		table.VideoMode = "kling_v4_seconds"
		table.PerSecond = map[string]float64{}
		table.VideoInputPerSecond = map[string]float64{}
		for resolution, rate := range value.Rates {
			if !finite(rate.ReferenceVideo) || rate.ReferenceVideo < 0 || !finite(rate.HDR) || rate.HDR < 0 {
				return nil
			}
			table.PerSecond[resolution] = rate.Output
			table.VideoInputPerSecond[resolution] = rate.ReferenceVideo
			if rate.HDR > 0 {
				if table.HDRPerSecond == nil {
					table.HDRPerSecond = map[string]float64{}
				}
				table.HDRPerSecond[resolution] = rate.HDR
			}
		}
	case "tokens":
		table.Mode = "video_tokens"
		table.VideoMode = "tokens"
		for resolution, rate := range value.Rates {
			table.VideoTokens = append(table.VideoTokens, VideoTokenRate{Resolution: resolution, Output: rate.Output, Input: rate.ReferenceVideo})
		}
	default:
		return nil
	}
	normalized, ok := table.normalized()
	if !ok {
		return nil
	}
	return normalized
}

// MergeVideoQuote fills fields missing from an inline pricing row using the
// model's video_pricing quote (for example combined_seconds same-rate input).
func MergeVideoQuote(base, quote *Table) *Table {
	if base == nil {
		return quote
	}
	if quote == nil {
		return base
	}
	merged := *base
	if merged.VideoMode == "" && quote.VideoMode != "" {
		merged.VideoMode = quote.VideoMode
		if merged.MinReferenceSeconds == 0 {
			merged.MinReferenceSeconds = quote.MinReferenceSeconds
		}
	}
	if len(merged.VideoInputPerSecond) == 0 && len(quote.VideoInputPerSecond) > 0 {
		merged.VideoInputPerSecond = quote.VideoInputPerSecond
	}
	if len(merged.HDRPerSecond) == 0 && len(quote.HDRPerSecond) > 0 {
		merged.HDRPerSecond = quote.HDRPerSecond
	}
	if len(merged.VideoSeconds) == 0 && len(quote.VideoSeconds) > 0 {
		merged.VideoSeconds = quote.VideoSeconds
	}
	if len(merged.VideoTokens) == 0 && len(quote.VideoTokens) > 0 {
		merged.VideoTokens = quote.VideoTokens
	}
	if merged.ReferenceImage == nil && quote.ReferenceImage != nil {
		merged.ReferenceImage = quote.ReferenceImage
	}
	if merged.FreeReferenceImages == 0 && quote.FreeReferenceImages > 0 {
		merged.FreeReferenceImages = quote.FreeReferenceImages
	}
	if merged.Invoice == nil && quote.Invoice != nil {
		merged.Invoice = quote.Invoice
	}
	return &merged
}

func resolutionPrices(values map[string]float64) (map[string]float64, bool) {
	if len(values) == 0 {
		return nil, true
	}
	result := make(map[string]float64, len(values))
	for resolution, price := range values {
		key := videoResolution(resolution)
		if key == "" || !finite(price) || price < 0 {
			return nil, false
		}
		result[key] = price
	}
	return result, true
}

// videoResolution accepts the forms canvases and catalogs use: 720p, 720, 2K.
func videoResolution(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if value == "" {
		return ""
	}
	if strings.Trim(value, "0123456789") == "" {
		return value + "p"
	}
	return value
}

func standardVideoTokensPerSecond(resolution string) (float64, bool) {
	switch videoResolution(resolution) {
	case "480p":
		return 10044, true
	case "720p":
		return 21600, true
	case "1080p":
		return 48600, true
	case "2k":
		return 86400, true
	case "4k":
		return 194400, true
	default:
		return 0, false
	}
}

func validPrice(value *float64) bool {
	return value == nil || finite(*value) && *value >= 0
}

func positive(value float64) bool {
	return finite(value) && value > 0
}

func finite(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0)
}
