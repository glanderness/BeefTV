package cloudmedia

import (
	"fmt"
	"math"
	"sort"
	"strings"

	"infinite-canvas/backend/internal/editing"
	"infinite-canvas/backend/internal/kernel"
)

const (
	maxMPSComposeCanvasDim   = 3840
	maxMPSComposeFPS         = 60
	maxMPSComposeAudioTracks = 10
	maxMPSComposeTotalItems  = 500
	maxMPSOutputDurationSec  = 3600.0
	minMPSComposeSourceSec   = 0.02
	maxMPSVolume             = 5.0
)

// TranslateTimelinePlan converts a compiled BeefTV editing.Plan into an official
// PR-W2 ComposeRequest referencing only SHA-256 content hashes in the caller's space.
func TranslateTimelinePlan(
	plan *editing.Plan,
	shaBySourceID map[string]string,
	requestID, teamID, quality string,
) (ComposeRequest, error) {
	if plan == nil || !plan.HasMedia() {
		return ComposeRequest{}, kernel.BadAuthRequest("时间线里还没有可渲染的媒体片段")
	}
	if plan.Output.Width < 2 || plan.Output.Height < 2 || plan.Output.Width > maxMPSComposeCanvasDim || plan.Output.Height > maxMPSComposeCanvasDim {
		return ComposeRequest{}, kernel.BadAuthRequest("网页版云端导出最高支持 4K（3840×3840）分辨率")
	}
	if plan.Output.FPS < 1 || plan.Output.FPS > maxMPSComposeFPS {
		return ComposeRequest{}, kernel.BadAuthRequest("网页版云端导出最高支持 60fps")
	}
	if float64(plan.DurationMs)/1000.0 > maxMPSOutputDurationSec {
		return ComposeRequest{}, kernel.BadAuthRequest("网页版云端导出单次最长支持 60 分钟")
	}
	q := strings.ToLower(strings.TrimSpace(quality))
	if q == "" {
		q = QualityStandard
	}
	if q != QualityStandard && q != QualityTopSpeed {
		return ComposeRequest{}, kernel.BadAuthRequest("云端导出清晰度档位无效")
	}

	tracks := make([]ComposeTrack, 0, 4)
	totalItems := 0
	mediaItemsReferenced := 0

	// Tencent Cloud MPS stacks earlier-indexed tracks on top; emit title tracks first
	// so burned subtitles always render above video and image layers.
	if plan.Output.BurnSubtitles && len(plan.Subtitles) > 0 {
		subItems := translateSubtitleTrack(plan.Subtitles, plan.Output.SubtitleStyle)
		if len(subItems) > 0 {
			tracks = append(tracks, ComposeTrack{Type: "title", Items: subItems})
			totalItems += len(subItems)
		}
	}

	videoItems, vidMediaCount, err := translateVideoTrack(plan.Segments, shaBySourceID)
	if err != nil {
		return ComposeRequest{}, err
	}
	if len(videoItems) > 0 {
		tracks = append(tracks, ComposeTrack{Type: "video", Items: videoItems})
		totalItems += len(videoItems)
		mediaItemsReferenced += vidMediaCount
	}

	audioTracks, audItemCount, audMediaCount, err := translateAudioTracks(plan.Audio, shaBySourceID)
	if err != nil {
		return ComposeRequest{}, err
	}
	tracks = append(tracks, audioTracks...)
	totalItems += audItemCount
	mediaItemsReferenced += audMediaCount

	if mediaItemsReferenced == 0 {
		return ComposeRequest{}, kernel.BadAuthRequest("网页版云端导出至少需要一段未静音或可渲染的视频、图片或音频素材")
	}
	if totalItems > maxMPSComposeTotalItems {
		return ComposeRequest{}, kernel.BadAuthRequest(fmt.Sprintf("时间线片段总数（%d）超出单次云端导出上限（%d）", totalItems, maxMPSComposeTotalItems))
	}

	return ComposeRequest{
		RequestID:  strings.TrimSpace(requestID),
		TeamID:     strings.TrimSpace(teamID),
		Quality:    q,
		OutputName: "timeline",
		Target: ComposeTarget{
			Width:       int64(plan.Output.Width),
			Height:      int64(plan.Output.Height),
			Fps:         float64(plan.Output.FPS),
			Codec:       "H.264",
			Container:   "mp4",
			CanvasColor: "#000000",
		},
		Tracks: tracks,
	}, nil
}

func translateVideoTrack(segments []editing.Segment, shaBySourceID map[string]string) ([]ComposeTrackItem, int, error) {
	items := make([]ComposeTrackItem, 0, len(segments))
	lastKind := ""
	mediaCount := 0
	for _, seg := range segments {
		if seg.Speed != 0 && math.Abs(seg.Speed-1.0) > 1e-6 {
			return nil, 0, kernel.BadAuthRequest("网页版云端导出暂不支持片段变速，请将变速恢复为 1x 或在桌面端导出")
		}
		durSec := float64(seg.DurationMs) / 1000.0
		if seg.Kind == editing.KindGap {
			if durSec <= 0 {
				continue
			}
			items = append(items, ComposeTrackItem{
				Type:     "empty",
				Duration: roundMPSFloat(durSec),
			})
			lastKind = "empty"
			continue
		}
		if seg.Kind != editing.KindVideo && seg.Kind != editing.KindImage {
			continue
		}
		if durSec < minMPSComposeSourceSec {
			return nil, 0, kernel.BadAuthRequest("存在过短（小于 0.02 秒）的时间线视频或图片片段，请调整后重试")
		}
		sha := strings.ToLower(strings.TrimSpace(shaBySourceID[seg.SourceID]))
		if len(sha) != 64 {
			return nil, 0, kernel.BadAuthRequest("时间线引用的媒体资源缺少有效云端内容指纹")
		}
		if seg.TransitionIn != nil && (lastKind == "video" || lastKind == "image") {
			transSec := math.Round(float64(seg.TransitionIn.DurationMs) / 1000.0)
			if transSec < 1 {
				transSec = 1
			}
			if transSec > 30 {
				transSec = 30
			}
			tType := strings.ToLower(strings.TrimSpace(seg.TransitionIn.Type))
			if tType == "" {
				tType = editing.TransitionCrossfade
			}
			items = append(items, ComposeTrackItem{
				Type:               "transition",
				Transition:         tType,
				TransitionDuration: &transSec,
			})
		}

		item := ComposeTrackItem{
			Type:           seg.Kind,
			SHA256:         sha,
			TrackStartTime: roundMPSFloat(float64(seg.StartMs) / 1000.0),
			Duration:       roundMPSFloat(durSec),
		}
		if seg.Kind == editing.KindVideo {
			item.SourceStartTime = roundMPSFloat(float64(seg.SourceStartMs) / 1000.0)
			item.SourceDuration = roundMPSFloat(durSec)
			vol := 0.0
			if !seg.Muted && seg.HasAudio {
				vol = clampVolume(seg.Volume)
			}
			item.Volume = &vol
		}
		items = append(items, item)
		lastKind = seg.Kind
		mediaCount++
	}
	// Strip leading/trailing empty gaps only if no items were emitted.
	if mediaCount == 0 {
		return nil, 0, nil
	}
	return items, mediaCount, nil
}

func translateAudioTracks(clips []editing.AudioClip, shaBySourceID map[string]string) ([]ComposeTrack, int, int, error) {
	type activeClip struct {
		clip editing.AudioClip
		sha  string
	}
	active := make([]activeClip, 0, len(clips))
	for _, c := range clips {
		if c.Speed != 0 && math.Abs(c.Speed-1.0) > 1e-6 {
			return nil, 0, 0, kernel.BadAuthRequest("网页版云端导出暂不支持音频片段变速，请将变速恢复为 1x 或在桌面端导出")
		}
		if c.Muted || c.Volume <= 0 {
			continue
		}
		durSec := float64(c.DurationMs) / 1000.0
		if durSec < minMPSComposeSourceSec {
			continue
		}
		sha := strings.ToLower(strings.TrimSpace(shaBySourceID[c.SourceID]))
		if len(sha) != 64 {
			return nil, 0, 0, kernel.BadAuthRequest("时间线引用的音频资源缺少有效云端内容指纹")
		}
		active = append(active, activeClip{clip: c, sha: sha})
	}
	if len(active) == 0 {
		return nil, 0, 0, nil
	}
	sort.SliceStable(active, func(i, j int) bool {
		if active[i].clip.StartMs != active[j].clip.StartMs {
			return active[i].clip.StartMs < active[j].clip.StartMs
		}
		return active[i].clip.DurationMs < active[j].clip.DurationMs
	})

	type lane struct {
		endMs int64
		items []ComposeTrackItem
	}
	var lanes []lane
	totalItems := 0
	for _, entry := range active {
		c := entry.clip
		placed := -1
		for idx := range lanes {
			if c.StartMs >= lanes[idx].endMs {
				placed = idx
				break
			}
		}
		if placed < 0 {
			if len(lanes) >= maxMPSComposeAudioTracks {
				return nil, 0, 0, kernel.BadAuthRequest(fmt.Sprintf("同时播放的重叠音频轨超过云端导出上限（最多 %d 轨）", maxMPSComposeAudioTracks))
			}
			lanes = append(lanes, lane{})
			placed = len(lanes) - 1
		}
		durSec := roundMPSFloat(float64(c.DurationMs) / 1000.0)
		vol := clampVolume(c.Volume)
		lanes[placed].items = append(lanes[placed].items, ComposeTrackItem{
			Type:            "audio",
			SHA256:          entry.sha,
			SourceStartTime: roundMPSFloat(float64(c.SourceStartMs) / 1000.0),
			SourceDuration:  durSec,
			TrackStartTime:  roundMPSFloat(float64(c.StartMs) / 1000.0),
			Duration:        durSec,
			Volume:          &vol,
		})
		lanes[placed].endMs = c.StartMs + c.DurationMs
		totalItems++
	}

	out := make([]ComposeTrack, len(lanes))
	for i := range lanes {
		out[i] = ComposeTrack{Type: "audio", Items: lanes[i].items}
	}
	return out, totalItems, len(active), nil
}

func translateSubtitleTrack(subtitles []editing.Subtitle, style *editing.SubtitleStyleOptions) []ComposeTrackItem {
	sorted := make([]editing.Subtitle, 0, len(subtitles))
	for _, s := range subtitles {
		if strings.TrimSpace(s.Text) == "" || s.DurationMs <= 0 {
			continue
		}
		sorted = append(sorted, s)
	}
	if len(sorted) == 0 {
		return nil
	}
	sort.SliceStable(sorted, func(i, j int) bool {
		return sorted[i].StartMs < sorted[j].StartMs
	})
	fontSize, fontColor := mpsSubtitleAppearance(style)
	items := make([]ComposeTrackItem, 0, len(sorted))
	var cursorMs int64
	for _, s := range sorted {
		startMs := s.StartMs
		if startMs < cursorMs {
			startMs = cursorMs
		}
		endMs := s.StartMs + s.DurationMs
		if endMs <= startMs {
			continue
		}
		durSec := roundMPSFloat(float64(endMs-startMs) / 1000.0)
		if durSec <= 0 {
			continue
		}
		items = append(items, ComposeTrackItem{
			Type:           "subtitle",
			TrackStartTime: roundMPSFloat(float64(startMs) / 1000.0),
			Duration:       durSec,
			Text:           strings.TrimSpace(s.Text),
			FontSize:       fontSize,
			FontColor:      fontColor,
		})
		cursorMs = endMs
	}
	return items
}

func mpsSubtitleAppearance(style *editing.SubtitleStyleOptions) (int, string) {
	size := 36
	color := "#FFFFFFFF"
	if style == nil {
		return size, color
	}
	switch strings.ToLower(strings.TrimSpace(style.Scale)) {
	case "sm":
		size = 28
	case "lg":
		size = 48
	}
	switch strings.ToLower(strings.TrimSpace(style.Preset)) {
	case "cinema-yellow":
		color = "#FFE066FF"
	case "ice-blue":
		color = "#87E8FFFF"
	case "warm-orange":
		color = "#FFAE42FF"
	case "dark-box":
		color = "#FFFFFFFF"
	case "minimal-shadow":
		color = "#F4F4F5FF"
	}
	return size, color
}

func clampVolume(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
		return 0
	}
	if v > maxMPSVolume {
		return maxMPSVolume
	}
	return math.Round(v*1000) / 1000
}

func roundMPSFloat(v float64) float64 {
	if v <= 0 || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Round(v*1e6) / 1e6
}
