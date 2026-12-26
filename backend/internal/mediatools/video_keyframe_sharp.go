package mediatools

import (
	"bytes"
	"context"
	"image"
	_ "image/png"
	"math"
	"os/exec"
	"slices"
	"strconv"
)

// selectSharpestKeyframeMs samples 3–5 interior timestamps across a shot and picks
// the sharpest, non-flat frame (skipping pure black/white flash frames and dense smoke
// walls). Falls back to shot.KeyframeTimeMs whenever probing fails or the shot is too short.
func selectSharpestKeyframeMs(ctx context.Context, ffmpegBin, srcPath string, shot VideoShotRange, facts MediaMetadata) int64 {
	fallback := shot.KeyframeTimeMs
	if shot.DurationMs < 800 || facts.Width <= 0 || facts.Height <= 0 {
		return fallback
	}
	numSamples := 3
	if shot.DurationMs >= 2500 {
		numSamples = 5
	}
	startOffset := int64(float64(shot.DurationMs) * 0.15)
	endOffset := int64(float64(shot.DurationMs) * 0.85)
	if endOffset <= startOffset {
		return fallback
	}
	span := endOffset - startOffset
	maxSafeMs := shot.EndMs - 1
	if facts.VideoDurationMs > 0 {
		frameInterval := estimateFrameIntervalMs(facts.FPS)
		if limit := facts.VideoDurationMs - frameInterval - 5; limit >= 0 && limit < maxSafeMs {
			maxSafeMs = limit
		}
	}

	bestMs := fallback
	bestScore := -1.0
	anyValid := false
	for i := 0; i < numSamples; i++ {
		if ctx.Err() != nil {
			return fallback
		}
		var ts int64
		if numSamples == 1 {
			ts = shot.StartMs + startOffset
		} else {
			ts = shot.StartMs + startOffset + (span*int64(i))/int64(numSamples-1)
		}
		if ts > maxSafeMs {
			ts = maxSafeMs
		}
		if ts < shot.StartMs {
			ts = shot.StartMs
		}
		score, ok := probeFrameSharpnessScore(ctx, ffmpegBin, srcPath, ts)
		if !ok {
			continue
		}
		anyValid = true
		if score > bestScore {
			bestScore = score
			bestMs = ts
		}
	}
	if !anyValid || bestScore < 0 {
		return fallback
	}
	return bestMs
}

func probeFrameSharpnessScore(ctx context.Context, ffmpegBin, srcPath string, timeMs int64) (float64, bool) {
	seekSec := formatSeconds(float64(timeMs) / 1000.0)
	args := []string{
		"-nostdin", "-hide_banner", "-v", "error",
		"-protocol_whitelist", "file,pipe",
		"-ss", seekSec,
		"-i", srcPath,
		"-map", "0:v:0",
		"-frames:v", "1",
		"-vf", "scale=320:-2",
		"-f", "image2pipe", "-vcodec", "png", "-",
	}
	cmd := exec.CommandContext(ctx, ffmpegBin, args...)
	HideConsole(cmd)
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	if err := cmd.Run(); err != nil || stdout.Len() == 0 {
		return 0, false
	}
	img, _, err := image.Decode(bytes.NewReader(stdout.Bytes()))
	if err != nil {
		return 0, false
	}
	return scoreImageSharpness(img)
}

// scoreImageSharpness computes a Laplacian edge energy score on a decoded frame's
// luminance channel, returning (-1, false) for blown-out flashes or pitch-black frames.
func scoreImageSharpness(img image.Image) (float64, bool) {
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	if w < 4 || h < 4 {
		return 0, false
	}
	luma := make([]float64, w*h)
	sum := 0.0
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			r, g, bl, _ := img.At(b.Min.X+x, b.Min.Y+y).RGBA()
			yy := (0.299*float64(r) + 0.587*float64(g) + 0.114*float64(bl)) / 257.0
			luma[y*w+x] = yy
			sum += yy
		}
	}
	n := float64(w * h)
	mean := sum / n
	if mean < 12 || mean > 245 {
		return -1, false
	}
	varSum := 0.0
	for _, v := range luma {
		d := v - mean
		varSum += d * d
	}
	stdev := math.Sqrt(varSum / n)
	// Flat smoke walls or solid color cards stay selectable as score 0 if no sharper frame exists.
	if stdev < 10 {
		return 0, true
	}
	edgeSum := 0.0
	edgeCount := 0.0
	for y := 1; y < h-1; y++ {
		row := y * w
		for x := 1; x < w-1; x++ {
			lap := 4*luma[row+x] - luma[row+x-1] - luma[row+x+1] - luma[row-w+x] - luma[row+w+x]
			edgeSum += math.Abs(lap)
			edgeCount++
		}
	}
	if edgeCount == 0 {
		return 0, false
	}
	return edgeSum / edgeCount, true
}

func parseShowInfoCutsWithLumaGuard(logText string, durationMs int64, guardFlashes bool) []int64 {
	lines := bytes.Split([]byte(logText), []byte("\n"))
	cuts := make([]int64, 0, 16)
	for _, rawLine := range lines {
		line := string(rawLine)
		m := showInfoPTSTimePattern.FindStringSubmatch(line)
		if len(m) < 2 {
			continue
		}
		if guardFlashes {
			if lm := showInfoMeanLumaPattern.FindStringSubmatch(line); len(lm) >= 2 {
				if meanY, err := strconv.ParseFloat(lm[1], 64); err == nil && !math.IsNaN(meanY) {
					if meanY > 240 || meanY < 8 {
						continue
					}
				}
			}
		}
		secs, err := strconv.ParseFloat(m[1], 64)
		if err != nil || math.IsNaN(secs) || math.IsInf(secs, 0) {
			continue
		}
		ms := int64(math.Round(secs * 1000))
		if ms <= 0 || (durationMs > 0 && ms >= durationMs) {
			continue
		}
		cuts = append(cuts, ms)
	}
	if len(cuts) == 0 {
		return nil
	}
	slices.Sort(cuts)
	return slices.Compact(cuts)
}
