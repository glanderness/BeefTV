package operations

import (
	"context"
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/pricing"
)

// ServerPricingEstimator calls the authoritative BeefTV pricing estimate API
// when a live BeefTV connection is active. When unavailable, official BeefTV
// targets report pricing.Unavailable instead of guessing stale local prices.
type ServerPricingEstimator interface {
	EstimateServerPricing(ctx context.Context, req beeftv.PricingEstimateRequest) (beeftv.PricingEstimateResponse, error)
}

const (
	serverPricingEstimateTimeout = 3 * time.Second
	unavailableCostLabel         = "暂未显示报价"
	unavailableCostReason        = "暂时没拉到价格，仍可直接提交（按官方当前价格扣费）；想先确认价格可稍后再试"
)

// EstimateTarget is one planned generation as the canvas would submit it.
type EstimateTarget struct {
	ModelKey              string            `json:"modelKey"`
	Kind                  string            `json:"kind"`
	Parameters            map[string]string `json:"parameters,omitempty"`
	ReferenceImages       int               `json:"referenceImages,omitempty"`
	ReferenceVideos       int               `json:"referenceVideos,omitempty"`
	ReferenceVideoSeconds float64           `json:"referenceVideoSeconds,omitempty"`
	SourceDurationSeconds float64           `json:"sourceDurationSeconds,omitempty"`
	Operation             string            `json:"operation,omitempty"`
	Text                  string            `json:"text,omitempty"`
}

type GenerationEstimate struct {
	Items           []pricing.Estimate `json:"items"`
	Summary         pricing.Summary    `json:"summary"`
	BillingUnit     string             `json:"billingUnit,omitempty"`
	CreditsPerCNY   int                `json:"creditsPerCny,omitempty"`
	TotalCredits    *float64           `json:"totalCredits,omitempty"`
	CostDisplayNote string             `json:"costDisplayNote,omitempty"`
}

func registerGenerationEstimateOp(r *Registry) {
	r.Register(Op{AssistantCanvas: true, ID: "generation.estimate", Summary: "估算一组生成的费用（官方由服务端计算，断连返回暂未显示报价）；不写入、不建任务，无价项目写明原因", ReadOnly: true, Scope: ScopeWorkspaceRead,
		Params: json.RawMessage(`{"type":"object","properties":{"targets":{"type":"array","minItems":1,"items":{"type":"object","properties":{"modelKey":{"type":"string"},"kind":{"type":"string","enum":["image","video","audio"]},"parameters":{"type":"object","additionalProperties":{"type":"string"},"description":"与节点相同的生成参数，如 size、quality、count、vquality、seconds"},"referenceImages":{"type":"integer","minimum":0},"referenceVideos":{"type":"integer","minimum":0},"referenceVideoSeconds":{"type":"number","minimum":0,"description":"参考视频总时长（秒）"},"sourceDurationSeconds":{"type":"number","minimum":0,"description":"随原视频时长操作的源视频时长（秒）"},"operation":{"type":"string","description":"生成操作，如 inpaint、replace_element、style_transfer、draft_to_final"},"text":{"type":"string","description":"配音台词"}},"required":["modelKey","kind"]}}},"required":["targets"]}`),
		Handler: func(ctx *Context, raw json.RawMessage) (any, error) {
			var args struct {
				Targets []EstimateTarget `json:"targets"`
			}
			if err := decodeParams(raw, &args); err != nil {
				return nil, err
			}
			if len(args.Targets) == 0 {
				return nil, InvalidArg("invalid_batch", "targets 至少需要 1 项")
			}
			for _, target := range args.Targets {
				if target.Kind != "image" && target.Kind != "video" && target.Kind != "audio" {
					return nil, InvalidArg("invalid_kind", "kind 只能是 image、video 或 audio")
				}
				if target.ReferenceImages < 0 || target.ReferenceVideos < 0 {
					return nil, InvalidArg("invalid_params", "参考素材数量不能为负数")
				}
				if !validEstimateDuration(target.ReferenceVideoSeconds) || !validEstimateDuration(target.SourceDurationSeconds) {
					return nil, InvalidArg("invalid_params", "参考视频或源视频时长无效")
				}
				if utf8.RuneCountInString(strings.TrimSpace(target.Operation)) > 64 {
					return nil, InvalidArg("invalid_params", "生成操作名称过长")
				}
			}
			est := EstimateGenerationCost(ctx.Domain, args.Targets)
			if display := resolveBillingDisplay(ctx); display.isCredits() {
				rate := display.creditsRate()
				est.BillingUnit = "credits"
				est.CreditsPerCNY = rate
				if est.Summary.Priced > 0 {
					credits := roundCredits(est.Summary.Amount * float64(rate))
					est.TotalCredits = &credits
				}
				est.CostDisplayNote = creditsCostDisplayNote
			}
			return est, nil
		}})
}

type preparedEstimateTarget struct {
	channelID string
	shortKey  string
	model     modelcatalog.PublicChannelModel
	found     bool
	request   pricing.Target
}

// EstimateGenerationCost prices planned targets. Official BeefTV channel
// targets are priced exclusively by the authoritative server
// POST /v1/pricing/estimate API; when unreachable or unconfigured they return
// an honest Unavailable estimate instead of guessing stale local prices.
// Third-party BYOK channels use only simple declared flat rates.
func EstimateGenerationCost(domain Domain, targets []EstimateTarget) GenerationEstimate {
	var catalog *modelcatalog.CatalogResponse
	if reader, ok := domain.(ModelCatalogReader); ok {
		catalog, _ = reader.AgentModelCatalog()
	}
	prepared := make([]preparedEstimateTarget, len(targets))
	isManaged := make([]bool, len(targets))
	serverIndices := make([]int, 0, len(targets))
	serverTargets := make([]beeftv.PricingEstimateTarget, 0, len(targets))
	for i, target := range targets {
		item := prepareEstimateTarget(catalog, target)
		prepared[i] = item
		managedBeefTV := item.channelID == beeftv.ChannelID
		if item.found && item.model.ManagedBeefTV != nil {
			managedBeefTV = *item.model.ManagedBeefTV
		}
		isManaged[i] = managedBeefTV
		if managedBeefTV && item.shortKey != "" && (catalog == nil || item.found) {
			modelKey := item.shortKey
			if item.found && strings.TrimSpace(item.model.ModelKey) != "" {
				_, key := splitEstimateModelKey(item.model.ModelKey)
				if key != "" {
					modelKey = key
				}
			}
			serverIndices = append(serverIndices, i)
			serverTargets = append(serverTargets, beeftv.PricingEstimateTarget{
				Model:                 modelKey,
				Kind:                  item.request.Kind,
				Size:                  item.request.Size,
				Quality:               item.request.Quality,
				OutputFormat:          item.request.OutputFormat,
				Layers:                item.request.Layers,
				Count:                 max(item.request.Count, 1),
				ReferenceImages:       item.request.ReferenceImages,
				ReferenceVideos:       item.request.ReferenceVideos,
				ReferenceVideoSeconds: item.request.ReferenceVideoSeconds,
				SourceDurationSeconds: item.request.SourceDurationSeconds,
				Operation:             item.request.Operation,
				Resolution:            item.request.Resolution,
				DynamicRange:          item.request.DynamicRange,
				Seconds:               item.request.Seconds,
				Characters:            item.request.Characters,
				WeightedCharacters:    item.request.WeightedCharacters,
			})
		}
	}

	items := make([]pricing.Estimate, len(targets))
	pricedByServer := make([]bool, len(targets))
	var serverSummary *pricing.Summary
	if len(serverTargets) > 0 {
		if estimator, ok := domain.(ServerPricingEstimator); ok && estimator != nil {
			ctx, cancel := context.WithTimeout(context.Background(), serverPricingEstimateTimeout)
			resp, err := estimator.EstimateServerPricing(ctx, beeftv.PricingEstimateRequest{Targets: serverTargets})
			cancel()
			if err == nil && len(resp.Items) == len(serverIndices) {
				for j, idx := range serverIndices {
					items[idx] = resp.Items[j]
					pricedByServer[idx] = true
				}
				if len(serverIndices) == len(targets) && strings.TrimSpace(resp.Summary.Text) != "" && resp.Summary.Priced+resp.Summary.Unknown+resp.Summary.Unavailable == len(targets) {
					summary := resp.Summary
					serverSummary = &summary
				}
			}
		}
	}

	for i, item := range prepared {
		if pricedByServer[i] {
			continue
		}
		if isManaged[i] {
			if item.shortKey == "" || (catalog != nil && !item.found) {
				items[i] = pricing.Unknown("找不到这个模型，暂无价格")
				continue
			}
			items[i] = pricing.Unavailable(unavailableCostLabel, unavailableCostReason)
			continue
		}
		items[i] = estimatePreparedTarget(item)
	}
	if serverSummary != nil {
		return GenerationEstimate{Items: items, Summary: *serverSummary}
	}
	return GenerationEstimate{Items: items, Summary: pricing.Summarize(items)}
}

func prepareEstimateTarget(catalog *modelcatalog.CatalogResponse, target EstimateTarget) preparedEstimateTarget {
	channelID, shortKey := splitEstimateModelKey(target.ModelKey)
	foundChannelID, model, found := findEstimateModel(catalog, target.ModelKey)
	if !found {
		foundChannelID, model, found = findBareEstimateModel(catalog, target.ModelKey)
	}
	if found {
		channelID = foundChannelID
	}
	params := target.Parameters
	count, _ := strconv.Atoi(strings.TrimSpace(params["count"]))
	modelKey := shortKey
	if found && strings.TrimSpace(model.ModelKey) != "" {
		if _, resolved := splitEstimateModelKey(model.ModelKey); resolved != "" {
			modelKey = resolved
		}
	}
	request := pricing.Target{
		Model:                 modelKey,
		Kind:                  target.Kind,
		Count:                 count,
		ReferenceImages:       target.ReferenceImages,
		ReferenceVideos:       target.ReferenceVideos,
		ReferenceVideoSeconds: normalizeEstimateDuration(target.ReferenceVideoSeconds),
		SourceDurationSeconds: normalizeEstimateDuration(target.SourceDurationSeconds),
		Operation:             normalizeEstimateOperation(target.Operation),
	}
	capability := estimateCapability(model.CapabilityConfig)
	switch target.Kind {
	case "image":
		var image *modelcatalog.ImageCapabilityConfig
		if capability != nil {
			image = capability.Image
		}
		request.Size, request.Quality = generation.ManagedImageSizeAndQuality(image, params["size"], params["quality"])
		outputFormat := strings.TrimSpace(params["outputFormat"])
		if outputFormat == "" {
			outputFormat = strings.TrimSpace(params["output_format"])
		}
		outputFormat = strings.ToLower(outputFormat)
		if (strings.EqualFold(strings.TrimSpace(params["transparentBackground"]), "true") || strings.EqualFold(strings.TrimSpace(params["background"]), "transparent")) &&
			(outputFormat == "jpeg" || outputFormat == "jpg" || outputFormat == "svg") {
			outputFormat = "png"
		}
		request.OutputFormat = outputFormat
		request.Layers = params["seedreamMode"] == "layers"
		// A group request bills each returned image, up to this many.
		if outputs := generation.SequentialMaxImages(params["seedreamMaxImages"], target.ReferenceImages); outputs > 1 && (image == nil || image.SequentialGeneration.Supported) {
			request.Count = outputs
		}
		if fixedOutputs := fixedOutputsForCatalogModel(channelID, modelKey, found, model); fixedOutputs > 0 {
			request.Count = fixedOutputs
		}
	case "video":
		resolution, seconds := params["vquality"], params["seconds"]
		if request.Operation == "" {
			for _, key := range []string{"operation", "videoEditOperation", "videoOperation"} {
				if normalized := normalizeEstimateOperation(params[key]); normalized != "" {
					request.Operation = normalized
					break
				}
			}
		}
		if capability != nil && capability.Video != nil {
			if strings.TrimSpace(resolution) == "" {
				resolution = capability.Video.DefaultResolution
			}
			if strings.TrimSpace(seconds) == "" && request.SourceDurationSeconds <= 0 && capability.Video.Duration.Default > 0 {
				seconds = strconv.Itoa(capability.Video.Duration.Default)
			}
		}
		if strings.EqualFold(strings.TrimSpace(params["draft"]), "true") && (capability == nil || capability.Video == nil || capability.Video.Draft.Supported) {
			resolution = "480p"
		}
		request.Resolution = strings.TrimSpace(resolution)
		if dr := strings.ToLower(strings.TrimSpace(params["videoDynamicRange"])); dr == "hdr" {
			if capability != nil && capability.Video != nil && capability.Video.SupportsDynamicRangeHDR(request.Resolution) {
				request.DynamicRange = "hdr"
			}
		}
		request.Seconds = parsePositiveFiniteFloat(seconds)
	case "audio":
		trimmedText := strings.TrimSpace(target.Text)
		request.Characters = utf8.RuneCountInString(trimmedText)
		request.WeightedCharacters = weightedSpeechCharacters(trimmedText)
		request.Seconds = parsePositiveFiniteFloat(params["seconds"])
		request.MultiTrack = hasDeclaredAudioOperation(model.MediaCapabilities, "stem_separation")
	}
	return preparedEstimateTarget{
		channelID: channelID,
		shortKey:  shortKey,
		model:     model,
		found:     found,
		request:   request,
	}
}

func estimatePreparedTarget(item preparedEstimateTarget) pricing.Estimate {
	if !item.found {
		return pricing.Unknown("找不到这个模型，暂无价格")
	}
	table := item.model.Pricing
	if table == nil && item.request.Kind == "video" && len(item.model.VideoPricing) > 0 {
		if quoted := pricing.FromVideoQuote(item.model.VideoPricing); quoted != nil && quoted.VideoMode == "seconds" {
			table = quoted
		}
	}
	return pricing.QuoteSimple(table, item.request)
}

func parsePositiveFiniteFloat(raw string) float64 {
	v, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 {
		return 0
	}
	return v
}

func validEstimateDuration(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0) && value >= 0 && value <= 86400
}

func normalizeEstimateDuration(value float64) float64 {
	if !validEstimateDuration(value) {
		return 0
	}
	return value
}

func normalizeEstimateOperation(raw string) string {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if utf8.RuneCountInString(trimmed) > 64 {
		return ""
	}
	return trimmed
}

func splitEstimateModelKey(modelKey string) (string, string) {
	channelID, shortKey := "", strings.TrimSpace(modelKey)
	if i := strings.Index(shortKey, "::"); i >= 0 {
		channelID, shortKey = strings.TrimSpace(shortKey[:i]), strings.TrimSpace(shortKey[i+2:])
	}
	return channelID, shortKey
}

func findEstimateModel(catalog *modelcatalog.CatalogResponse, modelKey string) (string, modelcatalog.PublicChannelModel, bool) {
	if catalog == nil {
		return "", modelcatalog.PublicChannelModel{}, false
	}
	channelID, shortKey := splitEstimateModelKey(modelKey)
	if channelID == "" || shortKey == "" {
		return "", modelcatalog.PublicChannelModel{}, false
	}
	for _, channel := range catalog.Channels {
		if channel.ID != channelID {
			continue
		}
		for _, model := range channel.Models {
			if model.ModelKey == shortKey || model.ID == shortKey {
				return channel.ID, model, true
			}
		}
	}
	return "", modelcatalog.PublicChannelModel{}, false
}

// findBareEstimateModel resolves an unqualified model key exclusively for cost
// estimation (preferring the official "beeftv" channel) without widening
// capability/operation lookups in findEstimateModel.
func findBareEstimateModel(catalog *modelcatalog.CatalogResponse, modelKey string) (string, modelcatalog.PublicChannelModel, bool) {
	if catalog == nil || strings.Contains(modelKey, "::") {
		return "", modelcatalog.PublicChannelModel{}, false
	}
	_, shortKey := splitEstimateModelKey(modelKey)
	if shortKey == "" {
		return "", modelcatalog.PublicChannelModel{}, false
	}
	var fallbackChID string
	var fallbackModel modelcatalog.PublicChannelModel
	fallbackCount := 0
	for _, channel := range catalog.Channels {
		for _, model := range channel.Models {
			if model.ModelKey == shortKey || model.ID == shortKey {
				if channel.ID == "beeftv" {
					return channel.ID, model, true
				}
				fallbackCount++
				if fallbackCount == 1 {
					fallbackChID = channel.ID
					fallbackModel = model
				}
			}
		}
	}
	if fallbackCount == 1 {
		return fallbackChID, fallbackModel, true
	}
	return "", modelcatalog.PublicChannelModel{}, false
}

func hasDeclaredAudioOperation(raw json.RawMessage, operation string) bool {
	if len(raw) == 0 {
		return false
	}
	var caps struct {
		Audio *struct {
			Operations []string `json:"operations"`
		} `json:"audio"`
	}
	if json.Unmarshal(raw, &caps) != nil || caps.Audio == nil {
		return false
	}
	for _, op := range caps.Audio.Operations {
		if strings.TrimSpace(op) == operation {
			return true
		}
	}
	return false
}

// weightedSpeechCharacters matches MiniMax TTS billing rules: non-ASCII
// characters (e.g. CJK) count as 2 weighted characters, ASCII counts as 1.
func weightedSpeechCharacters(text string) int {
	total := 0
	for _, r := range text {
		if r > 0x7F {
			total += 2
		} else {
			total++
		}
	}
	return total
}

func estimateCapability(config map[string]any) *modelcatalog.ModelCapabilityConfig {
	if len(config) == 0 {
		return nil
	}
	raw, err := json.Marshal(config)
	if err != nil {
		return nil
	}
	value, err := modelcatalog.DecodeModelCapabilityConfig(string(raw))
	if err != nil {
		return nil
	}
	return value
}

type estimatedGenerationTarget struct {
	GenerationTarget
	Estimate pricing.Estimate `json:"estimate"`
}

// estimateGenerationTargets describes canvas targets for the estimate. A
// reference counts as a video when its node generates video.
func estimateGenerationTargets(nodes map[string]map[string]any, targets []GenerationTarget) []EstimateTarget {
	result := make([]EstimateTarget, 0, len(targets))
	for _, target := range targets {
		item := EstimateTarget{ModelKey: target.ModelKey, Kind: target.Kind, Parameters: target.Parameters}
		firstRefVideoSeconds := 0.0
		for _, id := range target.ReferenceNodeIDs {
			node := nodes[id]
			switch nodeGenerationKind(node) {
			case "video":
				item.ReferenceVideos++
				if seconds := estimateNodeDurationSeconds(node); seconds > 0 {
					item.ReferenceVideoSeconds += seconds
					if firstRefVideoSeconds <= 0 {
						firstRefVideoSeconds = seconds
					}
				}
			case "audio":
			default:
				item.ReferenceImages++
			}
		}
		for _, ext := range target.ExternalAssets {
			switch strings.ToLower(strings.TrimSpace(ext.Kind)) {
			case "video":
				item.ReferenceVideos++
				if ext.DurationMs > 0 {
					seconds := float64(ext.DurationMs) / 1000
					item.ReferenceVideoSeconds += seconds
					if firstRefVideoSeconds <= 0 {
						firstRefVideoSeconds = seconds
					}
				}
			case "audio":
			default:
				item.ReferenceImages++
			}
		}
		if target.Kind == "video" {
			item.Operation = estimateVideoOperation(target)
			if estimateSourceDurationOperation(item.Operation) && parsePositiveFiniteFloat(target.Parameters["seconds"]) <= 0 {
				sourceSeconds := estimateNodeDurationSeconds(nodes[target.NodeID])
				if sourceSeconds <= 0 {
					if fromID := dependencyString(dependencyMetadata(nodes[target.NodeID]), "generatedFromNodeId"); fromID != "" {
						sourceSeconds = estimateNodeDurationSeconds(nodes[fromID])
					}
				}
				if sourceSeconds <= 0 {
					sourceSeconds = firstRefVideoSeconds
				}
				if sourceSeconds > 0 {
					item.SourceDurationSeconds = sourceSeconds
				}
			}
		}
		if target.Kind == "audio" {
			item.Text = target.Prompt
		}
		result = append(result, item)
	}
	return result
}

func estimateVideoOperation(target GenerationTarget) string {
	if strings.TrimSpace(dependencyString(target.Metadata, "videoDraftTaskId")) != "" || strings.TrimSpace(target.Parameters["videoDraftTaskId"]) != "" {
		return "draft_to_final"
	}
	for _, candidate := range []string{
		dependencyString(target.Metadata, "videoEditOperation"),
		dependencyString(target.Metadata, "videoOperation"),
		target.Parameters["videoEditOperation"],
		target.Parameters["videoOperation"],
		target.Parameters["operation"],
	} {
		if normalized := normalizeEstimateOperation(candidate); normalized != "" {
			return normalized
		}
	}
	return ""
}

func estimateNodeDurationSeconds(node map[string]any) float64 {
	if node == nil {
		return 0
	}
	if ms, ok := digestFloat64(dependencyMetadata(node), "durationMs"); ok && ms > 0 {
		return ms / 1000
	}
	return 0
}

func estimateSourceDurationOperation(operation string) bool {
	switch operation {
	case "inpaint", "replace_element", "style_transfer", "draft_to_final":
		return true
	}
	return false
}

// estimateProductionTargetsReusingOrder reuses orderEstimate (including its
// authoritative server Summary) when productionTargets covers the exact same
// node set with identical normalized pricing targets, regardless of node order
// or non-pricing metadata layout differences. Otherwise it runs a full
// EstimateGenerationCost call so server Summary and provenance stay consistent.
func estimateProductionTargetsReusingOrder(
	domain Domain,
	nodes map[string]map[string]any,
	orderTargets []GenerationTarget,
	orderEstimate GenerationEstimate,
	productionTargets []GenerationTarget,
) GenerationEstimate {
	prodEstTargets := estimateGenerationTargets(nodes, productionTargets)
	if len(orderTargets) == 0 || len(orderTargets) != len(productionTargets) || len(orderEstimate.Items) != len(orderTargets) {
		return EstimateGenerationCost(domain, prodEstTargets)
	}
	var catalog *modelcatalog.CatalogResponse
	if reader, ok := domain.(ModelCatalogReader); ok {
		catalog, _ = reader.AgentModelCatalog()
	}
	type knownEstimate struct {
		channelID string
		shortKey  string
		request   pricing.Target
		estimate  pricing.Estimate
	}
	known := make(map[string]knownEstimate, len(orderTargets))
	orderEstTargets := estimateGenerationTargets(nodes, orderTargets)
	for i, target := range orderTargets {
		prep := prepareEstimateTarget(catalog, orderEstTargets[i])
		known[target.NodeID] = knownEstimate{
			channelID: prep.channelID,
			shortKey:  prep.shortKey,
			request:   prep.request,
			estimate:  orderEstimate.Items[i],
		}
	}
	items := make([]pricing.Estimate, len(productionTargets))
	seen := make(map[string]bool, len(productionTargets))
	for i, target := range productionTargets {
		if seen[target.NodeID] {
			return EstimateGenerationCost(domain, prodEstTargets)
		}
		seen[target.NodeID] = true
		prep := prepareEstimateTarget(catalog, prodEstTargets[i])
		prev, ok := known[target.NodeID]
		if !ok || prev.channelID != prep.channelID || prev.shortKey != prep.shortKey || prev.request != prep.request {
			return EstimateGenerationCost(domain, prodEstTargets)
		}
		items[i] = prev.estimate
	}
	return GenerationEstimate{Items: items, Summary: orderEstimate.Summary}
}
