package transcription

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const maxTranscriptWords = 4000

type whisperWord struct {
	Word  string  `json:"word"`
	Start float64 `json:"start"`
	End   float64 `json:"end"`
}

type whisperSegment struct {
	Start float64       `json:"start"`
	End   float64       `json:"end"`
	Text  string        `json:"text"`
	Words []whisperWord `json:"words,omitempty"`
}

type whisperVerboseJSON struct {
	Segments []whisperSegment `json:"segments"`
	Words    []whisperWord    `json:"words,omitempty"`
	Language string           `json:"language"`
}

type Client struct {
	BaseURL        string
	HTTP           *http.Client
	Model          string
	APIKey         string
	Headers        http.Header
	WordTimestamps bool
}

var defaultLocalWhisperClient = &http.Client{
	Timeout:   20 * time.Minute,
	Transport: newLocalWhisperTransport(),
}

// newLocalWhisperTransport enforces proxy-free direct connections and dial-time
// IP pinning to loopback/RFC1918/ULA addresses so LAN audio never leaks through
// HTTP_PROXY or resolves to public / cloud-metadata / link-local hosts.
func newLocalWhisperTransport() *http.Transport {
	dialer := &net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}
	return &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			if !localWhisperPrivateUpstreamsAllowed() {
				return nil, fmt.Errorf("当前部署已禁止访问本机或局域网转写服务")
			}
			host, port, err := net.SplitHostPort(address)
			if err != nil {
				return nil, err
			}
			var ips []net.IP
			if literal := net.ParseIP(host); literal != nil {
				ips = []net.IP{literal}
			} else {
				resolved, lookupErr := net.DefaultResolver.LookupIP(ctx, "ip", host)
				if lookupErr != nil {
					return nil, lookupErr
				}
				ips = resolved
			}
			if len(ips) == 0 {
				return nil, fmt.Errorf("本地转写服务主机未解析出可用地址")
			}
			for _, ip := range ips {
				if !isAllowedLocalWhisperIP(ip) {
					return nil, fmt.Errorf("本地 Whisper 仅允许连接本机或局域网地址，已阻止访问 %s", ip.String())
				}
			}
			var firstErr error
			for _, ip := range ips {
				conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if dialErr == nil {
					return conn, nil
				}
				if firstErr == nil {
					firstErr = dialErr
				}
			}
			return nil, firstErr
		},
	}
}

func NewClient(baseURL string) *Client {
	return &Client{
		BaseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
	}
}

func (c *Client) Transcribe(ctx context.Context, wavPath string, language string) (Transcript, error) {
	if c == nil || c.BaseURL == "" {
		return Transcript{}, fmt.Errorf("%s", LocalWhisperUnconfiguredMessage)
	}
	wantCloudWordGranularity := c.WordTimestamps && c.Model != ""
	transcript, status, errHint, err := c.doTranscribe(ctx, wavPath, language, wantCloudWordGranularity)
	if err != nil && wantCloudWordGranularity && (status == http.StatusBadRequest || status == http.StatusUnprocessableEntity) &&
		(strings.Contains(errHint, "timestamp_granularities") || strings.Contains(errHint, "granularit") || strings.Contains(errHint, "unsupported")) {
		// Upstream rejected timestamp_granularities[]; fall back cleanly without word timestamps.
		transcript, _, _, err = c.doTranscribe(ctx, wavPath, language, false)
	}
	if err != nil {
		return Transcript{}, err
	}
	if !c.WordTimestamps {
		transcript.Words = nil
		transcript.WordTimestampsAvailable = false
	}
	return transcript, nil
}

func (c *Client) doTranscribe(ctx context.Context, wavPath string, language string, requestWordGranularity bool) (Transcript, int, string, error) {
	httpClient := c.HTTP
	if c.Model == "" {
		if _, err := ValidateLocalWhisperBaseURL(c.BaseURL); err != nil {
			return Transcript{}, 0, "", err
		}
		if httpClient == nil {
			httpClient = defaultLocalWhisperClient
		}
	} else if httpClient == nil {
		httpClient = &http.Client{Timeout: 20 * time.Minute}
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	audio, err := os.Open(wavPath)
	if err != nil {
		return Transcript{}, 0, "", fmt.Errorf("读取待转写音频失败: %w", err)
	}
	defer audio.Close()
	if c.Model != "" {
		info, err := audio.Stat()
		if err != nil {
			return Transcript{}, 0, "", fmt.Errorf("读取音频大小失败")
		}
		if info.Size() > 25<<20 {
			return Transcript{}, 0, "", fmt.Errorf("云端转写音频超过 25 MB，请缩短素材后重试")
		}
		if err := writer.WriteField("model", c.Model); err != nil {
			return Transcript{}, 0, "", err
		}
	}
	part, err := writer.CreateFormFile("file", filepath.Base(wavPath))
	if err != nil {
		return Transcript{}, 0, "", err
	}
	if _, err := io.Copy(part, audio); err != nil {
		return Transcript{}, 0, "", fmt.Errorf("上传音频失败: %w", err)
	}
	if err := writer.WriteField("response_format", "verbose_json"); err != nil {
		return Transcript{}, 0, "", err
	}
	if requestWordGranularity {
		if err := writer.WriteField("timestamp_granularities[]", "segment"); err != nil {
			return Transcript{}, 0, "", err
		}
		if err := writer.WriteField("timestamp_granularities[]", "word"); err != nil {
			return Transcript{}, 0, "", err
		}
	}
	if strings.TrimSpace(language) != "" {
		if err := writer.WriteField("language", strings.TrimSpace(language)); err != nil {
			return Transcript{}, 0, "", err
		}
	}
	if err := writer.Close(); err != nil {
		return Transcript{}, 0, "", err
	}

	base := strings.TrimRight(strings.TrimSpace(c.BaseURL), "/")
	endpoint := base + "/inference"
	if c.Model != "" {
		if strings.HasSuffix(base, "/v1") {
			endpoint = base + "/audio/transcriptions"
		} else {
			endpoint = base + "/v1/audio/transcriptions"
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, &body)
	if err != nil {
		return Transcript{}, 0, "", err
	}
	for name, values := range c.Headers {
		if strings.EqualFold(name, "Content-Type") || strings.EqualFold(name, "Authorization") {
			continue
		}
		for _, v := range values {
			req.Header.Add(name, v)
		}
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())
	if c.Model != "" && strings.TrimSpace(c.APIKey) != "" {
		req.Header.Set("Authorization", "Bearer "+c.APIKey)
	}
	// Never forward credentials or replay a paid upload across redirects.
	client := *httpClient
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return Transcript{}, 0, "", ctx.Err()
		}
		return Transcript{}, 0, "", fmt.Errorf("无法连接转写服务，请检查连接后重试")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		hint := strings.ToLower(string(msg))
		if c.Model != "" {
			detail := extractUpstreamErrorDetail(msg)
			if resp.StatusCode == http.StatusPaymentRequired {
				if detail != "" {
					return Transcript{}, resp.StatusCode, hint, fmt.Errorf("云端转写额度不足（HTTP 402）: %s", detail)
				}
				return Transcript{}, resp.StatusCode, hint, fmt.Errorf("云端转写额度不足（HTTP 402）")
			}
			if detail != "" {
				return Transcript{}, resp.StatusCode, hint, fmt.Errorf("云端转写失败（HTTP %d）: %s", resp.StatusCode, detail)
			}
			return Transcript{}, resp.StatusCode, hint, fmt.Errorf("云端转写失败（HTTP %d）", resp.StatusCode)
		}
		return Transcript{}, resp.StatusCode, hint, fmt.Errorf("本地转写服务返回 %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	payload, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return Transcript{}, resp.StatusCode, "", fmt.Errorf("读取转写结果失败: %w", err)
	}
	transcript, err := DecodeVerboseJSON(payload)
	if err != nil {
		return Transcript{}, resp.StatusCode, "", err
	}
	if len(transcript.Segments) == 0 {
		if c.Model == "" {
			return Transcript{}, resp.StatusCode, "", fmt.Errorf("本地转写服务未识别出语音内容")
		}
		return Transcript{}, resp.StatusCode, "", fmt.Errorf("转写服务未返回带时间的字幕，请检查素材是否包含语音")
	}
	return transcript, resp.StatusCode, "", nil
}

var (
	upstreamSecretBearerRe = regexp.MustCompile(`(?i)\b(bearer\s+)[A-Za-z0-9._\-+/=]{8,}`)
	upstreamSecretKeyRe    = regexp.MustCompile(`\bsk-[A-Za-z0-9_\-]{8,}`)
	upstreamSecretParamRe  = regexp.MustCompile(`(?i)\b(api[_-]?key|access[_-]?token|secret|token)\s*[:=]\s*["']?[^\s"'&,;]{6,}`)
)

func extractUpstreamErrorDetail(body []byte) string {
	trimmed := strings.TrimSpace(string(body))
	if trimmed == "" {
		return ""
	}
	var parsed struct {
		Error any    `json:"error"`
		Msg   string `json:"message"`
	}
	detail := ""
	if json.Unmarshal(body, &parsed) == nil {
		switch v := parsed.Error.(type) {
		case map[string]any:
			if m, ok := v["message"].(string); ok && strings.TrimSpace(m) != "" {
				detail = strings.TrimSpace(m)
			}
		case string:
			if strings.TrimSpace(v) != "" {
				detail = strings.TrimSpace(v)
			}
		default:
			if strings.TrimSpace(parsed.Msg) != "" {
				detail = strings.TrimSpace(parsed.Msg)
			}
		}
	} else {
		lower := strings.ToLower(trimmed)
		if strings.HasPrefix(lower, "<") && (strings.Contains(lower, "<html") || strings.Contains(lower, "<!doctype") || strings.Contains(lower, "<head") || strings.Contains(lower, "<body")) {
			return ""
		}
		detail = trimmed
	}
	if detail == "" {
		return ""
	}
	detail = upstreamSecretBearerRe.ReplaceAllString(detail, "${1}[redacted]")
	detail = upstreamSecretKeyRe.ReplaceAllString(detail, "sk-[redacted]")
	detail = upstreamSecretParamRe.ReplaceAllString(detail, "${1}=[redacted]")
	detail = strings.Join(strings.Fields(detail), " ")
	runes := []rune(detail)
	if len(runes) > 240 {
		return string(runes[:240]) + "…"
	}
	return detail
}

func DecodeVerboseJSON(payload []byte) (Transcript, error) {
	var parsed whisperVerboseJSON
	if err := json.Unmarshal(payload, &parsed); err != nil {
		return Transcript{}, fmt.Errorf("转写结果解析失败: %w", err)
	}
	rawWords := parsed.Words
	if len(rawWords) == 0 {
		for _, seg := range parsed.Segments {
			if len(seg.Words) > 0 {
				rawWords = append(rawWords, seg.Words...)
			}
		}
	}
	words := normalizeWhisperWords(rawWords, maxTranscriptWords)
	topLevelWords := normalizeWhisperWords(parsed.Words, maxTranscriptWords)
	segments := alignSegmentsWithWords(parsed.Segments, topLevelWords)
	return Transcript{
		Segments:                segments,
		Words:                   words,
		WordTimestampsAvailable: len(words) > 0,
		Language:                parsed.Language,
	}, nil
}
