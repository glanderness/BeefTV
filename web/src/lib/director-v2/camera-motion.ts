import type {
    CameraKeyframe,
    CameraKeyframeEasing,
    CameraSample,
    CompiledCastMember,
    CompiledSequenceSegment,
    CompiledShot,
    CompiledWarning,
    DirectorShot,
    Vec3,
} from "./types";

export function finiteOr(v: unknown, fallback: number): number {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : fallback;
}

export function clampNum(v: number, min: number, max: number): number {
    if (!Number.isFinite(v)) return min;
    return Math.max(min, Math.min(max, v));
}

export function normalizeKeyframeEasing(raw?: string): CameraKeyframeEasing {
    const val = (raw || "").trim().toLowerCase();
    if (val === "linear" || val === "ease_in_out" || val === "ease_in" || val === "ease_out" || val === "snap") return val;
    return "ease_in_out";
}

function applyKeyframeEasing(easing: CameraKeyframeEasing | undefined, t: number): number {
    const x = clampNum(t, 0, 1);
    switch (easing) {
        case "linear":
            return x;
        case "ease_in":
            return x * x;
        case "ease_out":
            return 1 - (1 - x) * (1 - x);
        case "snap": {
            const x4 = x * x * x * x;
            const y = 1 - x;
            const y4 = y * y * y * y;
            return x4 + y4 > 0 ? x4 / (x4 + y4) : x;
        }
        default:
            return x * x * (3 - 2 * x);
    }
}

function resolveKfFov(fovDeg: number | undefined, fallbackFov: number): number {
    return typeof fovDeg === "number" && Number.isFinite(fovDeg) && fovDeg > 0 ? clampNum(fovDeg, 15, 100) : fallbackFov;
}

export function sampleCameraKeyframes(kfs: CameraKeyframe[], tSec: number, fallbackFov: number): CameraSample {
    if (!kfs.length) {
        return { timeSec: +tSec.toFixed(3), position: [0, 1.5, 4], target: [0, 1, 0], fovDeg: +fallbackFov.toFixed(2), rollDeg: 0 };
    }
    if (tSec <= kfs[0].timeSec) {
        const k = kfs[0];
        return {
            timeSec: +tSec.toFixed(3),
            position: [+k.position[0].toFixed(3), +Math.max(0.15, k.position[1]).toFixed(3), +k.position[2].toFixed(3)],
            target: [+k.target[0].toFixed(3), +k.target[1].toFixed(3), +k.target[2].toFixed(3)],
            fovDeg: +resolveKfFov(k.fovDeg, fallbackFov).toFixed(2),
            rollDeg: +(k.rollDeg || 0).toFixed(2),
        };
    }
    const last = kfs[kfs.length - 1];
    if (tSec >= last.timeSec) {
        return {
            timeSec: +tSec.toFixed(3),
            position: [+last.position[0].toFixed(3), +Math.max(0.15, last.position[1]).toFixed(3), +last.position[2].toFixed(3)],
            target: [+last.target[0].toFixed(3), +last.target[1].toFixed(3), +last.target[2].toFixed(3)],
            fovDeg: +resolveKfFov(last.fovDeg, fallbackFov).toFixed(2),
            rollDeg: +(last.rollDeg || 0).toFixed(2),
        };
    }
    for (let i = 0; i < kfs.length - 1; i++) {
        const a = kfs[i];
        const b = kfs[i + 1];
        if (tSec <= b.timeSec) {
            const span = b.timeSec - a.timeSec;
            const u = span > 1e-6 ? applyKeyframeEasing(b.easing, (tSec - a.timeSec) / span) : 0;
            const lerp = (v0: number, v1: number) => v0 + (v1 - v0) * u;
            return {
                timeSec: +tSec.toFixed(3),
                position: [+lerp(a.position[0], b.position[0]).toFixed(3), +Math.max(0.15, lerp(a.position[1], b.position[1])).toFixed(3), +lerp(a.position[2], b.position[2]).toFixed(3)],
                target: [+lerp(a.target[0], b.target[0]).toFixed(3), +lerp(a.target[1], b.target[1]).toFixed(3), +lerp(a.target[2], b.target[2]).toFixed(3)],
                fovDeg: +lerp(resolveKfFov(a.fovDeg, fallbackFov), resolveKfFov(b.fovDeg, fallbackFov)).toFixed(2),
                rollDeg: +lerp(a.rollDeg || 0, b.rollDeg || 0).toFixed(2),
            };
        }
    }
    return {
        timeSec: +tSec.toFixed(3),
        position: [+last.position[0].toFixed(3), +Math.max(0.15, last.position[1]).toFixed(3), +last.position[2].toFixed(3)],
        target: [+last.target[0].toFixed(3), +last.target[1].toFixed(3), +last.target[2].toFixed(3)],
        fovDeg: +resolveKfFov(last.fovDeg, fallbackFov).toFixed(2),
        rollDeg: +(last.rollDeg || 0).toFixed(2),
    };
}

export function sampleCameraMoveFrame(
    move: string,
    basePos: Vec3,
    baseTarget: Vec3,
    baseDx: number,
    baseDy: number,
    baseDz: number,
    baseDist: number,
    rx: number,
    rz: number,
    fov: number,
    rollDeg: number,
    subjHeight: number,
    subjBaseY: number,
    rawT: number,
    dur: number,
): CameraSample {
    const u = rawT * rawT * (3 - 2 * rawT);
    let p: Vec3 = [...basePos];
    const tTarget: Vec3 = [...baseTarget];
    let sampleFov = fov;
    let sampleRoll = rollDeg;

    switch (move) {
        case "dolly_in":
            p = [tTarget[0] + baseDx * (1 - 0.35 * u), Math.max(0.35, p[1] + (tTarget[1] - p[1]) * 0.15 * u), tTarget[2] + baseDz * (1 - 0.35 * u)];
            break;
        case "dolly_out":
            p = [tTarget[0] + baseDx * (1 + 0.45 * u), p[1] + 0.25 * u, tTarget[2] + baseDz * (1 + 0.45 * u)];
            break;
        case "push_to_closeup": {
            const closeY = subjBaseY + subjHeight * 0.88;
            p = [tTarget[0] + baseDx * (1 - 0.55 * u), p[1] + (closeY - p[1]) * u, tTarget[2] + baseDz * (1 - 0.55 * u)];
            tTarget[1] = tTarget[1] + (closeY - tTarget[1]) * u;
            break;
        }
        case "truck_left":
            p[0] -= 1.5 * u;
            tTarget[0] -= 1.2 * u;
            break;
        case "truck_right":
            p[0] += 1.5 * u;
            tTarget[0] += 1.2 * u;
            break;
        case "orbit_left":
        case "orbit_right":
        case "orbit_180":
        case "orbit_360": {
            const totalRad =
                move === "orbit_left"
                    ? -Math.PI / 4
                    : move === "orbit_right"
                      ? Math.PI / 4
                      : move === "orbit_360"
                        ? Math.PI * 2
                        : Math.PI;
            const theta = totalRad * u;
            const cosT = Math.cos(theta);
            const sinT = Math.sin(theta);
            p[0] = tTarget[0] + baseDx * cosT - baseDz * sinT;
            p[2] = tTarget[2] + baseDx * sinT + baseDz * cosT;
            break;
        }
        case "dolly_zoom": {
            const scale = 1 + 0.9 * u;
            p = [tTarget[0] + baseDx * scale, Math.max(0.35, tTarget[1] + baseDy * scale), tTarget[2] + baseDz * scale];
            const tanHalf = Math.tan(((fov * Math.PI) / 180) * 0.5);
            sampleFov = clampNum((2 * Math.atan(tanHalf / scale) * 180) / Math.PI, 15, 100);
            break;
        }
        case "whip_pan": {
            // Immediate fast swish from -28 deg off-axis settling cleanly onto target by t=0.34
            // with zero dead empty-void hold and zero roll wobble (video-diffusion safe).
            let sweepT = 1;
            if (rawT < 0.34) {
                const wu = rawT / 0.34;
                const inv = 1 - wu;
                sweepT = 1 - inv * inv * inv;
            }
            const yawOff = ((-28 * (1 - sweepT)) * Math.PI) / 180;
            const cosY = Math.cos(yawOff);
            const sinY = Math.sin(yawOff);
            const lookX = -baseDx;
            const lookZ = -baseDz;
            tTarget[0] = p[0] + lookX * cosY - lookZ * sinY;
            tTarget[2] = p[2] + lookX * sinY + lookZ * cosY;
            break;
        }
        case "fpv_dive": {
            // Sweeping elevated swoop down into a close dynamic angle.
            // Strictly upright (roll=0) at start and end so video-diffusion hero frames never capsize;
            // subtle <=3.5 deg mid-arc bank only.
            const elevDrop = Math.pow(1 - u, 1.5);
            const distScale = 1.75 * (1 - u) + 0.58 * u;
            const latCurve = Math.sin(u * Math.PI) * Math.max(0.7, baseDist * 0.26);
            p = [
                tTarget[0] + baseDx * distScale + rx * latCurve,
                Math.max(0.4, p[1] + 3.4 * elevDrop - 0.25 * u),
                tTarget[2] + baseDz * distScale + rz * latCurve,
            ];
            sampleRoll += 3.5 * Math.sin(u * Math.PI);
            break;
        }
        case "crane_up":
            p[1] += 1.6 * u;
            p[2] += 0.7 * u;
            break;
        case "crane_down":
            p[1] = Math.max(0.45, p[1] - 1.2 * u);
            break;
        case "handheld":
            p[0] += 0.04 * Math.sin(rawT * 2 * Math.PI * 2.5);
            p[1] += 0.025 * Math.cos(rawT * 2 * Math.PI * 3.1);
            sampleRoll += 1.2 * Math.sin(rawT * 2 * Math.PI * 1.8);
            break;
    }

    return {
        timeSec: +(rawT * dur).toFixed(3),
        position: [+p[0].toFixed(3), +p[1].toFixed(3), +p[2].toFixed(3)],
        target: [+tTarget[0].toFixed(3), +tTarget[1].toFixed(3), +tTarget[2].toFixed(3)],
        fovDeg: +sampleFov.toFixed(2),
        rollDeg: +sampleRoll.toFixed(2),
    };
}

// Unity Cinemachine GroupComposer HorizontalAndVertical framing envelope across a shot's motion window.
export function computeVerticalFramingEnvelope(
    startMaxTop: number,
    minY: number,
    maxTop: number,
    baseTargetY: number,
    baseDist: number,
    fovDeg: number,
): { targetY: number; dist: number } {
    if (!Number.isFinite(minY) || !Number.isFinite(maxTop) || maxTop <= startMaxTop + 0.15) {
        return { targetY: baseTargetY, dist: baseDist };
    }
    const hBox = maxTop - minY;
    const tanHalfV = Math.max(0.12, Math.tan(((fovDeg * Math.PI) / 180) * 0.5));
    const distV = hBox / 0.78 / (2 * tanHalfV);
    return {
        targetY: Math.max(baseTargetY, +(minY + hBox * 0.54).toFixed(3)),
        dist: Math.max(baseDist, +distV.toFixed(3)),
    };
}

// Classical 180-degree Line-of-Action half-plane constraint (He-Cohen-Salesin / Lino & Christie).
export function preserveAxisHalfPlaneDir(
    subjPos: Vec3,
    otherPos: Vec3,
    faceYawDeg: number,
    prevCamPos: Vec3,
): [number, number] {
    const faceRad = (faceYawDeg * Math.PI) / 180;
    const fx = Math.sin(faceRad);
    const fz = Math.cos(faceRad);
    const ax = otherPos[0] - subjPos[0];
    const az = otherPos[2] - subjPos[2];
    const aLen = Math.hypot(ax, az);
    if (aLen < 0.2) return [fx, fz];
    let nx = -az / aLen;
    let nz = ax / aLen;
    const midX = (subjPos[0] + otherPos[0]) * 0.5;
    const midZ = (subjPos[2] + otherPos[2]) * 0.5;
    if ((prevCamPos[0] - midX) * nx + (prevCamPos[2] - midZ) * nz < 0) {
        nx = -nx;
        nz = -nz;
    }
    let cx = 0.78 * fx + 0.62 * nx;
    let cz = 0.78 * fz + 0.62 * nz;
    if (cx * nx + cz * nz < 0.25) {
        cx = nx;
        cz = nz;
    }
    const cLen = Math.hypot(cx, cz);
    return cLen > 1e-4 ? [cx / cLen, cz / cLen] : [fx, fz];
}

export function headTopNdcY(cam: CameraSample, headPos: Vec3): number {
    const fx = cam.target[0] - cam.position[0];
    const fy = cam.target[1] - cam.position[1];
    const fz = cam.target[2] - cam.position[2];
    const fLen = Math.hypot(fx, fy, fz);
    if (fLen < 1e-4) return 0;
    const nfx = fx / fLen;
    const nfy = fy / fLen;
    const nfz = fz / fLen;
    const rxRaw = -nfz;
    const rzRaw = nfx;
    const rLen = Math.hypot(rxRaw, rzRaw);
    if (rLen < 1e-4) return 0;
    const rx = rxRaw / rLen;
    const rz = rzRaw / rLen;
    const ux = -rz * nfy;
    const uy = rz * nfx - rx * nfz;
    const uz = rx * nfy;
    const dx = headPos[0] - cam.position[0];
    const dy = headPos[1] - cam.position[1];
    const dz = headPos[2] - cam.position[2];
    const depth = dx * nfx + dy * nfy + dz * nfz;
    if (depth <= 0.1) return 0;
    const projX = dx * rx + dz * rz;
    const projY = dx * ux + dy * uy + dz * uz;
    const tanHalfV = Math.tan(((cam.fovDeg * Math.PI) / 180) * 0.5);
    if (tanHalfV < 0.05) return 0;
    if (Math.abs(projX / (depth * tanHalfV * (16 / 9))) > 1.05) return 0;
    return projY / (depth * tanHalfV);
}

export function inspectShotHeadCropWarnings(
    shotSpec: DirectorShot,
    compiledShot: CompiledShot,
    cast: CompiledCastMember[],
    timeOffsetSec: number,
    sampleActorPos: (actor: CompiledCastMember, timeSec: number) => Vec3,
    sampleCam: (shot: CompiledShot, localSec: number) => CameraSample,
): CompiledWarning[] {
    const warnings: CompiledWarning[] = [];
    if (
        shotSpec.angle === "bird_eye" ||
        shotSpec.shotSize === "close_up" ||
        shotSpec.shotSize === "extreme_close_up" ||
        !compiledShot.samples.length
    ) {
        return warnings;
    }
    const subjId = (shotSpec.subjectId || "").trim();
    const explicitSubject = subjId ? cast.find((a) => a.id === subjId) : undefined;
    const targets = explicitSubject ? [explicitSubject] : cast;
    const otsId = (shotSpec.overShoulderActorId || "").trim();
    const endSec = timeOffsetSec + compiledShot.durationSec;

    for (const actor of targets) {
        if (shotSpec.angle === "over_shoulder" && otsId && actor.id === otsId) continue;
        const checkTimes = [timeOffsetSec, timeOffsetSec + compiledShot.durationSec * 0.5, endSec];
        const segs = actor.waypoints && actor.waypoints.length > 0 ? actor.waypoints : actor.moveTo ? [actor.moveTo] : [];
        for (const seg of segs) {
            const s = Number.isFinite(seg.startSec) ? seg.startSec : 0;
            const e = Math.max(s + 0.2, Number.isFinite(seg.endSec) ? seg.endSec : s + 3);
            const midT = (s + e) * 0.5;
            if (midT > timeOffsetSec && midT < endSec) checkTimes.push(midT);
        }
        const cropped = checkTimes.some((absT) => {
            const p = sampleActorPos(actor, absT);
            const cam = sampleCam(compiledShot, absT - timeOffsetSec);
            return headTopNdcY(cam, [p[0], p[1] + actor.heightM, p[2]]) > 0.98;
        });
        if (cropped) {
            warnings.push({
                code: "subject_head_cropped",
                severity: "warning",
                actorId: actor.id,
                message: `角色「${actor.name}」在动作或起跳时头顶可能超出画面顶部（被切头），建议把镜头拉远一点（调大景别），或把瞄准点（黄色准星）往上抬高一点。`,
            });
        }
    }
    return warnings;
}

export function inspectSequenceAxisWarnings(
    ordered: DirectorShot[],
    sequence: CompiledSequenceSegment[],
    samplePairAt: (timeSec: number) => [Vec3, Vec3] | null,
    cast?: CompiledCastMember[],
    existing?: CompiledWarning[],
    sampleActorPos?: (actor: CompiledCastMember, timeSec: number) => Vec3,
    sampleCam?: (shot: CompiledShot, localSec: number) => CameraSample,
): CompiledWarning[] {
    const warnings: CompiledWarning[] = [];
    if (cast && sampleActorPos && sampleCam && sequence.length >= 2) {
        const seenCropped = new Set<string>(
            (existing || []).filter((w) => w.code === "subject_head_cropped" && w.actorId).map((w) => w.actorId!),
        );
        for (let i = 1; i < sequence.length; i++) {
            for (const w of inspectShotHeadCropWarnings(ordered[i], sequence[i].compiled, cast, sequence[i].startSec, sampleActorPos, sampleCam)) {
                if (w.actorId && !seenCropped.has(w.actorId)) {
                    seenCropped.add(w.actorId);
                    warnings.push(w);
                }
            }
        }
    }
    if (sequence.length < 2) return warnings;
    for (let i = 1; i < sequence.length; i++) {
        const prevSeg = sequence[i - 1];
        const currSeg = sequence[i];
        const prevShot = ordered[i - 1];
        const currShot = ordered[i];
        if (
            currShot.cameraMove === "orbit_180" ||
            currShot.cameraMove === "orbit_360" ||
            prevShot.cameraMove === "orbit_180" ||
            prevShot.cameraMove === "orbit_360" ||
            currShot.angle === "bird_eye" ||
            prevShot.angle === "bird_eye"
        ) {
            continue;
        }
        const pair = samplePairAt(currSeg.startSec);
        if (!pair) continue;
        const [p0, p1] = pair;
        const ax = p1[0] - p0[0];
        const az = p1[2] - p0[2];
        const aLen = Math.hypot(ax, az);
        if (aLen < 0.25) continue;
        const nx = -az / aLen;
        const nz = ax / aLen;
        const midX = (p0[0] + p1[0]) * 0.5;
        const midZ = (p0[2] + p1[2]) * 0.5;
        const prevSide = (prevSeg.compiled.endCam.position[0] - midX) * nx + (prevSeg.compiled.endCam.position[2] - midZ) * nz;
        const currSide = (currSeg.compiled.startCam.position[0] - midX) * nx + (currSeg.compiled.startCam.position[2] - midZ) * nz;
        if (prevSide * currSide < -0.25) {
            warnings.push({
                code: "axis_180_crossed",
                severity: "warning",
                message: `从「${prevSeg.name}」切到「${currSeg.name}」时相机跨到了两位角色的另一侧（越轴），切镜后画面里人物的左右位置和朝向可能突然反过来，建议把「${currSeg.name}」的相机挪回与「${prevSeg.name}」同一侧（或让助手调整机位）。`,
            });
        }
    }
    return warnings;
}
