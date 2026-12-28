package mediatools

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const (
	DefaultProofReelTargetSec = 36
	MinProofReelTargetSec     = 30
	MaxProofReelTargetSec     = 45
	MaxProofReelStages        = 12
	DefaultProofReelLabel     = "AI制作过程证明"
	proofReelFPS              = 30
)

// ProofReelStage describes one ordered visual provenance artifact (character sheet,
// keyframe, shot clip, or rendered final) concatenated into a WeChat 12-01 style
// 30-45s AI production process proof video.
type ProofReelStage struct {
	Kind string `json:"kind"` // "image" or "video"
	Path string `json:"path"`
}

// ProofReelOptions configures the local free FFmpeg proof-reel generator.
type ProofReelOptions struct {
	TargetDurationSec int    `json:"targetDurationSec,omitempty"`
	AspectRatio       string `json:"aspectRatio,omitempty"`
	LabelText         string `json:"labelText,omitempty"`
}

// NormalizeProofReelOptions validates and applies defaults for ProofReelOptions.
func NormalizeProofReelOptions(opts ProofReelOptions) (ProofReelOptions, error) {
	targetSec := opts.TargetDurationSec
	if targetSec == 0 {
		targetSec = DefaultProofReelTargetSec
	}
	if targetSec < MinProofReelTargetSec || targetSec > MaxProofReelTargetSec {
		return ProofReelOptions{}, fmt.Errorf("targetDurationSec 必须在 %d 到 %d 秒之间", MinProofReelTargetSec, MaxProofReelTargetSec)
	}
	aspect := strings.TrimSpace(opts.AspectRatio)
	if aspect == "" {
		aspect = "9:16"
	}
	switch aspect {
	case "9:16", "16:9":
	default:
		return ProofReelOptions{}, fmt.Errorf("aspectRatio 仅支持 9:16 或 16:9")
	}
	labelText := strings.TrimSpace(opts.LabelText)
	if labelText == "" {
		labelText = DefaultProofReelLabel
	}
	if _, err := NormalizeVideoLabelOptions(VideoLabelOptions{Text: labelText, Position: "top-left", Style: "pill", Opacity: 0.85, Scale: "sm"}); err != nil {
		return ProofReelOptions{}, err
	}
	return ProofReelOptions{
		TargetDurationSec: targetSec,
		AspectRatio:       aspect,
		LabelText:         labelText,
	}, nil
}

// BuildProofReel locally assembles ordered image/video provenance artifacts into a uniform
// 30-45s H.264 MP4 with a compliant stereo AAC track and optional corner proof badge.
func BuildProofReel(ctx context.Context, stages []ProofReelStage, outDir string, opts ProofReelOptions) (*DerivedMediaFile, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if len(stages) == 0 {
		return nil, fmt.Errorf("至少需要 1 个已就绪的图片或视频节点才能生成制作过程证明视频")
	}
	if len(stages) > MaxProofReelStages {
		return nil, fmt.Errorf("单次最多收录 %d 个制作过程节点", MaxProofReelStages)
	}
	normalized, err := NormalizeProofReelOptions(opts)
	if err != nil {
		return nil, err
	}

	type probedStage struct {
		kind       string
		absPath    string
		durationMs int64
	}
	probed := make([]probedStage, 0, len(stages))
	for _, st := range stages {
		kind := strings.ToLower(strings.TrimSpace(st.Kind))
		if kind != "image" && kind != "video" {
			return nil, fmt.Errorf("制作过程证明视频仅支持 image 或 video 节点")
		}
		if err := ensureRegularFile(st.Path); err != nil {
			return nil, err
		}
		absPath, err := filepath.Abs(st.Path)
		if err != nil {
			return nil, fmt.Errorf("%w：无法解析素材路径", ErrInvalidMedia)
		}
		facts, err := ProbeLocal(ctx, absPath)
		if err != nil {
			return nil, err
		}
		dispW, dispH := displayDimensions(facts)
		if !facts.HasVideo || dispW <= 0 || dispH <= 0 {
			return nil, ErrNoVideoTrack
		}
		durMs := facts.VideoDurationMs
		if durMs <= 0 {
			durMs = facts.DurationMs
		}
		probed = append(probed, probedStage{
			kind:       kind,
			absPath:    absPath,
			durationMs: durMs,
		})
	}

	ffmpegBin, err := ResolveFFmpeg()
	if err != nil {
		return nil, err
	}
	if !SupportsH264Encode(ffmpegBin) {
		return nil, fmt.Errorf("%w：本机媒体编码器缺少 H.264 视频编码支持", ErrMediaProcessFailed)
	}
	if err := os.MkdirAll(outDir, 0o750); err != nil {
		return nil, fmt.Errorf("%w：创建临时目录失败", ErrMediaProcessFailed)
	}
	absWorkDir, err := filepath.Abs(outDir)
	if err != nil {
		return nil, fmt.Errorf("%w：无法解析临时目录路径", ErrMediaProcessFailed)
	}

	targetW, targetH := 720, 1280
	if normalized.AspectRatio == "16:9" {
		targetW, targetH = 1280, 720
	}

	totalMs := int64(normalized.TargetDurationSec) * 1000
	baseSlotMs := totalMs / int64(len(probed))
	remMs := totalMs - baseSlotMs*int64(len(probed))

	args := make([]string, 0, len(probed)*6+24)
	filterParts := make([]string, 0, len(probed)+3)
	var concatInputs strings.Builder

	for idx, st := range probed {
		slotMs := baseSlotMs
		if idx == len(probed)-1 {
			slotMs += remMs
		}
		slotSec := formatSeconds(float64(slotMs) / 1000.0)
		if st.kind == "image" {
			args = append(args, "-protocol_whitelist", "file,pipe", "-i", st.absPath)
			filterParts = append(filterParts, fmt.Sprintf(
				"[%d:v:0]scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2:#0B0C0F,setsar=1,fps=%d,tpad=stop_mode=clone:stop_duration=%s,trim=duration=%s,setpts=PTS-STARTPTS,format=yuv420p[v%d]",
				idx, targetW, targetH, targetW, targetH, proofReelFPS, slotSec, slotSec, idx,
			))
		} else {
			if st.durationMs <= 0 || st.durationMs < slotMs-100 {
				args = append(args, "-stream_loop", "-1")
			}
			args = append(args, "-protocol_whitelist", "file,pipe", "-i", st.absPath)
			filterParts = append(filterParts, fmt.Sprintf(
				"[%d:V:0]setpts=PTS-STARTPTS,fps=%d,scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2:#0B0C0F,setsar=1,trim=duration=%s,setpts=PTS-STARTPTS,format=yuv420p[v%d]",
				idx, proofReelFPS, targetW, targetH, targetW, targetH, slotSec, idx,
			))
		}
		fmt.Fprintf(&concatInputs, "[v%d]", idx)
	}

	videoOutPad := "[v0]"
	if len(probed) > 1 {
		filterParts = append(filterParts, fmt.Sprintf("%sconcat=n=%d:v=1:a=0[vout]", concatInputs.String(), len(probed)))
		videoOutPad = "[vout]"
	}
	totalSec := formatSeconds(float64(totalMs) / 1000.0)
	filterParts = append(filterParts, fmt.Sprintf("anullsrc=r=44100:cl=stereo:d=%s[aout]", totalSec))

	rawOutPath := filepath.Join(absWorkDir, "proof-reel-raw.mp4")
	finalOutPath := filepath.Join(absWorkDir, "proof-reel.mp4")

	args = append(args,
		"-filter_complex", strings.Join(filterParts, ";"),
		"-map", videoOutPad,
		"-map", "[aout]",
	)
	args = append(args, PreferredH264VideoArgs(ffmpegBin, "veryfast", "22", "4M", "8M")...)
	args = append(args, "-c:a", "aac", "-b:a", "128k", "-shortest", "-map_chapters", "-1", "-movflags", "+faststart", rawOutPath)

	if err := runFFmpegInDir(ctx, absWorkDir, ffmpegBin, args...); err != nil {
		return nil, err
	}

	// Best-effort burn a crisp cross-platform proof badge onto the concatenated reel.
	// If the local ffmpeg lacks libass on a minimal non-Darwin host, fall back cleanly to rawOutPath.
	outPath := rawOutPath
	rawFacts, probeErr := ProbeLocal(ctx, rawOutPath)
	if probeErr == nil && rawFacts.HasVideo {
		labelOpts, normErr := NormalizeVideoLabelOptions(VideoLabelOptions{
			Text:     normalized.LabelText,
			Position: "top-left",
			Style:    "pill",
			Opacity:  0.85,
			Scale:    "sm",
		})
		if normErr == nil {
			if err := applyVideoLabel(ctx, ffmpegBin, rawOutPath, absWorkDir, finalOutPath, rawFacts, labelOpts); err == nil {
				outPath = finalOutPath
			} else if ctx.Err() != nil {
				return nil, ctx.Err()
			}
		}
	}

	return inspectDerivedVideo(ctx, outPath, "proof-reel.mp4", targetW, targetH, totalMs)
}
