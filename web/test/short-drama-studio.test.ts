import { describe, expect, test } from "bun:test";

import { newCanvasMediaGeneratorMetadata } from "@/lib/canvas/canvas-generation-config";
import { defaultConfig } from "@/stores/use-config-store";
import {
    SHORT_DRAMA_SAMPLE_SCRIPT,
    buildDramaAgentActionPrompt,
    computeEpisodeProgress,
    detectScriptPitfalls,
    diagnoseOpeningHook,
    findStaleShots,
    getWorkflowStepTransitionPlan,
    recommendModelForShot,
    splitScriptToShots,
} from "@/pages/studio/short-drama/drama-diagnostics";
import type { ProjectDetail } from "@/services/api/projects";

describe("short drama studio diagnostics", () => {
    test("diagnoseOpeningHook passes for sample short drama script and warns for flat exposition", () => {
        const sampleDiag = diagnoseOpeningHook(SHORT_DRAMA_SAMPLE_SCRIPT);
        expect(sampleDiag.passed).toBe(true);
        expect(sampleDiag.score).toBeGreaterThanOrEqual(80);
        expect(sampleDiag.issues).toEqual([]);

        const flatScript = "清晨的阳光洒在安静的小区街道上，主角慢慢走出单元门，准备去附近的公园散步。";
        const flatDiag = diagnoseOpeningHook(flatScript);
        expect(flatDiag.passed).toBe(false);
        expect(flatDiag.issues.length).toBeGreaterThan(0);
        expect(flatDiag.suggestions.length).toBeGreaterThan(0);

        const rewritten = flatDiag.suggestions[0].apply(flatScript);
        const rechecked = diagnoseOpeningHook(rewritten);
        expect(rechecked.passed).toBe(true);
        expect(rechecked.score).toBeGreaterThan(flatDiag.score);
    });

    test("detectScriptPitfalls identifies AI video pitfalls and auto-fixes them", () => {
        const riskyScript = [
            "沈清：你别走！顾沉：我不走！众人纷纷说真假难辨。",
            "手机屏幕上显示着密密麻麻的聊天记录和一整页合同条款全文。",
            "女主对着镜子倒影整理衣领，然后推门冲进走廊踢翻桌子再拔枪转身跑出。",
        ].join("\n");

        const findings = detectScriptPitfalls(riskyScript);
        const keys = findings.map((item) => item.pitfallKey);
        expect(keys).toContain("multi_speaker");
        expect(keys).toContain("tiny_text");
        expect(keys).toContain("mirror_reflection");
        expect(keys).toContain("multi_action");

        const tinyFinding = findings.find((item) => item.pitfallKey === "tiny_text");
        expect(tinyFinding).toBeDefined();
        const fixedTinyScript = tinyFinding!.applyFix(riskyScript);
        const afterFixKeys = detectScriptPitfalls(fixedTinyScript).map((item) => item.pitfallKey);
        expect(afterFixKeys).not.toContain("tiny_text");
    });

    test("splitScriptToShots generates structured shots matching target duration bounds", () => {
        const shots30 = splitScriptToShots(SHORT_DRAMA_SAMPLE_SCRIPT, 30);
        expect(shots30.length).toBe(4);
        const totalMs = shots30.reduce((sum, item) => sum + item.durationMs, 0);
        expect(totalMs).toBe(30_000);
        expect(shots30[0].shotSize).toBe("特写");
        expect(shots30[0].dialogue).toContain("顾沉");
        expect(shots30[0].imagePrompt.length).toBeGreaterThan(10);
        expect(shots30[0].videoPrompt.length).toBeGreaterThan(10);

        const singleParagraph = "沈清推门进入宴会厅。顾沉冷笑抬头看她。众人瞬间安静下来。沈清把文件摔在桌上。";
        const paragraphShots = splitScriptToShots(singleParagraph, 15);
        expect(paragraphShots.length).toBe(4);
        for (const shot of paragraphShots) {
            expect(shot.durationMs).toBeGreaterThanOrEqual(2000);
            expect(shot.durationMs).toBeLessThanOrEqual(8000);
        }
    });

    test("findStaleShots detects character version drift and stale artifacts", () => {
        const detailSlice: Pick<ProjectDetail, "assets" | "shots" | "shotReferences" | "shotArtifacts"> = {
            assets: [
                {
                    id: "asset-hero",
                    title: "沈清",
                    mediaType: "image",
                    category: "character",
                    status: "confirmed",
                    primaryVersionId: "ver-2",
                    versionCount: 2,
                    usages: [],
                    position: 0,
                    updatedAt: "2026-12-15T00:00:00Z",
                    character: {
                        versionId: "ver-2",
                        version: 2,
                        definition: { costumeKeywords: "黑色大衣" },
                        representations: [],
                        visualStatus: "partial",
                        voiceStatus: "missing",
                    },
                },
            ],
            shots: [
                {
                    id: "shot-1",
                    projectId: "proj-1",
                    unitId: "unit-1",
                    title: "镜1·开场",
                    description: "雨夜特写",
                    position: 0,
                    durationMs: 4000,
                    status: "draft",
                    createdAt: "2026-12-15T00:00:00Z",
                    updatedAt: "2026-12-15T00:00:00Z",
                },
                {
                    id: "shot-2",
                    projectId: "proj-1",
                    unitId: "unit-1",
                    title: "镜2·对峙",
                    description: "大厅对峙",
                    position: 1,
                    durationMs: 4000,
                    status: "draft",
                    createdAt: "2026-12-15T00:00:00Z",
                    updatedAt: "2026-12-15T00:00:00Z",
                },
            ],
            shotReferences: [
                {
                    id: "ref-1",
                    shotId: "shot-1",
                    assetVersionId: "ver-1",
                    role: "reference",
                    status: "linked",
                    createdAt: "2026-12-15T00:00:00Z",
                    referencedVersion: {
                        id: "ver-1",
                        assetId: "asset-hero",
                        version: 1,
                        representations: [],
                    },
                },
                {
                    id: "ref-2",
                    shotId: "shot-2",
                    assetVersionId: "ver-2",
                    role: "reference",
                    status: "linked",
                    createdAt: "2026-12-15T00:00:00Z",
                    referencedVersion: {
                        id: "ver-2",
                        assetId: "asset-hero",
                        version: 2,
                        representations: [],
                    },
                },
            ],
            shotArtifacts: [
                {
                    id: "art-2",
                    projectId: "proj-1",
                    unitId: "unit-1",
                    shotId: "shot-2",
                    type: "start_frame",
                    version: 1,
                    status: "stale",
                    selected: false,
                    metadataJson: "{}",
                    createdAt: "2026-12-15T00:00:00Z",
                    updatedAt: "2026-12-15T00:00:00Z",
                },
            ],
        };

        const report = findStaleShots(detailSlice);
        expect(report.affectedShotIds).toEqual(["shot-1", "shot-2"]);
        expect(report.staleArtifactCount).toBe(1);
        expect(report.staleShots[0].boundAssets[0].boundVersion).toBe(1);
        expect(report.staleShots[0].boundAssets[0].currentVersion).toBe(2);
    });

    test("recommendModelForShot returns PRD Table 5 model guidance", () => {
        expect(recommendModelForShot("routine_keyframe").primaryModel).toBe("gpt-image-2.5");
        expect(recommendModelForShot("hero_turnaround").primaryModel).toBe("gpt-image-2.6");
        expect(recommendModelForShot("transparent_layer").primaryModel).toBe("seedream-5.5");
        expect(recommendModelForShot("upscale_2x").primaryModel).toBe("flashvsr-plus-beeftv");
        expect(recommendModelForShot("replace_element").primaryModel).toBe("happywan");
        expect(recommendModelForShot("style_transfer").primaryModel).toBe("seedance-2.5-flash");
        expect(recommendModelForShot({ dialogue: "你是谁？" }).primaryModel).toBe("minimax-h3-beeftv");
        expect(recommendModelForShot({ action: "高潮武侠格斗劈砍" }).primaryModel).toBe("kling-4.0");
        expect(recommendModelForShot({ plotDescription: "空镜推远城市夜景" }).primaryModel).toBe("seedance-2.5");
    });

    test("computeEpisodeProgress summarizes units, characters, trials, and 1080p upscales", () => {
        const summary = computeEpisodeProgress({
            units: [
                {
                    id: "u1",
                    projectId: "p1",
                    kind: "episode",
                    title: "第 1 集",
                    sourceText: SHORT_DRAMA_SAMPLE_SCRIPT,
                    wordCount: 220,
                    status: "completed",
                    position: 0,
                    createdAt: "",
                    updatedAt: "",
                },
                {
                    id: "u2",
                    projectId: "p1",
                    kind: "episode",
                    title: "第 2 集",
                    sourceText: "",
                    wordCount: 0,
                    status: "draft",
                    position: 1,
                    createdAt: "",
                    updatedAt: "",
                },
            ],
            assets: [
                {
                    id: "a1",
                    title: "沈清",
                    mediaType: "image",
                    category: "character",
                    status: "confirmed",
                    versionCount: 1,
                    usages: [],
                    position: 0,
                    updatedAt: "",
                    character: {
                        versionId: "v1",
                        version: 1,
                        definition: {},
                        representations: [{ id: "r1", resourceId: "res-1", mediaType: "image", role: "primary" }],
                        visualStatus: "partial",
                        voiceStatus: "missing",
                    },
                },
            ],
            shots: [
                {
                    id: "s1",
                    projectId: "p1",
                    unitId: "u1",
                    title: "镜1",
                    description: "特写",
                    position: 0,
                    durationMs: 4000,
                    status: "ready",
                    createdAt: "",
                    updatedAt: "",
                },
                {
                    id: "s2",
                    projectId: "p1",
                    unitId: "u1",
                    title: "镜2",
                    description: "近景",
                    position: 1,
                    durationMs: 4000,
                    status: "completed",
                    createdAt: "",
                    updatedAt: "",
                },
            ],
            shotArtifacts: [
                {
                    id: "art1",
                    projectId: "p1",
                    unitId: "u1",
                    shotId: "s1",
                    type: "start_frame",
                    version: 1,
                    status: "ready",
                    selected: true,
                    metadataJson: "{}",
                    createdAt: "",
                    updatedAt: "",
                },
                {
                    id: "art2",
                    projectId: "p1",
                    unitId: "u1",
                    shotId: "s1",
                    type: "video",
                    version: 1,
                    status: "ready",
                    selected: true,
                    metadataJson: JSON.stringify({ resolution: "480p" }),
                    createdAt: "",
                    updatedAt: "",
                },
                {
                    id: "art3",
                    projectId: "p1",
                    unitId: "u1",
                    shotId: "s2",
                    type: "video",
                    version: 1,
                    status: "ready",
                    selected: true,
                    metadataJson: JSON.stringify({ resolution: "1080p", quality: "2x" }),
                    createdAt: "",
                    updatedAt: "",
                },
            ],
        });

        expect(summary.totalUnits).toBe(2);
        expect(summary.scriptReadyUnits).toBe(1);
        expect(summary.deliveredUnits).toBe(1);
        expect(summary.characterCount).toBe(1);
        expect(summary.readyCharacters).toBe(1);
        expect(summary.totalShots).toBe(2);
        expect(summary.keyframeReadyShots).toBe(1);
        expect(summary.trial480pShots).toBe(2);
        expect(summary.upscaled1080pShots).toBe(1);
        expect(summary.completionPercent).toBeGreaterThan(0);

        const summaryOnly = computeEpisodeProgress({
            units: [
                {
                    id: "u-summary",
                    projectId: "p1",
                    parentUnitId: null,
                    kind: "episode",
                    title: "第1集（列表摘要）",
                    summary: "",
                    sourceText: "",
                    wordCount: 219,
                    position: 0,
                    status: "draft",
                    metadataJson: "{}",
                    createdAt: "",
                    updatedAt: "",
                },
            ],
            assets: [],
            shots: [],
            shotArtifacts: [],
        });
        expect(summaryOnly.scriptReadyUnits).toBe(1);
        expect(summaryOnly.perUnit[0]?.hasScript).toBe(true);
    });

    test("getWorkflowStepTransitionPlan returns valid backend transition chains", () => {
        expect(getWorkflowStepTransitionPlan("pending")).toEqual(["ready", "running", "completed"]);
        expect(getWorkflowStepTransitionPlan("ready")).toEqual(["running", "completed"]);
        expect(getWorkflowStepTransitionPlan("running")).toEqual(["completed"]);
        expect(getWorkflowStepTransitionPlan("review")).toEqual(["completed"]);
        expect(getWorkflowStepTransitionPlan("completed")).toEqual([]);
    });

    test("buildDramaAgentActionPrompt includes project context and plain-language guidance", () => {
        const preparePrompt = buildDramaAgentActionPrompt({
            kind: "prepare_drama",
            aspectRatio: "9:16",
            targetDurationSec: 30,
            qualityMode: "trial",
            ideaOrScript: "豪门女主婚礼现场反杀",
        });
        expect(preparePrompt).toContain("9:16");
        expect(preparePrompt).toContain("project.drama.upsert");
        expect(preparePrompt).toContain("project.character.lock");
        expect(preparePrompt).toContain("project.unit.shots_upsert");

        const keyframePrompt = buildDramaAgentActionPrompt({
            kind: "shot_keyframe",
            projectId: "p-1",
            projectName: "雨夜假面",
            unitId: "u-1",
            canvasId: "c-1",
            shotTitle: "SC.01 开场",
        });
        expect(keyframePrompt).toContain('projectId="p-1"');
        expect(keyframePrompt).toContain('canvasId="c-1"');
        expect(keyframePrompt).toContain("SC.01 开场");

        const precheckPrompt = buildDramaAgentActionPrompt({
            kind: "delivery_precheck",
            projectId: "p-1",
            unitId: "u-1",
        });
        expect(precheckPrompt).toContain("project.delivery.precheck");
        expect(precheckPrompt).toContain("-14 LUFS");

        const boardPrompt = buildDramaAgentActionPrompt({
            kind: "script_to_canvas_board",
            projectId: "p-1",
            unitId: "u-1",
            canvasId: "c-1",
        });
        expect(boardPrompt).toContain("canvas.script.prepare");
        expect(boardPrompt).toContain("canvas.edge.create");

        const deliverPrompt = buildDramaAgentActionPrompt({
            kind: "auto_deliver_episode",
            projectId: "p-1",
            unitId: "u-1",
            canvasId: "c-1",
        });
        expect(deliverPrompt).toContain("canvas.video.add_label");
        expect(deliverPrompt).toContain("canvas.timeline.update");
        expect(deliverPrompt).toContain("canvas.timeline.render");
    });

    test("newCanvasMediaGeneratorMetadata inherits linked short-drama aspect ratio", () => {
        const defaultMeta = newCanvasMediaGeneratorMetadata(defaultConfig, "video");
        expect(defaultMeta.size).toBe("16:9");

        const verticalMeta = newCanvasMediaGeneratorMetadata(defaultConfig, "video", {}, "9:16");
        expect(verticalMeta.size).toBe("9:16");
    });
});
