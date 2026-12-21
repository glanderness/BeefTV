import { describe, expect, test } from "bun:test";

import {
    actorHeightForPreset,
    buildShotPrompts,
    compileDirectorSequence,
    compileDirectorStage,
    defaultStageSpec,
    normalizeDirectorStageSpec,
    sampleActorAtTime,
    sampleCameraAtSequenceTime,
    sampleCameraAtTime,
    templatePropsFor,
} from "@/lib/director-v2/compiler";

describe("director-v2 compiler", () => {
    test("defaultStageSpec uses cloud reconstruction by default and initializes shot-1", () => {
        const spec = defaultStageSpec("街头对峙");
        expect(spec.version).toBe(2);
        expect(spec.title).toBe("街头对峙");
        expect(spec.stage.reconstructionMode).toBe("cloud");
        expect(spec.stage.actorStyle).toBe("capsule");
        expect(spec.stage.kind).toBe("template");
        expect(spec.activeShotId).toBe("shot-1");
        expect(spec.shots).toHaveLength(1);
    });

    test("compileDirectorStage separates overlapping actors and emits info warning", () => {
        const spec = defaultStageSpec("重叠测试");
        spec.cast = [
            { id: "a", name: "女主", colorTag: "red", bodyPreset: "standard_female", position: [0, 0, 0], facing: "camera", pose: "stand" },
            { id: "b", name: "男主", colorTag: "blue", bodyPreset: "broad", position: [0.1, 0, 0], facing: "actor:a", pose: "ready" },
        ];
        const compiled = compileDirectorStage(spec);
        expect(compiled.warnings.some((w) => w.code === "actor_separated")).toBe(true);
        const dx = compiled.cast[1].position[0] - compiled.cast[0].position[0];
        const dz = compiled.cast[1].position[2] - compiled.cast[0].position[2];
        expect(Math.hypot(dx, dz)).toBeGreaterThanOrEqual(0.6);
        expect(compiled.cast[0].heightM).toBe(actorHeightForPreset("standard_female"));
        expect(compiled.cast[1].heightM).toBe(actorHeightForPreset("broad"));
    });

    test("dolly_in camera moves closer to target across duration", () => {
        const spec = normalizeDirectorStageSpec({
            ...defaultStageSpec(),
            cast: [{ id: "hero", name: "主角", colorTag: "amber", bodyPreset: "standard_male", position: [0, 0, 0], facing: "camera", pose: "stand" }],
            shots: [{ id: "shot-1", name: "推进", durationSec: 4, fps: 24, shotSize: "wide", angle: "eye_level", focalLengthMm: 35, cameraMove: "dolly_in" }],
        });
        const compiled = compileDirectorStage(spec);
        expect(compiled.activeShot.samples.length).toBeGreaterThan(10);
        const startDist = compiled.activeShot.startCam.position[2];
        const endDist = compiled.activeShot.endCam.position[2];
        expect(endDist).toBeLessThan(startDist);

        const mid = sampleCameraAtTime(compiled.activeShot, 2);
        expect(mid.position[2]).toBeLessThan(startDist);
        expect(mid.position[2]).toBeGreaterThan(endDist);
    });

    test("buildShotPrompts formats hero frame and video motion prompts", () => {
        const spec = defaultStageSpec("咖啡馆对话");
        spec.stage.templateId = "cafe_interior";
        spec.stage.sourceImageTitle = "实景咖啡厅";
        spec.props = templatePropsFor("cafe_interior");
        spec.cast = [{ id: "c1", name: "林雾", colorTag: "emerald", bodyPreset: "standard_female", position: [0, 0, 0], facing: "camera", pose: "sit" }];
        const prompts = buildShotPrompts(spec);
        expect(prompts.heroFramePrompt).toContain("实景咖啡厅");
        expect(prompts.heroFramePrompt).toContain("林雾");
        expect(prompts.videoMotionPrompt).toContain("以精修首帧锁定人物/主体外观、服装涂装与场景美术");
        expect(prompts.videoMotionPrompt).toContain("绿色色块胶囊替换为「林雾」");
        expect(spec.props.length).toBeGreaterThan(2);
    });

    test("sampleActorAtTime interpolates moveTo trajectory and walking phase", () => {
        const spec = normalizeDirectorStageSpec({
            ...defaultStageSpec(),
            cast: [
                {
                    id: "walker",
                    name: "行者",
                    colorTag: "blue",
                    bodyPreset: "standard_male",
                    position: [0, 0, 0],
                    facing: "camera",
                    pose: "walk",
                    moveTo: { position: [2, 0, -2], startSec: 1, endSec: 4 },
                },
            ],
        });
        const compiled = compileDirectorStage(spec);
        const actor = compiled.cast[0];
        const before = sampleActorAtTime(actor, 0.5);
        expect(before.isMoving).toBe(false);
        expect(before.position).toEqual([0, 0, 0]);

        const mid = sampleActorAtTime(actor, 2.5);
        expect(mid.isMoving).toBe(true);
        expect(mid.position[0]).toBeCloseTo(1, 2);
        expect(mid.position[2]).toBeCloseTo(-1, 2);
        expect(mid.walkPhase).toBeGreaterThan(0);

        const after = sampleActorAtTime(actor, 4.5);
        expect(after.isMoving).toBe(false);
        expect(after.position).toEqual([2, 0, -2]);
    });

    test("focal-adaptive over_shoulder avoids false occlusion while inline blocker warns", () => {
        const cleanSpec = normalizeDirectorStageSpec({
            ...defaultStageSpec(),
            cast: [
                { id: "hero", name: "主角", colorTag: "red", bodyPreset: "standard_female", position: [0, 0, -0.8], facing: "actor:other", pose: "talk" },
                { id: "other", name: "搭档", colorTag: "blue", bodyPreset: "standard_male", position: [0, 0, 0.8], facing: "actor:hero", pose: "talk" },
            ],
            shots: [{ id: "shot-1", name: "过肩", durationSec: 5, shotSize: "medium_close", angle: "over_shoulder", subjectId: "hero", overShoulderActorId: "other", focalLengthMm: 50, cameraMove: "static" }],
        });
        const ots = compileDirectorStage(cleanSpec);
        expect(ots.warnings.some((w) => w.code === "foreground_occlusion")).toBe(false);

        const blockedSpec = normalizeDirectorStageSpec({
            ...defaultStageSpec(),
            cast: [
                { id: "hero", name: "主角", colorTag: "red", bodyPreset: "standard_male", position: [0, 0, 0], facing: "camera", pose: "stand" },
                { id: "blocker", name: "路人", colorTag: "slate", bodyPreset: "standard_male", position: [0.05, 0, 1.4], facing: "camera", pose: "stand" },
            ],
            shots: [{ id: "shot-1", name: "正面", durationSec: 5, shotSize: "medium", angle: "eye_level", subjectId: "hero", focalLengthMm: 35, cameraMove: "static" }],
        });
        const blocked = compileDirectorStage(blockedSpec);
        expect(blocked.warnings.some((w) => w.code === "foreground_occlusion" && w.actorId === "blocker")).toBe(true);
    });

    test("compileDirectorSequence concatenates 3 shots with true overhead bird_eye, rear_chase, and cameraOverride", () => {
        const spec = normalizeDirectorStageSpec({
            ...defaultStageSpec("三机位追逐"),
            stage: { kind: "template", templateId: "city_crosswalk", reconstructionMode: "cloud" },
            props: templatePropsFor("city_crosswalk"),
            cast: [
                {
                    id: "suspect",
                    name: "白衣嫌疑人",
                    colorTag: "slate",
                    bodyPreset: "slim",
                    position: [0, 0, 8],
                    facing: "back",
                    pose: "run",
                    moveTo: { position: [0, 0, -10], startSec: 0, endSec: 8 },
                },
            ],
            shots: [
                { id: "s1", name: "背后跟追", durationSec: 3, shotSize: "wide", angle: "rear_chase", subjectId: "suspect", cameraMove: "rear_chase", followSubject: true },
                { id: "s2", name: "垂直俯拍", durationSec: 2, shotSize: "wide", angle: "bird_eye", subjectId: "suspect", cameraMove: "static" },
                { id: "s3", name: "侧跟拍", durationSec: 3, shotSize: "full", angle: "low_side_track", subjectId: "suspect", cameraMove: "low_side_track", followSubject: true, cameraOverride: { position: [6.5, 0.8, 0], target: [0, 1.0, 0], fovDeg: 45 } },
            ],
        });
        expect(spec.props.some((p) => p.preset === "crosswalk" && p.shape === "box")).toBe(true);
        const seq = compileDirectorSequence(spec);
        expect(seq.totalDurationSec).toBe(8);
        expect(seq.sequence).toHaveLength(3);

        const c1a = sampleCameraAtSequenceTime(seq, 0.2);
        const c1b = sampleCameraAtSequenceTime(seq, 2.5);
        expect(c1b.position[2]).toBeLessThan(c1a.position[2]);

        const c2 = sampleCameraAtSequenceTime(seq, 4.0);
        expect(c2.position[1]).toBeGreaterThanOrEqual(12);
        expect(Math.abs(c2.position[0] - c2.target[0])).toBeLessThan(0.5);

        const c3 = sampleCameraAtSequenceTime(seq, 5.1);
        expect(c3.fovDeg).toBe(45);
        expect(c3.position[1]).toBeCloseTo(0.8, 1);

        const singlePrompt = buildShotPrompts(spec, "s1", false);
        expect(singlePrompt.videoMotionPrompt).not.toContain("垂直俯拍");
        const seqPrompt = buildShotPrompts(spec, "s1", true);
        expect(seqPrompt.videoMotionPrompt).toContain("0.0s-3.0s 背后跟追");
        expect(seqPrompt.videoMotionPrompt).toContain("3.0s-5.0s 垂直俯拍");
    });
});
