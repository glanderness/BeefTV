package beeftv

import (
	"context"
	"fmt"
	"infinite-canvas/backend/internal/mediatools"
	"io"
	"os"
	"os/exec"
	"strconv"
	"time"
)

func isTranscodableVideoMime(mime string) bool {
	switch mime {
	case "video/webm", "video/x-matroska", "video/matroska", "video/x-msvideo", "video/avi", "video/ogg", "video/x-m4v":
		return true
	default:
		return false
	}
}

func transcodeVideoReferenceToMP4WithFPS(ctx context.Context, source io.ReaderAt, size int64, targetFPS float64) (*os.File, int64, error) {
	ffmpeg, err := mediatools.ResolveFFmpeg()
	if err != nil {
		return nil, 0, err
	}
	inTmp, err := os.CreateTemp("", "beeftv-ref-vid-*")
	if err != nil {
		return nil, 0, err
	}
	inPath := inTmp.Name()
	defer os.Remove(inPath)
	if _, err := io.Copy(inTmp, mediaContextReader{ctx, io.NewSectionReader(source, 0, size)}); err != nil {
		_ = inTmp.Close()
		return nil, 0, err
	}
	if err := inTmp.Close(); err != nil {
		return nil, 0, err
	}

	outTmp, err := os.CreateTemp("", "beeftv-ref-vid-out-*.mp4")
	if err != nil {
		return nil, 0, err
	}
	outPath := outTmp.Name()
	_ = outTmp.Close()
	keepOut := false
	defer func() {
		if !keepOut {
			_ = os.Remove(outPath)
		}
	}()

	vf := "scale=max(2\\,trunc(iw/2)*2):max(2\\,trunc(ih/2)*2),setsar=1"
	if targetFPS > 0 {
		vf += ",fps=" + strconv.FormatFloat(targetFPS, 'f', -1, 64)
	}
	args := []string{
		"-y", "-hide_banner", "-v", "error",
		"-i", inPath,
		"-map", "0:v:0",
		"-map", "0:a:0?",
		"-vf", vf,
	}
	args = append(args, mediatools.PreferredH264VideoArgs(ffmpeg, "veryfast", "20", "4M", "6M")...)
	args = append(args,
		"-c:a", "aac", "-b:a", "128k",
		"-movflags", "+faststart",
		outPath,
	)

	runCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	cmd := exec.CommandContext(runCtx, ffmpeg, args...)
	mediatools.HideConsole(cmd)
	if out, err := cmd.CombinedOutput(); err != nil {
		if runCtx.Err() != nil {
			return nil, 0, fmt.Errorf("ffmpeg transcode video reference aborted: %w", runCtx.Err())
		}
		if len(out) > 0 {
			return nil, 0, fmt.Errorf("ffmpeg transcode video reference failed: %w (%s)", err, string(out))
		}
		return nil, 0, fmt.Errorf("ffmpeg transcode video reference failed: %w", err)
	}

	outFile, err := os.Open(outPath)
	if err != nil {
		return nil, 0, err
	}
	info, err := outFile.Stat()
	if err != nil || info.Size() <= 0 {
		_ = outFile.Close()
		if err != nil {
			return nil, 0, err
		}
		return nil, 0, fmt.Errorf("transcoded video reference is empty")
	}
	keepOut = true
	return outFile, info.Size(), nil
}
