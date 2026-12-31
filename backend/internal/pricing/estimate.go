package pricing

import (
	"fmt"
	"math"
	"strconv"
	"strings"
)

// Target is one planned generation in the shape BeefTV will submit it.
type Target struct {
	Model                 string // optional normalized model key for model-specific output rules
	Kind                  string // image, video or audio
	Size                  string // image size as sent; empty uses the catalog default
	Quality               string // image quality as sent; empty or auto uses the catalog default
	OutputFormat          string // image output format (e.g. png, jpeg, svg)
	Layers                bool   // Seedream layer decomposition
	Count                 int
	ReferenceImages       int
	ReferenceVideos       int
	Resolution            string
	DynamicRange          string
	Seconds               float64 // duration of one media output
	SourceDurationSeconds float64 // fallback duration when Seconds<=0 (video edits following source duration)
	ReferenceVideoSeconds float64 // total measured reference-video duration
	Operation             string  // generation operation (e.g. inpaint, replace_element, draft_to_final)
	Characters            int     // speech text length
	WeightedCharacters    int     // optional weighted speech character count (non-ASCII=2, ASCII=1)
	MultiTrack            bool    // multi-stem separation billed across total separated track duration
}

// Estimate is either a server-computed amount in CNY or the reason no exact
// amount is shown. Official BeefTV channels are priced exclusively by the
// server POST /v1/pricing/estimate endpoint; the client never guesses stale
// official prices locally.
type Estimate struct {
	Amount *float64 `json:"amount"`
	// Approx marks an amount converted from a token price or a character count.
	Approx bool `json:"approx,omitempty"`
	// Label is the compact badge copy next to a submit button; empty when silent.
	Label string `json:"label,omitempty"`
	// Variable marks post-settlement usage billing whose unit rate is known.
	Variable bool `json:"variable,omitempty"`
	// Unavailable marks an official quote that could not be fetched from the server.
	Unavailable bool   `json:"unavailable,omitempty"`
	Basis       string `json:"basis"`
	// Text is the line shown to the user: the amount with its basis, or the reason.
	Text string `json:"text"`
	// Reserve is charged up front and settled later; it never joins a total.
	Reserve *float64 `json:"reserve,omitempty"`
}

type Summary struct {
	Amount      float64 `json:"amount"`
	Priced      int     `json:"priced"`
	Unknown     int     `json:"unknown"`
	Unavailable int     `json:"unavailable,omitempty"`
	Approx      bool    `json:"approx,omitempty"`
	Text        string  `json:"text"`
}

// Unknown returns an unpriced estimate with no inline badge label.
func Unknown(reason string) Estimate {
	return Estimate{Basis: reason, Text: reason}
}

// Unavailable returns an honest offline/unreachable estimate for official
// BeefTV models without falling back to stale local pricing rules.
func Unavailable(label, reason string) Estimate {
	return Estimate{Label: label, Unavailable: true, Basis: reason, Text: reason}
}

// QuoteSimple prices only flat per-request or per-second rates declared by
// third-party BYOK channels. Complex models (HDR, images with tier tables,
// token/official video rates, invoices, paid references) stay unquoted here.
func QuoteSimple(table *Table, target Target) Estimate {
	if table == nil || (table.VideoMode != "" && table.VideoMode != "seconds") ||
		len(table.VideoSeconds) > 0 || len(table.VideoTokens) > 0 ||
		table.Image != nil || table.Invoice != nil || table.ReferenceInvoice != nil ||
		strings.EqualFold(strings.TrimSpace(target.DynamicRange), "hdr") {
		return Unknown("自带 Key 的渠道暂无价格，按该渠道实际计费")
	}
	if table.ReferenceImage != nil && positive(*table.ReferenceImage) && target.ReferenceImages > table.FreeReferenceImages {
		return Unknown("自带 Key 的渠道暂无价格，按该渠道实际计费")
	}
	for _, rate := range table.VideoInputPerSecond {
		if positive(rate) && target.ReferenceVideos > 0 {
			return Unknown("自带 Key 的渠道暂无价格，按该渠道实际计费")
		}
	}
	count := max(target.Count, 1)
	if target.Kind == "video" && len(table.PerSecond) > 0 {
		resolution := videoResolution(target.Resolution)
		rate, ok := table.PerSecond[resolution]
		if !ok || !positive(rate) {
			return Unknown("自带 Key 的渠道暂无价格，按该渠道实际计费")
		}
		if target.Seconds <= 0 {
			return Unknown("时长未定，暂无价格")
		}
		amount := round(rate * target.Seconds * float64(count))
		if !finite(amount) {
			return Unknown("参数超出范围，暂无价格")
		}
		basis := fmt.Sprintf("%s %s/秒 × %s 秒", resolution, yuan(rate), number(round(target.Seconds)))
		if count > 1 {
			basis = fmt.Sprintf("每个 %s，共 %d 个", basis, count)
		}
		label := "预计 " + total(amount)
		return Estimate{Amount: &amount, Label: label, Basis: basis, Text: fmt.Sprintf("%s（%s）", label, basis)}
	}
	if table.PerRequest != nil && positive(*table.PerRequest) && table.Unit != "minute" {
		amount := round(*table.PerRequest * float64(count))
		if !finite(amount) {
			return Unknown("参数超出范围，暂无价格")
		}
		unit := "次"
		if target.Kind == "image" {
			unit = "张"
		}
		basis := fmt.Sprintf("%s/%s × %d %s", yuan(*table.PerRequest), unit, count, unit)
		label := "预计 " + total(amount)
		return Estimate{Amount: &amount, Label: label, Basis: basis, Text: fmt.Sprintf("%s（%s）", label, basis)}
	}
	return Unknown("自带 Key 的渠道暂无价格，按该渠道实际计费")
}

// Summarize aggregates priced, variable-rate, unavailable, and truly unknown
// items using the same wording as the server summarizePricingEstimates helper.
func Summarize(items []Estimate) Summary {
	var summary Summary
	variableCount := 0
	for _, item := range items {
		if item.Amount == nil {
			if item.Unavailable {
				summary.Unavailable++
				continue
			}
			summary.Unknown++
			if item.Variable {
				variableCount++
			}
			continue
		}
		summary.Priced++
		summary.Amount += *item.Amount
		summary.Approx = summary.Approx || item.Approx
	}
	summary.Amount = round(summary.Amount)
	label := ""
	if summary.Approx {
		label = "约 "
	}
	trulyUnknown := summary.Unknown - variableCount
	unpricedParts := make([]string, 0, 3)
	if variableCount > 0 {
		unpricedParts = append(unpricedParts, fmt.Sprintf("%d 项按实际用量结算", variableCount))
	}
	if summary.Unavailable > 0 {
		unpricedParts = append(unpricedParts, fmt.Sprintf("%d 项暂未显示报价", summary.Unavailable))
	}
	if trulyUnknown > 0 {
		unpricedParts = append(unpricedParts, fmt.Sprintf("%d 项暂无价格", trulyUnknown))
	}
	switch {
	case summary.Priced == 0 && variableCount == 0 && summary.Unavailable == 0:
		summary.Text = "预计费用：暂无价格，按所选渠道实际计费"
	case summary.Priced == 0 && variableCount > 0 && summary.Unavailable == 0 && trulyUnknown == 0:
		summary.Text = "预计费用：按实际用量结算（详见各项单价说明）"
	case summary.Priced == 0 && summary.Unavailable > 0 && variableCount == 0 && trulyUnknown == 0:
		summary.Text = "预计费用：暂时没拉到价格，仍可直接提交（按官方当前价格扣费）"
	case summary.Priced == 0:
		summary.Text = "预计费用：" + strings.Join(unpricedParts, "、")
	case len(unpricedParts) == 0:
		summary.Text = "预计费用：" + label + total(summary.Amount)
	default:
		summary.Text = fmt.Sprintf("预计费用：已知部分%s%s，另有 %s", label, total(summary.Amount), strings.Join(unpricedParts, "、"))
	}
	return summary
}

func round(value float64) float64 {
	rounded := math.Round(value*10000) / 10000
	if rounded == 0 {
		return 0
	}
	return rounded
}

func yuan(value float64) string {
	return "¥" + number(round(value))
}

func total(value float64) string {
	if value < 1 {
		return yuan(value)
	}
	rounded := math.Round(value*100) / 100
	if rounded == 0 {
		rounded = 0
	}
	return "¥" + number(rounded)
}

func number(value float64) string {
	return strconv.FormatFloat(value, 'f', -1, 64)
}
