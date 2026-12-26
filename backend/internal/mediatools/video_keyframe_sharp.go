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
	"strings"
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

// ParseShowInfoSceneCuts extracts sorted, deduplicated scene-cut timestamps from FFmpeg
// showinfo logs within [startMs, endMs] (exclusive of startMs when startMs==0).
// When guardFlashes is true, YUV frames whose normalized luma falls in blown-out white
// (>0.90, catching both limited-range 235 and full-range 250) or near-black (<0.08,
// catching both limited-range 16 and full-range 3) are dropped ONLY when part of a
// transient flash cluster (another cut within 700ms), preserving intentional solid
// black/white scene cuts. Bit depth is inferred from fmt: (p10/p12/p14/p16) and planar
// RGB formats are skipped so their G/R planes are never misread as luma.
func ParseShowInfoSceneCuts(logText string, startMs, endMs int64, maxCuts int, guardFlashes bool) []int64 {
	type showInfoCutCandidate struct {
		ms          int64
		extremeLuma bool
	}
	lines := bytes.Split([]byte(logText), []byte("\n"))
	candidates := make([]showInfoCutCandidate, 0, 16)
	for _, rawLine := range lines {
		line := string(rawLine)
		if !strings.Contains(line, "showinfo") {
			continue
		}
		m := showInfoPTSTimePattern.FindStringSubmatch(line)
		if len(m) < 2 {
			continue
		}
		secs, err := strconv.ParseFloat(m[1], 64)
		if err != nil || math.IsNaN(secs) || math.IsInf(secs, 0) || secs < 0 {
			continue
		}
		ms := startMs + int64(math.Round(secs*1000))
		candidates = append(candidates, showInfoCutCandidate{
			ms:          ms,
			extremeLuma: guardFlashes && isShowInfoFlashLine(line),
		})
	}
	if len(candidates) == 0 {
		return nil
	}
	slices.SortFunc(candidates, func(a, b showInfoCutCandidate) int {
		if a.ms < b.ms {
			return -1
		}
		if a.ms > b.ms {
			return 1
		}
		if a.extremeLuma == b.extremeLuma {
			return 0
		}
		if a.extremeLuma {
			return 1
		}
		return -1
	})
	const flashClusterWindowMs = int64(700)
	cuts := make([]int64, 0, len(candidates))
	for i, c := range candidates {
		if guardFlashes && c.extremeLuma {
			hasCloseNeighbor := (i > 0 && c.ms-candidates[i-1].ms <= flashClusterWindowMs) ||
				(i+1 < len(candidates) && candidates[i+1].ms-c.ms <= flashClusterWindowMs)
			if hasCloseNeighbor {
				continue
			}
		}
		if startMs == 0 && c.ms <= 0 {
			continue
		}
		if c.ms < startMs || (endMs > 0 && c.ms >= endMs) {
			continue
		}
		cuts = append(cuts, c.ms)
	}
	if len(cuts) == 0 {
		return nil
	}
	cuts = slices.Compact(cuts)
	if maxCuts > 0 && len(cuts) > maxCuts {
		cuts = cuts[:maxCuts]
	}
	return cuts
}

func isShowInfoFlashLine(line string) bool {
	if fm := showInfoFmtPattern.FindStringSubmatch(line); len(fm) >= 2 {
		fmtName := strings.ToLower(fm[1])
		// Planar/packed RGB formats do not store luma in mean[0].
		if strings.HasPrefix(fmtName, "gbr") || strings.HasPrefix(fmtName, "rgb") || strings.HasPrefix(fmtName, "bgr") || strings.HasPrefix(fmtName, "argb") || strings.HasPrefix(fmtName, "rgba") {
			return false
		}
		maxVal := showInfoMaxSampleForFormat(fmtName)
		if lm := showInfoMeanLumaPattern.FindStringSubmatch(line); len(lm) >= 2 {
			if meanY, err := strconv.ParseFloat(lm[1], 64); err == nil && !math.IsNaN(meanY) {
				norm := meanY / maxVal
				return norm > 0.90 || norm < 0.08
			}
		}
		return false
	}
	// Fallback when fmt: is omitted (assumes 8-bit luma).
	if lm := showInfoMeanLumaPattern.FindStringSubmatch(line); len(lm) >= 2 {
		if meanY, err := strconv.ParseFloat(lm[1], 64); err == nil && !math.IsNaN(meanY) {
			norm := meanY / 255.0
			return norm > 0.90 || norm < 0.08
		}
	}
	return false
}

func showInfoMaxSampleForFormat(fmtName string) float64 {
	switch {
	case strings.Contains(fmtName, "p16"):
		return 65535.0
	case strings.Contains(fmtName, "p14"):
		return 16383.0
	case strings.Contains(fmtName, "p12"):
		return 4095.0
	case strings.Contains(fmtName, "p10"):
		return 1023.0
	default:
		return 255.0
	}
}
