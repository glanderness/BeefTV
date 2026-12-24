import { getActiveUserScope } from "@/lib/user-scope";

const canvasMutationSeqs = new Map<string, number>();

function mutationSeqKey(id: string, scope = getActiveUserScope()) {
    return `${scope}\0${id}`;
}

export function getCanvasLocalMutationSeq(id: string, scope = getActiveUserScope()): number {
    return canvasMutationSeqs.get(mutationSeqKey(id, scope)) ?? 0;
}

export function bumpCanvasLocalMutationSeq(id: string, scope = getActiveUserScope()): number {
    const key = mutationSeqKey(id, scope);
    const next = (canvasMutationSeqs.get(key) ?? 0) + 1;
    canvasMutationSeqs.set(key, next);
    return next;
}

export function deleteCanvasLocalMutationSeq(id: string, scope = getActiveUserScope()) {
    canvasMutationSeqs.delete(mutationSeqKey(id, scope));
}

export function resetCanvasMutationSeqs() {
    canvasMutationSeqs.clear();
}
