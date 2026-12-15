package asset

import (
	"context"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/model"
)

const (
	imageDeriveTimeout         = 45 * time.Second
	maxCloudGridInputBytes     = int64(128 << 20)
	maxCloudDecodedImagePixels = int64(32 << 20)
)

type SplitImageGridCellResource struct {
	Index    int            `json:"index"`
	Row      int            `json:"row"`
	Column   int            `json:"column"`
	Resource model.Resource `json:"resource"`
}

type SplitImageGridResult struct {
	SourceWidth  int                          `json:"sourceWidth"`
	SourceHeight int                          `json:"sourceHeight"`
	Rows         int                          `json:"rows"`
	Columns      int                          `json:"columns"`
	Cells        []SplitImageGridCellResource `json:"cells"`
}

func (s *Service) SplitImageGrid(ctx context.Context, userID, resourceID string, opts mediatools.ImageGridSplitOptions, idempotencyKey string) (*SplitImageGridResult, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	normalized, _, err := mediatools.NormalizeImageGridSplitOptions(opts)
	if err != nil {
		return nil, kernel.BadAuthRequest(err.Error())
	}
	if s != nil && s.cloud != nil {
		return s.splitCloudImageGrid(ctx, userID, resourceID, normalized, idempotencyKey)
	}
	srcResource, srcFile, cleanupSrc, err := s.openLocalMediaSource(userID, resourceID, "image", "仅支持对图片素材执行宫格拆图")
	if err != nil {
		return nil, err
	}
	defer cleanupSrc()

	runCtx, cancel := context.WithTimeout(ctx, imageDeriveTimeout)
	defer cancel()

	workDir, err := s.makeDeriveTempDir()
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(workDir)

	split, err := mediatools.SplitImageGrid(runCtx, srcFile, workDir, normalized)
	if err != nil {
		return nil, mapImageDeriveError(ctx, runCtx, err)
	}

	baseKey := scopedDeriveBaseKey(userID, srcResource, "image-grid-split", imageGridSplitFingerprint(normalized), idempotencyKey)
	specs := make([]derivedOutputSpec, 0, len(split.Cells))
	for _, cell := range split.Cells {
		var itemIdentity string
		if baseKey != "" {
			itemIdentity = fmt.Sprintf("%s:cell:%d", baseKey, cell.Index)
		}
		specs = append(specs, derivedOutputSpec{
			kind:     "image",
			fileName: fmt.Sprintf("grid-split-r%d-c%d.png", cell.Row+1, cell.Column+1),
			mimeType: cell.Mime,
			size:     cell.Size,
			width:    cell.Width,
			height:   cell.Height,
			path:     cell.Path,
			identity: itemIdentity,
		})
	}
	stored, err := s.storeDerivedBatch(runCtx, userID, baseKey, specs)
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return nil, mapImageDeriveError(ctx, runCtx, err)
		}
		return nil, err
	}
	cells := make([]SplitImageGridCellResource, 0, len(split.Cells))
	for i, cell := range split.Cells {
		cells = append(cells, SplitImageGridCellResource{
			Index:    cell.Index,
			Row:      cell.Row,
			Column:   cell.Column,
			Resource: *stored[i],
		})
	}
	return &SplitImageGridResult{
		SourceWidth:  split.SourceWidth,
		SourceHeight: split.SourceHeight,
		Rows:         split.Rows,
		Columns:      split.Columns,
		Cells:        cells,
	}, nil
}

func imageGridSplitFingerprint(opts mediatools.ImageGridSplitOptions) string {
	cellParts := make([]string, len(opts.Cells))
	for i, idx := range opts.Cells {
		cellParts[i] = strconv.Itoa(idx)
	}
	return fmt.Sprintf("r=%d|c=%d|trim=%d|cells=%s", opts.Rows, opts.Columns, opts.TrimBorderPx, strings.Join(cellParts, ","))
}

func (s *Service) splitCloudImageGrid(ctx context.Context, userID, resourceID string, normalized mediatools.ImageGridSplitOptions, idempotencyKey string) (*SplitImageGridResult, error) {
	runCtx, cancel := context.WithTimeout(ctx, imageDeriveTimeout)
	defer cancel()

	srcResource, err := s.cloud.LookupResource(runCtx, userID, resourceID)
	if err != nil || srcResource == nil {
		return nil, ResourceMissing()
	}
	if srcResource.Status != model.ResourceStatusReady {
		return nil, ResourceNotReady()
	}
	if NormalizeKind(srcResource.Kind, srcResource.MimeType) != "image" {
		return nil, kernel.BadAuthRequest("仅支持对图片素材执行宫格拆图")
	}

	baseKey := scopedDeriveBaseKey(userID, srcResource, "image-grid-split", imageGridSplitFingerprint(normalized), idempotencyKey)
	if baseKey != "" && len(normalized.Cells) > 0 {
		cachedCells := make([]SplitImageGridCellResource, 0, len(normalized.Cells))
		allCached := true
		for _, cellIndex := range normalized.Cells {
			uk := NormalizedUploadKey([]string{fmt.Sprintf("%s:cell:%d", baseKey, cellIndex)})
			if uk == nil {
				allCached = false
				break
			}
			existing, lookupErr := s.cloud.LookupReadyByUploadKey(runCtx, userID, *uk)
			if lookupErr != nil || existing == nil {
				allCached = false
				break
			}
			rowIdx := (cellIndex - 1) / normalized.Columns
			colIdx := (cellIndex - 1) % normalized.Columns
			cachedCells = append(cachedCells, SplitImageGridCellResource{
				Index:    cellIndex,
				Row:      rowIdx,
				Column:   colIdx,
				Resource: *existing,
			})
		}
		if allCached && len(cachedCells) == len(normalized.Cells) {
			return &SplitImageGridResult{
				SourceWidth:  srcResource.Width,
				SourceHeight: srcResource.Height,
				Rows:         normalized.Rows,
				Columns:      normalized.Columns,
				Cells:        cachedCells,
			}, nil
		}
	}

	_, body, _, err := s.cloud.OpenStream(runCtx, userID, resourceID, maxCloudGridInputBytes)
	if err != nil {
		return nil, err
	}
	defer body.Close()

	workDir, err := os.MkdirTemp("", "beeftv-cloud-grid-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(workDir)

	srcPath := filepath.Join(workDir, "source")
	srcFile, err := os.Create(srcPath)
	if err != nil {
		return nil, err
	}
	written, copyErr := io.Copy(srcFile, io.LimitReader(body, maxCloudGridInputBytes+1))
	closeErr := srcFile.Close()
	if copyErr != nil {
		return nil, copyErr
	}
	if closeErr != nil {
		return nil, closeErr
	}
	if written > maxCloudGridInputBytes {
		return nil, kernel.BadAuthRequest("原图大小超过允许上限")
	}
	cfgFile, err := os.Open(srcPath)
	if err != nil {
		return nil, err
	}
	cfg, _, cfgErr := image.DecodeConfig(cfgFile)
	_ = cfgFile.Close()
	if cfgErr != nil {
		return nil, kernel.BadAuthRequest("无法解析原图尺寸")
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > maxCloudDecodedImagePixels {
		return nil, kernel.BadAuthRequest("原图像素尺寸超出允许上限")
	}

	split, err := mediatools.SplitImageGrid(runCtx, srcPath, workDir, normalized)
	if err != nil {
		return nil, mapImageDeriveError(ctx, runCtx, err)
	}
	cells := make([]SplitImageGridCellResource, 0, len(split.Cells))
	for _, cell := range split.Cells {
		var itemIdentity string
		if baseKey != "" {
			itemIdentity = fmt.Sprintf("%s:cell:%d", baseKey, cell.Index)
		}
		fileName := fmt.Sprintf("grid-split-r%d-c%d.png", cell.Row+1, cell.Column+1)
		res, storeErr := s.cloud.StoreFile(runCtx, userID, itemIdentity, "image", fileName, cell.Mime, cell.Path, cell.Width, cell.Height, 0)
		if storeErr != nil {
			return nil, storeErr
		}
		cells = append(cells, SplitImageGridCellResource{
			Index:    cell.Index,
			Row:      cell.Row,
			Column:   cell.Column,
			Resource: *res,
		})
	}
	return &SplitImageGridResult{
		SourceWidth:  split.SourceWidth,
		SourceHeight: split.SourceHeight,
		Rows:         split.Rows,
		Columns:      split.Columns,
		Cells:        cells,
	}, nil
}

func mapImageDeriveError(parentCtx, runCtx context.Context, err error) error {
	if parentCtx.Err() != nil {
		return parentCtx.Err()
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(runCtx.Err(), context.DeadlineExceeded) {
		return context.DeadlineExceeded
	}
	if full := kernel.DiskFullError(err); full != nil {
		return full
	}
	if errors.Is(err, mediatools.ErrInvalidMedia) {
		return kernel.WrapAppError(400, "图片文件损坏或格式不受支持，请检查原图是否完整", err)
	}
	if errors.Is(err, mediatools.ErrMediaProcessFailed) {
		return kernel.WrapAppError(500, "本地拆图失败，请稍后重试", err)
	}
	return kernel.BadAuthRequest(err.Error())
}
