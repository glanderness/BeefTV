import { beforeEach, describe, expect, test } from "bun:test";
import { canvasUnconfirmedReason } from "@/lib/canvas/canvas-unconfirmed-edits";
import {
    bumpCanvasLocalMutationSeq,
    getCanvasLocalMutationSeq,
    resetCanvasMutationSeqs,
} from "@/stores/canvas/canvas-local-mutation-seq";
import {
    useCanvasStore,
    type CanvasProject,
} from "@/stores/canvas/use-canvas-store";
import { getActiveUserScope } from "@/lib/user-scope";
import { alignLiveAfterConfirmedRemote } from "@/services/local-workspace-reconcile";
import {
    getCanvasConfirmedMutationSeq,
    recordConfirmedCanvasMutationSeq,
    serverConfirmedMutationSeqs,
} from "@/services/local-workspace-state";

function makeCanvas(id: string, prompt = "initial"): CanvasProject {
    return {
        id,
        title: "Seq Test",
        revision: 1,
        nodes: [
            {
                id: "n1",
                type: "text",
                title: "Shot 1",
                position: { x: 0, y: 0 },
                metadata: { prompt },
            } as CanvasProject["nodes"][number],
        ],
        connections: [],
    } as CanvasProject;
}

describe("canvas monotonic mutation sequence", () => {
    beforeEach(() => {
        resetCanvasMutationSeqs();
        serverConfirmedMutationSeqs.clear();
        useCanvasStore.setState({ projects: [makeCanvas("c-seq")] });
    });

    test("updateProject increments seq for document edits and skips viewport/appearance prefs", () => {
        expect(getCanvasLocalMutationSeq("c-seq")).toBe(0);

        useCanvasStore.getState().updateProject("c-seq", { viewport: { x: 120, y: 80, zoom: 0.9 } });
        useCanvasStore.getState().updateProject("c-seq", { appearance: "dark" });
        useCanvasStore.getState().updateProject("c-seq", { backgroundMode: "grid" });
        useCanvasStore.getState().updateProject("c-seq", { showImageInfo: true });
        expect(getCanvasLocalMutationSeq("c-seq")).toBe(0);

        useCanvasStore.getState().updateProject("c-seq", { title: "Renamed" });
        expect(getCanvasLocalMutationSeq("c-seq")).toBe(1);

        const nextNodes = makeCanvas("c-seq", "updated").nodes;
        useCanvasStore.getState().updateProject("c-seq", { nodes: nextNodes });
        expect(getCanvasLocalMutationSeq("c-seq")).toBe(2);
    });

    test("canvasUnconfirmedReason uses O(1) seq comparison when provided", () => {
        const doc = makeCanvas("c-seq");
        expect(
            canvasUnconfirmedReason({
                live: doc,
                confirmed: doc,
                pending: false,
                inFlight: false,
                pendingProjection: false,
                localMutationSeq: 3,
                confirmedMutationSeq: 3,
            }),
        ).toBeUndefined();

        // Even if live and confirmed objects match structurally, higher local seq marks dirty until confirmed.
        expect(
            canvasUnconfirmedReason({
                live: doc,
                confirmed: doc,
                pending: false,
                inFlight: false,
                pendingProjection: false,
                localMutationSeq: 4,
                confirmedMutationSeq: 3,
            }),
        ).toBe("confirmed-diff");

        // On cold reload (seqs omitted/unverified), fall back to structural sameCanvasDocument comparison.
        const edited = makeCanvas("c-seq", "unsaved-after-reload");
        expect(
            canvasUnconfirmedReason({
                live: edited,
                confirmed: doc,
                pending: false,
                inFlight: false,
                pendingProjection: false,
            }),
        ).toBe("confirmed-diff");

        // Confirmed seq cannot regress on late acks.
        recordConfirmedCanvasMutationSeq("c-seq", 5);
        recordConfirmedCanvasMutationSeq("c-seq", 2);
        expect(getCanvasConfirmedMutationSeq("c-seq")).toBe(5);
    });

    test("alignLiveAfterConfirmedRemote aligns confirmedSeq on clean supersede and bumps localSeq on preserved rebase", () => {
        const scope = getActiveUserScope();
        const base = makeCanvas("c-seq", "base");
        const remoteSame = makeCanvas("c-seq", "remote-v2");
        useCanvasStore.setState({ projects: [base] });
        bumpCanvasLocalMutationSeq("c-seq", scope);
        bumpCanvasLocalMutationSeq("c-seq", scope);
        expect(getCanvasLocalMutationSeq("c-seq", scope)).toBe(2);

        // Live matches base -> remote supersedes cleanly -> confirmedSeq catches up to localSeq (2).
        alignLiveAfterConfirmedRemote({
            id: "c-seq",
            scope,
            remote: remoteSame,
            base,
            hadLive: true,
        });
        expect(getCanvasConfirmedMutationSeq("c-seq", scope)).toBe(2);

        // Now simulate local edit on n1 while remote adds n2 -> 3-way rebase preserves local edit -> localSeq bumps.
        const localEdited = {
            ...remoteSame,
            nodes: [
                {
                    ...remoteSame.nodes[0]!,
                    metadata: { prompt: "local-edit" },
                } as CanvasProject["nodes"][number],
            ],
        };
        const remoteWithN2 = {
            ...remoteSame,
            revision: 2,
            nodes: [
                ...remoteSame.nodes,
                {
                    id: "n2",
                    type: "text",
                    title: "Remote Shot 2",
                    position: { x: 200, y: 0 },
                    metadata: { prompt: "remote-n2" },
                } as CanvasProject["nodes"][number],
            ],
        };
        useCanvasStore.setState({ projects: [localEdited] });
        const beforeSeq = getCanvasLocalMutationSeq("c-seq", scope);
        alignLiveAfterConfirmedRemote({
            id: "c-seq",
            scope,
            remote: remoteWithN2,
            base: remoteSame,
            hadLive: true,
        });
        expect(getCanvasLocalMutationSeq("c-seq", scope)).toBeGreaterThan(beforeSeq);
        expect(getCanvasConfirmedMutationSeq("c-seq", scope)).toBe(2);
    });
});
