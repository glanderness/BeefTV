import { normalizeDirectorStageSpec, templatePropsFor } from "@/lib/director-v2/compiler";
import type { DirectorShot, DirectorStageSpec, StageProp } from "@/lib/director-v2/types";

export type DirectorWorkbenchPopover = "scene" | "cloud" | "export" | "shot" | "actor" | null;

export function specSyncSignature(rawSpec: DirectorStageSpec): string {
    const normalized = normalizeDirectorStageSpec(rawSpec, rawSpec.title);
    return JSON.stringify({
        ...normalized,
        shots: normalized.shots.map((s) => ({ ...s, exported: undefined })),
    });
}

export function resolveDirectorEscapeAction(input: {
    defaultPrevented: boolean;
    isComposing: boolean;
    hasHigherOverlay: boolean;
    focusOutsideWorkbench: boolean;
    openPopover: DirectorWorkbenchPopover;
}): "ignore" | "close_popover" | "close_workbench" {
    if (input.defaultPrevented || input.isComposing || input.hasHigherOverlay || input.focusOutsideWorkbench) {
        return "ignore";
    }
    return input.openPopover ? "close_popover" : "close_workbench";
}

export function syncExportSequenceForShotCount(current: boolean, prevShotCount: number, nextShotCount: number): boolean {
    if (nextShotCount <= 1) return false;
    if (prevShotCount <= 1 && nextShotCount > 1) return true;
    return current;
}

export function resolveSequenceShotAtTime(
    shots: ReadonlyArray<Pick<DirectorShot, "id" | "durationSec">>,
    globalTimeSec: number,
): { shotId: string; localTimeSec: number } {
    if (shots.length === 0) return { shotId: "", localTimeSec: 0 };
    let cursor = 0;
    const clamped = Math.max(0, globalTimeSec);
    for (let i = 0; i < shots.length; i++) {
        const dur = Math.max(1, shots[i].durationSec || 5);
        if (clamped < cursor + dur || i === shots.length - 1) {
            return { shotId: shots[i].id, localTimeSec: +Math.min(dur, Math.max(0, clamped - cursor)).toFixed(3) };
        }
        cursor += dur;
    }
    const last = shots[shots.length - 1];
    return { shotId: last.id, localTimeSec: Math.max(1, last.durationSec || 5) };
}

export function computeShotStartSec(
    shots: ReadonlyArray<Pick<DirectorShot, "id" | "durationSec">>,
    shotId: string,
): number {
    let cursor = 0;
    for (const shot of shots) {
        if (shot.id === shotId) return cursor;
        cursor += Math.max(1, shot.durationSec || 5);
    }
    return 0;
}

export function buildSampleStandoffSpec(spec: DirectorStageSpec, customProps: StageProp[]): DirectorStageSpec {
    return {
        ...spec,
        title: spec.title === "3D 导演片场 1" || spec.title === "3D 导演片场" ? "街头双人对峙" : spec.title,
        activeShotId: "shot-1",
        stage: {
            ...spec.stage,
            kind: "template",
            templateId: "street_alley",
            actorStyle: "mannequin",
        },
        props: [...templatePropsFor("street_alley"), ...customProps],
        cast: [
            {
                id: "actor-hero",
                name: "主角",
                colorTag: "red",
                bodyPreset: "standard_male",
                position: [-0.65, 0, -0.55],
                facing: "actor:actor-rival",
                pose: "fight_guard",
            },
            {
                id: "actor-rival",
                name: "对手",
                colorTag: "amber",
                bodyPreset: "standard_male",
                position: [0.75, 0, -0.65],
                facing: "actor:actor-hero",
                pose: "hands_hips",
            },
        ],
        shots: [
            {
                id: "shot-1",
                name: "镜 1 · 街头推进",
                durationSec: 4,
                fps: 24,
                shotSize: "full",
                angle: "low_angle",
                focalLengthMm: 24,
                cameraMove: "dolly_in",
                subjectId: "actor-hero",
            },
            {
                id: "shot-2",
                name: "镜 2 · 过肩环绕",
                durationSec: 4,
                fps: 24,
                shotSize: "medium_close",
                angle: "over_shoulder",
                focalLengthMm: 50,
                cameraMove: "orbit_right",
                subjectId: "actor-rival",
                overShoulderActorId: "actor-hero",
            },
        ],
    };
}
