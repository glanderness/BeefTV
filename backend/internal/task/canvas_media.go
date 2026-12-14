package task

import (
	"context"

	localasset "infinite-canvas/backend/internal/asset"
	cw "infinite-canvas/backend/internal/canvasworkflow"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

type CanvasMediaInput struct {
	Node       cw.Node `json:"node"`
	ResourceID string  `json:"resourceId"`
}

func (s *Service) CreateCanvasMediaTask(user string, node cw.Node, resourceID, operation string, ctxs ...context.Context) (*model.Task, error) {
	var ctx context.Context
	if len(ctxs) > 0 && ctxs[0] != nil {
		ctx = ctxs[0]
	}
	if !cw.IsMediaOperation(node.OperationID) {
		return nil, kernel.BadAuthRequest("不支持的画布媒体处理")
	}
	if err := cw.ValidateOperation(node); err != nil {
		return nil, kernel.BadAuthRequest(err.Error())
	}
	if s.deps.OwnedMedia == nil {
		return nil, unavailable()
	}
	var (
		resource *model.Resource
		err      error
	)
	if ctx != nil {
		if ctxMedia, ok := s.deps.OwnedMedia.(interface {
			ResourceContext(context.Context, string, string) (*model.Resource, error)
		}); ok {
			resource, err = ctxMedia.ResourceContext(ctx, user, resourceID)
		} else {
			resource, err = s.deps.OwnedMedia.Resource(user, resourceID)
		}
	} else {
		resource, err = s.deps.OwnedMedia.Resource(user, resourceID)
	}
	if err != nil || resource == nil || resource.Status != model.ResourceStatusReady {
		return nil, kernel.BadAuthRequest("输入素材不存在或未就绪")
	}
	op := cw.OperationByID(node.OperationID)
	if localasset.NormalizeKind(resource.Kind, resource.MimeType) != op.Inputs[0].MediaType {
		return nil, kernel.BadAuthRequest("输入素材类型不匹配")
	}
	if node.OperationID == "video.frame" {
		if seconds, ok := node.Config["seconds"].(float64); ok && resource.DurationMs > 0 && seconds*1000 >= float64(resource.DurationMs) {
			return nil, kernel.BadAuthRequest("截帧时间需小于视频时长")
		}
	}
	if _, _, _, err = cw.MediaCommand(node, resource.Width, resource.Height); err != nil {
		return nil, kernel.BadAuthRequest(err.Error())
	}
	if node.OperationID == cw.ReplacementFinishOperation {
		plan, err := cw.ReplacementManifest(node)
		if err != nil || plan.SourceResourceID != resourceID {
			return nil, kernel.BadAuthRequest("人物替换原视频与记录不匹配")
		}
		for _, segment := range plan.Segments {
			for _, id := range []string{segment.ResourceID, segment.OutputResourceID} {
				ref, e := s.deps.OwnedMedia.Resource(user, id)
				if e != nil || ref == nil || ref.Status != model.ResourceStatusReady || localasset.NormalizeKind(ref.Kind, ref.MimeType) != "video" {
					return nil, kernel.BadAuthRequest("人物替换片段不存在、类型不符或不属于当前用户")
				}
			}
		}
	}
	input, err := marshalLocalExecutorInput(CanvasMediaInput{Node: node, ResourceID: resourceID})
	if err != nil {
		return nil, err
	}
	return s.admitSpecialized(user, specializedAdmission{ctx: ctx, kind: localExecutorKind{Type: model.TaskTypeCanvasMediaTransform, Prompt: op.Name, Provider: "local", Model: "ffmpeg", Stage: "等待本地处理", Log: "画布媒体处理已进入队列"}, input: withClientOperation(input, operation)})
}
