package transcription

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"infinite-canvas/backend/internal/mediatools"
)

// ErrNoAudioStream indicates the input video has no decodable audio track for transcription.
var ErrNoAudioStream = errors.New("该视频不含音轨，无法识别语音字幕")

// IsDirectCloudAudioMIME reports whether mime is an audio format that cloud
// transcription endpoints (/v1/audio/transcriptions, TokenHub ASR) accept directly
// without local ffmpeg transcoding.
func IsDirectCloudAudioMIME(mime string) bool {
	base := strings.ToLower(strings.TrimSpace(strings.Split(mime, ";")[0]))
	switch base {
	case "audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/wave", "audio/ogg", "audio/opus":
		return true
	default:
		return false
	}
}

// PrepareDirectAudio writes a cloud-ready audio stream directly to a temp file
// without invoking ffmpeg. The caller must invoke cleanup.
func PrepareDirectAudio(reader io.Reader, mime string, maxBytes int64) (string, func(), error) {
	if maxBytes <= 0 {
		maxBytes = 25 << 20
	}
	tmpDir, err := os.MkdirTemp("", "beeftv-asr-direct-*")
	if err != nil {
		return "", nil, fmt.Errorf("创建临时目录失败: %w", err)
	}
	cleanup := func() { _ = os.RemoveAll(tmpDir) }
	outPath := filepath.Join(tmpDir, "audio"+ExtForMIME(mime))
	outFile, err := os.Create(outPath)
	if err != nil {
		cleanup()
		return "", nil, fmt.Errorf("写入待转写音频失败: %w", err)
	}
	n, err := io.Copy(outFile, io.LimitReader(reader, maxBytes+1))
	if err != nil {
		outFile.Close()
		cleanup()
		return "", nil, fmt.Errorf("读取待转写音频失败: %w", err)
	}
	if err := outFile.Close(); err != nil {
		cleanup()
		return "", nil, fmt.Errorf("关闭临时文件失败: %w", err)
	}
	if n > maxBytes {
		cleanup()
		return "", nil, fmt.Errorf("云端转写音频超过 %d MB，请缩短素材后重试", maxBytes>>20)
	}
	if n == 0 {
		cleanup()
		return "", nil, fmt.Errorf("待转写音频为空")
	}
	return outPath, cleanup, nil
}

func isNoAudioStreamOutput(detail string) bool {
	lower := strings.ToLower(detail)
	return strings.Contains(lower, "output file does not contain any stream") ||
		strings.Contains(lower, "does not contain any stream") ||
		strings.Contains(lower, "matches no streams") ||
		strings.Contains(lower, "audio stream not found")
}

// PrepareWAV writes the media stream to a temp file and converts it to 16 kHz
// mono PCM wav for whisper.cpp. The caller must invoke cleanup.
func PrepareWAV(ctx context.Context, reader io.Reader, mime string) (string, func(), error) {
	ffmpegBin, err := mediatools.ResolveFFmpeg()
	if err != nil {
		return "", nil, fmt.Errorf("音频预处理依赖未安装（需要 ffmpeg）")
	}
	tmpDir, err := os.MkdirTemp("", "beeftv-whisper-*")
	if err != nil {
		return "", nil, fmt.Errorf("创建临时目录失败: %w", err)
	}
	cleanup := func() { _ = os.RemoveAll(tmpDir) }
	inPath := filepath.Join(tmpDir, "input"+ExtForMIME(mime))
	inFile, err := os.Create(inPath)
	if err != nil {
		cleanup()
		return "", nil, fmt.Errorf("写入待转写媒体失败: %w", err)
	}
	if _, err := io.Copy(inFile, reader); err != nil {
		inFile.Close()
		cleanup()
		return "", nil, fmt.Errorf("读取待转写媒体失败: %w", err)
	}
	if err := inFile.Close(); err != nil {
		cleanup()
		return "", nil, fmt.Errorf("关闭临时文件失败: %w", err)
	}
	wavPath := filepath.Join(tmpDir, "audio16k.wav")
	// Preserve non-zero audio stream start offsets (e.g. delayed/muxed audio tracks
	// or AAC priming) relative to the container timeline so headerless WAV samples
	// stay aligned with video timestamps.
	cmd := exec.CommandContext(ctx, ffmpegBin, "-nostdin", "-y", "-i", inPath, "-vn", "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wavPath)
	mediatools.HideConsole(cmd)
	output, runErr := cmd.CombinedOutput()
	if runErr != nil {
		cleanup()
		detail := strings.TrimSpace(string(output))
		if isNoAudioStreamOutput(detail) {
			return "", nil, ErrNoAudioStream
		}
		if len(detail) > 400 {
			detail = detail[len(detail)-400:]
		}
		return "", nil, fmt.Errorf("音频预处理失败（ffmpeg）: %s", detail)
	}
	return wavPath, cleanup, nil
}
