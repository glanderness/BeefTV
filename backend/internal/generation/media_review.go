package generation

import (
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"infinite-canvas/backend/internal/assistant"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/modelcatalog"
)

const (
	mediaReviewUploadTimeout             = 90 * time.Second
	mediaReviewInferenceTimeout          = 75 * time.Second
	mediaReviewMultiItemInferenceTimeout = 95 * time.Second
	mediaReviewMaxTextBytes              = 64000
)

var (
	ErrMediaReviewInvalidMedia = errors.New("media_review_requires_media")
	ErrMediaReviewUnsupported  = errors.New("media_review_unavailable")
	ErrMediaReviewUploadFailed = errors.New("media_review_upload_failed")
	ErrMediaReviewFailed       = errors.New("media_review_failed")
	ErrMediaReviewIncomplete   = errors.New("media_review_incomplete")
)

type ReviewMediaAttachment struct {
	Label      string
	MimeType   string
	Base64Data string
}

type ReviewMediaInput struct {
	Label       string
	MimeType    string
	Base64Data  string
	CompareWith []ReviewMediaAttachment
	Question    string
}

type ReviewMediaOptions struct {
	ReferenceStorage ReferenceStoragePort
	// AllowHTTPTest permits loopback http:// upload/completion targets in unit tests only.
	AllowHTTPTest bool
}

type ReviewMediaResult struct {
	Model     string
	RequestID string
	Text      string
	Usage     json.RawMessage
}

func isManagedBeefTVReviewProvider(provider assistant.Provider) bool {
	return beeftv.IsManagedChannel(strings.ToLower(strings.TrimSpace(provider.ChannelID)), "", "") ||
		beeftv.IsManagedBaseURL(provider.BaseURL)
}

func stageManagedBeefTVReviewMedia(
	ctx context.Context,
	provider assistant.Provider,
	modality, mimeType, base64Data string,
	uploadIndex int,
	allowHTTPTest bool,
) (string, error) {
	uploadCtx, cancel := context.WithTimeout(ctx, mediaReviewUploadTimeout)
	defer cancel()
	client := &beeftv.MediaClient{
		BaseURL:       provider.BaseURL,
		APIKey:        provider.APIKey,
		AllowHTTPTest: allowHTTPTest,
	}
	if len(provider.Headers) > 0 {
		client.Headers = make(http.Header, len(provider.Headers))
		for _, h := range provider.Headers {
			if strings.EqualFold(strings.TrimSpace(h.Name), beeftv.TeamIDHeader) {
				client.TeamID = strings.TrimSpace(h.Value)
				continue
			}
			client.Headers.Add(h.Name, h.Value)
		}
	}
	trimmedMime := strings.TrimSpace(mimeType)
	link, err := client.UploadReference(beeftv.WithUploadTarget(uploadCtx, modality, uploadIndex), beeftv.LocalMediaReference{
		MediaReference: beeftv.MediaReference{Kind: modality, Role: "media_review"},
		DataURL:        "data:" + trimmedMime + ";base64," + base64Data,
		MIME:           trimmedMime,
	})
	if err != nil || strings.TrimSpace(link) == "" {
		return "", ErrMediaReviewUploadFailed
	}
	return link, nil
}

func stageBYOKReviewMedia(
	ctx context.Context,
	storage ReferenceStoragePort,
	modality, base64Data string,
) (string, bool, error) {
	// Standard OpenAI BYOK input_audio expects raw base64 rather than HTTPS URLs,
	// whereas video_url and image_url universally support public HTTPS URLs when
	// the user has enabled reference object storage.
	if storage == nil || (modality != "video" && modality != "image") {
		return "", false, nil
	}
	enabled, err := storage.Enabled()
	if err != nil {
		return "", false, ErrMediaReviewUploadFailed
	}
	if !enabled {
		return "", false, nil
	}
	uploader, ok := storage.(referenceBytesUploader)
	if !ok {
		return "", false, nil
	}
	rawBytes, err := base64.StdEncoding.DecodeString(strings.TrimSpace(base64Data))
	if err != nil || len(rawBytes) == 0 {
		return "", false, ErrMediaReviewInvalidMedia
	}
	uploadCtx, cancel := context.WithTimeout(ctx, mediaReviewUploadTimeout)
	defer cancel()
	link, err := uploader.UploadBytes(uploadCtx, rawBytes)
	if err != nil || strings.TrimSpace(link) == "" {
		return "", false, ErrMediaReviewUploadFailed
	}
	return link, true, nil
}

// ReviewMedia stages bounded media clips via object storage when appropriate
// (always via managed COS upload for official BeefTV channels, never falling
// back to multi-MB inline base64 through signaling hosts; optionally via user
// reference storage for BYOK video/image clips) and performs one isolated
// chat-completion observation call.
func ReviewMedia(
	ctx context.Context,
	provider assistant.Provider,
	input ReviewMediaInput,
	opts ReviewMediaOptions,
) (ReviewMediaResult, error) {
	attachments := make([]ReviewMediaAttachment, 0, 1+len(input.CompareWith))
	attachments = append(attachments, ReviewMediaAttachment{
		Label:      strings.TrimSpace(input.Label),
		MimeType:   input.MimeType,
		Base64Data: input.Base64Data,
	})
	attachments = append(attachments, input.CompareWith...)

	// Validate every attachment and declared modality upfront before staging bytes.
	modalities := make([]string, len(attachments))
	for i, att := range attachments {
		modality := modelcatalog.MediaReviewModalityForMime(att.MimeType)
		if modality == "" || strings.TrimSpace(att.Base64Data) == "" {
			return ReviewMediaResult{}, ErrMediaReviewInvalidMedia
		}
		if len(provider.InputModalities) > 0 && !modelcatalog.ProviderSupportsMediaModality(provider, modality) {
			return ReviewMediaResult{}, ErrMediaReviewUnsupported
		}
		modalities[i] = modality
	}

	managed := isManagedBeefTVReviewProvider(provider)
	items := make([]modelcatalog.MediaReviewItem, 0, len(attachments))
	for i, att := range attachments {
		b64 := strings.TrimSpace(att.Base64Data)
		item := modelcatalog.MediaReviewItem{
			Label:    strings.TrimSpace(att.Label),
			MimeType: att.MimeType,
		}
		if managed {
			mediaURL, err := stageManagedBeefTVReviewMedia(ctx, provider, modalities[i], att.MimeType, b64, i+1, opts.AllowHTTPTest)
			if err != nil {
				return ReviewMediaResult{}, err
			}
			item.URL = mediaURL
		} else {
			mediaURL, staged, err := stageBYOKReviewMedia(ctx, opts.ReferenceStorage, modalities[i], b64)
			if err != nil {
				return ReviewMediaResult{}, err
			}
			if staged {
				item.URL = mediaURL
			} else {
				item.Base64Data = b64
			}
		}
		items = append(items, item)
	}

	timeout := mediaReviewInferenceTimeout
	if len(items) > 1 {
		timeout = mediaReviewMultiItemInferenceTimeout
	}
	inferCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cfg := Config{
		BaseURL: provider.BaseURL,
		APIKey:  provider.APIKey,
		Model:   provider.Model,
		Headers: provider.Headers,
	}

	if modelcatalog.MediaReviewUsesResponsesAPI(provider.Model) {
		body, ok := modelcatalog.BuildMultiMediaReviewResponsesRequest(provider, items, input.Question)
		if !ok {
			if managed {
				return ReviewMediaResult{}, ErrMediaReviewUploadFailed
			}
			return ReviewMediaResult{}, ErrMediaReviewInvalidMedia
		}
		var response struct {
			ID         string          `json:"id"`
			RequestID  string          `json:"request_id"`
			Model      string          `json:"model"`
			Status     string          `json:"status"`
			OutputText string          `json:"output_text"`
			Usage      json.RawMessage `json:"usage"`
			Output     []struct {
				Type    string `json:"type"`
				Content []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"output"`
		}
		if err := PostJSON(inferCtx, cfg, "/responses", body, &response); err != nil {
			log.Printf("media_review: endpoint=/responses model=%s category=%s", provider.Model, ClassifyError(err).Category)
			return ReviewMediaResult{}, ErrMediaReviewFailed
		}
		var sb strings.Builder
		for _, item := range response.Output {
			if item.Type != "" && item.Type != "message" {
				continue
			}
			for _, part := range item.Content {
				if part.Type == "output_text" || part.Type == "text" {
					sb.WriteString(part.Text)
				}
			}
		}
		text := sb.String()
		if strings.TrimSpace(text) == "" {
			text = response.OutputText
		}
		if response.Status != "completed" || strings.TrimSpace(text) == "" || len(text) > mediaReviewMaxTextBytes {
			return ReviewMediaResult{}, ErrMediaReviewIncomplete
		}
		return ReviewMediaResult{
			Model:     provider.Model,
			RequestID: cmp.Or(response.RequestID, response.ID),
			Text:      text,
			Usage:     response.Usage,
		}, nil
	}

	body, ok := modelcatalog.BuildMultiMediaReviewRequest(provider, items, input.Question)
	if !ok {
		if managed {
			return ReviewMediaResult{}, ErrMediaReviewUploadFailed
		}
		return ReviewMediaResult{}, ErrMediaReviewInvalidMedia
	}

	var response struct {
		ID        string          `json:"id"`
		RequestID string          `json:"request_id"`
		Model     string          `json:"model"`
		Usage     json.RawMessage `json:"usage"`
		Choices   []struct {
			Message      struct{ Content string `json:"content"` } `json:"message"`
			FinishReason string                                     `json:"finish_reason"`
		} `json:"choices"`
	}
	if err := PostJSON(inferCtx, cfg, "/chat/completions", body, &response); err != nil {
		log.Printf("media_review: endpoint=/chat/completions model=%s category=%s", provider.Model, ClassifyError(err).Category)
		return ReviewMediaResult{}, ErrMediaReviewFailed
	}
	if len(response.Choices) != 1 ||
		strings.TrimSpace(response.Choices[0].Message.Content) == "" ||
		response.Choices[0].FinishReason != "stop" ||
		len(response.Choices[0].Message.Content) > mediaReviewMaxTextBytes {
		return ReviewMediaResult{}, ErrMediaReviewIncomplete
	}
	return ReviewMediaResult{
		Model:     provider.Model,
		RequestID: cmp.Or(response.RequestID, response.ID),
		Text:      response.Choices[0].Message.Content,
		Usage:     response.Usage,
	}, nil
}

// ReviewMediaForSnapshot resolves the configured mediaReviewModel for the
// requested input modalities, attaches team routing headers, and runs ReviewMedia.
func ReviewMediaForSnapshot(
	ctx context.Context,
	snapshot modelcatalog.AssistantConfigSnapshot,
	lookup modelcatalog.ManagedCredentialLookup,
	teamID string,
	input ReviewMediaInput,
	opts ReviewMediaOptions,
) (ReviewMediaResult, error) {
	modalities := make([]string, 0, 1+len(input.CompareWith))
	addModality := func(mime string) bool {
		m := modelcatalog.MediaReviewModalityForMime(mime)
		if m == "" {
			return false
		}
		modalities = append(modalities, m)
		return true
	}
	if !addModality(input.MimeType) {
		return ReviewMediaResult{}, ErrMediaReviewInvalidMedia
	}
	for _, ref := range input.CompareWith {
		if !addModality(ref.MimeType) {
			return ReviewMediaResult{}, ErrMediaReviewInvalidMedia
		}
	}
	provider, reason := modelcatalog.ResolveMediaReviewProviderForModalities(snapshot, modalities, lookup)
	if reason != "" {
		return ReviewMediaResult{}, ErrMediaReviewUnsupported
	}
	provider.Headers = beeftv.WithTeamHeader(provider.Headers, provider.ChannelID, provider.BaseURL, teamID)
	return ReviewMedia(ctx, provider, input, opts)
}

// MediaReviewAvailabilityForSnapshot reports whether the configured mediaReviewModel
// is currently usable and returns its resolved model ID or failure reason.
func MediaReviewAvailabilityForSnapshot(snapshot modelcatalog.AssistantConfigSnapshot, lookup modelcatalog.ManagedCredentialLookup) (bool, string, string) {
	provider, reason := modelcatalog.ResolveMediaReviewProviderForModality(snapshot, "", lookup)
	if reason != "" {
		return false, "", reason
	}
	return true, provider.Model, ""
}

// ClassifyMediaReviewError maps domain review errors to stable machine reasons and user-facing copy.
func ClassifyMediaReviewError(err error) (invalidArg, unsupported bool, reason, message string) {
	switch {
	case errors.Is(err, ErrMediaReviewInvalidMedia):
		return true, false, "media_review_requires_media", "审片工具只接受已校验的视频、音频或图片片段"
	case errors.Is(err, ErrMediaReviewUnsupported):
		return false, true, "media_review_unavailable", "当前配置的审片模型不支持该媒体类型"
	case errors.Is(err, ErrMediaReviewUploadFailed):
		return false, false, "media_review_upload_failed", "审片素材上传至对象存储失败，本次未发起审片请求；请检查网络或对象存储设置后重试"
	case errors.Is(err, ErrMediaReviewIncomplete):
		return false, false, "media_review_incomplete", "审片结果为空、截断或未完成，不能据此判断通过"
	default:
		return false, false, "media_review_failed", "审片请求未取得有效结果；保留原素材，不自动重复付费请求"
	}
}
