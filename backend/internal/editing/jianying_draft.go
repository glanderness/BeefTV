package editing

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// DraftMaterialOpener resolves an opaque editing source ID to a readable media stream and file extension (with or without leading dot).
type DraftMaterialOpener func(sourceID string) (ext string, rc io.ReadCloser, err error)

// DraftExportRequest configures exporting a compiled editing.Plan as a Jianying Pro or CapCut desktop draft folder.
type DraftExportRequest struct {
	App       DraftAppKind
	DraftRoot string
	Title     string
	Plan      Plan
	Open      DraftMaterialOpener
	// SourceNames optionally maps opaque sourceID to a friendly display filename.
	SourceNames map[string]string
	// SourceMeta optionally supplies probed dimensions and durations keyed by sourceID.
	SourceMeta map[string]SourceMeta
}

// DraftExportResult reports what was written into the desktop editor's draft directory.
type DraftExportResult struct {
	App           DraftAppKind `json:"app"`
	Label         string       `json:"label"`
	DraftID       string       `json:"draftId"`
	DraftDir      string       `json:"draftDir"`
	DraftRoot     string       `json:"draftRoot"`
	Name          string       `json:"name"`
	DurationMs    int64        `json:"durationMs"`
	VideoCount    int          `json:"videoCount"`
	AudioCount    int          `json:"audioCount"`
	SubtitleCount int          `json:"subtitleCount"`
	MaterialCount int          `json:"materialCount"`
	CopiedBytes   int64        `json:"copiedBytes"`
}

func msToUs(ms int64) int64 {
	if ms < 0 {
		return 0
	}
	return ms * 1000
}

func newDraftUUID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("beeftv-%d", time.Now().UnixNano())
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	s := hex.EncodeToString(b[:])
	return strings.ToUpper(s[0:8] + "-" + s[8:12] + "-" + s[12:16] + "-" + s[16:20] + "-" + s[20:32])
}

func shortDraftSuffix() string {
	var b [4]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func normalizeMediaExt(rawExt, fallbackKind string) string {
	ext := strings.ToLower(strings.TrimSpace(rawExt))
	if ext != "" && !strings.HasPrefix(ext, ".") {
		ext = "." + ext
	}
	if ext == "" || len(ext) > 10 || strings.ContainsAny(ext, `/\ :*?"<>|`) {
		switch fallbackKind {
		case KindImage:
			return ".png"
		case KindAudio:
			return ".mp3"
		default:
			return ".mp4"
		}
	}
	return ext
}

type draftMaterialFile struct {
	LocalAbs string
	Name     string
	Kind     string
}

type draftTimeRange struct {
	Start    int64 `json:"start"`
	Duration int64 `json:"duration"`
}

type timedDraftSegment struct {
	startMs int64
	endMs   int64
	data    map[string]any
}

// packTrackLanes groups segments by logical trackID (preserving first-seen order)
// and greedily splits any overlapping intervals within the same track into extra lanes.
func packTrackLanes(trackOrder []string, byTrack map[string][]timedDraftSegment) [][]map[string]any {
	var out [][]map[string]any
	for _, tid := range trackOrder {
		items := byTrack[tid]
		if len(items) == 0 {
			continue
		}
		var laneEnds []int64
		var lanes [][]map[string]any
		for _, item := range items {
			placed := false
			for i := range laneEnds {
				if item.startMs >= laneEnds[i] {
					lanes[i] = append(lanes[i], item.data)
					if item.endMs > laneEnds[i] {
						laneEnds[i] = item.endMs
					}
					placed = true
					break
				}
			}
			if !placed {
				laneEnds = append(laneEnds, item.endMs)
				lanes = append(lanes, []map[string]any{item.data})
			}
		}
		out = append(out, lanes...)
	}
	return out
}

func createUniqueDraftDir(safeRoot, safeTitle string) (string, error) {
	for range 5 {
		candidate := filepath.Join(safeRoot, fmt.Sprintf("%s-%s", safeTitle, shortDraftSuffix()))
		err := os.Mkdir(candidate, 0o755)
		if err == nil {
			return candidate, nil
		}
		if !errors.Is(err, os.ErrExist) {
			return "", fmt.Errorf("创建草稿目录失败: %w", err)
		}
	}
	return "", fmt.Errorf("创建唯一草稿目录失败，请重试")
}

// ExportDesktopDraft writes a self-contained Jianying Pro or CapCut draft directory from a compiled Plan.
func ExportDesktopDraft(req DraftExportRequest) (*DraftExportResult, error) {
	if req.App != DraftAppJianying && req.App != DraftAppCapCut {
		return nil, fmt.Errorf("不支持的草稿目标：%s", req.App)
	}
	if req.Open == nil {
		return nil, fmt.Errorf("缺少素材读取器")
	}
	if !req.Plan.HasMedia() {
		return nil, fmt.Errorf("当前时间线没有可导出的视频、图片或音频素材")
	}
	safeRoot, err := ValidateSafeDraftRoot(req.DraftRoot)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(safeRoot, 0o755); err != nil {
		return nil, fmt.Errorf("创建草稿根目录失败: %w", err)
	}

	safeTitle := SanitizeDraftFolderTitle(req.Title)
	draftID := newDraftUUID()
	draftDir, err := createUniqueDraftDir(safeRoot, safeTitle)
	if err != nil {
		return nil, err
	}
	cleanupOnErr := true
	defer func() {
		if cleanupOnErr {
			_ = os.RemoveAll(draftDir)
		}
	}()
	materialsDir := filepath.Join(draftDir, "materials")
	resourcesDir := filepath.Join(draftDir, "Resources")
	if err := os.Mkdir(materialsDir, 0o755); err != nil {
		return nil, fmt.Errorf("创建草稿素材目录失败: %w", err)
	}
	if err := os.Mkdir(resourcesDir, 0o755); err != nil {
		return nil, fmt.Errorf("创建草稿资源目录失败: %w", err)
	}

	sourceKind := map[string]string{}
	for _, seg := range req.Plan.Segments {
		if seg.Kind != KindGap && seg.SourceID != "" {
			if _, ok := sourceKind[seg.SourceID]; !ok {
				sourceKind[seg.SourceID] = seg.Kind
			}
		}
	}
	for _, ov := range req.Plan.Overlays {
		if ov.SourceID != "" {
			if _, ok := sourceKind[ov.SourceID]; !ok {
				sourceKind[ov.SourceID] = ov.Kind
			}
		}
	}
	for _, a := range req.Plan.Audio {
		if a.SourceID != "" {
			if _, ok := sourceKind[a.SourceID]; !ok {
				sourceKind[a.SourceID] = KindAudio
			}
		}
	}

	materialBySource := map[string]draftMaterialFile{}
	var copiedBytes int64
	copyIdx := 0
	for _, sourceID := range req.Plan.VisualSourceIDs() {
		kind := sourceKind[sourceID]
		rawExt, rc, openErr := req.Open(sourceID)
		if openErr != nil {
			return nil, fmt.Errorf("读取素材 %s 失败: %w", sourceID, openErr)
		}
		ext := normalizeMediaExt(rawExt, kind)
		copyIdx++
		displayName := strings.TrimSpace(req.SourceNames[sourceID])
		if displayName == "" {
			displayName = fmt.Sprintf("clip_%02d%s", copyIdx, ext)
		}
		fileName := fmt.Sprintf("m_%03d_%s%s", copyIdx, SanitizeDraftFolderTitle(strings.TrimSuffix(displayName, filepath.Ext(displayName))), ext)
		dstPath := filepath.Join(materialsDir, fileName)
		outFile, createErr := os.Create(dstPath)
		if createErr != nil {
			_ = rc.Close()
			return nil, fmt.Errorf("写入草稿素材失败: %w", createErr)
		}
		n, copyErr := io.Copy(outFile, rc)
		closeOutErr := outFile.Close()
		_ = rc.Close()
		if copyErr != nil {
			return nil, fmt.Errorf("复制草稿素材失败: %w", copyErr)
		}
		if closeOutErr != nil {
			return nil, fmt.Errorf("保存草稿素材失败: %w", closeOutErr)
		}
		copiedBytes += n
		materialBySource[sourceID] = draftMaterialFile{
			LocalAbs: dstPath,
			Name:     displayName,
			Kind:     kind,
		}
	}

	outW := req.Plan.Output.Width
	outH := req.Plan.Output.Height
	outFPS := req.Plan.Output.FPS
	if outW <= 0 {
		outW = DefaultWidth
	}
	if outH <= 0 {
		outH = DefaultHeight
	}
	if outFPS <= 0 {
		outFPS = DefaultFPS
	}

	// Precompute max required source end time per (role, sourceID) using rounded speed durations.
	maxVideoDurMs := map[string]int64{}
	maxAudioDurMs := map[string]int64{}
	for _, seg := range req.Plan.Segments {
		if seg.Kind == KindGap || seg.SourceID == "" || seg.DurationMs <= 0 {
			continue
		}
		speedVal := seg.Speed
		if speedVal <= 0 {
			speedVal = 1.0
		}
		endMs := seg.SourceStartMs + int64(math.Round(float64(seg.DurationMs)*speedVal))
		if endMs > maxVideoDurMs[seg.SourceID] {
			maxVideoDurMs[seg.SourceID] = endMs
		}
	}
	for _, clip := range req.Plan.Audio {
		if clip.SourceID == "" || clip.DurationMs <= 0 {
			continue
		}
		speedVal := clip.Speed
		if speedVal <= 0 {
			speedVal = 1.0
		}
		endMs := clip.SourceStartMs + int64(math.Round(float64(clip.DurationMs)*speedVal))
		if endMs > maxAudioDurMs[clip.SourceID] {
			maxAudioDurMs[clip.SourceID] = endMs
		}
	}

	videos := []map[string]any{}
	audios := []map[string]any{}
	texts := []map[string]any{}
	speeds := []map[string]any{}
	canvases := []map[string]any{}
	audioFades := []map[string]any{}
	transitions := []map[string]any{}
	videoMatIDBySource := map[string]string{}
	audioMatIDBySource := map[string]string{}

	videoTrackSegs := []map[string]any{}
	prevWasGap := true
	audioTrackOrder := []string{}
	audioSeenTrack := map[string]bool{}
	audioByTrack := map[string][]timedDraftSegment{}
	audioTotal := 0

	textTrackOrder := []string{}
	textSeenTrack := map[string]bool{}
	textByTrack := map[string][]timedDraftSegment{}
	textTotal := 0

	for _, seg := range req.Plan.Segments {
		if seg.Kind == KindGap {
			prevWasGap = true
			continue
		}
		if seg.SourceID == "" || seg.DurationMs <= 0 {
			continue
		}
		mat, ok := materialBySource[seg.SourceID]
		if !ok {
			continue
		}
		speedVal := seg.Speed
		if speedVal <= 0 {
			speedVal = 1.0
		}
		srcDurMs := int64(math.Round(float64(seg.DurationMs) * speedVal))
		matID, exists := videoMatIDBySource[seg.SourceID]
		if !exists {
			matID = newDraftUUID()
			videoMatIDBySource[seg.SourceID] = matID
			matType := "video"
			if seg.Kind == KindImage {
				matType = "photo"
			}
			matW, matH := outW, outH
			matDurMs := maxVideoDurMs[seg.SourceID]
			if probed, ok := req.SourceMeta[seg.SourceID]; ok {
				if probed.Width > 0 {
					matW = probed.Width
				}
				if probed.Height > 0 {
					matH = probed.Height
				}
				if probed.DurationMs > matDurMs {
					matDurMs = probed.DurationMs
				}
			}
			videos = append(videos, map[string]any{
				"id":            matID,
				"type":          matType,
				"path":          mat.LocalAbs,
				"material_name": mat.Name,
				"duration":      msToUs(matDurMs),
				"width":         matW,
				"height":        matH,
				"category_name": "local",
				"check_flag":    63487,
			})
		}
		speedID := newDraftUUID()
		speeds = append(speeds, map[string]any{
			"id":          speedID,
			"type":        "speed",
			"mode":        0,
			"speed":       speedVal,
			"curve_speed": nil,
		})
		canvasID := newDraftUUID()
		canvases = append(canvases, map[string]any{
			"id":    canvasID,
			"type":  "canvas_color",
			"color": "",
		})
		extraRefs := []string{speedID, canvasID}
		if seg.Kind == KindVideo && seg.HasAudio && !seg.Muted && (seg.FadeInMs > 0 || seg.FadeOutMs > 0) {
			fadeID := newDraftUUID()
			audioFades = append(audioFades, map[string]any{
				"id":                fadeID,
				"type":              "audio_fade",
				"fade_in_duration":  msToUs(seg.FadeInMs),
				"fade_out_duration": msToUs(seg.FadeOutMs),
				"fade_type":         0,
			})
			extraRefs = append(extraRefs, fadeID)
		}
		if !prevWasGap && seg.TransitionIn != nil && seg.TransitionIn.DurationMs > 0 && len(videoTrackSegs) > 0 {
			transName := "叠化"
			if seg.TransitionIn.Type == TransitionDipToBlack {
				transName = "黑场"
			}
			transID := newDraftUUID()
			transitions = append(transitions, map[string]any{
				"id":            transID,
				"type":          "transition",
				"name":          transName,
				"duration":      msToUs(seg.TransitionIn.DurationMs),
				"is_overlap":    seg.TransitionIn.Type == TransitionCrossfade,
				"category_name": "基础",
				"effect_id":     "",
				"resource_id":   "",
				"path":          "",
			})
			prev := videoTrackSegs[len(videoTrackSegs)-1]
			prevRefs, _ := prev["extra_material_refs"].([]string)
			prev["extra_material_refs"] = append(prevRefs, transID)
		}
		prevWasGap = false
		vol := seg.Volume
		if seg.Muted {
			vol = 0
		}
		videoTrackSegs = append(videoTrackSegs, map[string]any{
			"id":                  newDraftUUID(),
			"material_id":         matID,
			"target_timerange":    draftTimeRange{Start: msToUs(seg.StartMs), Duration: msToUs(seg.DurationMs)},
			"source_timerange":    draftTimeRange{Start: msToUs(seg.SourceStartMs), Duration: msToUs(srcDurMs)},
			"volume":              vol,
			"speed":               speedVal,
			"render_index":        0,
			"visible":             true,
			"enable_adjust":       true,
			"extra_material_refs": extraRefs,
			"clip":                map[string]any{"alpha": 1.0, "rotation": 0.0, "scale": map[string]any{"x": 1.0, "y": 1.0}, "transform": map[string]any{"x": 0.0, "y": 0.0}},
		})
	}

	for _, clip := range req.Plan.Audio {
		if clip.SourceID == "" || clip.DurationMs <= 0 {
			continue
		}
		mat, ok := materialBySource[clip.SourceID]
		if !ok {
			continue
		}
		speedVal := clip.Speed
		if speedVal <= 0 {
			speedVal = 1.0
		}
		srcDurMs := int64(math.Round(float64(clip.DurationMs) * speedVal))
		matID, exists := audioMatIDBySource[clip.SourceID]
		if !exists {
			matID = newDraftUUID()
			audioMatIDBySource[clip.SourceID] = matID
			matDurMs := maxAudioDurMs[clip.SourceID]
			if probed, ok := req.SourceMeta[clip.SourceID]; ok && probed.DurationMs > matDurMs {
				matDurMs = probed.DurationMs
			}
			audios = append(audios, map[string]any{
				"id":            matID,
				"type":          "extract_music",
				"path":          mat.LocalAbs,
				"name":          mat.Name,
				"duration":      msToUs(matDurMs),
				"category_name": "local",
			})
		}
		speedID := newDraftUUID()
		speeds = append(speeds, map[string]any{
			"id":          speedID,
			"type":        "speed",
			"mode":        0,
			"speed":       speedVal,
			"curve_speed": nil,
		})
		audioExtraRefs := []string{speedID}
		if clip.FadeInMs > 0 || clip.FadeOutMs > 0 {
			fadeID := newDraftUUID()
			audioFades = append(audioFades, map[string]any{
				"id":                fadeID,
				"type":              "audio_fade",
				"fade_in_duration":  msToUs(clip.FadeInMs),
				"fade_out_duration": msToUs(clip.FadeOutMs),
				"fade_type":         0,
			})
			audioExtraRefs = append(audioExtraRefs, fadeID)
		}
		vol := clip.Volume
		if clip.Muted {
			vol = 0
		}
		tid := strings.TrimSpace(clip.TrackID)
		if tid == "" {
			tid = "__default_audio__"
		}
		if !audioSeenTrack[tid] {
			audioSeenTrack[tid] = true
			audioTrackOrder = append(audioTrackOrder, tid)
		}
		audioByTrack[tid] = append(audioByTrack[tid], timedDraftSegment{
			startMs: clip.StartMs,
			endMs:   clip.StartMs + clip.DurationMs,
			data: map[string]any{
				"id":                  newDraftUUID(),
				"material_id":         matID,
				"target_timerange":    draftTimeRange{Start: msToUs(clip.StartMs), Duration: msToUs(clip.DurationMs)},
				"source_timerange":    draftTimeRange{Start: msToUs(clip.SourceStartMs), Duration: msToUs(srcDurMs)},
				"volume":              vol,
				"speed":               speedVal,
				"render_index":        0,
				"visible":             true,
				"extra_material_refs": audioExtraRefs,
			},
		})
		audioTotal++
	}

	for _, sub := range req.Plan.Subtitles {
		text := strings.TrimSpace(sub.Text)
		if text == "" || sub.DurationMs <= 0 {
			continue
		}
		textID := newDraftUUID()
		contentBytes, _ := json.Marshal(map[string]any{
			"text": text,
			"styles": []map[string]any{{
				"range": []int{0, len([]rune(text))},
				"size":  6.0,
				"fill": map[string]any{
					"content": map[string]any{
						"render_type": "solid",
						"solid":       map[string]any{"alpha": 1.0, "color": []float64{1, 1, 1}},
					},
				},
			}},
		})
		texts = append(texts, map[string]any{
			"id":              textID,
			"type":            "subtitle",
			"content":         string(contentBytes),
			"alignment":       1,
			"font_size":       6.0,
			"text_color":      "#FFFFFF",
			"background_fill": "",
		})
		tid := strings.TrimSpace(sub.TrackID)
		if tid == "" {
			tid = "__default_subtitle__"
		}
		if !textSeenTrack[tid] {
			textSeenTrack[tid] = true
			textTrackOrder = append(textTrackOrder, tid)
		}
		textByTrack[tid] = append(textByTrack[tid], timedDraftSegment{
			startMs: sub.StartMs,
			endMs:   sub.StartMs + sub.DurationMs,
			data: map[string]any{
				"id":               newDraftUUID(),
				"material_id":      textID,
				"target_timerange": draftTimeRange{Start: msToUs(sub.StartMs), Duration: msToUs(sub.DurationMs)},
				"source_timerange": nil,
				"volume":           0,
				"render_index":     14000,
				"visible":          true,
				"clip":             map[string]any{"alpha": 1.0, "rotation": 0.0, "scale": map[string]any{"x": 1.0, "y": 1.0}, "transform": map[string]any{"x": 0.0, "y": -0.78}},
			},
		})
		textTotal++
	}

	overlayTrackOrder := []string{}
	overlaySeenTrack := map[string]bool{}
	overlayByTrack := map[string][]timedDraftSegment{}
	overlayTotal := 0
	for idx, ov := range req.Plan.Overlays {
		if ov.SourceID == "" || ov.DurationMs <= 0 {
			continue
		}
		mat, ok := materialBySource[ov.SourceID]
		if !ok {
			continue
		}
		speedVal := ov.Speed
		if speedVal <= 0 {
			speedVal = 1.0
		}
		srcDurMs := int64(math.Round(float64(ov.DurationMs) * speedVal))
		matID, exists := videoMatIDBySource[ov.SourceID]
		if !exists {
			matID = newDraftUUID()
			videoMatIDBySource[ov.SourceID] = matID
			matType := "video"
			if ov.Kind == KindImage {
				matType = "photo"
			}
			matW, matH := outW, outH
			matDurMs := maxVideoDurMs[ov.SourceID]
			if probed, ok := req.SourceMeta[ov.SourceID]; ok {
				if probed.Width > 0 {
					matW = probed.Width
				}
				if probed.Height > 0 {
					matH = probed.Height
				}
				if probed.DurationMs > matDurMs {
					matDurMs = probed.DurationMs
				}
			}
			videos = append(videos, map[string]any{
				"id":            matID,
				"type":          matType,
				"path":          mat.LocalAbs,
				"material_name": mat.Name,
				"duration":      msToUs(matDurMs),
				"width":         matW,
				"height":        matH,
				"category_name": "local",
				"check_flag":    63487,
			})
		}
		speedID := newDraftUUID()
		speeds = append(speeds, map[string]any{"id": speedID, "type": "speed", "mode": 0, "speed": speedVal, "curve_speed": nil})
		canvasID := newDraftUUID()
		canvases = append(canvases, map[string]any{"id": canvasID, "type": "canvas_color", "color": ""})
		trackKey := ov.TrackID
		if trackKey == "" {
			trackKey = "overlay-1"
		}
		if !overlaySeenTrack[trackKey] {
			overlaySeenTrack[trackKey] = true
			overlayTrackOrder = append(overlayTrackOrder, trackKey)
		}
		// Map exact OverlayPixelBox to Jianying centered [-1, 1] transform coordinates and uniform scale.
		ox, oy, ow, oh := OverlayPixelBox(ov.Layout, outW, outH)
		cx := ((float64(ox)+float64(ow)/2.0)/float64(outW))*2.0 - 1.0
		cy := 1.0 - ((float64(oy)+float64(oh)/2.0)/float64(outH))*2.0
		srcW, srcH := outW, outH
		if probed, ok := req.SourceMeta[ov.SourceID]; ok {
			if probed.Width > 0 {
				srcW = probed.Width
			}
			if probed.Height > 0 {
				srcH = probed.Height
			}
		}
		fitRatio := math.Min(float64(outW)/float64(srcW), float64(outH)/float64(srcH))
		baseW := math.Max(1.0, float64(srcW)*fitRatio)
		baseH := math.Max(1.0, float64(srcH)*fitRatio)
		scale := math.Min(float64(ow)/baseW, float64(oh)/baseH)
		scale = math.Max(0.01, math.Min(10.0, scale))
		alpha := ov.Layout.Opacity
		if alpha <= 0 {
			alpha = 1
		}
		overlayTotal++
		overlayByTrack[trackKey] = append(overlayByTrack[trackKey], timedDraftSegment{
			startMs: ov.StartMs,
			endMs:   ov.StartMs + ov.DurationMs,
			data: map[string]any{
				"id":                  newDraftUUID(),
				"material_id":         matID,
				"target_timerange":    draftTimeRange{Start: msToUs(ov.StartMs), Duration: msToUs(ov.DurationMs)},
				"source_timerange":    draftTimeRange{Start: msToUs(ov.SourceStartMs), Duration: msToUs(srcDurMs)},
				"speed":               speedVal,
				"volume":              0,
				"extra_material_refs": []string{speedID, canvasID},
				"render_index":        1000 + idx,
				"visible":             true,
				"clip": map[string]any{
					"alpha":     alpha,
					"rotation":  0.0,
					"scale":     map[string]any{"x": scale, "y": scale},
					"transform": map[string]any{"x": cx, "y": cy},
				},
			},
		})
	}

	tracks := []map[string]any{}
	if len(videoTrackSegs) > 0 {
		tracks = append(tracks, map[string]any{
			"id":        newDraftUUID(),
			"type":      "video",
			"attribute": 0,
			"flag":      0,
			"segments":  videoTrackSegs,
		})
	}
	for _, lane := range packTrackLanes(overlayTrackOrder, overlayByTrack) {
		tracks = append(tracks, map[string]any{
			"id":        newDraftUUID(),
			"type":      "video",
			"attribute": 0,
			"flag":      0,
			"segments":  lane,
		})
	}
	for _, lane := range packTrackLanes(audioTrackOrder, audioByTrack) {
		tracks = append(tracks, map[string]any{
			"id":        newDraftUUID(),
			"type":      "audio",
			"attribute": 0,
			"flag":      0,
			"segments":  lane,
		})
	}
	for _, lane := range packTrackLanes(textTrackOrder, textByTrack) {
		tracks = append(tracks, map[string]any{
			"id":        newDraftUUID(),
			"type":      "text",
			"attribute": 0,
			"flag":      0,
			"segments":  lane,
		})
	}

	appSource := "lv"
	if req.App == DraftAppCapCut {
		appSource = "cc"
	}
	nowUs := time.Now().UnixMicro()
	draftContent := map[string]any{
		"id":            draftID,
		"name":          safeTitle,
		"version":       360000,
		"new_version":   "110.0.0",
		"duration":      msToUs(req.Plan.DurationMs),
		"fps":           float64(outFPS),
		"create_time":   nowUs,
		"update_time":   nowUs,
		"canvas_config": map[string]any{"width": outW, "height": outH, "ratio": "original"},
		"platform":      map[string]any{"app_source": appSource, "os": runtime.GOOS},
		"materials": map[string]any{
			"videos":      videos,
			"audios":      audios,
			"texts":       texts,
			"speeds":      speeds,
			"canvases":    canvases,
			"audio_fades": audioFades,
			"transitions": transitions,
		},
		"tracks": tracks,
	}

	draftMeta := map[string]any{
		"draft_id":                        draftID,
		"draft_name":                      safeTitle,
		"draft_fold_path":                 draftDir,
		"draft_root_path":                 safeRoot,
		"tm_duration":                     msToUs(req.Plan.DurationMs),
		"tm_draft_create":                 nowUs,
		"tm_draft_modified":               nowUs,
		"draft_cover":                     "",
		"draft_timeline_materials_size_":  copiedBytes,
		"draft_materials":                 []map[string]any{},
	}

	virtualStore := map[string]any{
		"draft_materials":     []any{},
		"draft_virtual_store": []any{},
	}

	if err := writeJSONFileAtomic(filepath.Join(draftDir, "draft_content.json"), draftContent); err != nil {
		return nil, err
	}
	if err := writeJSONFileAtomic(filepath.Join(draftDir, "draft_meta_info.json"), draftMeta); err != nil {
		return nil, err
	}
	if err := writeJSONFileAtomic(filepath.Join(draftDir, "draft_virtual_store.json"), virtualStore); err != nil {
		return nil, err
	}

	cleanupOnErr = false
	return &DraftExportResult{
		App:           req.App,
		Label:         DraftAppLabel(req.App),
		DraftID:       draftID,
		DraftDir:      draftDir,
		DraftRoot:     safeRoot,
		Name:          safeTitle,
		DurationMs:    req.Plan.DurationMs,
		VideoCount:    len(videoTrackSegs) + overlayTotal,
		AudioCount:    audioTotal,
		SubtitleCount: textTotal,
		MaterialCount: len(materialBySource),
		CopiedBytes:   copiedBytes,
	}, nil
}

func writeJSONFileAtomic(path string, value any) error {
	encoded, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, encoded, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
