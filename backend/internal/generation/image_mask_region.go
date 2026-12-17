package generation

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"math"
	"strings"
)

const nativeMaskRegionPromptPrefix = "只修改蒙版透明区域，其他区域保持不变。"

type maskRegionSpec struct {
	X         float64
	Y         float64
	Width     float64
	Height    float64
	FeatherPx *float64
}

func parseMaskRegion(raw any) (maskRegionSpec, bool, error) {
	if raw == nil {
		return maskRegionSpec{}, false, nil
	}
	encoded, err := json.Marshal(raw)
	if err != nil {
		return maskRegionSpec{}, true, err
	}
	var payload struct {
		X         *float64 `json:"x"`
		Y         *float64 `json:"y"`
		Width     *float64 `json:"width"`
		Height    *float64 `json:"height"`
		FeatherPx *float64 `json:"featherPx"`
	}
	dec := json.NewDecoder(bytes.NewReader(encoded))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payload); err != nil || payload.X == nil || payload.Y == nil || payload.Width == nil || payload.Height == nil {
		return maskRegionSpec{}, true, RequestPreparationError{Cause: PreparationUserError{
			Category: CategoryInvalidParams,
			Reason:   "局部重绘选区（maskRegion）格式无效",
			Action:   "请提供 0..1 范围内的 x、y、width、height 坐标后重试",
		}}
	}
	x, y, w, h := *payload.X, *payload.Y, *payload.Width, *payload.Height
	for _, v := range []float64{x, y, w, h} {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return maskRegionSpec{}, true, RequestPreparationError{Cause: PreparationUserError{
				Category: CategoryInvalidParams,
				Reason:   "局部重绘选区（maskRegion）包含无效数值",
				Action:   "请提供 0..1 范围内的有效坐标后重试",
			}}
		}
	}
	if x < 0 || x >= 1 || y < 0 || y >= 1 || w <= 0 || h <= 0 || x+w > 1.001 || y+h > 1.001 {
		return maskRegionSpec{}, true, RequestPreparationError{Cause: PreparationUserError{
			Category: CategoryInvalidParams,
			Reason:   "局部重绘选区（maskRegion）超出图片范围",
			Action:   "请确保 x、y、width、height 在 0..1 范围内且不越界",
		}}
	}
	if x+w > 1 {
		w = 1 - x
	}
	if y+h > 1 {
		h = 1 - y
	}
	round4 := func(v float64) float64 { return math.Round(v*10000) / 10000 }
	x, y, w, h = round4(x), round4(y), round4(w), round4(h)
	if w < 0.01 || h < 0.01 {
		return maskRegionSpec{}, true, RequestPreparationError{Cause: PreparationUserError{
			Category: CategoryInvalidParams,
			Reason:   "局部重绘选区（maskRegion）过小",
			Action:   "请确保裁剪后的 width 和 height 均不少于 0.01",
		}}
	}
	if payload.FeatherPx != nil {
		fp := *payload.FeatherPx
		if math.IsNaN(fp) || math.IsInf(fp, 0) || fp < 0 || fp > 64 {
			return maskRegionSpec{}, true, RequestPreparationError{Cause: PreparationUserError{
				Category: CategoryInvalidParams,
				Reason:   "局部重绘羽化半径（featherPx）无效",
				Action:   "请将 featherPx 设置为 0..64 之间的像素值",
			}}
		}
	}
	return maskRegionSpec{X: x, Y: y, Width: w, Height: h, FeatherPx: payload.FeatherPx}, true, nil
}

// synthesizeRegionMaskImage builds an RGBA mask matching bounds:
// alpha=0 inside the editable box, smooth cosine feather across the border,
// and alpha=255 outside so unmasked pixels remain bit-exact.
func synthesizeRegionMaskImage(bounds image.Rectangle, spec maskRegionSpec) *image.NRGBA {
	w, h := bounds.Dx(), bounds.Dy()
	out := image.NewNRGBA(image.Rect(0, 0, w, h))
	x0 := int(math.Floor(spec.X * float64(w)))
	y0 := int(math.Floor(spec.Y * float64(h)))
	x1 := int(math.Ceil((spec.X + spec.Width) * float64(w)))
	y1 := int(math.Ceil((spec.Y + spec.Height) * float64(h)))
	if x0 < 0 {
		x0 = 0
	}
	if y0 < 0 {
		y0 = 0
	}
	if x1 > w {
		x1 = w
	}
	if y1 > h {
		y1 = h
	}
	if x1 <= x0 {
		if x0 < w {
			x1 = x0 + 1
		} else {
			x0 = w - 1
			x1 = w
		}
	}
	if y1 <= y0 {
		if y0 < h {
			y1 = y0 + 1
		} else {
			y0 = h - 1
			y1 = h
		}
	}
	boxW, boxH := x1-x0, y1-y0
	var feather float64
	if spec.FeatherPx != nil {
		feather = *spec.FeatherPx
	} else {
		feather = math.Round(float64(min(boxW, boxH)) * 0.06)
		if feather < 6 {
			feather = 6
		}
		if feather > 20 {
			feather = 20
		}
	}
	for py := 0; py < h; py++ {
		var dy float64
		if py < y0 {
			dy = float64(y0 - py)
		} else if py >= y1 {
			dy = float64(py - y1 + 1)
		}
		for px := 0; px < w; px++ {
			var dx float64
			if px < x0 {
				dx = float64(x0 - px)
			} else if px >= x1 {
				dx = float64(px - x1 + 1)
			}
			var alpha uint8
			if dx == 0 && dy == 0 {
				alpha = 0
			} else if feather <= 0 {
				alpha = 255
			} else {
				dist := math.Hypot(dx, dy)
				if dist >= feather {
					alpha = 255
				} else {
					ratio := 0.5 * (1.0 - math.Cos(math.Pi*dist/feather))
					alpha = uint8(math.Round(255.0 * ratio))
				}
			}
			out.SetNRGBA(px, py, color.NRGBA{R: 255, G: 255, B: 255, A: alpha})
		}
	}
	return out
}

func resolveLocalMaskImage(ctx context.Context, config *Config, maskMedia *Media, metadata map[string]any, source image.Image) (image.Image, error) {
	if maskMedia != nil {
		mask, err := localMaskImage(ctx, config, *maskMedia)
		if err != nil {
			return nil, RequestPreparationError{Cause: PreparationUserError{
				Category: CategoryInputInaccessible,
				Reason:   "读取局部重绘蒙版失败",
				Action:   "请重新绘制蒙版后重试",
				Cause:    err,
			}}
		}
		if source.Bounds().Size() != mask.Bounds().Size() {
			return nil, RequestPreparationError{Cause: PreparationUserError{
				Category: CategoryInvalidParams,
				Reason:   "局部重绘蒙版尺寸必须与原图一致",
				Action:   "请重新进入局部重绘并绘制蒙版后重试",
			}}
		}
		return mask, nil
	}
	if metadata != nil {
		spec, ok, err := parseMaskRegion(metadata["maskRegion"])
		if err != nil {
			return nil, err
		}
		if ok {
			return synthesizeRegionMaskImage(source.Bounds(), spec), nil
		}
	}
	return nil, RequestPreparationError{Cause: PreparationUserError{
		Category: CategoryInvalidParams,
		Reason:   "局部融合需要一张原图和一张蒙版",
		Action:   "请同时提供原图和重绘蒙版或选区坐标后重试",
	}}
}

func prepareMaskRegionExecution(ctx context.Context, input Input, execute func(context.Context, Input) (map[string]any, error)) (map[string]any, error) {
	if len(input.ReferenceImages) != 1 {
		return nil, RequestPreparationError{Cause: PreparationUserError{
			Category: CategoryInvalidParams,
			Reason:   "局部重绘（maskRegion）需要恰好一张参考原图",
			Action:   "请连接一张参考原图后重试",
		}}
	}
	spec, ok, err := parseMaskRegion(input.Metadata["maskRegion"])
	if err != nil {
		return nil, err
	}
	if !ok {
		return execute(ctx, input)
	}
	if metadataString(input.Metadata, "maskEditMode") == "local-composite" {
		return runLocalMaskImageTask(ctx, input, execute)
	}
	runtime, _ := RuntimeFromContext(ctx)
	alreadySent := ResumedProviderRequestID(ctx) != ""
	if !alreadySent && runtime.ManagedMedia != nil && (managedConnection(input.Config) || supportsManagedMediaEnvelope(input.Config)) {
		sent, sentErr := runtime.ManagedMedia.Sent(ctx)
		if sentErr != nil {
			return nil, sentErr
		}
		alreadySent = sent
	}
	if runtime.Config != nil && input.ImageCapability == nil {
		if err := runtime.Config.ApplyCapabilities(ctx, &input); err != nil {
			if !alreadySent {
				return nil, RequestPreparationError{Cause: err}
			}
			return nil, err
		}
	}
	if input.ImageCapability != nil && input.ImageCapability.References.MaskSupported {
		cleaned := make(map[string]any, len(input.Metadata))
		for k, v := range input.Metadata {
			if k != "maskRegion" {
				cleaned[k] = v
			}
		}
		input.Metadata = cleaned
		if !alreadySent {
			source, err := localMaskImage(ctx, &input.Config, input.ReferenceImages[0])
			if err != nil {
				return nil, RequestPreparationError{Cause: PreparationUserError{
					Category: CategoryInputInaccessible,
					Reason:   "读取局部重绘原图失败",
					Action:   "请确认原图存在且为受支持的图片格式后重试",
					Cause:    err,
				}}
			}
			maskImg := synthesizeRegionMaskImage(source.Bounds(), spec)
			maskDataURL, err := localMaskPNG(maskImg)
			if err != nil {
				return nil, err
			}
			input.Mask = &Media{
				DataURL:  maskDataURL,
				MimeType: "image/png",
				Name:     "mask-region.png",
				Width:    source.Bounds().Dx(),
				Height:   source.Bounds().Dy(),
			}
			if !strings.HasPrefix(strings.TrimSpace(input.Prompt), nativeMaskRegionPromptPrefix) {
				input.Prompt = nativeMaskRegionPromptPrefix + strings.TrimSpace(input.Prompt)
			}
		}
		return execute(ctx, input)
	}
	nextMeta := make(map[string]any, len(input.Metadata)+1)
	for k, v := range input.Metadata {
		nextMeta[k] = v
	}
	nextMeta["maskEditMode"] = "local-composite"
	input.Metadata = nextMeta
	return runLocalMaskImageTask(ctx, input, execute)
}
