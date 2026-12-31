package modelcatalog

import (
	"encoding/json"
	"strings"

	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/pricing"
)

// ModelCapabilityConfig 是模型能力声明，不包含供应商字段名；协议适配器负责把统一参数映射到上游请求。
type ModelCapabilityConfig struct {
	Version int                    `json:"version"`
	Text    *TextCapabilityConfig  `json:"text,omitempty"`
	Image   *ImageCapabilityConfig `json:"image,omitempty"`
	Video   *VideoCapabilityConfig `json:"video,omitempty"`
	Audio   *AudioCapabilityConfig `json:"audio,omitempty"`
}

type AudioCapabilityConfig struct {
	Operations           []string `json:"operations,omitempty"`
	Voices               []string `json:"voices,omitempty"`
	DefaultVoice         string   `json:"defaultVoice,omitempty"`
	Formats              []string `json:"formats,omitempty"`
	DefaultFormat        string   `json:"defaultFormat,omitempty"`
	SpeedMin             float64  `json:"speedMin,omitempty"`
	SpeedMax             float64  `json:"speedMax,omitempty"`
	SupportsPitch        bool     `json:"supportsPitch,omitempty"`
	SupportsVolume       bool     `json:"supportsVolume,omitempty"`
	SupportsInstructions bool     `json:"supportsInstructions,omitempty"`
}

type TextCapabilityConfig struct {
	// Streaming controls whether this model accepts upstream SSE text responses.
	// A nil value is treated as true for backwards compatibility with older configs.
	Streaming  *bool               `json:"streaming,omitempty"`
	Thinking   *bool               `json:"thinking,omitempty"`
	References TextReferenceConfig `json:"references"`
}

type TextReferenceConfig struct {
	PromptMaxChars int   `json:"promptMaxChars"`
	MaxImages      int   `json:"maxImages"`
	MaxImageBytes  int64 `json:"maxImageBytes"`
	MaxVideos      int   `json:"maxVideos"`
	MaxVideoBytes  int64 `json:"maxVideoBytes"`
	MaxAudios      int   `json:"maxAudios,omitempty"`
	MaxAudioBytes  int64 `json:"maxAudioBytes,omitempty"`
}

type ImageControlSpec struct {
	Type         string         `json:"type,omitempty"`
	Enum         []any          `json:"enum,omitempty"`
	Min          *float64       `json:"min,omitempty"`
	Max          *float64       `json:"max,omitempty"`
	Step         *float64       `json:"step,omitempty"`
	MaxChars     int            `json:"max_chars,omitempty"`
	Default      any            `json:"default,omitempty"`
	Required     bool           `json:"required,omitempty"`
	VisibleWhen  map[string]any `json:"visible_when,omitempty"`
	RequiredWhen map[string]any `json:"required_when,omitempty"`
}

type ImageCapabilityConfig struct {
	References            ImageReferenceConfig        `json:"references"`
	Size                  ImageSizeConfig             `json:"size"`
	Quality               ImageQualityConfig          `json:"quality"`
	TransparentBackground VideoBooleanConfig          `json:"transparentBackground"`
	SequentialGeneration  VideoBooleanConfig          `json:"sequentialGeneration"`
	ResponseFormat        ImageResponseFormat         `json:"responseFormat"`
	OutputFormat          ParameterSupport            `json:"outputFormat"`
	Controls              map[string]ImageControlSpec `json:"controls,omitempty"`
	MaxOutputs            int                         `json:"maxOutputs"`
	GenerationOutputs     []int                       `json:"generationOutputs,omitempty"`
	FixedOutputs          int                         `json:"fixedOutputs,omitempty"`
}

type ImageReferenceConfig struct {
	PromptMaxChars int   `json:"promptMaxChars"`
	MaxImages      int   `json:"maxImages"`
	MaxImageBytes  int64 `json:"maxImageBytes"`
	MaskSupported  bool  `json:"maskSupported"`
}

type ImageSizeConfig struct {
	Parameter   string            `json:"parameter"`
	Values      []string          `json:"values"`
	Default     string            `json:"default"`
	AllowCustom bool              `json:"allowCustom"`
	Presets     []ImageSizePreset `json:"presets,omitempty"`
}

type ImageSizePreset struct {
	Tier   string `json:"tier"`
	Ratio  string `json:"ratio"`
	Size   string `json:"size"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

type ImageQualityConfig struct {
	Supported bool     `json:"supported"`
	Values    []string `json:"values"`
	Default   string   `json:"default"`
}

type ParameterSupport struct {
	Supported bool     `json:"supported"`
	Values    []string `json:"values,omitempty"`
	Default   string   `json:"default,omitempty"`
}

// ImageResponseFormat 是图片接口 response_format 的开关与取值。
// Value 为空时按 b64_json 处理，保持既有渠道的行为不变；url 让上游返回图片链接，
// 由 BeefTV 下载成字节后再落库——链接会过期，不能直接当作结果保存。
type ImageResponseFormat struct {
	Supported bool   `json:"supported"`
	Value     string `json:"value,omitempty"`
}

const (
	// ImageResponseFormatBase64 让上游内联返回 base64，是默认取值。
	ImageResponseFormatBase64 = "b64_json"
	// ImageResponseFormatURL 让上游返回图片链接，由 BeefTV 下载后转成字节。
	ImageResponseFormatURL = "url"
)

type VideoGenerationControlsCapability struct {
	Seed                    *bool    `json:"seed,omitempty"`
	PromptExpansionModes    []string `json:"promptExpansionModes,omitempty"`
	DamageLevels            []string `json:"damageLevels,omitempty"`
	DynamicRange            []string `json:"dynamicRange,omitempty"`
	DynamicRangeResolutions []string `json:"dynamicRangeResolutions,omitempty"`
	FourKRatios             []string `json:"fourKRatios,omitempty"`
}

func (c *VideoGenerationControlsCapability) HasAny() bool {
	if c == nil {
		return false
	}
	return (c.Seed != nil && *c.Seed) || len(c.PromptExpansionModes) > 0 || len(c.DamageLevels) > 0
}

type VideoScenePreset struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	ShortLabel  string `json:"shortLabel,omitempty"`
	Description string `json:"description,omitempty"`
}

type VideoCapabilityConfig struct {
	References          VideoReferenceConfig                `json:"references"`
	OperationReferences map[string]VideoOperationReferences `json:"operationReferences,omitempty"`
	Duration            VideoDurationConfig                 `json:"duration"`
	DurationSupported   *bool                               `json:"durationSupported,omitempty"`
	Ratios              []string                            `json:"ratios"`
	DefaultRatio        string                              `json:"defaultRatio"`
	Resolutions         []string                            `json:"resolutions"`
	DefaultResolution   string                              `json:"defaultResolution"`
	GenerateAudio       VideoBooleanConfig                  `json:"generateAudio"`
	Watermark           VideoBooleanConfig                  `json:"watermark"`
	Draft               VideoBooleanConfig                  `json:"draft"`
	ReturnLastFrame     VideoBooleanConfig                  `json:"returnLastFrame"`
	WebSearch           VideoBooleanConfig                  `json:"webSearch,omitempty"`
	ScenePresets        []VideoScenePreset                  `json:"scenePresets,omitempty"`
	Operations          []string                            `json:"operations"`
	DefaultOperation    string                              `json:"defaultOperation"`
	TaskTypeConstraints bool                                `json:"taskTypeConstraints"`
	FrameRatioAdaptive  *bool                               `json:"frameRatioAdaptive,omitempty"`
	LastFrameOnly       *bool                               `json:"lastFrameOnly,omitempty"`
	MiddleFrame         *bool                               `json:"middleFrame,omitempty"`
	ReferenceOrder      *bool                               `json:"referenceOrder,omitempty"`
	PreferReferenceMode *bool                               `json:"preferReferenceMode,omitempty"`
	Controls            *VideoGenerationControlsCapability  `json:"controls,omitempty"`
}

// LocksFrameRatio reports whether keyframe image-to-video locks aspect ratio
// to the source frame. Explicit server-declared frameRatioAdaptive takes
// precedence; omitted values fall back to legacy taskTypeConstraints behavior.
func (v *VideoCapabilityConfig) LocksFrameRatio() bool {
	if v == nil {
		return false
	}
	if v.FrameRatioAdaptive != nil {
		return *v.FrameRatioAdaptive
	}
	return v.TaskTypeConstraints
}

func (v *VideoCapabilityConfig) SupportsScenePreset(id string) bool {
	if v == nil || id == "" {
		return false
	}
	for _, preset := range v.ScenePresets {
		if preset.ID == id {
			return true
		}
	}
	return false
}

// IsFourKVideoResolution reports whether resolution resolves to 4K / 2160p.
func IsFourKVideoResolution(resolution string) bool {
	trimmed := strings.TrimSpace(resolution)
	if trimmed == "" || isAutomaticVideoResolution(trimmed) {
		return false
	}
	return normalizeResolution(trimmed) == "2160p"
}

// AllowsFourKRatioOperation reports whether a video operation permits 4K-only
// ratios such as UHD/DCI (disallowed for keyframe I2V and video edit/extend).
func AllowsFourKRatioOperation(operation string) bool {
	switch strings.ToLower(strings.TrimSpace(operation)) {
	case "image_to_video", "extend", "inpaint", "replace_element", "style_transfer":
		return false
	default:
		return true
	}
}

func (v *VideoCapabilityConfig) SupportsDynamicRange() bool {
	if v == nil || v.Controls == nil {
		return false
	}
	for _, item := range v.Controls.DynamicRange {
		if strings.EqualFold(strings.TrimSpace(item), "hdr") {
			return true
		}
	}
	return false
}

func (v *VideoCapabilityConfig) SupportsDynamicRangeHDR(resolution string) bool {
	if !v.SupportsDynamicRange() {
		return false
	}
	allowed := v.Controls.DynamicRangeResolutions
	if len(allowed) == 0 {
		return true
	}
	effective := strings.TrimSpace(resolution)
	if effective == "" || isAutomaticVideoResolution(effective) {
		effective = strings.TrimSpace(v.DefaultResolution)
	}
	if effective == "" {
		return false
	}
	target := normalizeResolution(effective)
	for _, res := range allowed {
		if strings.TrimSpace(res) != "" && normalizeResolution(res) == target {
			return true
		}
	}
	return false
}

func (v *VideoCapabilityConfig) SupportsFourKRatio(ratio string) bool {
	if v == nil || v.Controls == nil || len(v.Controls.FourKRatios) == 0 {
		return false
	}
	trimmed := strings.TrimSpace(ratio)
	for _, candidate := range v.Controls.FourKRatios {
		if strings.EqualFold(strings.TrimSpace(candidate), trimmed) {
			return true
		}
	}
	return false
}

func (v *VideoCapabilityConfig) IsFourKRatioValue(ratio string) bool {
	upper := strings.ToUpper(strings.TrimSpace(ratio))
	if upper == "UHD" || upper == "DCI" {
		return true
	}
	return v.SupportsFourKRatio(ratio)
}

func (v *VideoCapabilityConfig) FallbackNonFourKRatio() string {
	if v != nil {
		if def := strings.TrimSpace(v.DefaultRatio); def != "" && !v.IsFourKRatioValue(def) {
			return def
		}
		for _, candidate := range v.Ratios {
			if trimmed := strings.TrimSpace(candidate); trimmed != "" && !v.IsFourKRatioValue(trimmed) {
				return trimmed
			}
		}
	}
	return "16:9"
}

// SanitizeVideoRatio returns ratio unchanged when valid, or falls back to the
// profile's default non-4K ratio whenever a 4K-only ratio (e.g. UHD/DCI) is
// unsupported by the model, resolution, or operation, or when "adaptive" is
// requested on pure text_to_video for frameRatioAdaptive models.
func (v *VideoCapabilityConfig) SanitizeVideoRatio(ratio, resolution, operation string) string {
	trimmed := strings.TrimSpace(ratio)
	if trimmed == "" {
		return ""
	}
	if operation == "text_to_video" && v.LocksFrameRatio() && strings.EqualFold(trimmed, "adaptive") {
		if def := strings.TrimSpace(v.DefaultRatio); def != "" && !strings.EqualFold(def, "adaptive") {
			return def
		}
		for _, candidate := range v.Ratios {
			if c := strings.TrimSpace(candidate); c != "" && !strings.EqualFold(c, "adaptive") {
				return c
			}
		}
		return "16:9"
	}
	isFourKOnly := (v == nil && (strings.EqualFold(trimmed, "UHD") || strings.EqualFold(trimmed, "DCI"))) ||
		(v != nil && v.IsFourKRatioValue(trimmed) && !videoRatioAllowed(v.Ratios, trimmed))
	if !isFourKOnly {
		return trimmed
	}
	if v == nil {
		return "16:9"
	}
	effectiveRes := strings.TrimSpace(resolution)
	if effectiveRes == "" || isAutomaticVideoResolution(effectiveRes) {
		effectiveRes = strings.TrimSpace(v.DefaultResolution)
	}
	if v.SupportsFourKRatio(trimmed) && IsFourKVideoResolution(effectiveRes) && AllowsFourKRatioOperation(operation) {
		for _, candidate := range v.Controls.FourKRatios {
			if strings.EqualFold(strings.TrimSpace(candidate), trimmed) {
				return strings.TrimSpace(candidate)
			}
		}
		return strings.ToUpper(trimmed)
	}
	return v.FallbackNonFourKRatio()
}

// Nil inherits the model-wide count; a declared zero forbids that media kind.
type VideoOperationReferences struct {
	MinImages *int `json:"minImages,omitempty"`
	MaxImages *int `json:"maxImages,omitempty"`
	MaxVideos *int `json:"maxVideos,omitempty"`
	MaxAudios *int `json:"maxAudios,omitempty"`
}

type ModelCapabilityDraft struct {
	Capability               string                 `json:"capability,omitempty"`
	Category                 string                 `json:"category,omitempty"`
	Type                     string                 `json:"type,omitempty"`
	Protocol                 string                 `json:"protocol,omitempty"`
	InterfaceType            string                 `json:"interfaceType,omitempty"`
	Model                    string                 `json:"model"`
	BaseURL                  string                 `json:"baseUrl,omitempty"`
	ChannelID                string                 `json:"channelId,omitempty"`
	VideoCapabilitiesVersion *string                `json:"videoCapabilitiesVersion,omitempty"`
	CapabilityConfig         *ModelCapabilityConfig `json:"capabilityConfig,omitempty"`
}

type VideoReferenceConfig struct {
	PromptMaxChars        int     `json:"promptMaxChars"`
	PromptMaxUTF16Units   int     `json:"promptMaxUtf16Units"`
	MinImages             int     `json:"minImages"`
	MaxImages             int     `json:"maxImages"`
	MaxImageBytes         int64   `json:"maxImageBytes"`
	MinImageWidth         int     `json:"minImageWidth,omitempty"`
	MaxImageWidth         int     `json:"maxImageWidth,omitempty"`
	MinImageHeight        int     `json:"minImageHeight,omitempty"`
	MaxImageHeight        int     `json:"maxImageHeight,omitempty"`
	MinImageAspect        float64 `json:"minImageAspect,omitempty"`
	MaxImageAspect        float64 `json:"maxImageAspect,omitempty"`
	MinImagePixels        int64   `json:"minImagePixels,omitempty"`
	MaxImagePixels        int64   `json:"maxImagePixels,omitempty"`
	MaxVideos             int     `json:"maxVideos"`
	MaxVideoBytes         int64   `json:"maxVideoBytes"`
	MaxVideoDuration      int     `json:"maxVideoDurationSeconds"`
	MinVideoDuration      int     `json:"minVideoDurationSeconds,omitempty"`
	MaxVideoTotalDuration int     `json:"maxVideoTotalDurationSeconds,omitempty"`
	MinVideoWidth         int     `json:"minVideoWidth,omitempty"`
	MaxVideoWidth         int     `json:"maxVideoWidth,omitempty"`
	MinVideoHeight        int     `json:"minVideoHeight,omitempty"`
	MaxVideoHeight        int     `json:"maxVideoHeight,omitempty"`
	MinVideoAspect        float64 `json:"minVideoAspect,omitempty"`
	MaxVideoAspect        float64 `json:"maxVideoAspect,omitempty"`
	MinVideoPixels        int64   `json:"minVideoPixels,omitempty"`
	MaxVideoPixels        int64   `json:"maxVideoPixels,omitempty"`
	MaxAudios             int     `json:"maxAudios"`
	MaxAudioBytes         int64   `json:"maxAudioBytes"`
	MaxAudioDuration      int     `json:"maxAudioDurationSeconds"`
	MinAudioDuration      float64 `json:"minAudioDurationSeconds,omitempty"`
	MaxAudioTotalDuration int     `json:"maxAudioTotalDurationSeconds,omitempty"`
}

// DefaultVideoPromptMaxChars 为 0 时不假设供应商未公开的字符硬限。
// 已公布的协议限制与用户配置由对应能力合同提供。
const DefaultVideoPromptMaxChars = 0

type VideoDurationConfig struct {
	Selection     string  `json:"selection"`
	Min           int     `json:"min,omitempty"`
	Max           int     `json:"max,omitempty"`
	Step          int     `json:"step,omitempty"`
	FractionalMin float64 `json:"fractionalMin,omitempty"`
	Continuous    bool    `json:"continuous,omitempty"`
	Values        []int   `json:"values,omitempty"`
	Default       int     `json:"default"`
}

type VideoBooleanConfig struct {
	Supported bool `json:"supported"`
	Default   bool `json:"default"`
}

type CapabilityImageSizePreset struct {
	Size   string `json:"size"`
	Tier   string `json:"tier"`
	Ratio  string `json:"ratio"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

type CapabilityImageSize struct {
	Parameter   string                      `json:"parameter,omitempty"`
	AllowCustom bool                        `json:"allowCustom,omitempty"`
	Presets     []CapabilityImageSizePreset `json:"presets,omitempty"`
}

type CapabilitySpec struct {
	Version    int                         `json:"version"`
	Capability string                      `json:"capability"`
	Operations []string                    `json:"operations,omitempty"`
	Inputs     map[string]InputConstraint  `json:"inputs,omitempty"`
	Options    map[string]OptionConstraint `json:"options,omitempty"`
	ImageSize  *CapabilityImageSize        `json:"imageSize,omitempty"`
}

type InputConstraint struct {
	Min int `json:"min"`
	Max int `json:"max"`
}

type OptionConstraint struct {
	Values []any    `json:"values,omitempty"`
	Min    *float64 `json:"min,omitempty"`
	Max    *float64 `json:"max,omitempty"`
	Step   *float64 `json:"step,omitempty"`
}

type ModelRequestIntent struct {
	Capability string         `json:"capability"`
	Operation  string         `json:"operation,omitempty"`
	Inputs     map[string]int `json:"inputs,omitempty"`
	Options    map[string]any `json:"options,omitempty"`
}

type CapabilityMatch struct {
	Matched bool     `json:"matched"`
	Reasons []string `json:"reasons,omitempty"`
}

type PublicChannelCatalog struct {
	ID          string               `json:"id"`
	Name        string               `json:"name"`
	DisplayName string               `json:"displayName"`
	SortOrder   int                  `json:"sortOrder"`
	Models      []PublicChannelModel `json:"models"`
}

type PublicChannelModel struct {
	ID               string                     `json:"id"`
	ModelKey         string                     `json:"modelKey"`
	DisplayName      string                     `json:"displayName"`
	SortOrder        int                        `json:"sortOrder"`
	Icon             string                     `json:"icon"`
	Capability       string                     `json:"capability"`
	Protocol         model.ChannelInterfaceType `json:"protocol"`
	ReviewModalities []string                   `json:"reviewModalities,omitempty"`
	CapabilityConfig map[string]any             `json:"capabilityConfig,omitempty"`
	VideoPricing     map[string]any             `json:"videoPricing,omitempty"`
	// Pricing is the managed channel's published price row; other channels have none.
	Pricing               *pricing.Table          `json:"pricing,omitempty"`
	AudioOptions          *AudioGenerationOptions `json:"audioOptions,omitempty"`
	DirectorGuidance      *DirectorGuidance       `json:"directorGuidance,omitempty"`
	Available             bool                    `json:"available"`
	CapabilityDeclared    *bool                   `json:"-"`
	ManagedBeefTV         *bool                   `json:"-"`
	MediaCapabilities     []byte                  `json:"-"`
	MediaCapabilitiesJSON json.RawMessage         `json:"mediaCapabilities,omitempty"`
}

type ChannelModelCatalogOption struct {
	Value string `json:"value"`
	Label string `json:"label,omitempty"`
}

// MediaRef is the catalog/capability view of a reference asset. Adapters copy
// the fields validation actually reads; they do not import app provider types.
type MediaRef struct {
	URL        string
	StorageKey string
	Bytes      int64
	Width      int
	Height     int
	DurationMs int64
}

// TaskConfig is the catalog/capability view of a generation request's model
// selection and declared options.
type TaskConfig struct {
	ImageCapabilitiesVersion *string
	VideoCapabilitiesVersion *string
	ChannelID                string
	ChannelModelKey          string
	Model                    string
	InterfaceType            string
	APIFormat                string
	BaseURL                  string
	Size                     string
	Quality                  string
	Count                    string
	VideoSeconds             string
	VQuality                 string
	CapabilityConfig         *ModelCapabilityConfig
	SystemPrompt             string
	ComposedPromptBytes      int
}

// TaskInput is the explicit adapter target for image/video capability checks.
type TaskInput struct {
	// Template inputs have no media metadata until the user supplies resources.
	// This internal flag is never accepted from a task request.
	DeferReferenceMetadata bool `json:"-"`
	Mode                   string
	Prompt                 string
	Config                 TaskConfig
	ReferenceImages        []MediaRef
	ReferenceVideos        []MediaRef
	ReferenceAudios        []MediaRef
	Mask                   *MediaRef
	Metadata               map[string]any
}
