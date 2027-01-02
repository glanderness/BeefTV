import {
    clampNum,
    computeVerticalFramingEnvelope,
    finiteOr,
    inspectSequenceAxisWarnings,
    inspectShotHeadCropWarnings,
    normalizeKeyframeEasing,
    preserveAxisHalfPlaneDir,
    sampleCameraKeyframes,
    sampleCameraMoveFrame,
} from "./camera-motion";
import { angleLabel, COLOR_TAG_LABEL, moveLabel, poseLabel, shotSizeLabel, templateLabel } from "./presets";
import type {
    CameraKeyframe,
    CameraSample,
    CastMember,
    CastMove,
    CompiledCastMember,
    CompiledPrompts,
    CompiledSequenceSegment,
    CompiledShot,
    CompiledStage,
    CompiledWarning,
    DirectorShot,
    DirectorStageSpec,
    StageProp,
    Vec3,
} from "./types";

const DEFAULT_FPS = 24;
const DEFAULT_DURATION_SEC = 5;
export const DIRECTOR_MAX_DURATION_SEC = 45;
const DEFAULT_FOCAL_MM = 35;
const MIN_ACTOR_SEPARATION = 0.65;

export function actorHeightForPreset(preset?: string): number {
    switch (preset) {
        case "child":
            return 1.25;
        case "teen":
            return 1.58;
        case "standard_female":
        case "slim":
            return 1.66;
        case "broad":
        case "athletic":
            return 1.80;
        default:
            return 1.72;
    }
}

export function templatePropsFor(templateId: string): StageProp[] {
    switch (templateId) {
        case "living_room":
            return [
                { id: "prop-sofa", name: "主沙发", preset: "sofa", position: [0, 0, -1.6], scale: [2.2, 0.85, 0.9] },
                { id: "prop-table", name: "茶几", preset: "table", position: [0, 0, -0.35], scale: [1.2, 0.45, 0.65] },
                { id: "prop-wall", name: "后墙", preset: "wall", position: [0, 0, -3.2], scale: [7.0, 3.0, 0.2] },
            ];
        case "street_alley":
            return [
                { id: "prop-wall-l", name: "左侧街墙", preset: "wall", position: [-2.8, 0, 0], rotationY: 90, scale: [10, 4.2, 0.4] },
                { id: "prop-wall-r", name: "右侧街墙", preset: "wall", position: [2.8, 0, 0], rotationY: 90, scale: [10, 4.2, 0.4] },
                { id: "prop-crate", name: "街角箱体", preset: "crate", position: [-1.9, 0, -1.5], scale: [0.9, 0.9, 0.9] },
            ];
        case "cafe_interior":
            return [
                { id: "prop-table", name: "靠窗圆桌", preset: "table", position: [0, 0, 0], scale: [0.9, 0.72, 0.9] },
                { id: "prop-chair-l", name: "左椅", preset: "chair", position: [-0.95, 0, 0], rotationY: 90, scale: [0.52, 0.45, 0.52] },
                { id: "prop-chair-r", name: "右椅", preset: "chair", position: [0.95, 0, 0], rotationY: -90, scale: [0.52, 0.45, 0.52] },
                { id: "prop-counter", name: "吧台", preset: "counter", position: [0, 0, -2.8], scale: [3.6, 1.05, 0.8] },
            ];
        case "corridor":
            return [
                { id: "prop-wall-l", name: "左墙", preset: "wall", position: [-1.5, 0, 0], rotationY: 90, scale: [12, 3.2, 0.25] },
                { id: "prop-wall-r", name: "右墙", preset: "wall", position: [1.5, 0, 0], rotationY: 90, scale: [12, 3.2, 0.25] },
                { id: "prop-door", name: "尽头门框", preset: "doorframe", position: [0, 0, -5.0], scale: [1.2, 2.3, 0.2] },
            ];
        case "rooftop_plaza":
            return [
                { id: "prop-parapet", name: "天台女儿墙", preset: "wall", position: [0, 0, -4.0], scale: [9.0, 1.1, 0.3] },
                { id: "prop-pillar", name: "天台设施箱", preset: "crate", position: [-2.6, 0, -2.2], scale: [1.4, 1.6, 1.2] },
            ];
        case "city_crosswalk": {
            const props: StageProp[] = [
                { id: "road-ns", name: "南北主路", preset: "road", shape: "box", color: "#4b5563", position: [0, 0, 0], scale: [12, 0.04, 84] },
                { id: "road-ew", name: "东西横街", preset: "road", shape: "box", color: "#4b5563", position: [0, 0, 0], scale: [84, 0.035, 12] },
            ];
            for (const zCross of [-7.2, 7.2]) {
                for (let i = -4; i <= 4; i++) {
                    props.push({
                        id: `cw-ns-${zCross > 0 ? "s" : "n"}-${i + 4}`,
                        name: "斑马线",
                        preset: "crosswalk",
                        shape: "box",
                        color: "#f1f5f9",
                        position: [i * 1.1, 0, zCross],
                        scale: [0.46, 0.05, 2.6],
                    });
                }
            }
            for (const xCross of [-7.2, 7.2]) {
                for (let i = -4; i <= 4; i++) {
                    props.push({
                        id: `cw-ew-${xCross > 0 ? "e" : "w"}-${i + 4}`,
                        name: "斑马线",
                        preset: "crosswalk",
                        shape: "box",
                        color: "#f1f5f9",
                        position: [xCross, 0, i * 1.1],
                        scale: [2.6, 0.05, 0.46],
                    });
                }
            }
            for (const sign of [-1, 1]) {
                for (let i = 0; i < 6; i++) {
                    const d = sign * (12.0 + i * 4.6);
                    props.push(
                        { id: `dash-ns-${sign > 0 ? "s" : "n"}-${i}`, name: "道路虚线", preset: "crosswalk", shape: "box", color: "#e2e8f0", position: [0, 0, d], scale: [0.16, 0.05, 2.2] },
                        { id: `dash-ew-${sign > 0 ? "e" : "w"}-${i}`, name: "道路虚线", preset: "crosswalk", shape: "box", color: "#e2e8f0", position: [d, 0, 0], scale: [2.2, 0.05, 0.16] },
                    );
                }
            }
            const blocks: Array<[number, number, number, number, number, string]> = [
                [-14.5, -14.5, 12, 24, 12, "#b8c2ce"],
                [14.5, -14.5, 12, 28, 12, "#b8c2ce"],
                [-14.5, 14.5, 12, 20, 12, "#b8c2ce"],
                [14.5, 14.5, 12, 25, 12, "#b8c2ce"],
                [-14.5, -32.0, 12, 32, 16, "#c4cdd8"],
                [14.5, -32.0, 12, 34, 16, "#c4cdd8"],
            ];
            blocks.forEach(([x, z, sx, sy, sz, color], idx) => {
                props.push({
                    id: `bldg-${idx + 1}`,
                    name: `街区建筑 ${idx + 1}`,
                    preset: "building",
                    shape: "box",
                    color,
                    position: [x, 0, z],
                    scale: [sx, sy, sz],
                });
            });
            return props;
        }
        default:
            return [];
    }
}

export function defaultStageSpec(title = "3D 导演片场"): DirectorStageSpec {
    return {
        version: 2,
        title: title.trim() || "3D 导演片场",
        aspectRatio: "16:9",
        activeShotId: "shot-1",
        stage: {
            kind: "template",
            templateId: "empty_studio",
            reconstructionMode: "cloud",
            actorStyle: "capsule",
            lightingMood: "cinematic_neutral",
            stageScale: 1,
            fovDeg: 55,
            minDepthM: 0.2,
            maxDepthM: 80,
        },
        cast: [],
        props: [],
        shots: [
            {
                id: "shot-1",
                name: "镜 1",
                durationSec: DEFAULT_DURATION_SEC,
                fps: DEFAULT_FPS,
                shotSize: "medium",
                angle: "eye_level",
                focalLengthMm: DEFAULT_FOCAL_MM,
                cameraMove: "static",
            },
        ],
    };
}

function normalizeCastMove(mv: CastMove): CastMove {
    const startSec = Math.max(0, finiteOr(mv.startSec, 0));
    const rawEnd = finiteOr(mv.endSec, NaN);
    const endSec = Number.isFinite(rawEnd) && rawEnd > startSec ? Math.max(startSec + 0.2, rawEnd) : startSec + 3;
    const elevationM = clampNum(finiteOr(mv.elevationM, 0), 0, 20);
    return {
        ...mv,
        position: [finiteOr(mv.position?.[0], 0), elevationM, finiteOr(mv.position?.[2], 0)],
        startSec,
        endSec,
        peakHeightM: clampNum(finiteOr(mv.peakHeightM, 0), 0, 10),
        elevationM,
    };
}

export function normalizeDirectorStageSpec(raw?: Partial<DirectorStageSpec> | null, fallbackTitle?: string): DirectorStageSpec {
    const base = defaultStageSpec(raw?.title || fallbackTitle);
    if (!raw) return base;
    const stageKind = raw.stage?.kind === "metric_3d" || raw.stage?.kind === "depth_mesh" ? raw.stage.kind : "template";
    const cast: CastMember[] = (raw.cast || []).map((m, idx) => {
        const elevationM = clampNum(Number(m.elevationM || 0), 0, 20);
        const waypoints = Array.isArray(m.waypoints) && m.waypoints.length
            ? m.waypoints.map(normalizeCastMove).sort((a, b) => a.startSec - b.startSec)
            : undefined;
        return {
            ...m,
            id: m.id?.trim() || `actor-${idx + 1}`,
            name: m.name?.trim() || `角色 ${idx + 1}`,
            colorTag: m.colorTag || ["red", "blue", "amber", "emerald", "violet", "slate"][idx % 6],
            bodyPreset: m.bodyPreset || "standard_male",
            pose: m.pose || "stand",
            facing: m.facing || "camera",
            elevationM,
            position: [finiteOr(m.position?.[0], 0), elevationM, finiteOr(m.position?.[2], 0)],
            moveTo: m.moveTo ? normalizeCastMove(m.moveTo) : undefined,
            waypoints,
        };
    });
    const shots: DirectorShot[] = (raw.shots && raw.shots.length ? raw.shots : base.shots).map((s, idx) => {
        const rawDur = finiteOr(s.durationSec, NaN);
        const durationSec = Number.isFinite(rawDur) && rawDur > 0 && rawDur <= DIRECTOR_MAX_DURATION_SEC ? rawDur : DEFAULT_DURATION_SEC;
        const rawFocal = finiteOr(s.focalLengthMm, NaN);
        const focalLengthMm = Number.isFinite(rawFocal) && rawFocal >= 14 && rawFocal <= 200 ? rawFocal : DEFAULT_FOCAL_MM;
        const defaultFov = focalToFovDeg(focalLengthMm);
        const cameraKeyframes: CameraKeyframe[] | undefined =
            Array.isArray(s.cameraKeyframes) && s.cameraKeyframes.length
                ? s.cameraKeyframes
                      .map((kf) => {
                          const rawFov = finiteOr(kf.fovDeg, NaN);
                          return {
                              timeSec: clampNum(finiteOr(kf.timeSec, 0), 0, durationSec),
                              position: [
                                  finiteOr(kf.position?.[0], 0),
                                  Math.max(0.15, finiteOr(kf.position?.[1], 1.5)),
                                  finiteOr(kf.position?.[2], 0),
                              ] as Vec3,
                              target: [finiteOr(kf.target?.[0], 0), finiteOr(kf.target?.[1], 1), finiteOr(kf.target?.[2], 0)] as Vec3,
                              fovDeg: Number.isFinite(rawFov) && rawFov > 0 ? clampNum(rawFov, 15, 100) : defaultFov,
                              rollDeg: clampNum(finiteOr(kf.rollDeg, 0), -45, 45),
                              easing: normalizeKeyframeEasing(kf.easing),
                          };
                      })
                      .sort((a, b) => a.timeSec - b.timeSec)
                : undefined;
        return {
            ...s,
            id: s.id?.trim() || `shot-${idx + 1}`,
            name: s.name?.trim() || `镜 ${idx + 1}`,
            durationSec,
            fps: s.fps && s.fps > 0 ? s.fps : DEFAULT_FPS,
            shotSize: s.shotSize || "medium",
            angle: s.angle || "eye_level",
            focalLengthMm,
            cameraMove: s.cameraMove || "static",
            cameraKeyframes,
        };
    });
    const activeShotId = shots.some((s) => s.id === raw.activeShotId) ? raw.activeShotId! : shots[0].id;
    return {
        version: 2,
        title: raw.title?.trim() || base.title,
        aspectRatio: raw.aspectRatio?.trim() || "16:9",
        activeShotId,
        stage: {
            ...base.stage,
            ...raw.stage,
            kind: stageKind,
            reconstructionMode: raw.stage?.reconstructionMode === "local" ? "local" : "cloud",
            actorStyle: raw.stage?.actorStyle === "mannequin" ? "mannequin" : "capsule",
        },
        cast,
        props: (raw.props || []).map((p, idx) => ({
            ...p,
            id: p.id?.trim() || `prop-${idx + 1}`,
            position: [Number(p.position?.[0] || 0), Math.max(0, Number(p.position?.[1] || 0)), Number(p.position?.[2] || 0)],
            scale: p.scale && p.scale.length === 3 ? [Number(p.scale[0] || 1), Number(p.scale[1] || 1), Number(p.scale[2] || 1)] : [1, 1, 1],
        })),
        shots,
    };
}

function focalToFovDeg(focalMm: number): number {
    const mm = Number.isFinite(focalMm) && focalMm >= 14 && focalMm <= 200 ? focalMm : DEFAULT_FOCAL_MM;
    return clampNum((2 * Math.atan(20.25 / (2 * mm)) * 180) / Math.PI, 15, 100);
}

function shotDistanceForSize(shotSize: string, heightM: number): number {
    switch (shotSize) {
        case "extreme_wide":
            return 10.5;
        case "wide":
            return 6.2;
        case "full":
            return 4.0 * (heightM / 1.72);
        case "medium_close":
            return 1.85;
        case "close_up":
            return 1.15;
        case "extreme_close_up":
            return 0.72;
        default:
            return 2.65;
    }
}

function findSubject(spec: DirectorStageSpec, subjectId?: string): CastMember | undefined {
    if (!spec.cast.length) return undefined;
    if (subjectId) {
        const hit = spec.cast.find((c) => c.id === subjectId);
        if (hit) return hit;
    }
    return spec.cast[0];
}

function resolveActorYaw(actor: CastMember, cast: CastMember[], camPos: Vec3): number {
    const f = (actor.facing || "camera").trim().toLowerCase();
    let dx = 0;
    let dz = 1;
    if (f === "left") {
        dx = -1;
        dz = 0;
    } else if (f === "right") {
        dx = 1;
        dz = 0;
    } else if (f === "back" || f === "away") {
        dx = 0;
        dz = -1;
    } else if (f.startsWith("actor:")) {
        const ref = f.slice(6).trim();
        const other = ref
            ? cast.find((c) => c.id !== actor.id && (c.id.toLowerCase() === ref || c.name.toLowerCase() === ref))
            : undefined;
        if (other) {
            dx = other.position[0] - actor.position[0];
            dz = other.position[2] - actor.position[2];
        } else {
            dx = camPos[0] - actor.position[0];
            dz = camPos[2] - actor.position[2];
        }
    } else {
        dx = camPos[0] - actor.position[0];
        dz = camPos[2] - actor.position[2];
    }
    if (Math.hypot(dx, dz) < 1e-4) return 0;
    return (Math.atan2(dx, dz) * 180) / Math.PI;
}

function actorSegments(actor?: CastMember): CastMove[] {
    if (!actor) return [];
    if (actor.waypoints && actor.waypoints.length > 0) return actor.waypoints;
    if (actor.moveTo) return [actor.moveTo];
    return [];
}

function actorTravelDirXZ(actor?: CastMember): [number, number] {
    const segs = actorSegments(actor);
    if (!actor || !segs.length) return [0, -1];
    const dx = segs[0].position[0] - actor.position[0];
    const dz = segs[0].position[2] - actor.position[2];
    const len = Math.hypot(dx, dz);
    if (len < 0.05) return [0, -1];
    return [dx / len, dz / len];
}

function solveShotCamera(spec: DirectorStageSpec, shot: DirectorShot, timeOffsetSec = 0, prevCam?: CameraSample): CompiledShot {
    const requestedId = (shot.subjectId || "").trim();
    const explicitActor = requestedId
        ? spec.cast.find((c) => c.id.toLowerCase() === requestedId.toLowerCase() || c.name.toLowerCase() === requestedId.toLowerCase())
        : undefined;
    const useGroupFraming =
        !explicitActor &&
        spec.cast.length >= 2 &&
        shot.angle !== "over_shoulder" &&
        shot.angle !== "rear_chase" &&
        shot.angle !== "low_side_track" &&
        shot.angle !== "bird_eye" &&
        shot.cameraMove !== "rear_chase" &&
        shot.cameraMove !== "low_side_track";

    const subject = explicitActor || findSubject(spec, shot.subjectId);
    const subjSampleAtStart = subject
        ? sampleActorAtTime({ ...subject, heightM: actorHeightForPreset(subject.bodyPreset), yawDeg: 0 }, timeOffsetSec)
        : undefined;
    let subjPos: Vec3 = subjSampleAtStart ? subjSampleAtStart.position : subject ? subject.position : [0, 0, 0];
    let subjHeight = actorHeightForPreset(subject?.bodyPreset);
    let fov = focalToFovDeg(shot.focalLengthMm || DEFAULT_FOCAL_MM);
    let dist = shotDistanceForSize(shot.shotSize, subjHeight);
    let groupCenteredOnProp = false;
    let groupStartCentroid: Vec3 = [0, 0, 0];
    let camDirX = 0;
    let camDirZ = 1;

    if (useGroupFraming) {
        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        let sumH = 0;
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (const a of spec.cast) {
            const p = sampleActorAtTime({ ...a, heightM: actorHeightForPreset(a.bodyPreset), yawDeg: 0 }, timeOffsetSec).position;
            sumX += p[0];
            sumY += p[1];
            sumZ += p[2];
            sumH += actorHeightForPreset(a.bodyPreset);
            minX = Math.min(minX, p[0]);
            maxX = Math.max(maxX, p[0]);
            minZ = Math.min(minZ, p[2]);
            maxZ = Math.max(maxZ, p[2]);
        }
        let cx = sumX / spec.cast.length;
        let cy = sumY / spec.cast.length;
        let cz = sumZ / spec.cast.length;
        groupStartCentroid = [+cx.toFixed(3), +cy.toFixed(3), +cz.toFixed(3)];
        if (requestedId) {
            const prop = spec.props.find((pr) => pr.id.toLowerCase() === requestedId.toLowerCase());
            if (prop) {
                cx = prop.position[0];
                cy = prop.position[1];
                cz = prop.position[2];
                groupCenteredOnProp = true;
            }
        }
        subjPos = [+cx.toFixed(3), +cy.toFixed(3), +cz.toFixed(3)];
        subjHeight = sumH / spec.cast.length;
        const p0 = sampleActorAtTime({ ...spec.cast[0], heightM: actorHeightForPreset(spec.cast[0].bodyPreset), yawDeg: 0 }, timeOffsetSec).position;
        const p1 = sampleActorAtTime({ ...spec.cast[1], heightM: actorHeightForPreset(spec.cast[1].bodyPreset), yawDeg: 0 }, timeOffsetSec).position;
        const ax = p1[0] - p0[0];
        const az = p1[2] - p0[2];
        const aLen = Math.hypot(ax, az);
        if (aLen > 0.25) {
            let nx = -az / aLen;
            let nz = ax / aLen;
            if (nz < 0) {
                nx = -nx;
                nz = -nz;
            }
            camDirX = nx;
            camDirZ = nz;
        }
        const span = Math.hypot(maxX - minX, maxZ - minZ);
        const tanHalfV = Math.tan(((fov * Math.PI) / 180) * 0.5);
        const tanHalfH = Math.max(0.28, tanHalfV * (16 / 9));
        const spanDist = (span * 0.5 + 0.55) / (0.76 * tanHalfH);
        dist = Math.max(shotDistanceForSize(shot.shotSize, subjHeight), spanDist);
    } else if (subject) {
        const liveCast: CastMember[] = spec.cast.map((a) => ({
            ...a,
            position: sampleActorAtTime({ ...a, heightM: actorHeightForPreset(a.bodyPreset), yawDeg: 0 }, timeOffsetSec).position,
        }));
        const subjLive = liveCast.find((a) => a.id === subject.id) || { ...subject, position: subjPos };
        const faceYaw = resolveActorYaw(subjLive, liveCast, [subjPos[0], subjHeight * 0.8, subjPos[2] + 3]);
        if (
            prevCam &&
            explicitActor &&
            liveCast.length >= 2 &&
            !shot.cameraOverride &&
            shot.angle !== "over_shoulder" &&
            shot.angle !== "bird_eye" &&
            shot.angle !== "rear_chase" &&
            shot.angle !== "low_side_track" &&
            shot.cameraMove !== "rear_chase" &&
            shot.cameraMove !== "low_side_track"
        ) {
            const other = liveCast.find((a) => a.id !== subject.id);
            if (other) {
                [camDirX, camDirZ] = preserveAxisHalfPlaneDir(subjPos, other.position, faceYaw, prevCam.position);
            }
        }
    }

    let targetY = subjPos[1] + subjHeight * (shot.shotSize.includes("close") ? 0.88 : 0.74);
    if (subject && !shot.cameraOverride && shot.angle !== "bird_eye" && shot.shotSize !== "close_up" && shot.shotSize !== "extreme_close_up") {
        const actorsToFrame = useGroupFraming ? spec.cast : [subject];
        const shotDur = shot.durationSec > 0 ? shot.durationSec : DEFAULT_DURATION_SEC;
        const shotEnd = timeOffsetSec + shotDur;
        let startMaxTop = -Infinity;
        let minY = Infinity;
        let maxTop = -Infinity;
        for (const a of actorsToFrame) {
            const h = actorHeightForPreset(a.bodyPreset);
            const compiledStub: CompiledCastMember = { ...a, heightM: h, yawDeg: 0 };
            const p0 = sampleActorAtTime(compiledStub, timeOffsetSec).position;
            startMaxTop = Math.max(startMaxTop, p0[1] + h);
            const sampleT = (t: number) => {
                const pt = sampleActorAtTime(compiledStub, t).position;
                minY = Math.min(minY, pt[1]);
                maxTop = Math.max(maxTop, pt[1] + h);
            };
            for (let s = 0; s <= 4; s++) sampleT(timeOffsetSec + (s / 4) * shotDur);
            for (const seg of actorSegments(a)) {
                const s = Number.isFinite(seg.startSec) ? seg.startSec : 0;
                const e = Math.max(s + 0.2, Number.isFinite(seg.endSec) ? seg.endSec : s + 3);
                const midT = (s + e) * 0.5;
                if (midT >= timeOffsetSec && midT <= shotEnd) sampleT(midT);
            }
        }
        const env = computeVerticalFramingEnvelope(startMaxTop, minY, maxTop, targetY, dist, fov);
        targetY = env.targetY;
        dist = env.dist;
    }
    let target: Vec3 = [subjPos[0], targetY, subjPos[2]];
    let camPos: Vec3 = [subjPos[0] + camDirX * dist, targetY + 0.08, subjPos[2] + camDirZ * dist];
    let rollDeg = 0;

    const [dirX, dirZ] = actorTravelDirXZ(subject);
    const rightX = -dirZ;
    const rightZ = dirX;

    const packBounds = () => {
        const list = spec.cast.length ? spec.cast : subject ? [subject] : [];
        let minAlong = Infinity;
        let maxAlong = -Infinity;
        let latSum = 0;
        for (const a of list) {
            const p = sampleActorAtTime({ ...a, heightM: actorHeightForPreset(a.bodyPreset), yawDeg: 0 }, timeOffsetSec).position;
            const along = p[0] * dirX + p[2] * dirZ;
            const lat = p[0] * rightX + p[2] * rightZ;
            if (along < minAlong) minAlong = along;
            if (along > maxAlong) maxAlong = along;
            latSum += lat;
        }
        if (!Number.isFinite(minAlong)) {
            const a0 = subjPos[0] * dirX + subjPos[2] * dirZ;
            const l0 = subjPos[0] * rightX + subjPos[2] * rightZ;
            return { minAlong: a0, maxAlong: a0, avgLat: l0 };
        }
        return { minAlong, maxAlong, avgLat: latSum / list.length };
    };
    const tanHalfFov = Math.tan(((fov * Math.PI) / 180) * 0.5);

    if (shot.angle === "low_angle") {
        camPos[1] = Math.max(0.35, targetY - 0.55);
    } else if (shot.angle === "high_angle") {
        camPos[1] = targetY + Math.max(1.0, dist * 0.45);
    } else if (shot.angle === "bird_eye") {
        const overheadY = Math.max(12, dist * 2.2);
        camPos = [subjPos[0], overheadY, subjPos[2] + 0.08];
        target = [subjPos[0], 0, subjPos[2]];
    } else if (shot.angle === "rear_chase" || (shot.angle === "eye_level" && shot.cameraMove === "rear_chase")) {
        // Center behind trailing pursuers so foreground actors frame ~46% screen height on left/right with an open center lane to the lead runner.
        const { minAlong, maxAlong, avgLat } = packBounds();
        const behindDist = Math.min(6.4, Math.max(3.6, subjHeight / (0.46 * 2 * Math.max(0.18, tanHalfFov))));
        const camAlong = minAlong - behindDist;
        const lookAlong = (minAlong + maxAlong) * 0.5 + 1.4;
        camPos = [dirX * camAlong + rightX * avgLat, Math.max(2.05, subjHeight * 1.28), dirZ * camAlong + rightZ * avgLat];
        target = [dirX * lookAlong + rightX * avgLat, subjHeight * 0.62, dirZ * lookAlong + rightZ * avgLat];
    } else if (shot.angle === "low_side_track" || (shot.angle === "eye_level" && shot.cameraMove === "low_side_track")) {
        // Frame the whole chase pack laterally at ~38% screen height from a low street-level side rail.
        const { minAlong, maxAlong, avgLat } = packBounds();
        const midAlong = (minAlong + maxAlong) * 0.5;
        const packSpan = Math.max(0, maxAlong - minAlong);
        const heightDist = subjHeight / (0.38 * 2 * Math.max(0.18, tanHalfFov));
        const spanDist = (packSpan * 0.62) / Math.max(0.32, tanHalfFov * (16 / 9));
        const sideDist = Math.min(7.8, Math.max(4.8, Math.max(heightDist, spanDist)));
        camPos = [dirX * midAlong + rightX * (avgLat + sideDist), 0.78, dirZ * midAlong + rightZ * (avgLat + sideDist)];
        target = [dirX * midAlong + rightX * avgLat, subjHeight * 0.58, dirZ * midAlong + rightZ * avgLat];
    } else if (shot.angle === "dutch") {
        rollDeg = 14;
    } else if (shot.angle === "over_shoulder") {
        const osActor = spec.cast.find((c) => c.id === shot.overShoulderActorId && c.id !== subject?.id)
            || spec.cast.find((c) => c.id !== subject?.id);
        if (osActor) {
            const osH = actorHeightForPreset(osActor.bodyPreset);
            let odx = osActor.position[0] - subjPos[0];
            let odz = osActor.position[2] - subjPos[2];
            const len = Math.hypot(odx, odz) || 1;
            odx /= len;
            odz /= len;
            const oRightX = -odz;
            const oRightZ = odx;
            const focalMm = shot.focalLengthMm || DEFAULT_FOCAL_MM;
            const focalFactor = Math.max(0.85, Math.min(2.2, focalMm / 35));
            const backOffset = 0.95 * focalFactor;
            const sideOffset = 0.52 + 0.16 * (focalFactor - 1);
            camPos = [
                osActor.position[0] + odx * backOffset + oRightX * sideOffset,
                osH * 0.9,
                osActor.position[2] + odz * backOffset + oRightZ * sideOffset,
            ];
            dist = Math.hypot(camPos[0] - target[0], camPos[2] - target[2]);
        }
    }

    if (shot.cameraOverride) {
        camPos = [...shot.cameraOverride.position];
        target = [...shot.cameraOverride.target];
        if (shot.cameraOverride.fovDeg && shot.cameraOverride.fovDeg > 0) {
            fov = shot.cameraOverride.fovDeg;
        }
    }

    const followSubject = Boolean(
        subject &&
        !groupCenteredOnProp &&
        (shot.followSubject ||
            shot.angle === "rear_chase" ||
            shot.angle === "low_side_track" ||
            shot.cameraMove === "rear_chase" ||
            shot.cameraMove === "low_side_track"),
    );

    const fps = shot.fps && shot.fps > 0 ? shot.fps : DEFAULT_FPS;
    const dur = shot.durationSec > 0 ? shot.durationSec : DEFAULT_DURATION_SEC;
    const totalFrames = Math.max(2, Math.round(fps * dur));
    const samples: CameraSample[] = [];
    const followDeltaAt = (rawT: number): Vec3 => {
        if (!followSubject || !subject) return [0, 0, 0];
        if (useGroupFraming) {
            let sx = 0;
            let sy = 0;
            let sz = 0;
            for (const a of spec.cast) {
                const pt = sampleActorAtTime({ ...a, heightM: actorHeightForPreset(a.bodyPreset), yawDeg: 0 }, timeOffsetSec + rawT * dur).position;
                sx += pt[0];
                sy += pt[1];
                sz += pt[2];
            }
            return [
                sx / spec.cast.length - groupStartCentroid[0],
                sy / spec.cast.length - groupStartCentroid[1],
                sz / spec.cast.length - groupStartCentroid[2],
            ];
        }
        const cur = sampleActorAtTime({ ...subject, heightM: subjHeight, yawDeg: 0 }, timeOffsetSec + rawT * dur);
        return [cur.position[0] - subjPos[0], cur.position[1] - subjPos[1], cur.position[2] - subjPos[2]];
    };
    if (shot.cameraKeyframes && shot.cameraKeyframes.length >= 2) {
        for (let f = 0; f < totalFrames; f++) {
            const rawT = totalFrames > 1 ? f / (totalFrames - 1) : 0;
            const s = sampleCameraKeyframes(shot.cameraKeyframes, rawT * dur, fov);
            const [dx, dy, dz] = followDeltaAt(rawT);
            if (dx !== 0 || dy !== 0 || dz !== 0) {
                s.position = [+(s.position[0] + dx).toFixed(3), +Math.max(0.15, s.position[1] + dy).toFixed(3), +(s.position[2] + dz).toFixed(3)];
                s.target = [+(s.target[0] + dx).toFixed(3), +(s.target[1] + dy).toFixed(3), +(s.target[2] + dz).toFixed(3)];
            }
            samples.push(s);
        }
        return {
            shotId: shot.id,
            name: shot.name,
            durationSec: dur,
            fps,
            fovDeg: samples[0].fovDeg,
            startCam: samples[0],
            midCam: samples[Math.floor(samples.length / 2)],
            endCam: samples[samples.length - 1],
            samples,
        };
    }
    const baseDx = camPos[0] - target[0];
    const baseDy = camPos[1] - target[1];
    const baseDz = camPos[2] - target[2];
    const baseDist = Math.max(0.2, Math.hypot(baseDx, baseDy, baseDz));
    const rxRaw = baseDz;
    const rzRaw = -baseDx;
    const rLen = Math.hypot(rxRaw, rzRaw);
    const rx = rLen > 1e-4 ? rxRaw / rLen : 1;
    const rz = rLen > 1e-4 ? rzRaw / rLen : 0;

    for (let f = 0; f < totalFrames; f++) {
        const rawT = totalFrames > 1 ? f / (totalFrames - 1) : 0;
        const [followDx, followDy, followDz] = followDeltaAt(rawT);
        const p: Vec3 = [camPos[0] + followDx, Math.max(0.15, camPos[1] + followDy), camPos[2] + followDz];
        const tTarget: Vec3 = [target[0] + followDx, target[1] + followDy, target[2] + followDz];
        samples.push(sampleCameraMoveFrame(shot.cameraMove, p, tTarget, baseDx, baseDy, baseDz, baseDist, rx, rz, fov, rollDeg, subjHeight, subjPos[1] + followDy, rawT, dur));
    }

    return {
        shotId: shot.id,
        name: shot.name,
        durationSec: dur,
        fps,
        fovDeg: fov,
        startCam: samples[0],
        midCam: samples[Math.floor(samples.length / 2)],
        endCam: samples[samples.length - 1],
        samples,
    };
}

export function compileDirectorStage(raw: DirectorStageSpec, shotId?: string): CompiledStage {
    const spec = normalizeDirectorStageSpec(raw);
    const activeShot = spec.shots.find((s) => s.id === (shotId || spec.activeShotId)) || spec.shots[0];
    const castCopy: CastMember[] = spec.cast.map((c) => ({ ...c, position: [c.position[0], c.elevationM || 0, c.position[2]] }));
    const warnings: CompiledWarning[] = [];

    for (let i = 0; i < castCopy.length; i++) {
        for (let j = i + 1; j < castCopy.length; j++) {
            if (Math.abs(castCopy[j].position[1] - castCopy[i].position[1]) >= 1.2) continue;
            const dx = castCopy[j].position[0] - castCopy[i].position[0];
            const dz = castCopy[j].position[2] - castCopy[i].position[2];
            const dist = Math.hypot(dx, dz);
            if (dist < MIN_ACTOR_SEPARATION) {
                const shift = (MIN_ACTOR_SEPARATION - dist) * 0.55;
                const nx = dist > 1e-4 ? dx / dist : 1;
                const nz = dist > 1e-4 ? dz / dist : 0;
                castCopy[i].position[0] -= nx * shift;
                castCopy[i].position[2] -= nz * shift;
                castCopy[j].position[0] += nx * shift;
                castCopy[j].position[2] += nz * shift;
                warnings.push({
                    code: "actor_separated",
                    severity: "info",
                    actorId: castCopy[j].id,
                    message: `${castCopy[i].name} 与 ${castCopy[j].name} 距离过近，已自动拉开安全间距`,
                });
            }
        }
    }

    const compiledShot = solveShotCamera({ ...spec, cast: castCopy }, activeShot);
    const compiledCast: CompiledCastMember[] = castCopy.map((c) => ({
        ...c,
        heightM: actorHeightForPreset(c.bodyPreset),
        yawDeg: resolveActorYaw(c, castCopy, compiledShot.startCam.position),
    }));

    const subject = findSubject({ ...spec, cast: castCopy }, activeShot.subjectId);
    if (subject) {
        const camPos = compiledShot.startCam.position;
        const rx = subject.position[0] - camPos[0];
        const rz = subject.position[2] - camPos[2];
        const rayLen = Math.hypot(rx, rz);
        if (rayLen > 0.3) {
            const ux = rx / rayLen;
            const uz = rz / rayLen;
            const minPerp = activeShot.angle === "over_shoulder" ? 0.24 : 0.42;
            const minAng = activeShot.angle === "over_shoulder" ? 4.5 : 7.5;
            for (const actor of compiledCast) {
                if (actor.id === subject.id) continue;
                const ax = actor.position[0] - camPos[0];
                const az = actor.position[2] - camPos[2];
                const proj = ax * ux + az * uz;
                if (proj <= 0.25 || proj >= rayLen - 0.35) continue;
                const perpDist = Math.abs(ax * uz - az * ux);
                const angDeg = (Math.atan2(perpDist, proj) * 180) / Math.PI;
                if (perpDist < minPerp || angDeg < minAng) {
                    warnings.push({
                        code: "foreground_occlusion",
                        severity: "warning",
                        actorId: actor.id,
                        message: `前景角色 ${actor.name} 可能遮挡主体 ${subject.name}，建议微调站位或换用更广焦段`,
                    });
                }
            }
        }
    }

    warnings.push(
        ...inspectShotHeadCropWarnings(
            activeShot,
            compiledShot,
            compiledCast,
            0,
            (actor, tSec) => sampleActorAtTime(actor, tSec).position,
            sampleCameraAtTime,
        ),
    );

    return {
        spec: { ...spec, cast: castCopy },
        cast: compiledCast,
        activeShot: compiledShot,
        warnings,
    };
}

export type SampledActorPose = {
    position: Vec3;
    yawDeg: number;
    isMoving: boolean;
    walkPhase: number;
};

function actorStridePhaseOffset(actorId: string): number {
    let hash = 0;
    for (let i = 0; i < actorId.length; i++) {
        hash = (hash * 31 + actorId.charCodeAt(i)) >>> 0;
    }
    return (hash % 12) * 0.52;
}

function sampleActorPositionAtTime(actor: CompiledCastMember, timeSec: number): { position: Vec3; travelYaw: number; isMoving: boolean; walkPhase: number } {
    const segs = actorSegments(actor);
    const phaseBase = actorStridePhaseOffset(actor.id);
    let prevPos: Vec3 = [actor.position[0], actor.elevationM || actor.position[1] || 0, actor.position[2]];
    let prevYaw = actor.yawDeg;

    for (const seg of segs) {
        const startSec = Number.isFinite(seg.startSec) ? seg.startSec : 0;
        const endSec = Math.max(startSec + 0.2, Number.isFinite(seg.endSec) ? seg.endSec : startSec + 3);
        const endPos: Vec3 = [seg.position[0], clampNum(Number(seg.elevationM || 0), 0, 20), seg.position[2]];
        const dx = endPos[0] - prevPos[0];
        const dz = endPos[2] - prevPos[2];
        const movedDist = Math.hypot(dx, dz);
        const travelYaw = movedDist > 0.05 ? (Math.atan2(dx, dz) * 180) / Math.PI : prevYaw;
        const peakH = clampNum(Number(seg.peakHeightM || 0), 0, 10);
        const isContinuous = actor.pose === "run" || (seg.style || "").trim().toLowerCase() === "linear" || peakH > 0;

        if (timeSec < startSec) {
            return { position: prevPos, travelYaw: actor.yawDeg, isMoving: false, walkPhase: phaseBase };
        }
        if (timeSec === startSec) {
            return {
                position: prevPos,
                travelYaw: isContinuous ? travelYaw : actor.yawDeg,
                isMoving: isContinuous && movedDist > 0.05,
                walkPhase: phaseBase,
            };
        }
        if (timeSec < endSec) {
            const rawT = (timeSec - startSec) / (endSec - startSec);
            const u = isContinuous ? rawT : rawT * rawT * (3 - 2 * rawT);
            const arcY = 4 * rawT * (1 - rawT) * peakH;
            const pos: Vec3 = [
                +(prevPos[0] + dx * u).toFixed(3),
                +Math.max(0, prevPos[1] + (endPos[1] - prevPos[1]) * u + arcY).toFixed(3),
                +(prevPos[2] + dz * u).toFixed(3),
            ];
            const cadence = actor.pose === "run" ? 5.2 : 3.2;
            return {
                position: pos,
                travelYaw,
                isMoving: movedDist > 0.05 || peakH > 0.1,
                walkPhase: phaseBase + (timeSec - startSec) * Math.PI * cadence,
            };
        }
        prevPos = endPos;
        prevYaw = travelYaw;
    }
    return { position: prevPos, travelYaw: actor.yawDeg, isMoving: false, walkPhase: phaseBase };
}

export function sampleActorAtTime(actor: CompiledCastMember, timeSec: number, cast?: CompiledCastMember[]): SampledActorPose {
    const sampled = sampleActorPositionAtTime(actor, timeSec);
    let yawDeg = sampled.isMoving ? sampled.travelYaw : actor.yawDeg;
    const f = (actor.facing || "").trim().toLowerCase();
    if (cast && cast.length >= 2 && f) {
        const ref = f.startsWith("actor:") ? f.slice(6).trim() : "";
        if (ref) {
            const other = cast.find((c) => c.id !== actor.id && (c.id.toLowerCase() === ref || c.name.toLowerCase() === ref));
            if (other) {
                const otherPos = sampleActorPositionAtTime(other, timeSec).position;
                const dx = otherPos[0] - sampled.position[0];
                const dz = otherPos[2] - sampled.position[2];
                if (Math.hypot(dx, dz) > 0.05) {
                    yawDeg = (Math.atan2(dx, dz) * 180) / Math.PI;
                }
            }
        }
    }
    return { position: sampled.position, yawDeg, isMoving: sampled.isMoving, walkPhase: sampled.walkPhase };
}

export function sampleCameraAtTime(shot: CompiledShot, timeSec: number): CameraSample {
    if (!shot.samples.length) return shot.startCam;
    const clamped = Math.max(0, Math.min(shot.durationSec, timeSec));
    const idxFloat = (clamped / Math.max(0.001, shot.durationSec)) * (shot.samples.length - 1);
    const lo = Math.floor(idxFloat);
    const hi = Math.min(shot.samples.length - 1, lo + 1);
    const t = idxFloat - lo;
    const a = shot.samples[lo];
    const b = shot.samples[hi];
    const lerp = (u: number, v: number) => u + (v - u) * t;
    return {
        timeSec: clamped,
        position: [lerp(a.position[0], b.position[0]), lerp(a.position[1], b.position[1]), lerp(a.position[2], b.position[2])],
        target: [lerp(a.target[0], b.target[0]), lerp(a.target[1], b.target[1]), lerp(a.target[2], b.target[2])],
        fovDeg: lerp(a.fovDeg, b.fovDeg),
        rollDeg: lerp(a.rollDeg, b.rollDeg),
    };
}

export function compileDirectorSequence(raw: DirectorStageSpec, shotIds?: string[]): CompiledStage {
    const base = compileDirectorStage(raw, shotIds?.[0] || raw.activeShotId);
    const chosen = shotIds?.length
        ? base.spec.shots.filter((s) => shotIds.includes(s.id))
        : base.spec.shots;
    const ordered = chosen.length ? chosen : [base.spec.shots[0]];
    const sequence: CompiledSequenceSegment[] = [];
    let cursor = 0;
    let prevCam: CameraSample | undefined;
    for (const s of ordered) {
        const compiledShot = solveShotCamera(base.spec, s, cursor, prevCam);
        const dur = compiledShot.durationSec || DEFAULT_DURATION_SEC;
        sequence.push({
            shotId: s.id,
            name: s.name,
            startSec: +cursor.toFixed(3),
            endSec: +(cursor + dur).toFixed(3),
            compiled: compiledShot,
        });
        prevCam = compiledShot.endCam;
        cursor += dur;
    }
    const warnings = [
        ...base.warnings,
        ...inspectSequenceAxisWarnings(
            ordered,
            sequence,
            (t) =>
                base.cast.length >= 2 ? [sampleActorAtTime(base.cast[0], t).position, sampleActorAtTime(base.cast[1], t).position] : null,
            base.cast,
            base.warnings,
            (actor, tSec) => sampleActorAtTime(actor, tSec).position,
            sampleCameraAtTime,
        ),
    ];
    return {
        ...base,
        activeShot: sequence[0]?.compiled || base.activeShot,
        sequence,
        totalDurationSec: +cursor.toFixed(3),
        warnings,
    };
}

export function sampleCameraAtSequenceTime(compiled: CompiledStage, timeSec: number): CameraSample {
    const seq = compiled.sequence;
    if (!seq || !seq.length) {
        return sampleCameraAtTime(compiled.activeShot, timeSec);
    }
    const clamped = Math.max(0, timeSec);
    for (let i = 0; i < seq.length; i++) {
        const seg = seq[i];
        if (clamped < seg.endSec || i === seq.length - 1) {
            return sampleCameraAtTime(seg.compiled, Math.max(0, clamped - seg.startSec));
        }
    }
    const last = seq[seq.length - 1];
    return sampleCameraAtTime(last.compiled, last.compiled.durationSec);
}

export function buildShotPrompts(raw: DirectorStageSpec, shotId?: string, sequence = false): CompiledPrompts {
    const spec = normalizeDirectorStageSpec(raw);
    const shot = spec.shots.find((s) => s.id === (shotId || spec.activeShotId)) || spec.shots[0];
    const isCapsule = spec.stage.actorStyle === "capsule";
    const proxyNoun = isCapsule ? "色块胶囊" : "彩色白模人形";
    const sceneDesc = spec.stage.sourceImageTitle ? `参考场景「${spec.stage.sourceImageTitle}」` : templateLabel(spec.stage.templateId);
    const colorGroups = new Map<string, CastMember[]>();
    for (const c of spec.cast) {
        const arr = colorGroups.get(c.colorTag) || [];
        arr.push(c);
        colorGroups.set(c.colorTag, arr);
    }
    const castDesc =
        Array.from(colorGroups.entries())
            .map(([tag, members]) => {
                const colorCn = COLOR_TAG_LABEL[tag] || tag;
                const names = members.map((m) => m.name).join("、");
                const poseCn = poseLabel(members[0]?.pose);
                return members.length > 1
                    ? `${members.length} 名${colorCn}${proxyNoun}替换为「${names}」（${poseCn}）`
                    : `${colorCn}${proxyNoun}替换为「${names}」（${poseCn}）`;
            })
            .join("；") || "画面主体站位清晰";
    const actionDesc =
        spec.cast
            .map((c) => {
                const colorCn = COLOR_TAG_LABEL[c.colorTag] || c.colorTag;
                if (c.waypoints && c.waypoints.length > 0) {
                    const segs = c.waypoints.map((w) => {
                        const arc = w.peakHeightM && w.peakHeightM >= 0.2 ? `腾空跃起约 ${w.peakHeightM.toFixed(1)}m ` : "";
                        return `${w.startSec.toFixed(1)}-${w.endSec.toFixed(1)}s ${arc}移向目标点`;
                    });
                    return `${colorCn}角色「${c.name}」依次完成多段走位（${segs.join(" → ")}）`;
                }
                if (c.moveTo) {
                    const arc = c.moveTo.peakHeightM && c.moveTo.peakHeightM >= 0.2 ? `并腾空跃起约 ${c.moveTo.peakHeightM.toFixed(1)}m ` : "";
                    return `${colorCn}角色「${c.name}」在 ${c.moveTo.startSec.toFixed(1)}-${c.moveTo.endSec.toFixed(1)}s 保持${poseLabel(c.pose)}${arc}向目标站位推进`;
                }
                return `${colorCn}角色「${c.name}」保持${poseLabel(c.pose)}`;
            })
            .join("；") || "人物动作自然连贯";

    const moveDesc = shot.cameraKeyframes && shot.cameraKeyframes.length >= 2 ? "自定义多段关键帧复合运镜" : moveLabel(shot.cameraMove);
    let timelineNote = `遵循白模参考视频中的机位运动（${moveDesc}，约 ${shot.durationSec.toFixed(1)}s）与空间位置关系`;
    if (sequence && spec.shots.length > 1) {
        let cursor = 0;
        const beats = spec.shots.map((s) => {
            const start = cursor;
            cursor += s.durationSec;
            return `${start.toFixed(1)}s-${cursor.toFixed(1)}s ${s.name}（${shotSizeLabel(s.shotSize)}/${angleLabel(s.angle)}）`;
        });
        timelineNote = `严格按白模参考视频切镜节奏（${beats.join(" → ")}）对齐机位轨迹、景别切换与人物走位速度`;
    }
    const extraNote = shot.notes?.trim() ? `补充导演要求：${shot.notes.trim()}。` : "";
    const heroFramePrompt = `严格遵循白模首帧中的构图、透视、景别（${shotSizeLabel(shot.shotSize)}、${angleLabel(shot.angle)}，${Math.round(shot.focalLengthMm || 35)}mm）与空间站位；将${proxyNoun}与灰白块体完全转化为真实摄影质感人物与环境（${sceneDesc}）：${castDesc}。${extraNote}自然电影布光，皮肤纹理与服装质感真实，严禁保留白模塑料感、胶囊几何体或网格线。`;
    const videoMotionPrompt = `以精修首帧锁定人物/主体外观、服装涂装与场景美术；${timelineNote}。角色对应：${castDesc}；动态要求：${actionDesc}。${extraNote}白模仅作机位切点、景别与空间站位参考，严禁继承白模的灰白/纯色塑料材质、胶囊外形或照抄僵硬站姿/垂臂不动；动作幅度按剧情充分演绎，呈现自然的肢体或机械动态、衣料物理与真实光影，无闪烁、无穿模、无字幕水印。`;
    return { heroFramePrompt, videoMotionPrompt };
}
