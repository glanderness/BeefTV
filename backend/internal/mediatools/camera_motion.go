package mediatools

import (
	"context"
	"fmt"
	"math"
	"os"
	"os/exec"
	"sort"
	"strings"
	"time"
)

const (
	cameraProbeWidth        = 128
	cameraProbeHeight       = 72
	cameraProbeFPS          = 2.0
	cameraProbePatchW       = 24
	cameraProbePatchH       = 14
	cameraProbeSearchRadius = 10
	cameraProbeMinVariance  = 20.0
	cameraProbeCutGuardSec  = 0.05
	cameraProbeTimeout      = 15 * time.Second
)

// CameraMotionHint summarizes coarse background pixel flow and parallax across
// non-cut frame pairs of a short video clip to reduce direction reversals in VLM analysis.
type CameraMotionHint struct {
	CamRightPx       float64 `json:"camRightPx"`
	CamUpPx          float64 `json:"camUpPx"`
	ZoomInPx         float64 `json:"zoomInPx"`
	PeakHalfZoomInPx float64 `json:"peakHalfZoomInPx"`
	ParallaxPx       float64 `json:"parallaxPx"`
	SampledPairs     int     `json:"sampledPairs"`
	Summary          string  `json:"summary"`
}

// EstimateMP4CameraMotion decodes a bounded MP4 clip into small grayscale frames
// with FFmpeg and runs a zero-dependency 3x3 patch SAD motion probe, skipping pairs
// that cross known scene cuts.
func EstimateMP4CameraMotion(ctx context.Context, ffmpegBin string, mp4Bytes []byte, cutTimesSec []float64) (CameraMotionHint, error) {
	if len(mp4Bytes) == 0 || strings.TrimSpace(ffmpegBin) == "" {
		return CameraMotionHint{}, nil
	}
	tmp, err := os.CreateTemp("", "beeftv-motion-*.mp4")
	if err != nil {
		return CameraMotionHint{}, err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	if _, err := tmp.Write(mp4Bytes); err != nil {
		_ = tmp.Close()
		return CameraMotionHint{}, err
	}
	if err := tmp.Close(); err != nil {
		return CameraMotionHint{}, err
	}

	probeCtx, cancel := context.WithTimeout(ctx, cameraProbeTimeout)
	defer cancel()
	args := []string{
		"-nostdin", "-v", "error",
		"-protocol_whitelist", "file,pipe",
		"-i", tmpPath,
		"-t", "180",
		"-vf", fmt.Sprintf("fps=%g:start_time=0:round=down,scale=%d:%d", cameraProbeFPS, cameraProbeWidth, cameraProbeHeight),
		"-f", "rawvideo", "-pix_fmt", "gray", "-",
	}
	cmd := exec.CommandContext(probeCtx, ffmpegBin, args...)
	HideConsole(cmd)
	raw, err := cmd.Output()
	if err != nil {
		return CameraMotionHint{}, err
	}
	frameSize := cameraProbeWidth * cameraProbeHeight
	n := len(raw) / frameSize
	if n < 2 {
		return CameraMotionHint{}, nil
	}
	frames := make([][]byte, n)
	for i := 0; i < n; i++ {
		frames[i] = raw[i*frameSize : (i+1)*frameSize]
	}
	return EstimateGrayFramesCameraMotion(frames, cameraProbeWidth, cameraProbeHeight, cameraProbeFPS, cutTimesSec), nil
}

type motionVec struct{ dx, dy float64 }

func patchSAD(f1, f2 []byte, width, x0, y0, pw, ph, dx, dy int) int {
	sum := 0
	for y := y0; y < y0+ph; y += 2 {
		r1 := y * width
		r2 := (y + dy) * width
		for x := x0; x < x0+pw; x += 2 {
			d := int(f1[r1+x]) - int(f2[r2+x+dx])
			if d < 0 {
				d = -d
			}
			sum += d
		}
	}
	return sum
}

func estimatePatchDisplacement(f1, f2 []byte, width, x0, y0, pw, ph, radius int) (motionVec, bool) {
	var mean float64
	count := 0
	for y := y0; y < y0+ph; y += 3 {
		row := y * width
		for x := x0; x < x0+pw; x += 3 {
			mean += float64(f1[row+x])
			count++
		}
	}
	if count == 0 {
		return motionVec{}, false
	}
	mean /= float64(count)
	var variance float64
	for y := y0; y < y0+ph; y += 3 {
		row := y * width
		for x := x0; x < x0+pw; x += 3 {
			d := float64(f1[row+x]) - mean
			variance += d * d
		}
	}
	variance /= float64(count)
	if variance < cameraProbeMinVariance {
		return motionVec{}, false
	}

	zeroSAD := patchSAD(f1, f2, width, x0, y0, pw, ph, 0, 0)
	bestSAD := zeroSAD
	bestDX, bestDY := 0, 0
	for dy := -radius; dy <= radius; dy++ {
		for dx := -radius; dx <= radius; dx++ {
			if dx == 0 && dy == 0 {
				continue
			}
			s := patchSAD(f1, f2, width, x0, y0, pw, ph, dx, dy)
			if s < bestSAD {
				bestSAD = s
				bestDX, bestDY = dx, dy
			}
		}
	}
	if bestDX == 0 && bestDY == 0 {
		return motionVec{0, 0}, true
	}
	if float64(bestSAD) > float64(zeroSAD)*0.96 {
		return motionVec{0, 0}, true
	}
	return motionVec{dx: float64(bestDX), dy: float64(bestDY)}, true
}

func pairCrossesCut(t0, t1 float64, cutTimesSec []float64) bool {
	for _, c := range cutTimesSec {
		if c >= t0-cameraProbeCutGuardSec && c <= t1+cameraProbeCutGuardSec {
			return true
		}
	}
	return false
}

func medianFloat(vals []float64) float64 {
	if len(vals) == 0 {
		return 0
	}
	cp := append([]float64(nil), vals...)
	sort.Float64s(cp)
	mid := len(cp) / 2
	if len(cp)%2 == 0 {
		return (cp[mid-1] + cp[mid]) / 2.0
	}
	return cp[mid]
}

// EstimateGrayFramesCameraMotion measures cumulative camera translation, radial
// divergence (zoom/dolly), and foreground-background parallax across grayscale frames.
func EstimateGrayFramesCameraMotion(frames [][]byte, width, height int, fps float64, cutTimesSec []float64) CameraMotionHint {
	if len(frames) < 2 || width <= 0 || height <= 0 || fps <= 0 {
		return CameraMotionHint{}
	}
	frameSize := width * height
	pw := min(cameraProbePatchW, max(8, width/5))
	ph := min(cameraProbePatchH, max(6, height/5))
	radius := cameraProbeSearchRadius
	maxSafeRX := (width - pw) / 2
	maxSafeRY := (height - ph) / 2
	if radius > maxSafeRX {
		radius = maxSafeRX
	}
	if radius > maxSafeRY {
		radius = maxSafeRY
	}
	if radius < 1 {
		return CameraMotionHint{}
	}

	xs := [3]int{radius, (width - pw) / 2, width - radius - pw}
	ys := [3]int{radius, (height - ph) / 2, height - radius - ph}

	var dxs, dys, divs, parxs []float64
	for i := 0; i < len(frames)-1; i++ {
		f1, f2 := frames[i], frames[i+1]
		if len(f1) < frameSize || len(f2) < frameSize {
			continue
		}
		if pairCrossesCut(float64(i)/fps, float64(i+1)/fps, cutTimesSec) {
			continue
		}
		var vecs [3][3]motionVec
		var valid [3][3]bool
		var pairDXs, pairDYs []float64
		for gy, y0 := range ys {
			for gx, x0 := range xs {
				v, ok := estimatePatchDisplacement(f1, f2, width, x0, y0, pw, ph, radius)
				if ok {
					vecs[gy][gx] = v
					valid[gy][gx] = true
					pairDXs = append(pairDXs, v.dx)
					pairDYs = append(pairDYs, v.dy)
				}
			}
		}
		if len(pairDXs) < 3 {
			continue
		}
		dxs = append(dxs, medianFloat(pairDXs))
		dys = append(dys, medianFloat(pairDYs))

		var divSum float64
		divCount := 0
		for gy := 0; gy < 3; gy++ {
			if valid[gy][0] && valid[gy][2] {
				divSum += vecs[gy][2].dx - vecs[gy][0].dx
				divCount++
			}
		}
		for gx := 0; gx < 3; gx++ {
			if valid[0][gx] && valid[2][gx] {
				divSum += vecs[2][gx].dy - vecs[0][gx].dy
				divCount++
			}
		}
		if divCount > 0 {
			divs = append(divs, divSum/float64(divCount))
		} else {
			divs = append(divs, 0)
		}

		if valid[1][1] {
			var borderSum float64
			borderCount := 0
			for gy := 0; gy < 3; gy++ {
				for gx := 0; gx < 3; gx++ {
					if gx == 1 && gy == 1 {
						continue
					}
					if valid[gy][gx] {
						borderSum += vecs[gy][gx].dx
						borderCount++
					}
				}
			}
			if borderCount > 0 {
				parxs = append(parxs, math.Abs(vecs[1][1].dx-borderSum/float64(borderCount)))
			}
		}
	}

	if len(dxs) == 0 {
		return CameraMotionHint{}
	}
	var sumDX, sumDY, sumDiv, sumPar float64
	for i := range dxs {
		sumDX += dxs[i]
		sumDY += dys[i]
		sumDiv += divs[i]
	}
	for _, p := range parxs {
		sumPar += p
	}
	mid := len(divs) / 2
	var half1, half2 float64
	for i, d := range divs {
		if i < mid {
			half1 += d
		} else {
			half2 += d
		}
	}
	peakHalfZoom := half2
	if math.Abs(half1) > math.Abs(half2) {
		peakHalfZoom = half1
	}

	hint := CameraMotionHint{
		// Pixel flow is opposite to camera horizontal rotation/translation;
		// screen Y grows downward so downward flow (dy > 0) means camera tilts/moves UP.
		CamRightPx:       math.Round(-sumDX*10) / 10,
		CamUpPx:          math.Round(sumDY*10) / 10,
		ZoomInPx:         math.Round(sumDiv*10) / 10,
		PeakHalfZoomInPx: math.Round(peakHalfZoom*10) / 10,
		SampledPairs:     len(dxs),
	}
	if len(parxs) > 0 {
		hint.ParallaxPx = math.Round((sumPar/float64(len(parxs)))*100) / 100
	}
	hint.Summary = formatCameraMotionSummary(hint)
	return hint
}

func formatCameraMotionSummary(h CameraMotionHint) string {
	if h.SampledPairs == 0 {
		return ""
	}
	var cues []string
	switch {
	case h.CamRightPx >= 5.0:
		cues = append(cues, fmt.Sprintf("整体偏向右摇/右移（pan-right / truck-right，水平位移 +%.1fpx）", h.CamRightPx))
	case h.CamRightPx <= -5.0:
		cues = append(cues, fmt.Sprintf("整体偏向左摇/左移（pan-left / truck-left，水平位移 %.1fpx）", h.CamRightPx))
	}
	switch {
	case h.CamUpPx >= 5.0:
		cues = append(cues, fmt.Sprintf("整体偏向上摇/上移（tilt-up / pedestal-up，垂直位移 +%.1fpx）", h.CamUpPx))
	case h.CamUpPx <= -5.0:
		cues = append(cues, fmt.Sprintf("整体偏向下摇/下移（tilt-down / pedestal-down，垂直位移 %.1fpx）", h.CamUpPx))
	}
	zoomSignal := h.ZoomInPx
	if math.Abs(h.PeakHalfZoomInPx) > math.Abs(zoomSignal) && math.Abs(h.PeakHalfZoomInPx) >= 4.0 {
		zoomSignal = h.PeakHalfZoomInPx
	}
	switch {
	case zoomSignal >= 4.0:
		cues = append(cues, fmt.Sprintf("画面向外扩张、偏向推近/变焦推（dolly-in / zoom-in，散度 +%.1fpx）", zoomSignal))
	case zoomSignal <= -4.0:
		cues = append(cues, fmt.Sprintf("画面向内收缩、偏向拉远/变焦拉（dolly-out / zoom-out，散度 %.1fpx）", zoomSignal))
	}
	if h.ParallaxPx >= 2.0 {
		cues = append(cues, fmt.Sprintf("前后景视差较高（%.2fpx，可能存在横移 truck / 环绕 arc / 跟拍 tracking）", h.ParallaxPx))
	}
	if len(cues) == 0 {
		return fmt.Sprintf("采样 %d 组帧对整体位移极小（水平 %.1fpx / 垂直 %.1fpx / 散度 %.1fpx），偏向固定机位（static）或极缓微动，请对比首尾帧远景地标确认", h.SampledPairs, h.CamRightPx, h.CamUpPx, h.ZoomInPx)
	}
	return fmt.Sprintf("采样 %d 组帧对：%s", h.SampledPairs, strings.Join(cues, "；"))
}
