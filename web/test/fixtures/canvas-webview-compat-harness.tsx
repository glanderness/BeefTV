import { useState } from "react";
import { createRoot } from "react-dom/client";

import { CanvasNodeSearchModal } from "@/components/canvas/canvas-node-search-modal";
import { searchCanvasNodes } from "@/lib/canvas/canvas-node-search";
import { compileDirectorStage, defaultStageSpec } from "@/lib/director-v2/compiler";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const nodes: CanvasNodeData[] = [
    { id: "older", type: CanvasNodeType.Text, title: "Older note", position: { x: 0, y: 0 }, width: 200, height: 100, updatedAt: "2026-08-01T00:00:00Z", metadata: { content: "night scene" } },
    { id: "newer", type: CanvasNodeType.Text, title: "Newer note", position: { x: 0, y: 0 }, width: 200, height: 100, updatedAt: "2026-08-02T00:00:00Z", metadata: { content: "day scene" } },
];
Object.freeze(nodes);
const stageSpec = defaultStageSpec("Compat");
const compiled = compileDirectorStage(stageSpec);
const checks = {
    sorted: searchCanvasNodes(nodes, "").map((node) => node.id),
    original: nodes.map((node) => node.id),
    shotCount: compiled.spec.shots.length,
    castCount: compiled.cast.length,
};

function Harness() {
    const [open, setOpen] = useState(false);
    const [focused, setFocused] = useState("");
    const initialNodes = new URLSearchParams(location.search).has("empty") ? [] : nodes;
    return <>
        <div data-testid="canvas-ready">Canvas ready</div>
        <output data-testid="checks">{JSON.stringify(checks)}</output>
        <output data-testid="focused">{focused}</output>
        <button onClick={() => setOpen(true)}>Search nodes</button>
        <CanvasNodeSearchModal open={open} nodes={initialNodes} onClose={() => setOpen(false)} onFocus={setFocused} />
    </>;
}

createRoot(document.getElementById("root")!).render(<Harness />);
