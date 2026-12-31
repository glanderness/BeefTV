package handler

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/director"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/operations"

	"github.com/gin-gonic/gin"
)

func RegisterDirectorRoutes(
	r *gin.RouterGroup,
	owners workspaceOwners,
	canvasData *canvas.Service,
	resources *asset.Service,
	reconstructor *director.Reconstructor,
	uiBridge *operations.CanvasUIBridge,
) {
	if r == nil {
		return
	}

	r.POST("/canvas-projects/:id/director/reconstruct", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		if reconstructor == nil || canvasData == nil {
			fail(c, http.StatusServiceUnavailable, errors.New("片场 3D 重建服务未初始化"))
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10)
		var req struct {
			NodeID            string `json:"nodeId"`
			Mode              string `json:"mode"`
			SourceImageNodeID string `json:"sourceImageNodeId"`
			ImageResourceID   string `json:"imageResourceId"`
			ImageURL          string `json:"imageUrl"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("请求体 JSON 无效"))
			return
		}
		canvasID := strings.TrimSpace(c.Param("id"))
		rawDoc, err := canvasData.UserCanvasProject(user.ID, canvasID)
		if err != nil {
			failService(c, err)
			return
		}
		var doc map[string]any
		if err := json.Unmarshal(rawDoc, &doc); err != nil || doc == nil {
			fail(c, http.StatusInternalServerError, errors.New("画布数据解析失败"))
			return
		}
		node := findDirectorNodeInDoc(doc, req.NodeID)
		if node == nil {
			fail(c, http.StatusNotFound, errors.New("找不到目标 3D 导演片场节点"))
			return
		}
		if err := director.ValidateDirectorNodeMap(node); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		spec := director.SpecFromNodeMap(node, "")
		imgResID := strings.TrimSpace(req.ImageResourceID)
		imgURL := strings.TrimSpace(req.ImageURL)
		srcNodeID := strings.TrimSpace(req.SourceImageNodeID)
		if srcNodeID == "" {
			srcNodeID = spec.Stage.SourceImageNodeID
		}
		if srcNodeID != "" && imgResID == "" && imgURL == "" {
			if srcNode := findDirectorNodeInDoc(doc, srcNodeID); srcNode != nil {
				imgResID, imgURL = director.ExtractNodeResourceRef(srcNode)
			}
		}

		res, recErr := reconstructor.Reconstruct(c.Request.Context(), director.ReconstructRequest{
			UserID:          user.ID,
			Mode:            req.Mode,
			ImageResourceID: imgResID,
			ImageURL:        imgURL,
		})
		if recErr != nil {
			fail(c, http.StatusBadGateway, recErr)
			return
		}

		// Reload latest canvas document so concurrent cast/camera edits made during cloud reconstruction are preserved.
		latestRaw, reloadErr := canvasData.UserCanvasProject(user.ID, canvasID)
		if reloadErr != nil {
			failService(c, reloadErr)
			return
		}
		var latestDoc map[string]any
		if err := json.Unmarshal(latestRaw, &latestDoc); err != nil || latestDoc == nil {
			fail(c, http.StatusInternalServerError, errors.New("画布数据解析失败"))
			return
		}
		latestNode := findDirectorNodeInDoc(latestDoc, req.NodeID)
		if latestNode == nil {
			fail(c, http.StatusNotFound, errors.New("重建完成时目标 3D 导演片场节点已不存在"))
			return
		}
		if err := director.ValidateDirectorNodeMap(latestNode); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		latestSpec := director.SpecFromNodeMap(latestNode, "")
		if srcNodeID != "" {
			latestSpec.Stage.SourceImageNodeID = srcNodeID
		}
		latestSpec.Stage.ApplyReconstruction(res)
		director.WriteSpecToNodeMap(latestNode, latestSpec)

		baseRev := int64(0)
		if rev, ok := latestDoc["revision"].(float64); ok {
			baseRev = int64(rev)
		}
		saved, saveErr := canvasData.PatchUserCanvasDocument(user.ID, canvasID, canvas.DocumentPatch{
			BaseRevision: baseRev,
			UpsertNodes:  []map[string]any{latestNode},
		})
		if saveErr != nil {
			failService(c, saveErr)
			return
		}
		if uiBridge != nil {
			uiBridge.PublishRevision(user.ID, canvasID, saved.Summary.Revision)
		}
		ok(c, gin.H{
			"canvasId":       canvasID,
			"nodeId":         req.NodeID,
			"revision":       saved.Summary.Revision,
			"reconstruction": res,
			"directorStage":  latestSpec,
		})
	})

	r.POST("/canvas-projects/:id/director/cloud-3d/generate", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		if reconstructor == nil || canvasData == nil {
			fail(c, http.StatusServiceUnavailable, errors.New("片场云端 3D 道具服务未初始化"))
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10)
		var req struct {
			Model             string `json:"model"`
			Prompt            string `json:"prompt"`
			PropName          string `json:"propName"`
			SourceImageNodeID string `json:"sourceImageNodeId"`
			ImageResourceID   string `json:"imageResourceId"`
			ImageURL          string `json:"imageUrl"`
			EnablePBR         *bool  `json:"enablePbr"`
			FaceCount         int    `json:"faceCount"`
			GenerateType      string `json:"generateType"`
			GeometryQuality   string `json:"geometryQuality"`
			TextureResolution string `json:"textureResolution"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("请求体 JSON 无效"))
			return
		}
		canvasID := strings.TrimSpace(c.Param("id"))
		rawDoc, err := canvasData.UserCanvasProject(user.ID, canvasID)
		if err != nil {
			failService(c, err)
			return
		}
		imgResID := strings.TrimSpace(req.ImageResourceID)
		imgURL := strings.TrimSpace(req.ImageURL)
		if srcNodeID := strings.TrimSpace(req.SourceImageNodeID); srcNodeID != "" && imgResID == "" && imgURL == "" {
			var doc map[string]any
			if err := json.Unmarshal(rawDoc, &doc); err == nil && doc != nil {
				if srcNode := findDirectorNodeInDoc(doc, srcNodeID); srcNode != nil {
					imgResID, imgURL = director.ExtractNodeResourceRef(srcNode)
				}
			}
		}

		res, genErr := reconstructor.GenerateCloud3DProp(c.Request.Context(), director.GenerateCloud3DPropRequest{
			UserID:            user.ID,
			IdempotencyKey:    strings.TrimSpace(c.GetHeader("Idempotency-Key")),
			Model:             req.Model,
			Prompt:            req.Prompt,
			PropName:          req.PropName,
			ImageResourceID:   imgResID,
			ImageURL:          imgURL,
			EnablePBR:         req.EnablePBR,
			FaceCount:         req.FaceCount,
			GenerateType:      req.GenerateType,
			GeometryQuality:   req.GeometryQuality,
			TextureResolution: req.TextureResolution,
		})
		if genErr != nil {
			fail(c, http.StatusBadGateway, genErr)
			return
		}
		ok(c, res)
	})

	r.POST("/canvas-projects/:id/director/render-result/:requestId", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		if uiBridge == nil || resources == nil {
			fail(c, http.StatusServiceUnavailable, errors.New("视口回传服务未初始化"))
			return
		}
		canvasID := strings.TrimSpace(c.Param("id"))
		requestID := strings.TrimSpace(c.Param("requestId"))
		if canvasID == "" || requestID == "" {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("canvasId 与 requestId 必填"))
			return
		}
		if canvasData != nil {
			if _, projErr := canvasData.UserCanvasProject(user.ID, canvasID); projErr != nil {
				failService(c, projErr)
				return
			}
		}
		if !uiBridge.HasPendingDirectorRender(user.ID, canvasID, requestID) {
			fail(c, http.StatusConflict, errors.New("该渲染回传请求已过期或不存在"))
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 48<<20)
		var payload struct {
			Error         string  `json:"error"`
			InspectPNG    string  `json:"inspectPngBase64"`
			FirstFramePNG string  `json:"firstFramePngBase64"`
			EndFramePNG   string  `json:"endFramePngBase64"`
			ClayVideoB64  string  `json:"clayVideoBase64"`
			ClayVideoMime string  `json:"clayVideoMime"`
			Width         int     `json:"width"`
			Height        int     `json:"height"`
			DurationSec   float64 `json:"durationSec"`
		}
		if err := c.ShouldBindJSON(&payload); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("渲染结果 JSON 格式无效"))
			return
		}
		res := operations.DirectorRenderResult{
			RequestID: requestID,
			Error:     strings.TrimSpace(payload.Error),
			Width:     payload.Width,
			Height:    payload.Height,
		}
		if payload.Error == "" {
			if raw, decErr := decodeDataURLOrBase64(payload.InspectPNG); decErr == nil && len(raw) > 0 {
				w, h := imageDimsOrFallback(raw, payload.Width, payload.Height)
				stored, storeErr := resources.UploadLocalFile(user.ID, "director-inspect-contact.png", int64(len(raw)), "image", w, h, 0, bytes.NewReader(raw))
				if storeErr != nil {
					failService(c, storeErr)
					return
				}
				res.InspectResourceID = stored.ID
				res.InspectImageURL = "/api/resources/" + stored.ID + "/file"
			}
			if raw, decErr := decodeDataURLOrBase64(payload.FirstFramePNG); decErr == nil && len(raw) > 0 {
				w, h := imageDimsOrFallback(raw, payload.Width, payload.Height)
				stored, storeErr := resources.UploadLocalFile(user.ID, "director-first-frame.png", int64(len(raw)), "image", w, h, 0, bytes.NewReader(raw))
				if storeErr != nil {
					failService(c, storeErr)
					return
				}
				res.FirstFrameResourceID = stored.ID
				res.FirstFrameURL = "/api/resources/" + stored.ID + "/file"
			}
			if raw, decErr := decodeDataURLOrBase64(payload.EndFramePNG); decErr == nil && len(raw) > 0 {
				w, h := imageDimsOrFallback(raw, payload.Width, payload.Height)
				stored, storeErr := resources.UploadLocalFile(user.ID, "director-end-frame.png", int64(len(raw)), "image", w, h, 0, bytes.NewReader(raw))
				if storeErr != nil {
					failService(c, storeErr)
					return
				}
				res.EndFrameResourceID = stored.ID
				res.EndFrameURL = "/api/resources/" + stored.ID + "/file"
			}
			if raw, decErr := decodeDataURLOrBase64(payload.ClayVideoB64); decErr == nil && len(raw) > 0 {
				videoBytes := raw
				fileName := "director-clay-preview.mp4"
				if strings.Contains(strings.ToLower(payload.ClayVideoMime), "webm") || looksLikeWebM(raw) {
					if mp4, convErr := normalizeWebMToMP4(c.Request.Context(), raw, payload.DurationSec); convErr == nil && len(mp4) > 0 {
						videoBytes = mp4
					} else {
						fileName = "director-clay-preview.webm"
					}
				}
				durMs := int64(payload.DurationSec * 1000)
				stored, storeErr := resources.UploadLocalFile(user.ID, fileName, int64(len(videoBytes)), "video", payload.Width, payload.Height, durMs, bytes.NewReader(videoBytes))
				if storeErr != nil {
					failService(c, storeErr)
					return
				}
				res.ClayVideoResourceID = stored.ID
				res.ClayVideoURL = "/api/resources/" + stored.ID + "/file"
			}
		}

		accepted := uiBridge.CompleteDirectorRender(user.ID, canvasID, requestID, res)
		ok(c, gin.H{"accepted": accepted, "result": res})
	})
}

func findDirectorNodeInDoc(doc map[string]any, nodeID string) map[string]any {
	target := strings.TrimSpace(nodeID)
	rawNodes, _ := doc["nodes"].([]any)
	for _, item := range rawNodes {
		node, ok := item.(map[string]any)
		if !ok {
			continue
		}
		if id, _ := node["id"].(string); id == target {
			return node
		}
	}
	return nil
}

func decodeDataURLOrBase64(raw string) ([]byte, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	if idx := strings.Index(trimmed, ";base64,"); idx >= 0 {
		trimmed = trimmed[idx+8:]
	}
	return base64.StdEncoding.DecodeString(trimmed)
}

func imageDimsOrFallback(raw []byte, fbW, fbH int) (int, int) {
	if cfg, _, err := image.DecodeConfig(bytes.NewReader(raw)); err == nil && cfg.Width > 0 && cfg.Height > 0 {
		return cfg.Width, cfg.Height
	}
	return fbW, fbH
}

func looksLikeWebM(raw []byte) bool {
	return len(raw) >= 4 && raw[0] == 0x1A && raw[1] == 0x45 && raw[2] == 0xDF && raw[3] == 0xA3
}

func buildDirectorWebMToMP4Args(ffmpegBin, inPath, outPath string, maxDurationSec float64) []string {
	args := []string{
		"-y", "-hide_banner", "-loglevel", "error",
		"-i", inPath,
		"-an",
		"-vf", "fps=24,scale=trunc(iw/2)*2:trunc(ih/2)*2",
	}
	if maxDurationSec > 0 {
		if maxDurationSec > director.MaxShotDurationSec {
			maxDurationSec = director.MaxShotDurationSec
		}
		args = append(args, "-t", fmt.Sprintf("%.2f", maxDurationSec))
	}
	args = append(args, mediatools.PreferredH264VideoArgs(ffmpegBin, "veryfast", "20", "4M", "6M")...)
	args = append(args, "-movflags", "+faststart", outPath)
	return args
}

func normalizeWebMToMP4(ctx context.Context, webmBytes []byte, maxDurationSec float64) ([]byte, error) {
	ffmpegBin, err := mediatools.ResolveFFmpeg()
	if err != nil {
		return nil, err
	}
	tmpDir, err := os.MkdirTemp("", "beeftv-director-webm-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmpDir)
	inPath := filepath.Join(tmpDir, "in.webm")
	outPath := filepath.Join(tmpDir, "out.mp4")
	if err := os.WriteFile(inPath, webmBytes, 0o600); err != nil {
		return nil, err
	}
	args := buildDirectorWebMToMP4Args(ffmpegBin, inPath, outPath, maxDurationSec)
	runCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(runCtx, ffmpegBin, args...)
	mediatools.HideConsole(cmd)
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("ffmpeg transcode webm failed: %w", err)
	}
	return os.ReadFile(outPath)
}
