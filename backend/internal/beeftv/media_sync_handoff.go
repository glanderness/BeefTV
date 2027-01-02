package beeftv

import (
	"context"
	"errors"
	"net/http"
	"strings"
)

var ErrSyncBlobNeedsLocalProbe = errors.New("参考素材需本地探测元数据")

type SyncBlobSource struct {
	SHA256 string
	Bytes  int64
	Mime   string
}

type SyncBlobUploadRequest struct {
	Kind    string `json:"kind"`
	Purpose string `json:"purpose,omitempty"`
	Bytes   int64  `json:"bytes"`
	SHA256  string `json:"sha256"`
	Mime    string `json:"mime"`
}

func IsLowerHexSHA256(value string) bool {
	if len(value) != 64 {
		return false
	}
	for i := 0; i < len(value); i++ {
		c := value[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func isDeterministicSyncHandoffUnavailable(err error) bool {
	var upstream *MediaHTTPError
	return errors.As(err, &upstream) &&
		upstream.StatusCode == http.StatusServiceUnavailable &&
		strings.EqualFold(strings.TrimSpace(upstream.TaskError.Code), "sync_handoff_unavailable")
}

func shouldFallbackFromSyncBlob(err error) bool {
	var upstream *MediaHTTPError
	if !errors.As(err, &upstream) {
		return false
	}
	switch upstream.StatusCode {
	case http.StatusNotFound, http.StatusMethodNotAllowed, http.StatusNotImplemented, http.StatusServiceUnavailable:
		return true
	default:
		return false
	}
}

func (c *MediaClient) UploadFromSyncBlob(ctx context.Context, req SyncBlobUploadRequest) (UploadedMedia, error) {
	req.SHA256 = strings.ToLower(strings.TrimSpace(req.SHA256))
	req.Kind = strings.ToLower(strings.TrimSpace(req.Kind))
	req.Mime = strings.ToLower(strings.TrimSpace(req.Mime))
	if req.Kind == "" || req.Mime == "" || req.Bytes <= 0 || !IsLowerHexSHA256(req.SHA256) {
		return UploadedMedia{}, uploadError(withUploadMeta(ctx, "from-sync-blob", 1), errors.New("云端参考素材元数据无效"))
	}
	var uploaded UploadedMedia
	var err error
	for attempt := 0; attempt < 3; attempt++ {
		uploaded = UploadedMedia{}
		err = c.uploadJSON(withUploadMeta(ctx, "from-sync-blob", attempt+1), "/media/uploads/from-sync-blob", req, &uploaded)
		if err == nil || ctx.Err() != nil || isDeterministicSyncHandoffUnavailable(err) || !retryUploadControl(err) || attempt == 2 {
			break
		}
		if pauseErr := uploadPause(ctx, attempt, err); pauseErr != nil {
			return UploadedMedia{}, uploadError(withUploadMeta(ctx, "from-sync-blob", attempt+1), pauseErr)
		}
	}
	if err == nil {
		if uploaded.URL == "" {
			err = ErrUploadIncomplete
		} else if err = c.validURLContext(ctx, uploaded.URL); err == nil {
			if uploaded.Kind != req.Kind || uploaded.Bytes != req.Bytes || !strings.EqualFold(uploaded.SHA256, req.SHA256) || !mimeMatchesReferenceKind(req.Kind, uploaded.Mime) {
				err = ErrUploadIncomplete
			}
		}
	}
	return uploaded, uploadError(withUploadMeta(ctx, "from-sync-blob", 1), err)
}

func (c *MediaClient) tryUploadSyncBlobReference(ctx context.Context, ref LocalMediaReference) (string, bool, error) {
	if c.ResolveSyncBlob == nil || ref.StorageKey == "" || (ref.Kind == "video" && ref.MinVideoFPS > 0) {
		return "", false, nil
	}
	blob, ok := c.ResolveSyncBlob(ctx, ref.StorageKey)
	sha := strings.ToLower(strings.TrimSpace(blob.SHA256))
	if !ok || blob.Bytes <= 0 || !IsLowerHexSHA256(sha) {
		return "", false, nil
	}
	rawMime := strings.TrimSpace(blob.Mime)
	if rawMime == "" {
		rawMime = strings.TrimSpace(ref.MIME)
	}
	mime := normalizeReferenceMime(ref.Kind, rawMime)
	if !mimeMatchesReferenceKind(ref.Kind, mime) {
		return "", false, nil
	}
	if (ref.Kind == "image" && isTranscodableImageMime(mime)) ||
		(ref.Kind == "audio" && isTranscodableAudioMime(mime)) ||
		(ref.Kind == "video" && (isTranscodableVideoMime(mime) || ref.MinVideoFPS > 0)) {
		return "", false, nil
	}
	if ref.MaxBytes > 0 && blob.Bytes > ref.MaxBytes {
		return "", true, errors.New("参考素材超过当前模型文件大小限制")
	}
	if c.ValidateSyncBlob != nil {
		if verr := c.ValidateSyncBlob(ctx, ref, blob.Bytes, mime); verr != nil {
			if errors.Is(verr, ErrSyncBlobNeedsLocalProbe) {
				return "", false, nil
			}
			return "", true, verr
		}
	}
	doHandoff := func(uploadCtx context.Context) (UploadedMedia, error) {
		return c.UploadFromSyncBlob(uploadCtx, SyncBlobUploadRequest{
			Kind:    ref.Kind,
			Purpose: ref.Purpose,
			Bytes:   blob.Bytes,
			SHA256:  sha,
			Mime:    mime,
		})
	}
	var (
		uploaded  UploadedMedia
		uploadErr error
	)
	if c.UploadCache != nil {
		cacheKey := buildUploadCacheKey(c.BaseURL, c.APIKey, ref.Kind, ref.Purpose, sha, blob.Bytes)
		uploaded, uploadErr = c.UploadCache.DoHandoff(ctx, cacheKey, doHandoff)
	} else {
		uploaded, uploadErr = doHandoff(ctx)
	}
	if uploadErr == nil {
		if c.Progress != nil {
			c.Progress(referenceUploadLabel(ref.Kind, ref.Role), blob.Bytes, blob.Bytes, "processing")
		}
		if c.ReferenceUploaded != nil {
			c.ReferenceUploaded(ref, uploaded)
		}
		return uploaded.URL, true, nil
	}
	if shouldFallbackFromSyncBlob(uploadErr) {
		return "", false, nil
	}
	return "", true, cloneUploadErrorForCaller(ctx, uploadErr)
}
