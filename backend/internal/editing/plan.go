// Package editing owns the versioned semantic timeline render plan.
//
// Compile decides selection, order, gaps, crop offsets, duration, mute, gain,
// fades, subtitles and output dimensions. Native ffmpeg and browser wasm may
// lower the same plan into different command graphs; they must not choose or
// drop content on their own. Source IDs are opaque (resource id / node id);
// this package never accepts native filesystem paths or raw ffmpeg arguments.
package editing

import (
	"encoding/json"
	"strings"
)

const (
	PlanVersion               = 1
	ProjectVersion            = 2
	DefaultWidth              = 1920
	DefaultHeight             = 1080
	DefaultFPS                = 30
	DefaultSampleRate         = 44100
	MaxWidth                  = 7680
	MaxHeight                 = 4320
	MinFPS                    = 1
	MaxFPS                    = 120
	MinSampleRate             = 8000
	MaxSampleRate             = 96000
	MaxDurationMs             = 12 * 60 * 60 * 1000
	DurationToleranceMs       = 100
	OutputDurationToleranceMs = 250
	MinSpeed                  = 0.25
	MaxSpeed                  = 4.0
	MaxTransitionMs           = 2000
	MaxAudioCrossfadeMs       = 1000
	MaxLoopDurationMs         = 60 * 1000
	TransitionCrossfade       = "crossfade"
	TransitionDipToBlack      = "dip_to_black"
	FitModeContain            = "contain"
	FitModeCover              = "cover"
	KindVideo                 = "video"
	KindImage                 = "image"
	KindOverlay               = "overlay"
	KindAudio                 = "audio"
	KindSubtitle              = "subtitle"
	KindGap                   = "gap"
	OverlayShapeRect          = "rect"
	OverlayShapeRounded       = "rounded"
	OverlayShapeCircle        = "circle"
)

// Project is the TimelineProject v2 snapshot shared with the frontend.
type Project struct {
	Version    int      `json:"version"`
	Tracks     []Track  `json:"tracks"`
	Clips      []Clip   `json:"clips"`
	DurationMs int64    `json:"durationMs"`
	Output     *Options `json:"output,omitempty"`
	UpdatedAt  string   `json:"updatedAt,omitempty"`
}

type Track struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Visible *bool  `json:"visible"`
	Muted   bool   `json:"muted"`
	Label   string `json:"label,omitempty"`
	Order   *int   `json:"order,omitempty"`
	Locked  bool   `json:"locked,omitempty"`
}

type Transition struct {
	Type       string `json:"type"`
	DurationMs int64  `json:"durationMs"`
}

// OverlayLayout describes normalized placement and mask styling for a foreground overlay clip.
type OverlayLayout struct {
	X           float64 `json:"x"`
	Y           float64 `json:"y"`
	Width       float64 `json:"width"`
	Height      float64 `json:"height"`
	Shape       string  `json:"shape,omitempty"`
	Opacity     float64 `json:"opacity,omitempty"`
	BorderWidth int     `json:"borderWidth,omitempty"`
	BorderColor string  `json:"borderColor,omitempty"`
}

type Clip struct {
	ID                 string         `json:"id"`
	Kind               string         `json:"kind"`
	NodeID             string         `json:"nodeId"`
	TrackID            string         `json:"trackId"`
	StartMs            int64          `json:"startMs"`
	DurationMs         int64          `json:"durationMs"`
	SourceStartMs      int64          `json:"sourceStartMs"`
	SourceDurationMs   int64          `json:"sourceDurationMs"`
	Volume             float64        `json:"volume"`
	FadeInMs           int64          `json:"fadeInMs"`
	FadeOutMs          int64          `json:"fadeOutMs"`
	AudioCrossfadeMs   int64          `json:"audioCrossfadeMs,omitempty"`
	Loop               bool           `json:"loop,omitempty"`
	LoopDurationMs     int64          `json:"loopDurationMs,omitempty"`
	Speed              float64        `json:"speed,omitempty"`
	FitMode            string         `json:"fitMode,omitempty"`
	TransitionIn       *Transition    `json:"transitionIn,omitempty"`
	Overlay            *OverlayLayout `json:"overlay,omitempty"`
	Text               string         `json:"text"`
	DirectMedia        *DirectMedia   `json:"directMedia"`
	Title              string         `json:"title,omitempty"`
	SubtitleEntryIndex *int           `json:"subtitleEntryIndex,omitempty"`
}

// Volume 缺省为 1；显式的 0 必须保留为静音；字幕支持 lines 字符串数组自动拼成多行 text。
func (clip *Clip) UnmarshalJSON(data []byte) error {
	type plain Clip
	aux := struct {
		plain
		Lines []string `json:"lines"`
	}{plain: plain{Volume: 1}}
	if err := json.Unmarshal(data, &aux); err != nil {
		return err
	}
	*clip = Clip(aux.plain)
	if len(aux.Lines) > 0 && strings.TrimSpace(clip.Text) == "" {
		clip.Text = strings.Join(aux.Lines, "\n")
	}
	return nil
}

type DirectMedia struct {
	ID         string `json:"id"`
	AssetID    string `json:"assetId,omitempty"`
	Kind       string `json:"kind"`
	StorageKey string `json:"storageKey"`
}

// SourceMeta is client- or probe-supplied capability data. IDs are opaque;
// Path/URL fields are intentionally absent so callers cannot smuggle native paths.
type SourceMeta struct {
	ID         string `json:"id"`
	Kind       string `json:"kind,omitempty"`
	HasAudio   *bool  `json:"hasAudio,omitempty"`
	HasVideo   *bool  `json:"hasVideo,omitempty"`
	DurationMs int64  `json:"durationMs,omitempty"`
	Width      int    `json:"width,omitempty"`
	Height     int    `json:"height,omitempty"`
}

type Options struct {
	Width             int                   `json:"width"`
	Height            int                   `json:"height"`
	FPS               int                   `json:"fps"`
	SampleRate        int                   `json:"sampleRate"`
	BurnSubtitles     *bool                 `json:"burnSubtitles"`
	PreserveSubtitles bool                  `json:"-"`
	SubtitleStyle     *SubtitleStyleOptions `json:"subtitleStyle,omitempty"`
	NormalizeLoudness *bool                 `json:"normalizeLoudness,omitempty"`
}

type Output struct {
	Width             int                   `json:"width"`
	Height            int                   `json:"height"`
	FPS               int                   `json:"fps"`
	SampleRate        int                   `json:"sampleRate"`
	BurnSubtitles     bool                  `json:"burnSubtitles"`
	SubtitleStyle     *SubtitleStyleOptions `json:"subtitleStyle,omitempty"`
	NormalizeLoudness bool                  `json:"normalizeLoudness,omitempty"`
}

// Plan is the versioned semantic timeline render plan.
type Plan struct {
	Version     int           `json:"version"`
	Output      Output        `json:"output"`
	DurationMs  int64         `json:"durationMs"`
	Segments    []Segment     `json:"segments"`
	Overlays    []OverlayClip `json:"overlays,omitempty"`
	Audio       []AudioClip   `json:"audio"`
	Subtitles   []Subtitle    `json:"subtitles"`
	SubtitleSRT string        `json:"subtitleSrt,omitempty"`
}

type OverlayClip struct {
	ClipID        string        `json:"clipId"`
	TrackID       string        `json:"-"`
	TrackOrder    int           `json:"-"`
	Kind          string        `json:"kind"`
	SourceID      string        `json:"sourceId"`
	StartMs       int64         `json:"startMs"`
	DurationMs    int64         `json:"durationMs"`
	SourceStartMs int64         `json:"sourceStartMs,omitempty"`
	FadeInMs      int64         `json:"fadeInMs,omitempty"`
	FadeOutMs     int64         `json:"fadeOutMs,omitempty"`
	Speed         float64       `json:"speed,omitempty"`
	FitMode       string        `json:"fitMode,omitempty"`
	Layout        OverlayLayout `json:"layout"`
}

type Segment struct {
	Kind          string      `json:"kind"`
	ClipID        string      `json:"clipId,omitempty"`
	SourceID      string      `json:"sourceId,omitempty"`
	StartMs       int64       `json:"startMs"`
	DurationMs    int64       `json:"durationMs"`
	SourceStartMs int64       `json:"sourceStartMs,omitempty"`
	Volume        float64     `json:"volume"`
	FadeInMs         int64       `json:"fadeInMs,omitempty"`
	FadeOutMs        int64       `json:"fadeOutMs,omitempty"`
	AudioCrossfadeMs int64       `json:"audioCrossfadeMs,omitempty"`
	Speed            float64     `json:"speed,omitempty"`
	FitMode       string      `json:"fitMode,omitempty"`
	TransitionIn  *Transition `json:"transitionIn,omitempty"`
	Muted         bool        `json:"muted,omitempty"`
	HasAudio      bool        `json:"hasAudio"`
}

type AudioClip struct {
	ClipID        string  `json:"clipId"`
	TrackID       string  `json:"-"`
	SourceID      string  `json:"sourceId"`
	StartMs       int64   `json:"startMs"`
	DurationMs    int64   `json:"durationMs"`
	SourceStartMs int64   `json:"sourceStartMs"`
	Volume        float64 `json:"volume"`
	FadeInMs       int64   `json:"fadeInMs,omitempty"`
	FadeOutMs      int64   `json:"fadeOutMs,omitempty"`
	Loop           bool    `json:"loop,omitempty"`
	LoopDurationMs int64   `json:"loopDurationMs,omitempty"`
	Speed          float64 `json:"speed,omitempty"`
	Muted         bool    `json:"muted,omitempty"`
}

type Subtitle struct {
	ClipID     string `json:"clipId"`
	TrackID    string `json:"-"`
	StartMs    int64  `json:"startMs"`
	DurationMs int64  `json:"durationMs"`
	Text       string `json:"text"`
}

func DefaultOptions() Options {
	burn := true
	return Options{Width: DefaultWidth, Height: DefaultHeight, FPS: DefaultFPS, SampleRate: DefaultSampleRate, BurnSubtitles: &burn}
}

// NormalizeOptions fills omitted output fields, then rejects encoder-impossible values.
func NormalizeOptions(opts Options) (Options, error) {
	if opts.Width == 0 {
		opts.Width = DefaultWidth
	}
	if opts.Height == 0 {
		opts.Height = DefaultHeight
	}
	if opts.FPS == 0 {
		opts.FPS = DefaultFPS
	}
	if opts.SampleRate == 0 {
		opts.SampleRate = DefaultSampleRate
	}
	if opts.BurnSubtitles == nil {
		burn := true
		opts.BurnSubtitles = &burn
	}
	if opts.Width < 2 || opts.Width > MaxWidth || opts.Width%2 != 0 {
		return opts, ErrInvalidOutput
	}
	if opts.Height < 2 || opts.Height > MaxHeight || opts.Height%2 != 0 {
		return opts, ErrInvalidOutput
	}
	if opts.FPS < MinFPS || opts.FPS > MaxFPS {
		return opts, ErrInvalidOutput
	}
	if opts.SampleRate < MinSampleRate || opts.SampleRate > MaxSampleRate {
		return opts, ErrInvalidOutput
	}
	return opts, nil
}

func (p Plan) HasMedia() bool {
	for _, seg := range p.Segments {
		if seg.Kind != KindGap {
			return true
		}
	}
	return len(p.Audio) > 0 || len(p.Overlays) > 0
}

func (p Plan) VisualSourceIDs() []string {
	seen := map[string]bool{}
	var ids []string
	for _, seg := range p.Segments {
		if seg.Kind == KindGap || seg.SourceID == "" || seen[seg.SourceID] {
			continue
		}
		seen[seg.SourceID] = true
		ids = append(ids, seg.SourceID)
	}
	for _, ov := range p.Overlays {
		if ov.SourceID == "" || seen[ov.SourceID] {
			continue
		}
		seen[ov.SourceID] = true
		ids = append(ids, ov.SourceID)
	}
	for _, clip := range p.Audio {
		if clip.SourceID == "" || seen[clip.SourceID] {
			continue
		}
		seen[clip.SourceID] = true
		ids = append(ids, clip.SourceID)
	}
	return ids
}

func (p Plan) SourceIDs() []string {
	return p.VisualSourceIDs()
}

// MediaResourceID 从片段的 directMedia.storageKey（resource:<id>）还原资源 ID。
func MediaResourceID(clip Clip) (string, bool) {
	if clip.DirectMedia == nil {
		return "", false
	}
	key := strings.TrimSpace(clip.DirectMedia.StorageKey)
	if !strings.HasPrefix(key, "resource:") {
		return "", false
	}
	id := strings.TrimSpace(strings.TrimPrefix(key, "resource:"))
	return id, id != ""
}
