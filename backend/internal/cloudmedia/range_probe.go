package cloudmedia

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"

	"infinite-canvas/backend/internal/playback"
)

const (
	rangeChunkBytes int64 = 64 << 10
	maxRangeFetches       = 16
)

type rangeReaderAt struct {
	ctx    context.Context
	client *http.Client
	url    string
	size   int64

	mu      sync.Mutex
	fetches int
	chunks  map[int64][]byte
	err     error
}

func (r *rangeReaderAt) ReadAt(p []byte, off int64) (int, error) {
	if r == nil || off < 0 {
		return 0, io.EOF
	}
	if r.size >= 0 && off >= r.size {
		return 0, io.EOF
	}
	need := len(p)
	if r.size >= 0 && off+int64(need) > r.size {
		need = int(r.size - off)
	}
	total := 0
	for total < need {
		curOff := off + int64(total)
		chunkIdx := curOff / rangeChunkBytes
		chunkData, err := r.loadChunk(chunkIdx)
		if err != nil {
			return total, err
		}
		inChunk := int(curOff % rangeChunkBytes)
		if inChunk >= len(chunkData) {
			return total, io.EOF
		}
		copied := copy(p[total:need], chunkData[inChunk:])
		total += copied
		if copied == 0 {
			return total, io.EOF
		}
	}
	if total < len(p) {
		return total, io.EOF
	}
	return total, nil
}

func (r *rangeReaderAt) loadChunk(chunkIdx int64) ([]byte, error) {
	r.mu.Lock()
	if r.err != nil {
		err := r.err
		r.mu.Unlock()
		return nil, err
	}
	if data, ok := r.chunks[chunkIdx]; ok {
		r.mu.Unlock()
		return data, nil
	}
	if r.fetches >= maxRangeFetches {
		r.err = fmt.Errorf("exceeded bounded range probes (%d)", maxRangeFetches)
		r.mu.Unlock()
		return nil, r.err
	}
	r.fetches++
	r.mu.Unlock()

	start := chunkIdx * rangeChunkBytes
	end := start + rangeChunkBytes - 1
	if r.size > 0 && end >= r.size {
		end = r.size - 1
	}
	req, err := http.NewRequestWithContext(r.ctx, http.MethodGet, r.url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", start, end))
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusPartialContent && resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("range probe HTTP %d", resp.StatusCode)
	}
	if chunkIdx > 0 && resp.StatusCode != http.StatusPartialContent {
		return nil, fmt.Errorf("range probe server ignored Range header (HTTP %d)", resp.StatusCode)
	}
	if r.size <= 0 {
		if total := parseTotalFromContentRange(resp.Header.Get("Content-Range")); total > 0 {
			r.mu.Lock()
			if r.size <= 0 {
				r.size = total
			}
			r.mu.Unlock()
		} else if resp.StatusCode == http.StatusOK && resp.ContentLength > 0 {
			r.mu.Lock()
			if r.size <= 0 {
				r.size = resp.ContentLength
			}
			r.mu.Unlock()
		}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, rangeChunkBytes))
	if err != nil {
		return nil, err
	}
	r.mu.Lock()
	if r.chunks == nil {
		r.chunks = make(map[int64][]byte, 4)
	}
	r.chunks[chunkIdx] = body
	r.mu.Unlock()
	return body, nil
}

func parseTotalFromContentRange(header string) int64 {
	trimmed := strings.TrimSpace(header)
	slash := strings.LastIndexByte(trimmed, '/')
	if slash < 0 || slash+1 >= len(trimmed) {
		return 0
	}
	totalStr := strings.TrimSpace(trimmed[slash+1:])
	if totalStr == "*" {
		return 0
	}
	n, err := strconv.ParseInt(totalStr, 10, 64)
	if err != nil || n <= 0 {
		return 0
	}
	return n
}

// ProbeRemoteVideo inspects a validated COS/CDN URL using bounded HTTP Range
// reads (~64-128 KiB) to extract MP4 dimensions, duration, and video codec
// without downloading full multi-hundred-MB videos or invoking ffprobe.
func ProbeRemoteVideo(ctx context.Context, httpClient *http.Client, validatedURL string, knownSize int64) (width, height int, durationMs int64, codec string, err error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	rr := &rangeReaderAt{
		ctx:    ctx,
		client: httpClient,
		url:    validatedURL,
		size:   knownSize,
	}
	if _, loadErr := rr.loadChunk(0); loadErr != nil {
		return 0, 0, 0, "", loadErr
	}
	if rr.size <= 0 {
		return 0, 0, 0, "", fmt.Errorf("remote video total size unavailable")
	}
	width, height, durationMs = playback.ProbeVideoReader(rr, rr.size)
	codec = playback.ProbeCodecReader(rr, rr.size)
	return width, height, durationMs, codec, nil
}
