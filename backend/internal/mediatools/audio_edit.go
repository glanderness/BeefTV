package mediatools

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// TrimAudioSegments trims one or more [startMs, endMs] ranges from a local audio file using native ffmpeg.
// It prefers MP3 output (stream copy when already MP3, otherwise libmp3lame) and falls back to PCM WAV
// so derived audio stays compatible with all upstream reference-audio APIs.
func TrimAudioSegments(ctx context.Context, srcPath string, outDir string, ranges []VideoTrimRange) ([]DerivedMediaFile, int64, error) {
	if len(ranges) == 0 {
		return nil, 0, fmt.Errorf("请至少指定一个音频片段")
	}
	if len(ranges) > MaxTrimSegments {
		return nil, 0, fmt.Errorf("单次最多切分 %d 个音频片段", MaxTrimSegments)
	}
	if err := ensureRegularFile(srcPath); err != nil {
		return nil, 0, err
	}
	facts, err := ProbeLocal(ctx, srcPath)
	if err != nil {
		return nil, 0, err
	}
	if !facts.HasAudio {
		return nil, 0, ErrNoAudioTrack
	}
	sourceDurationMs := facts.DurationMs
	normalized := make([]VideoTrimRange, 0, len(ranges))
	for _, r := range ranges {
		startMs := max(int64(0), r.StartMs)
		endMs := r.EndMs
		if endMs <= startMs {
			return nil, 0, fmt.Errorf("片段结束时间必须晚于开始时间")
		}
		if sourceDurationMs > 0 {
			if startMs >= sourceDurationMs {
				return nil, 0, fmt.Errorf("片段开始时间超过音频时长")
			}
			if endMs > sourceDurationMs+500 {
				return nil, 0, fmt.Errorf("片段结束时间超过音频时长")
			}
			if endMs > sourceDurationMs {
				endMs = sourceDurationMs
			}
			if endMs <= startMs {
				return nil, 0, fmt.Errorf("片段结束时间必须晚于开始时间")
			}
		}
		normalized = append(normalized, VideoTrimRange{StartMs: startMs, EndMs: endMs})
	}
	ffmpegBin, err := ResolveFFmpeg()
	if err != nil {
		return nil, 0, err
	}
	if err := os.MkdirAll(outDir, 0o750); err != nil {
		return nil, 0, fmt.Errorf("%w：创建临时目录失败", ErrMediaProcessFailed)
	}

	results := make([]DerivedMediaFile, 0, len(normalized))
	for index, r := range normalized {
		if err := ctx.Err(); err != nil {
			return nil, 0, err
		}
		startSec := formatSeconds(float64(r.StartMs) / 1000.0)
		durationSec := formatSeconds(float64(r.EndMs-r.StartMs) / 1000.0)

		var (
			derived *DerivedMediaFile
			lastErr error
		)
		isPCM := facts.AudioCodec == "pcm_s16le" || facts.AudioCodec == "pcm_s24le" || facts.AudioCodec == "pcm_f32le" || facts.AudioCodec == "pcm_u8"
		attempts := []bool{true, false}
		if isPCM {
			attempts = []bool{false}
		}
		for _, allowMP3 := range attempts {
			if ctx.Err() != nil {
				return nil, 0, ctx.Err()
			}
			ext := ".wav"
			mime := "audio/wav"
			codecArgs := []string{"-c:a", "pcm_s16le"}
			if allowMP3 {
				if facts.AudioCodec == "mp3" {
					ext = ".mp3"
					mime = "audio/mpeg"
					codecArgs = []string{"-c:a", "copy"}
				} else {
					ext = ".mp3"
					mime = "audio/mpeg"
					codecArgs = []string{"-c:a", "libmp3lame", "-q:a", "2"}
				}
			}
			fileName := fmt.Sprintf("trimmed-audio-%02d%s", index+1, ext)
			outPath := filepath.Join(outDir, fileName)
			_ = os.Remove(outPath)

			args := []string{
				"-protocol_whitelist", "file,pipe",
				"-ss", startSec,
				"-i", srcPath,
				"-t", durationSec,
				"-map", "0:a:0",
				"-vn",
			}
			args = append(args, codecArgs...)
			args = append(args, "-map_chapters", "-1", outPath)

			if err := runFFmpeg(ctx, ffmpegBin, args...); err != nil {
				lastErr = err
				if allowMP3 {
					_ = os.Remove(outPath)
					if errors.Is(err, ErrToolUnavailable) {
						return nil, 0, err
					}
					continue
				}
				return nil, 0, err
			}
			outFacts, err := ProbeLocal(ctx, outPath)
			if err != nil || !outFacts.HasAudio {
				if errors.Is(err, ErrToolUnavailable) {
					_ = os.Remove(outPath)
					return nil, 0, err
				}
				lastErr = fmt.Errorf("%w：音频裁剪输出缺少可用音轨", ErrInvalidMedia)
				if allowMP3 {
					_ = os.Remove(outPath)
					continue
				}
				return nil, 0, lastErr
			}
			info, err := os.Stat(outPath)
			if err != nil || info.Size() <= 0 {
				lastErr = fmt.Errorf("%w：音频裁剪输出文件为空", ErrMediaProcessFailed)
				if allowMP3 {
					_ = os.Remove(outPath)
					continue
				}
				return nil, 0, lastErr
			}
			dur := outFacts.DurationMs
			if dur <= 0 {
				dur = r.EndMs - r.StartMs
			}
			derived = &DerivedMediaFile{
				Path:       outPath,
				FileName:   fileName,
				Mime:       mime,
				Size:       info.Size(),
				DurationMs: dur,
			}
			break
		}
		if derived == nil {
			return nil, 0, lastErr
		}
		results = append(results, *derived)
	}
	return results, sourceDurationMs, nil
}
