package cloudmedia

// Wire DTOs matching BeefTV-website PR-W2 (/v1/beeftv/media/*) verbatim.
// Controllers on beeftv.cn use DisallowUnknownFields(), so every JSON tag
// must stay strictly synchronized with server/service/beeftv_media_mps.go.

type ComposeRequest struct {
	RequestID  string         `json:"request_id"`
	TeamID     string         `json:"team_id"`
	Quality    string         `json:"quality"`
	OutputName string         `json:"output_name"`
	Target     ComposeTarget  `json:"target"`
	Tracks     []ComposeTrack `json:"tracks"`
}

type ComposeTarget struct {
	Width       int64   `json:"width"`
	Height      int64   `json:"height"`
	Fps         float64 `json:"fps"`
	Codec       string  `json:"codec"`
	Container   string  `json:"container"`
	Bitrate     int64   `json:"bitrate,omitempty"`
	CanvasColor string  `json:"canvas_color,omitempty"`
}

type ComposeTrack struct {
	Type  string             `json:"type"`
	Items []ComposeTrackItem `json:"items"`
}

type ComposeTrackItem struct {
	Type               string           `json:"type"`
	SHA256             string           `json:"sha256,omitempty"`
	SourceStartTime    float64          `json:"source_start_time,omitempty"`
	SourceDuration     float64          `json:"source_duration,omitempty"`
	StartTime          float64          `json:"start_time,omitempty"`
	TrackStartTime     float64          `json:"track_start_time,omitempty"`
	Duration           float64          `json:"duration,omitempty"`
	Speed              *float64         `json:"speed,omitempty"`
	Volume             *float64         `json:"volume,omitempty"`
	FadeIn             *float64         `json:"fade_in,omitempty"`
	FadeOut            *float64         `json:"fade_out,omitempty"`
	AudioOperations    []ComposeAudioOp `json:"audio_operations,omitempty"`
	Transition         string           `json:"transition,omitempty"`
	TransitionDuration *float64         `json:"transition_duration,omitempty"`
	Text               string           `json:"text,omitempty"`
	FontSize           int              `json:"font_size,omitempty"`
	FontColor          string           `json:"font_color,omitempty"`
	X                  string           `json:"x,omitempty"`
	Y                  string           `json:"y,omitempty"`
	Width              string           `json:"width,omitempty"`
	Height             string           `json:"height,omitempty"`
}

type ComposeAudioOp struct {
	Type     string   `json:"type"`
	Volume   *float64 `json:"volume,omitempty"`
	Duration *float64 `json:"duration,omitempty"`
}

type EditRequest struct {
	RequestID       string        `json:"request_id"`
	TeamID          string        `json:"team_id"`
	Operation       string        `json:"operation"`
	OutputName      string        `json:"output_name"`
	Container       string        `json:"container"`
	SHA256          string        `json:"sha256"`
	StartTime       *float64      `json:"start_time"`
	EndTime         *float64      `json:"end_time"`
	DurationSeconds *float64      `json:"duration_seconds"`
	Width           int           `json:"width"`
	Height          int           `json:"height"`
	Fps             float64       `json:"fps"`
	LabelText       string        `json:"label_text"`
	Segments        []TrimSegment `json:"segments"`
	Clips           []MergeClip   `json:"clips"`
}

type TrimSegment struct {
	StartTime  float64 `json:"start_time"`
	EndTime    float64 `json:"end_time"`
	OutputName string  `json:"output_name"`
}

type MergeClip struct {
	SHA256          string   `json:"sha256"`
	StartTime       *float64 `json:"start_time"`
	EndTime         *float64 `json:"end_time"`
	DurationSeconds *float64 `json:"duration_seconds"`
}

type TranscribeRequest struct {
	RequestID       string   `json:"request_id"`
	TeamID          string   `json:"team_id"`
	SHA256          string   `json:"sha256"`
	Language        string   `json:"language"`
	Format          string   `json:"format"`
	TranslateTo     string   `json:"translate_to"`
	HotWordsLibrary string   `json:"hot_words_library"`
	DurationSeconds *float64 `json:"duration_seconds"`
	OutputName      string   `json:"output_name"`
}

type OutputBlob struct {
	ObjectKey   string `json:"object_key"`
	SizeBytes   int64  `json:"size_bytes"`
	MimeType    string `json:"mime_type"`
	DownloadURL string `json:"download_url"`
	ExpiresAt   int64  `json:"expires_at"`
}

type TranscriptSegment struct {
	Index     int    `json:"index"`
	StartMs   int64  `json:"start_ms"`
	EndMs     int64  `json:"end_ms"`
	StartTime string `json:"start_time"`
	EndTime   string `json:"end_time"`
	Text      string `json:"text"`
}

type TranscriptPayload struct {
	Format   string              `json:"format"`
	Language string              `json:"language,omitempty"`
	Text     string              `json:"text"`
	SRT      string              `json:"srt"`
	Segments []TranscriptSegment `json:"segments"`
}

type JobResponse struct {
	JobID               string             `json:"job_id"`
	Operation           string             `json:"operation"`
	Quality             string             `json:"quality"`
	Status              string             `json:"status"`
	Progress            int64              `json:"progress"`
	ScopeType           string             `json:"scope_type"`
	TeamID              string             `json:"team_id,omitempty"`
	BillingMonth        string             `json:"billing_month"`
	EstimatedMinutes    float64            `json:"estimated_minutes"`
	ActualMinutes       float64            `json:"actual_minutes"`
	IncludedMinutesUsed float64            `json:"included_minutes_used"`
	PreholdQuota        int64              `json:"prehold_quota"`
	SettledQuota        int64              `json:"settled_quota"`
	BillingSettled      bool               `json:"billing_settled"`
	Outputs             []OutputBlob       `json:"outputs"`
	Transcript          *TranscriptPayload `json:"transcript,omitempty"`
	ErrorCode           string             `json:"error_code,omitempty"`
	ErrorMessage        string             `json:"error_message,omitempty"`
	CreatedAt           int64              `json:"created_at"`
	UpdatedAt           int64              `json:"updated_at"`
	CompletedAt         int64              `json:"completed_at,omitempty"`
}

const (
	QualityStandard = "standard"
	QualityTopSpeed = "top_speed"

	JobStatusQueued     = "queued"
	JobStatusProcessing = "processing"
	JobStatusSucceeded  = "succeeded"
	JobStatusFailed     = "failed"

	OpCrop              = "crop"
	OpTrimBatch         = "trim_batch"
	OpMerge             = "merge"
	OpLabel             = "label"
	OpSeparateAudio     = "separate_audio"
	OpTranscodePlayback = "transcode_playback"
)
