package editing

import (
	"fmt"
	"math"
	"strings"
)

func evenOverlayDim(raw float64, minVal, maxVal int) int {
	v := int(math.Round(raw))
	if v < minVal {
		v = minVal
	}
	if v > maxVal {
		v = maxVal
	}
	if v%2 != 0 {
		if v+1 <= maxVal {
			v++
		} else if v-1 >= minVal {
			v--
		}
	}
	if v < 2 {
		return 2
	}
	return v
}

// OverlayPixelBox computes the exact pixel box (x, y, width, height) for an overlay
// on a canvas of (outW, outH). Circle overlays use a square box matching the smaller
// axis so they remain mathematically round on both 16:9 and 9:16 canvases.
func OverlayPixelBox(layout OverlayLayout, outW, outH int) (ox, oy, ow, oh int) {
	if layout.Shape == OverlayShapeCircle {
		rawD := math.Min(layout.Width*float64(outW), layout.Height*float64(outH))
		d := evenOverlayDim(rawD, 16, min(outW, outH))
		ow, oh = d, d
	} else {
		ow = evenOverlayDim(layout.Width*float64(outW), 16, outW)
		oh = evenOverlayDim(layout.Height*float64(outH), 16, outH)
	}
	ox = int(math.Round(layout.X * float64(outW)))
	oy = int(math.Round(layout.Y * float64(outH)))
	if ox < 0 {
		ox = 0
	}
	if oy < 0 {
		oy = 0
	}
	if ox+ow > outW {
		ox = max(0, outW-ow)
	}
	if oy+oh > outH {
		oy = max(0, outH-oh)
	}
	return ox, oy, ow, oh
}

// appendOverlayFilters lowers plan.Overlays onto baseLabel and returns the new
// video pad label, updated args, filters, and next input index.
func appendOverlayFilters(
	plan Plan,
	files map[string]string,
	baseLabel string,
	nextInputIdx int,
	width, height, fps int,
	args []string,
	filters []string,
	appendFileInput func(dst []string, prefix []string, path string) []string,
) (string, []string, []string, int, bool) {
	if len(plan.Overlays) == 0 {
		return baseLabel, args, filters, nextInputIdx, true
	}
	prev := baseLabel
	for i, ov := range plan.Overlays {
		path := files[ov.SourceID]
		if path == "" {
			return "", nil, nil, 0, false
		}
		durSec := float64(ov.DurationMs) / 1000
		startSec := float64(ov.StartMs) / 1000
		endSec := float64(ov.StartMs+ov.DurationMs) / 1000
		speed := EffectiveSpeed(ov.Speed)
		srcReadSec := durSec * speed

		inIdx := nextInputIdx
		nextInputIdx++
		if ov.Kind == KindImage {
			args = appendFileInput(args, []string{"-loop", "1", "-t", fmt.Sprintf("%.3f", max(durSec, 0.100))}, path)
		} else {
			args = appendFileInput(args, []string{"-ss", fmt.Sprintf("%.3f", float64(ov.SourceStartMs)/1000), "-t", fmt.Sprintf("%.3f", srcReadSec+0.100)}, path)
		}

		ox, oy, ow, oh := OverlayPixelBox(ov.Layout, width, height)
		ptsExpr := "PTS-STARTPTS"
		if ov.Kind == KindVideo && math.Abs(speed-1) > 1e-6 {
			ptsExpr = fmt.Sprintf("(PTS-STARTPTS)/%.6f", speed)
		}
		useCover := ov.FitMode == FitModeCover || ov.Layout.Shape == OverlayShapeCircle
		scaleFilter := fmt.Sprintf("scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2:color=0x00000000", ow, oh, ow, oh)
		if useCover {
			scaleFilter = fmt.Sprintf("scale=%d:%d:force_original_aspect_ratio=increase,crop=%d:%d:(iw-%d)/2:(ih-%d)/2", ow, oh, ow, oh, ow, oh)
		}

		curPad := fmt.Sprintf("[ovraw%d]", i)
		filters = append(filters, fmt.Sprintf("[%d:v]setpts=%s,fps=%d,%s,setsar=1,format=rgba,tpad=stop_mode=clone:stop_duration=%.3f,trim=duration=%.3f:end_frame=%d%s",
			inIdx, ptsExpr, fps, scaleFilter, durSec, durSec, segmentEndFrame(ov.DurationMs, fps), curPad))

		switch ov.Layout.Shape {
		case OverlayShapeCircle:
			cx := float64(ow) / 2.0
			cy := float64(oh) / 2.0
			r := math.Min(cx, cy) - 1.0
			maskPad := fmt.Sprintf("[ovmask%d]", i)
			rgbPad := fmt.Sprintf("[ovrgb%d]", i)
			srcAlphaPad := fmt.Sprintf("[ova%d]", i)
			srcAlphaGrayPad := fmt.Sprintf("[ovag%d]", i)
			combAlphaPad := fmt.Sprintf("[ovam%d]", i)
			maskedPad := fmt.Sprintf("[ovcirc%d]", i)
			filters = append(filters, fmt.Sprintf("color=c=black:s=%dx%d:r=%d:d=0.05,format=gray,geq=lum='255*clip((%.2f-hypot(X-%.2f\\,Y-%.2f))/1.5+0.5\\,0\\,1)',loop=loop=-1:size=1:start=0,trim=duration=%.3f:end_frame=%d%s",
				ow, oh, fps, r, cx, cy, durSec, segmentEndFrame(ov.DurationMs, fps), maskPad))
			filters = append(filters, fmt.Sprintf("%ssplit%s%s", curPad, rgbPad, srcAlphaPad))
			filters = append(filters, fmt.Sprintf("%salphaextract,format=gray%s", srcAlphaPad, srcAlphaGrayPad))
			filters = append(filters, fmt.Sprintf("%s%sblend=all_mode=multiply:shortest=1%s", srcAlphaGrayPad, maskPad, combAlphaPad))
			filters = append(filters, fmt.Sprintf("%s%salphamerge%s", rgbPad, combAlphaPad, maskedPad))
			curPad = maskedPad

			if ov.Layout.BorderWidth > 0 {
				bw := float64(ov.Layout.BorderWidth)
				innerR := max(1.0, r-bw)
				bColor := ov.Layout.BorderColor
				if bColor == "" {
					bColor = "#FFFFFF"
				}
				ffColor := "0x" + strings.TrimPrefix(bColor, "#")
				ringPad := fmt.Sprintf("[ovring%d]", i)
				ringedPad := fmt.Sprintf("[ovbd%d]", i)
				filters = append(filters, fmt.Sprintf("color=c=%s:s=%dx%d:r=%d:d=0.05,format=rgba,geq=r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':a='255*clip((%.2f-hypot(X-%.2f\\,Y-%.2f))/1.5+0.5\\,0\\,1)*clip((hypot(X-%.2f\\,Y-%.2f)-%.2f)/1.5+0.5\\,0\\,1)',loop=loop=-1:size=1:start=0,trim=duration=%.3f:end_frame=%d%s",
					ffColor, ow, oh, fps, r, cx, cy, cx, cy, innerR, durSec, segmentEndFrame(ov.DurationMs, fps), ringPad))
				filters = append(filters, fmt.Sprintf("%s%soverlay=0:0:shortest=1%s", curPad, ringPad, ringedPad))
				curPad = ringedPad
			}

		case OverlayShapeRounded:
			rad := math.Min(18.0, float64(min(ow, oh))/6.0)
			hx := float64(ow)/2.0 - rad
			hy := float64(oh)/2.0 - rad
			cx := float64(ow) / 2.0
			cy := float64(oh) / 2.0
			maskPad := fmt.Sprintf("[ovmask%d]", i)
			rgbPad := fmt.Sprintf("[ovrgb%d]", i)
			srcAlphaPad := fmt.Sprintf("[ova%d]", i)
			srcAlphaGrayPad := fmt.Sprintf("[ovag%d]", i)
			combAlphaPad := fmt.Sprintf("[ovam%d]", i)
			maskedPad := fmt.Sprintf("[ovrnd%d]", i)
			// Signed distance to rounded box evaluated once on a single frame and looped,
			// then multiplied with source alpha to preserve PNG/WebM and letterbox transparency.
			filters = append(filters, fmt.Sprintf("color=c=black:s=%dx%d:r=%d:d=0.05,format=gray,geq=lum='255*clip((%.2f-hypot(max(abs(X-%.2f)-%.2f\\,0)\\,max(abs(Y-%.2f)-%.2f\\,0)))/1.5+0.5\\,0\\,1)',loop=loop=-1:size=1:start=0,trim=duration=%.3f:end_frame=%d%s",
				ow, oh, fps, rad, cx, hx, cy, hy, durSec, segmentEndFrame(ov.DurationMs, fps), maskPad))
			filters = append(filters, fmt.Sprintf("%ssplit%s%s", curPad, rgbPad, srcAlphaPad))
			filters = append(filters, fmt.Sprintf("%salphaextract,format=gray%s", srcAlphaPad, srcAlphaGrayPad))
			filters = append(filters, fmt.Sprintf("%s%sblend=all_mode=multiply:shortest=1%s", srcAlphaGrayPad, maskPad, combAlphaPad))
			filters = append(filters, fmt.Sprintf("%s%salphamerge%s", rgbPad, combAlphaPad, maskedPad))
			curPad = maskedPad
		}

		// Opacity, alpha fade-in/out, and shift PTS onto timeline start.
		postParts := []string{}
		if ov.Layout.Opacity > 0 && ov.Layout.Opacity < 0.999 {
			postParts = append(postParts, fmt.Sprintf("colorchannelmixer=aa=%.3f", ov.Layout.Opacity))
		}
		if fi := min(ov.FadeInMs, ov.DurationMs); fi > 0 {
			postParts = append(postParts, fmt.Sprintf("fade=t=in:st=0:d=%.3f:alpha=1", float64(fi)/1000))
		}
		if fo := min(ov.FadeOutMs, ov.DurationMs); fo > 0 {
			postParts = append(postParts, fmt.Sprintf("fade=t=out:st=%.3f:d=%.3f:alpha=1", float64(ov.DurationMs-fo)/1000, float64(fo)/1000))
		}
		postParts = append(postParts, fmt.Sprintf("setpts=PTS-STARTPTS+%.3f/TB", startSec))

		readyPad := fmt.Sprintf("[ovready%d]", i)
		filters = append(filters, fmt.Sprintf("%s%s%s", curPad, strings.Join(postParts, ","), readyPad))

		nextBase := fmt.Sprintf("[vov%d]", i)
		filters = append(filters, fmt.Sprintf("%s%soverlay=x=%d:y=%d:eof_action=pass:enable='between(t,%.3f,%.3f)'%s",
			prev, readyPad, ox, oy, startSec, endSec, nextBase))
		prev = nextBase
	}
	return prev, args, filters, nextInputIdx, true
}
