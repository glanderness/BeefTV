package editing

import (
	"fmt"
	"infinite-canvas/backend/internal/mediatools"
	"math"
	"strings"
)

const (
	FFmpegPathEnv    = mediatools.FFmpegPathEnv
	SubtitleFileName = "render-subtitles.srt"
)

// ResolveFFmpegBinary returns the native ffmpeg executable.
// A configured CANVAS_FFMPEG_PATH is used as-is so tests can inject a missing binary
// without LookPath succeeding on a different ffmpeg.
func ResolveFFmpegBinary() (string, error) {
	return mediatools.ResolveFFmpeg()
}

// BuildFFmpegArgs lowers a compiled plan into one native ffmpeg filter_complex graph.
// files maps opaque source ids to paths relative to the command working directory
// (or absolute paths). Missing source files return nil so execution cannot succeed
// after dropping content. This function does not re-select or reorder plan clips.
func BuildFFmpegArgs(plan Plan, files map[string]string, target string, options ...EncodeOptions) []string {
	var opts EncodeOptions
	if len(options) > 0 {
		opts = options[0]
	}
	if len(plan.Segments) == 0 {
		return nil
	}
	width, height, fps, rate := plan.Output.Width, plan.Output.Height, plan.Output.FPS, plan.Output.SampleRate
	if width <= 0 {
		width = DefaultWidth
	}
	if height <= 0 {
		height = DefaultHeight
	}
	if fps <= 0 {
		fps = DefaultFPS
	}
	if rate <= 0 {
		rate = DefaultSampleRate
	}
	appendFileInput := func(dst []string, prefix []string, path string) []string {
		if opts.ProtocolWhitelist != "" {
			dst = append(dst, "-protocol_whitelist", opts.ProtocolWhitelist)
		}
		dst = append(dst, prefix...)
		return append(dst, "-i", path)
	}
	args := []string{"-nostdin", "-y"}
	if pipe := strings.TrimSpace(opts.ProgressPipe); pipe != "" {
		args = append(args, "-progress", pipe)
	}
	hasCrossfade := false
	hasAudioCrossfade := false
	tailExtendMs := make([]int64, len(plan.Segments))
	videoFadeInMs := make([]int64, len(plan.Segments))
	videoFadeOutMs := make([]int64, len(plan.Segments))
	audioPreRollMs := make([]int64, len(plan.Segments))
	audioPostRollMs := make([]int64, len(plan.Segments))
	audioCutFadeInMs := make([]int64, len(plan.Segments))
	audioCutFadeOutMs := make([]int64, len(plan.Segments))
	for i, seg := range plan.Segments {
		if seg.AudioCrossfadeMs > 0 && i > 0 && plan.Segments[i-1].Kind != KindGap {
			hasAudioCrossfade = true
			speed := EffectiveSpeed(seg.Speed)
			half := seg.AudioCrossfadeMs / 2
			maxTimelinePre := int64(math.Floor(float64(seg.SourceStartMs) / speed))
			audioPreRollMs[i] = min(half, maxTimelinePre)
			audioPostRollMs[i-1] = max(audioPostRollMs[i-1], seg.AudioCrossfadeMs-audioPreRollMs[i])
			audioCutFadeInMs[i] = max(audioCutFadeInMs[i], seg.AudioCrossfadeMs)
			audioCutFadeOutMs[i-1] = max(audioCutFadeOutMs[i-1], seg.AudioCrossfadeMs)
		}
		if seg.TransitionIn == nil {
			continue
		}
		d := seg.TransitionIn.DurationMs
		switch seg.TransitionIn.Type {
		case TransitionCrossfade:
			if i > 0 && plan.Segments[i-1].Kind != KindGap {
				hasCrossfade = true
				tailExtendMs[i-1] = d
			}
		case TransitionDipToBlack:
			if i > 0 && plan.Segments[i-1].Kind != KindGap {
				halfOut := d / 2
				halfIn := d - halfOut
				if halfOut > videoFadeOutMs[i-1] {
					videoFadeOutMs[i-1] = halfOut
				}
				if halfIn > videoFadeInMs[i] {
					videoFadeInMs[i] = halfIn
				}
			} else if d > videoFadeInMs[i] {
				videoFadeInMs[i] = d
			}
		}
	}

	filters := []string{}
	labels := ""
	perClipLoudnorm := plan.Output.NormalizeLoudness && !opts.DisableLoudnorm && audibleVideoSegmentCount(plan) >= 2
	renderDursMs := make([]int64, len(plan.Segments))
	for i, seg := range plan.Segments {
		renderDurMs := seg.DurationMs + tailExtendMs[i]
		renderDursMs[i] = renderDurMs
		duration := float64(renderDurMs) / 1000
		seconds := fmt.Sprintf("%.3f", duration)
		speed := EffectiveSpeed(seg.Speed)
		srcReadSec := duration * speed
		path := files[seg.SourceID]
		if seg.Kind != KindGap && path == "" {
			return nil
		}
		switch seg.Kind {
		case KindGap:
			args = append(args, "-f", "lavfi", "-i", fmt.Sprintf("color=c=black:s=%dx%d:r=%d:d=%s", width, height, fps, seconds))
		case KindImage:
			args = appendFileInput(args, []string{"-loop", "1", "-t", fmt.Sprintf("%.3f", max(duration, 0.100))}, path)
		default:
			args = appendFileInput(args, []string{"-ss", fmt.Sprintf("%.3f", float64(seg.SourceStartMs)/1000), "-t", fmt.Sprintf("%.3f", srcReadSec+0.100)}, path)
		}
		if seg.Kind == KindVideo && seg.HasAudio && !seg.Muted {
			// Give audio demuxers priming slack (e.g. AAC 1024-sample priming delay)
			// before atrim cuts to the exact segment duration.
			preSourceMs := int64(math.Round(float64(audioPreRollMs[i]) * speed))
			aStartMs := max(int64(0), seg.SourceStartMs-preSourceMs)
			aReadSec := float64(renderDurMs+audioPreRollMs[i]+audioPostRollMs[i]) * speed / 1000
			args = appendFileInput(args, []string{"-ss", fmt.Sprintf("%.3f", float64(aStartMs)/1000), "-t", fmt.Sprintf("%.3f", aReadSec+0.200)}, path)
		} else {
			aNullSec := float64(renderDurMs+audioPreRollMs[i]+audioPostRollMs[i]) / 1000
			args = append(args, "-f", "lavfi", "-t", fmt.Sprintf("%.3f", max(aNullSec, 0.050)), "-i", fmt.Sprintf("anullsrc=r=%d:cl=stereo", rate))
		}
		volume := seg.Volume
		ptsExpr := "PTS-STARTPTS"
		if seg.Kind == KindVideo && math.Abs(speed-1) > 1e-6 {
			ptsExpr = fmt.Sprintf("(PTS-STARTPTS)/%.6f", speed)
		}
		xfadeNorm := ""
		if hasCrossfade {
			xfadeNorm = fmt.Sprintf(",format=yuv420p,settb=1/%d,setpts=PTS-STARTPTS", fps)
		}
		scaleFilter := fmt.Sprintf("scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2", width, height, width, height)
		if seg.FitMode == FitModeCover {
			scaleFilter = fmt.Sprintf("scale=%d:%d:force_original_aspect_ratio=increase,crop=%d:%d:(iw-%d)/2:(ih-%d)/2", width, height, width, height, width, height)
		}
		filters = append(filters, fmt.Sprintf("[%d:v]setpts=%s,fps=%d,%s,setsar=1,tpad=stop_mode=clone:stop_duration=%.3f,trim=duration=%.3f:end_frame=%d%s%s[v%d]",
			2*i, ptsExpr, fps, scaleFilter, duration, duration, segmentEndFrame(renderDurMs, fps), videoFades(videoFadeInMs[i], videoFadeOutMs[i], renderDurMs), xfadeNorm, i))
		tempo := ""
		if seg.Kind == KindVideo && seg.HasAudio && !seg.Muted {
			tempo = atempoFilterChain(speed)
		}
		clipLoudnorm := ""
		if perClipLoudnorm && seg.Kind == KindVideo && seg.HasAudio && !seg.Muted && seg.Volume > 0 && seg.DurationMs >= 2000 {
			clipLoudnorm = fmt.Sprintf(",loudnorm=I=-15:TP=-1.5:LRA=11,aresample=%d", rate)
		}
		effFadeIn := max(max(seg.FadeInMs, videoFadeInMs[i]), audioCutFadeInMs[i])
		effFadeOut := max(max(seg.FadeOutMs, videoFadeOutMs[i]), audioCutFadeOutMs[i])
		if hasCrossfade && hasAudioCrossfade {
			if seg.TransitionIn != nil && seg.TransitionIn.Type == TransitionCrossfade && i > 0 && plan.Segments[i-1].Kind != KindGap {
				effFadeIn = max(effFadeIn, seg.TransitionIn.DurationMs)
			}
			if tailExtendMs[i] > 0 {
				effFadeOut = max(effFadeOut, tailExtendMs[i])
			}
		}
		aSegDurMs := renderDurMs + audioPreRollMs[i] + audioPostRollMs[i]
		// Place asetpts after apad with a sample-count fallback so 0-frame audio
		// inputs (e.g. seek past a shorter audio track) get monotonic timestamps
		// starting at 0 instead of AV_NOPTS_VALUE.
		filters = append(filters, fmt.Sprintf("[%d:a]aformat=sample_fmts=fltp:sample_rates=%d:channel_layouts=stereo%s%s,volume=%.3f,apad,asetpts=if(isnan(PTS-STARTPTS)\\,NB_CONSUMED_SAMPLES/SR/TB\\,PTS-STARTPTS),atrim=duration=%.3f%s[a%d]",
			2*i+1, rate, tempo, clipLoudnorm, volume, float64(aSegDurMs)/1000, audioFades(effFadeIn, effFadeOut, aSegDurMs), i))
		labels += fmt.Sprintf("[v%d][a%d]", i, i)
	}
	if !hasCrossfade && !hasAudioCrossfade {
		filters = append(filters, fmt.Sprintf("%sconcat=n=%d:v=1:a=1[vbase][abase]", labels, len(plan.Segments)))
	} else if !hasCrossfade && hasAudioCrossfade {
		vLabels := ""
		aMixLabels := ""
		for i, seg := range plan.Segments {
			vLabels += fmt.Sprintf("[v%d]", i)
			delayMs := max(int64(0), seg.StartMs-audioPreRollMs[i])
			filters = append(filters, fmt.Sprintf("[a%d]adelay=%d:all=1[ad%d]", i, delayMs, i))
			aMixLabels += fmt.Sprintf("[ad%d]", i)
		}
		filters = append(filters, fmt.Sprintf("%sconcat=n=%d:v=1:a=0[vbase]", vLabels, len(plan.Segments)))
		filters = append(filters, fmt.Sprintf("%samix=inputs=%d:duration=longest:normalize=0,atrim=duration=%.3f[abase]", aMixLabels, len(plan.Segments), float64(plan.DurationMs)/1000))
	} else if hasCrossfade && hasAudioCrossfade {
		// Combine visual xfade/concat independently from timeline-aligned audio amix so
		// audioPreRoll/PostRoll never desyncs video concat or xfade offsets.
		curV := "[v0]"
		curDurMs := renderDursMs[0]
		for i := 1; i < len(plan.Segments); i++ {
			seg := plan.Segments[i]
			outV := fmt.Sprintf("[vx%d]", i)
			if i == len(plan.Segments)-1 {
				outV = "[vbase]"
			}
			if seg.TransitionIn != nil && seg.TransitionIn.Type == TransitionCrossfade && plan.Segments[i-1].Kind != KindGap {
				d := seg.TransitionIn.DurationMs
				offsetSec := float64(curDurMs-d) / 1000
				durSec := float64(d) / 1000
				filters = append(filters, fmt.Sprintf("%s[v%d]xfade=transition=fade:duration=%.3f:offset=%.3f,settb=1/%d,setpts=PTS-STARTPTS%s", curV, i, durSec, offsetSec, fps, outV))
				curDurMs = curDurMs + renderDursMs[i] - d
			} else {
				rawV := fmt.Sprintf("[vcat%d]", i)
				filters = append(filters, fmt.Sprintf("%s[v%d]concat=n=2:v=1:a=0%s", curV, i, rawV))
				filters = append(filters, fmt.Sprintf("%ssettb=1/%d,setpts=PTS-STARTPTS%s", rawV, fps, outV))
				curDurMs += renderDursMs[i]
			}
			curV = outV
		}
		aMixLabels := ""
		for i, seg := range plan.Segments {
			delayMs := max(int64(0), seg.StartMs-audioPreRollMs[i])
			filters = append(filters, fmt.Sprintf("[a%d]adelay=%d:all=1[ad%d]", i, delayMs, i))
			aMixLabels += fmt.Sprintf("[ad%d]", i)
		}
		filters = append(filters, fmt.Sprintf("%samix=inputs=%d:duration=longest:normalize=0,atrim=duration=%.3f[abase]", aMixLabels, len(plan.Segments), float64(plan.DurationMs)/1000))
	} else {
		curV := "[v0]"
		curA := "[a0]"
		curDurMs := renderDursMs[0]
		for i := 1; i < len(plan.Segments); i++ {
			seg := plan.Segments[i]
			outV := fmt.Sprintf("[vx%d]", i)
			outA := fmt.Sprintf("[ax%d]", i)
			if i == len(plan.Segments)-1 {
				outV = "[vbase]"
				outA = "[abase]"
			}
			if seg.TransitionIn != nil && seg.TransitionIn.Type == TransitionCrossfade && plan.Segments[i-1].Kind != KindGap {
				d := seg.TransitionIn.DurationMs
				offsetSec := float64(curDurMs-d) / 1000
				durSec := float64(d) / 1000
				filters = append(filters, fmt.Sprintf("%s[v%d]xfade=transition=fade:duration=%.3f:offset=%.3f,settb=1/%d,setpts=PTS-STARTPTS%s", curV, i, durSec, offsetSec, fps, outV))
				filters = append(filters, fmt.Sprintf("%s[a%d]acrossfade=d=%.3f:c1=tri:c2=tri%s", curA, i, durSec, outA))
				curDurMs = curDurMs + renderDursMs[i] - d
			} else {
				rawV := fmt.Sprintf("[vcat%d]", i)
				filters = append(filters, fmt.Sprintf("%s%s[v%d][a%d]concat=n=2:v=1:a=1%s%s", curV, curA, i, i, rawV, outA))
				filters = append(filters, fmt.Sprintf("%ssettb=1/%d,setpts=PTS-STARTPTS%s", rawV, fps, outV))
				curDurMs += renderDursMs[i]
			}
			curV = outV
			curA = outA
		}
	}
	mix := "[abase]"
	for i, seg := range plan.Audio {
		path := files[seg.SourceID]
		if path == "" {
			return nil
		}
		speed := EffectiveSpeed(seg.Speed)
		volume := seg.Volume
		if seg.Muted {
			volume = 0
		}
		if seg.Loop {
			sliceMs := seg.LoopDurationMs
			if sliceMs <= 0 {
				sliceMs = min(seg.DurationMs, int64(4000))
			}
			sliceMs = min(min(sliceMs, seg.DurationMs), MaxLoopDurationMs)
			if sliceMs >= seg.DurationMs {
				srcReadSec := float64(seg.DurationMs) * speed / 1000
				args = appendFileInput(args, []string{"-ss", fmt.Sprintf("%.3f", float64(seg.SourceStartMs)/1000), "-t", fmt.Sprintf("%.3f", srcReadSec+0.200)}, path)
				filters = append(filters, fmt.Sprintf("[%d:a]aformat=sample_fmts=fltp:sample_rates=%d:channel_layouts=stereo%s,volume=%.3f,apad,asetpts=if(isnan(PTS-STARTPTS)\\,NB_CONSUMED_SAMPLES/SR/TB\\,PTS-STARTPTS),atrim=duration=%.3f%s,adelay=%d:all=1[extra%d]",
					2*len(plan.Segments)+i, rate, atempoFilterChain(speed), volume, float64(seg.DurationMs)/1000, audioFades(seg.FadeInMs, seg.FadeOutMs, seg.DurationMs), seg.StartMs, i))
			} else {
				sliceSec := float64(sliceMs) / 1000
				srcSliceReadSec := sliceSec * speed
				args = appendFileInput(args, []string{"-ss", fmt.Sprintf("%.3f", float64(seg.SourceStartMs)/1000), "-t", fmt.Sprintf("%.3f", srcSliceReadSec+0.200)}, path)
				loopFadeMs := min(int64(150), sliceMs/4)
				loopSamples := max(int64(1), min(int64(math.Round(sliceSec*float64(rate))), int64(MaxLoopDurationMs/1000)*int64(rate)))
				filters = append(filters, fmt.Sprintf("[%d:a]aformat=sample_fmts=fltp:sample_rates=%d:channel_layouts=stereo%s,apad,asetpts=if(isnan(PTS-STARTPTS)\\,NB_CONSUMED_SAMPLES/SR/TB\\,PTS-STARTPTS),atrim=duration=%.3f%s,aloop=loop=-1:size=%d,atrim=duration=%.3f,volume=%.3f%s,adelay=%d:all=1[extra%d]",
					2*len(plan.Segments)+i, rate, atempoFilterChain(speed), sliceSec, audioFades(loopFadeMs, loopFadeMs, sliceMs), loopSamples, float64(seg.DurationMs)/1000, volume, audioFades(seg.FadeInMs, seg.FadeOutMs, seg.DurationMs), seg.StartMs, i))
			}
		} else {
			srcReadSec := float64(seg.DurationMs) * speed / 1000
			args = appendFileInput(args, []string{"-ss", fmt.Sprintf("%.3f", float64(seg.SourceStartMs)/1000), "-t", fmt.Sprintf("%.3f", srcReadSec+0.200)}, path)
			filters = append(filters, fmt.Sprintf("[%d:a]aformat=sample_fmts=fltp:sample_rates=%d:channel_layouts=stereo%s,volume=%.3f,apad,asetpts=if(isnan(PTS-STARTPTS)\\,NB_CONSUMED_SAMPLES/SR/TB\\,PTS-STARTPTS),atrim=duration=%.3f%s,adelay=%d:all=1[extra%d]",
				2*len(plan.Segments)+i, rate, atempoFilterChain(speed), volume, float64(seg.DurationMs)/1000, audioFades(seg.FadeInMs, seg.FadeOutMs, seg.DurationMs), seg.StartMs, i))
		}
		mix += fmt.Sprintf("[extra%d]", i)
	}
	audioPost := ""
	if plan.Output.NormalizeLoudness && !opts.DisableLoudnorm && planHasAudibleTrack(plan) {
		audioPost = fmt.Sprintf(",loudnorm=I=-15:TP=-1.5:LRA=11,aresample=%d", rate)
	}
	filters = append(filters, fmt.Sprintf("%samix=inputs=%d:duration=first:normalize=0%s,atrim=duration=%.3f[aout]", mix, len(plan.Audio)+1, audioPost, float64(plan.DurationMs)/1000))
	nextInputIdx := 2*len(plan.Segments) + len(plan.Audio)
	vStage, args, filters, nextInputIdx, ok := appendOverlayFilters(plan, files, "[vbase]", nextInputIdx, width, height, fps, args, filters, appendFileInput)
	if !ok {
		return nil
	}
	if plan.Output.BurnSubtitles && len(opts.SubtitleOverlays) > 0 {
		baseIdx := nextInputIdx
		prev := vStage
		for i, ov := range opts.SubtitleOverlays {
			args = appendFileInput(args, nil, ov.Path)
			next := "[vout]"
			if i+1 < len(opts.SubtitleOverlays) {
				next = fmt.Sprintf("[vsub%d]", i)
			}
			filters = append(filters, fmt.Sprintf("%s[%d:v]overlay=0:0:enable='between(t,%.3f,%.3f)'%s", prev, baseIdx+i, float64(ov.StartMs)/1000, float64(ov.EndMs)/1000, next))
			prev = next
		}
	} else if plan.Output.BurnSubtitles && plan.SubtitleSRT != "" {
		style := buildLibassForceStyle(width, height, plan.Output.SubtitleStyle)
		// Only fixed names and computed numbers enter this filter, never text/paths.
		filters = append(filters, fmt.Sprintf("%ssubtitles=filename=%s:force_style='%s'[vout]", vStage, SubtitleFileName, style))
	} else {
		filters = append(filters, fmt.Sprintf("%snull[vout]", vStage))
	}
	videoCodec := opts.VideoCodecArgs
	if len(videoCodec) == 0 {
		videoCodec = []string{"-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p"}
	}
	args = append(args, "-filter_complex", strings.Join(filters, ";"), "-map", "[vout]", "-map", "[aout]")
	args = append(args, videoCodec...)
	args = append(args, "-c:a", "aac", "-b:a", "128k", "-map_chapters", "-1", "-movflags", "+faststart", "-t", fmt.Sprintf("%.3f", float64(plan.DurationMs)/1000), target)
	return args
}

func audibleVideoSegmentCount(plan Plan) int {
	count := 0
	for _, seg := range plan.Segments {
		if seg.Kind == KindVideo && seg.HasAudio && !seg.Muted && seg.Volume > 0 {
			count++
		}
	}
	return count
}

func segmentEndFrame(durationMs int64, fps int) int64 {
	if durationMs <= 0 || fps <= 0 {
		return 1
	}
	frames := (durationMs*int64(fps) + 999) / 1000
	if frames < 1 {
		return 1
	}
	return frames
}

func planHasAudibleTrack(plan Plan) bool {
	for _, seg := range plan.Audio {
		if !seg.Muted && seg.Volume > 0 {
			return true
		}
	}
	for _, seg := range plan.Segments {
		if seg.Kind == KindVideo && seg.HasAudio && !seg.Muted && seg.Volume > 0 {
			return true
		}
	}
	return false
}

func audioFades(fadeInMs, fadeOutMs, durationMs int64) string {
	filters := ""
	if duration := min(fadeInMs, durationMs); duration > 0 {
		filters += fmt.Sprintf(",afade=t=in:st=0:d=%.3f", float64(duration)/1000)
	}
	if duration := min(fadeOutMs, durationMs); duration > 0 {
		filters += fmt.Sprintf(",afade=t=out:st=%.3f:d=%.3f", float64(durationMs-duration)/1000, float64(duration)/1000)
	}
	return filters
}

func videoFades(fadeInMs, fadeOutMs, durationMs int64) string {
	filters := ""
	if duration := min(fadeInMs, durationMs); duration > 0 {
		filters += fmt.Sprintf(",fade=t=in:st=0:d=%.3f", float64(duration)/1000)
	}
	if duration := min(fadeOutMs, durationMs); duration > 0 {
		filters += fmt.Sprintf(",fade=t=out:st=%.3f:d=%.3f", float64(durationMs-duration)/1000, float64(duration)/1000)
	}
	return filters
}

// atempoFilterChain breaks speeds outside FFmpeg's single atempo [0.5, 2.0] range
// into chained filters (e.g. 0.25 -> atempo=0.5,atempo=0.5; 4.0 -> atempo=2,atempo=2).
func atempoFilterChain(speed float64) string {
	s := EffectiveSpeed(speed)
	if math.Abs(s-1) < 1e-6 {
		return ""
	}
	var b strings.Builder
	for s > 2.0+1e-6 {
		b.WriteString(",atempo=2.000000")
		s /= 2.0
	}
	for s < 0.5-1e-6 {
		b.WriteString(",atempo=0.500000")
		s /= 0.5
	}
	fmt.Fprintf(&b, ",atempo=%.6f", s)
	return b.String()
}
