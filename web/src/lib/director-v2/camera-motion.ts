import type { CameraKeyframe, CameraKeyframeEasing, CameraSample, Vec3 } from "./types";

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
            let sweepT = 0;
            if (rawT >= 0.68) {
                sweepT = 1;
            } else if (rawT > 0.16) {
                const wu = (rawT - 0.16) / 0.52;
                const u4 = wu ** 4;
                const v4 = (1 - wu) ** 4;
                sweepT = u4 / (u4 + v4);
                sampleRoll += 6 * Math.sin(wu * Math.PI);
            }
            const yawOff = ((-72 * (1 - sweepT)) * Math.PI) / 180;
            const cosY = Math.cos(yawOff);
            const sinY = Math.sin(yawOff);
            const lookX = -baseDx;
            const lookZ = -baseDz;
            tTarget[0] = p[0] + lookX * cosY - lookZ * sinY;
            tTarget[2] = p[2] + lookX * sinY + lookZ * cosY;
            break;
        }
        case "fpv_dive": {
            const elevDrop = Math.pow(1 - u, 1.5);
            const distScale = 1.75 * (1 - u) + 0.58 * u;
            const latCurve = Math.sin(u * Math.PI) * Math.max(0.7, baseDist * 0.26);
            p = [
                tTarget[0] + baseDx * distScale + rx * latCurve,
                Math.max(0.4, p[1] + 3.4 * elevDrop - 0.25 * u),
                tTarget[2] + baseDz * distScale + rz * latCurve,
            ];
            sampleRoll += -12 * (1 - u) + 9 * Math.sin(u * Math.PI);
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
