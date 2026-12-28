package mediatools

import (
	"math"
	"strings"
	"testing"
)

// makePatternFrame creates a deterministic high-contrast grid+blobs grayscale frame
// sampled at displaced coordinates (sx, sy) with optional uniform zoom around center.
func makePatternFrame(width, height int, shiftX, shiftY, zoom float64) []byte {
	buf := make([]byte, width*height)
	cx, cy := float64(width)/2.0, float64(height)/2.0
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			sx := (float64(x)-cx)/zoom + cx - shiftX
			sy := (float64(y)-cy)/zoom + cy - shiftY
			// Smooth multi-frequency texture ensures high variance in every 3x3 patch.
			v := 127.0 +
				55.0*math.Sin(sx*0.42) +
				55.0*math.Cos(sy*0.48) +
				20.0*math.Sin((sx+sy)*0.21)
			if v < 0 {
				v = 0
			} else if v > 255 {
				v = 255
			}
			buf[y*width+x] = byte(v)
		}
	}
	return buf
}

func makeSequence(n int, dxPerFrame, dyPerFrame, zoomStep float64) [][]byte {
	frames := make([][]byte, n)
	for i := 0; i < n; i++ {
		zoom := 1.0 + float64(i)*zoomStep
		frames[i] = makePatternFrame(cameraProbeWidth, cameraProbeHeight, float64(i)*dxPerFrame, float64(i)*dyPerFrame, zoom)
	}
	return frames
}

func TestEstimateGrayFramesCameraMotionDirections(t *testing.T) {
	// Static
	hStatic := EstimateGrayFramesCameraMotion(makeSequence(6, 0, 0, 0), cameraProbeWidth, cameraProbeHeight, 2.0, nil)
	if hStatic.SampledPairs != 5 {
		t.Fatalf("static sampledPairs=%d, want 5", hStatic.SampledPairs)
	}
	if math.Abs(hStatic.CamRightPx) > 0.5 || math.Abs(hStatic.CamUpPx) > 0.5 || math.Abs(hStatic.ZoomInPx) > 0.5 {
		t.Fatalf("expected near-zero static motion, got %+v", hStatic)
	}
	if !strings.Contains(hStatic.Summary, "static") {
		t.Fatalf("expected static hint in summary, got %q", hStatic.Summary)
	}

	// Pan right -> scene shifts left (dx < 0) -> CamRightPx > 0
	hRight := EstimateGrayFramesCameraMotion(makeSequence(6, -3, 0, 0), cameraProbeWidth, cameraProbeHeight, 2.0, nil)
	if hRight.CamRightPx < 10 || !strings.Contains(hRight.Summary, "pan-right") {
		t.Fatalf("expected positive pan-right hint, got %+v", hRight)
	}

	// Pan left -> scene shifts right (dx > 0) -> CamRightPx < 0
	hLeft := EstimateGrayFramesCameraMotion(makeSequence(6, 3, 0, 0), cameraProbeWidth, cameraProbeHeight, 2.0, nil)
	if hLeft.CamRightPx > -10 || !strings.Contains(hLeft.Summary, "pan-left") {
		t.Fatalf("expected negative pan-left hint, got %+v", hLeft)
	}

	// Tilt up -> scene shifts down (dy > 0) -> CamUpPx > 0
	hUp := EstimateGrayFramesCameraMotion(makeSequence(6, 0, 2, 0), cameraProbeWidth, cameraProbeHeight, 2.0, nil)
	if hUp.CamUpPx < 8 || !strings.Contains(hUp.Summary, "tilt-up") {
		t.Fatalf("expected positive tilt-up hint, got %+v", hUp)
	}

	// Tilt down -> scene shifts up (dy < 0) -> CamUpPx < 0
	hDown := EstimateGrayFramesCameraMotion(makeSequence(6, 0, -2, 0), cameraProbeWidth, cameraProbeHeight, 2.0, nil)
	if hDown.CamUpPx > -8 || !strings.Contains(hDown.Summary, "tilt-down") {
		t.Fatalf("expected negative tilt-down hint, got %+v", hDown)
	}

	// Zoom in -> outward radial expansion -> ZoomInPx > 0
	hZoomIn := EstimateGrayFramesCameraMotion(makeSequence(6, 0, 0, 0.06), cameraProbeWidth, cameraProbeHeight, 2.0, nil)
	if hZoomIn.ZoomInPx < 6 || !strings.Contains(hZoomIn.Summary, "zoom-in") {
		t.Fatalf("expected positive zoom-in hint, got %+v", hZoomIn)
	}

	// Zoom out -> inward radial contraction -> ZoomInPx < 0
	hZoomOut := EstimateGrayFramesCameraMotion(makeSequence(6, 0, 0, -0.05), cameraProbeWidth, cameraProbeHeight, 2.0, nil)
	if hZoomOut.ZoomInPx > -5 || !strings.Contains(hZoomOut.Summary, "zoom-out") {
		t.Fatalf("expected negative zoom-out hint, got %+v", hZoomOut)
	}
}

func TestEstimateGrayFramesCameraMotionSkipsHardCutPairs(t *testing.T) {
	frames := [][]byte{
		makePatternFrame(cameraProbeWidth, cameraProbeHeight, 0, 0, 1.0),
		makePatternFrame(cameraProbeWidth, cameraProbeHeight, 0, 0, 1.0),
		makePatternFrame(cameraProbeWidth, cameraProbeHeight, 40, -30, 1.0), // jump across cut at 0.75s
		makePatternFrame(cameraProbeWidth, cameraProbeHeight, 40, -30, 1.0),
	}
	hint := EstimateGrayFramesCameraMotion(frames, cameraProbeWidth, cameraProbeHeight, 2.0, []float64{0.75})
	if hint.SampledPairs != 2 {
		t.Fatalf("expected cut pair to be skipped leaving 2 pairs, got %d (%+v)", hint.SampledPairs, hint)
	}
	if math.Abs(hint.CamRightPx) > 0.5 || math.Abs(hint.CamUpPx) > 0.5 {
		t.Fatalf("expected zero motion after skipping cut pair, got %+v", hint)
	}
}
