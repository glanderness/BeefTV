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

    test("supports dolly_zoom, whip_pan, fpv_dive, orbit_360, cameraKeyframes, and actor jump arcs/waypoints", () => {
        const spec = normalizeDirectorStageSpec({
            ...defaultStageSpec("高阶运镜与腾空路径"),
            cast: [
                {
                    id: "hero",
                    name: "主角",
                    colorTag: "blue",
                    position: [-2, 0, 0],
                    elevationM: 0,
                    pose: "run",
                    waypoints: [
                        { position: [0, 0, 0], startSec: 0, endSec: 2, style: "linear" },
                        { position: [2, 0, 0], startSec: 2, endSec: 4, peakHeightM: 1.5, elevationM: 0.8 },
                    ],
                },
                {
                    id: "balcony",
                    name: "楼上角色",
                    colorTag: "red",
                    position: [-2, 0, 0],
                    elevationM: 2.5,
                    pose: "stand",
                },
            ],
            shots: [
                { id: "dz", name: "变焦", durationSec: 4, shotSize: "medium", angle: "eye_level", subjectId: "hero", focalLengthMm: 35, cameraMove: "dolly_zoom" },
                { id: "fpv", name: "俯冲", durationSec: 4, shotSize: "medium", angle: "eye_level", subjectId: "hero", focalLengthMm: 24, cameraMove: "fpv_dive" },
                { id: "wp", name: "甩镜", durationSec: 3, shotSize: "medium", angle: "eye_level", subjectId: "hero", focalLengthMm: 35, cameraMove: "whip_pan" },
                { id: "o360", name: "360", durationSec: 4, shotSize: "full", angle: "eye_level", subjectId: "hero", focalLengthMm: 35, cameraMove: "orbit_360" },
                {
                    id: "kf",
                    name: "关键帧",
                    durationSec: 4,
                    shotSize: "medium",
                    angle: "eye_level",
                    subjectId: "hero",
                    focalLengthMm: 35,
                    cameraMove: "static",
                    cameraKeyframes: [
                        { timeSec: 0, position: [0, 4, 6], target: [0, 1, 0], fovDeg: 60, rollDeg: -10, easing: "linear" },
                        { timeSec: 2, position: [3, 2, 3], target: [0, 1.2, 0], fovDeg: 45, rollDeg: 8, easing: "snap" },
                        { timeSec: 4, position: [0, 1.3, 1.5], target: [0, 1.4, 0], fovDeg: 32, rollDeg: 0, easing: "ease_out" },
                    ],
                },
            ],
        });

        const dz = compileDirectorStage(spec, "dz");
        // Vertically separated actors are not horizontally pushed apart.
        expect(dz.cast[0].position[0]).toBeCloseTo(dz.cast[1].position[0], 3);
        expect(dz.cast[1].position[1]).toBe(2.5);
        expect(dz.activeShot.endCam.fovDeg).toBeLessThan(dz.activeShot.startCam.fovDeg);

        const midPose = sampleActorAtTime(dz.cast[0], 3);
        expect(midPose.position[1]).toBeCloseTo(1.9, 1);
        const endPose = sampleActorAtTime(dz.cast[0], 4.5);
        expect(endPose.position).toEqual([2, 0.8, 0]);

        const fpv = compileDirectorStage(spec, "fpv").activeShot;
        expect(fpv.startCam.position[1]).toBeGreaterThan(fpv.endCam.position[1] + 2);

        const wp = compileDirectorStage(spec, "wp").activeShot;
        expect(Math.abs(wp.startCam.target[0] - wp.endCam.target[0])).toBeGreaterThan(1);

        const o360 = compileDirectorStage(spec, "o360").activeShot;
        expect(Math.hypot(o360.endCam.position[0] - o360.startCam.position[0], o360.endCam.position[2] - o360.startCam.position[2])).toBeLessThan(0.05);

        const kf = compileDirectorStage(spec, "kf").activeShot;
        expect(kf.startCam.fovDeg).toBe(60);
        expect(kf.endCam.fovDeg).toBe(32);
        expect(kf.startCam.rollDeg).toBe(-10);
        expect(buildShotPrompts(spec, "kf").videoMotionPrompt).toContain("自定义多段关键帧复合运镜");

        // Group framing parity with Go: empty subjectId with 2+ actors auto-centers on group centroid and orients camera perpendicular to actor axis.
        const groupSpec = normalizeDirectorStageSpec({
            ...defaultStageSpec("双人自动居中"),
            cast: [
                { id: "a", name: "左角色", colorTag: "blue", position: [-2, 0, -1], elevationM: 2.0, facing: "actor:b", pose: "stand" },
                { id: "b", name: "右角色", colorTag: "red", position: [2, 0, -1], elevationM: 2.0, facing: "actor:a", pose: "stand" },
            ],
            shots: [{ id: "g1", name: "双人环绕", durationSec: 4, shotSize: "full", angle: "eye_level", focalLengthMm: 35, cameraMove: "orbit_360" }],
        });
        const grp = compileDirectorStage(groupSpec, "g1");
        expect(Math.abs(grp.activeShot.startCam.target[0])).toBeLessThan(0.05);
        expect(grp.activeShot.startCam.target[1]).toBeGreaterThan(3.0);
        expect(grp.activeShot.startCam.position[2]).toBeGreaterThan(-1);

        // Z-axis two actors: perpendicular camera sits along X (not stacking them along Z).
        const zGroupSpec = normalizeDirectorStageSpec({
            ...defaultStageSpec("纵轴双人"),
            cast: [
                { id: "a", name: "前", colorTag: "blue", position: [0, 0, -2], facing: "actor:b", pose: "stand" },
                { id: "b", name: "后", colorTag: "red", position: [0, 0, 2], facing: "actor:a", pose: "stand" },
            ],
            shots: [{ id: "g2", name: "侧拍双人", durationSec: 4, shotSize: "full", angle: "eye_level", focalLengthMm: 35, cameraMove: "static" }],
        });
        const zGrp = compileDirectorStage(zGroupSpec, "g2");
        expect(Math.abs(zGrp.activeShot.startCam.position[0])).toBeGreaterThan(2.0);

        // Keyframe 0-value coordinates preserved (not overwritten by truthy || fallbacks) & NaN/Inf sanitized.
        const edgeKfSpec = normalizeDirectorStageSpec({
            ...defaultStageSpec("零值与异常值"),
            shots: [
                {
                    id: "ekf",
                    name: "零值关键帧",
                    durationSec: 4,
                    shotSize: "medium",
                    angle: "eye_level",
                    focalLengthMm: 35,
                    cameraMove: "static",
                    cameraKeyframes: [
                        { timeSec: 0, position: [0, 0, 3], target: [0, 0, 0], fovDeg: 50, rollDeg: 0, easing: "linear" },
                        { timeSec: 4, position: [Infinity, NaN, 2], target: [0, 0, 0], fovDeg: NaN, rollDeg: 0, easing: "SNAP" as never },
                    ],
                },
            ],
        });
        const ekf = compileDirectorStage(edgeKfSpec, "ekf").activeShot;
        expect(ekf.startCam.position[1]).toBeCloseTo(0.15, 2);
        expect(ekf.startCam.target[1]).toBe(0);
        expect(Number.isFinite(ekf.endCam.position[0])).toBe(true);
        expect(Number.isFinite(ekf.endCam.fovDeg)).toBe(true);
    });

    test("enforces 180-degree half-plane continuity, dynamic actor facing, Cinemachine jump framing, and upright fpv_dive", () => {
        const spec = normalizeDirectorStageSpec({
            ...defaultStageSpec("连贯轴线与动态朝向回归"),
            cast: [
                {
                    id: "hero",
                    name: "主角",
                    colorTag: "blue",
                    position: [-1.8, 0, 0],
                    facing: "actor:rival",
                    pose: "fight_guard",
                    waypoints: [
                        { position: [-0.7, 0, 0], startSec: 0, endSec: 4 },
                        { position: [0.4, 0, 0], startSec: 4, endSec: 7.5, peakHeightM: 1.45 },
                        { position: [-0.6, 0, 0], startSec: 8, endSec: 11 },
                    ],
                },
                {
                    id: "rival",
                    name: "对手",
                    colorTag: "red",
                    position: [1.8, 0, 0],
                    facing: "actor:hero",
                    pose: "fight_guard",
                    waypoints: [
                        { position: [0.8, 0, 0], startSec: 0, endSec: 4 },
                        { position: [1.0, 0, 0], startSec: 4, endSec: 7.5 },
                    ],
                },
            ],
            shots: [
                { id: "s1", name: "俯冲建立", durationSec: 4, shotSize: "wide", angle: "eye_level", cameraMove: "fpv_dive", focalLengthMm: 28 },
                { id: "s2", name: "环绕腾空", durationSec: 4, shotSize: "full", angle: "eye_level", cameraMove: "orbit_360", focalLengthMm: 35 },
                { id: "s3", name: "甩镜近战", durationSec: 3, shotSize: "medium", angle: "eye_level", cameraMove: "whip_pan", focalLengthMm: 45 },
                { id: "s4", name: "主角变焦", durationSec: 4, shotSize: "medium_close", angle: "eye_level", subjectId: "hero", cameraMove: "dolly_zoom", focalLengthMm: 50 },
            ],
        });

        const seq = compileDirectorSequence(spec);
        expect(seq.sequence).toHaveLength(4);

        // 1. fpv_dive starts & ends strictly upright (roll === 0), mid-arc bank <= 4 deg.
        const s1 = seq.sequence![0].compiled;
        expect(s1.startCam.rollDeg).toBe(0);
        expect(s1.endCam.rollDeg).toBe(0);
        expect(Math.abs(s1.midCam.rollDeg)).toBeLessThanOrEqual(4);

        // 2. Dynamic actor:rival facing never flips backwards (-90 deg) when stepping back left!
        const heroBackstep = sampleActorAtTime(seq.cast[0], 9.5, seq.cast);
        const heroSettled = sampleActorAtTime(seq.cast[0], 12.0, seq.cast);
        expect(heroBackstep.yawDeg).toBeGreaterThan(60);
        expect(heroSettled.yawDeg).toBeGreaterThan(60);

        // 3. Cinemachine vertical bounding box raises targetY & pulls back so jumping actor stays framed.
        const s2 = seq.sequence![1].compiled;
        expect(s2.startCam.target[1]).toBeGreaterThan(1.5);
        expect(s2.startCam.position[2]).toBeGreaterThan(4.5);

        // 4. whip_pan moves immediately without static empty-wall hold and settles by midpoint.
        const s3 = seq.sequence![2].compiled;
        expect(s3.samples[0].target[0]).not.toBe(s3.samples[3].target[0]);
        expect(Math.abs(s3.midCam.target[0] - s3.endCam.target[0])).toBeLessThan(0.05);

        // 5. 180-degree half-plane preserved on s4 single-subject cut (stays on +Z side, no axis_180_crossed warning).
        const s4 = seq.sequence![3].compiled;
        expect(s4.startCam.position[2]).toBeGreaterThan(0.4);
        expect(seq.warnings.some((w) => w.code === "axis_180_crossed")).toBe(false);

        // 6. Explicit opposite-side override emits axis_180_crossed warning.
        const crossed = compileDirectorSequence({
            ...spec,
            shots: spec.shots.map((sh) =>
                sh.id === "s4"
                    ? { ...sh, cameraOverride: { position: [-0.6, 1.4, -3.5], target: [-0.6, 1.3, 0], fovDeg: 40 } }
                    : sh,
            ),
        });
        expect(crossed.warnings.some((w) => w.code === "axis_180_crossed")).toBe(true);
    });

    test("scopes subject_head_cropped (no OTS/off-screen false positives), checks segment 2+, and matches actor:Name parity", () => {
        // 1. OTS foreground actor & off-screen bystander must not falsely trigger subject_head_cropped.
        const otsSpec = defaultStageSpec("过肩不误报");
        otsSpec.cast = [
            { id: "a1", name: "主讲", colorTag: "blue", bodyPreset: "standard_male", position: [0, 0, -2], facing: "actor: 前景肩 ", pose: "stand" },
            { id: "a2", name: "前景肩", colorTag: "red", bodyPreset: "standard_male", position: [0, 0, 0], facing: "actor:a1", pose: "stand" },
        ];
        otsSpec.shots = [
            { id: "s1", name: "过肩", durationSec: 4, shotSize: "medium", angle: "over_shoulder", subjectId: "a1", overShoulderActorId: "a2", cameraMove: "static", focalLengthMm: 50 },
        ];
        const otsOut = compileDirectorStage(otsSpec, "s1");
        expect(otsOut.warnings.some((w) => w.code === "subject_head_cropped")).toBe(false);
        // Verify actor:Name trim parity in resolveActorYaw (a1 faces +Z toward a2 at [0,0,0] -> yaw ~ 0 deg).
        expect(Math.abs(otsOut.cast[0].yawDeg)).toBeLessThan(1);

        // 2. Segment 2 explicit tight override cropping a jumping actor emits subject_head_cropped.
        const seqSpec = defaultStageSpec("二镜切头检出");
        seqSpec.cast = [
            {
                id: "hero",
                name: "武者",
                colorTag: "blue",
                bodyPreset: "standard_male",
                position: [0, 0, 0],
                facing: "camera",
                pose: "fight",
                waypoints: [{ position: [0, 0, 0], startSec: 3.0, endSec: 5.0, peakHeightM: 2.0 }],
            },
        ];
        seqSpec.shots = [
            { id: "s1", name: "起势", durationSec: 3, shotSize: "wide", angle: "eye_level", subjectId: "hero", cameraMove: "static", focalLengthMm: 35 },
            {
                id: "s2",
                name: "紧框跳跃",
                durationSec: 3,
                shotSize: "medium",
                angle: "eye_level",
                subjectId: "hero",
                cameraMove: "static",
                focalLengthMm: 50,
                cameraOverride: { position: [0, 1.2, 2.2], target: [0, 1.1, 0], fovDeg: 35 },
            },
        ];
        const seqOut = compileDirectorSequence(seqSpec);
        expect(seqOut.warnings.some((w) => w.code === "subject_head_cropped" && w.actorId === "hero")).toBe(true);
    });
});
