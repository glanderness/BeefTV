import { createRoot } from "react-dom/client";
import { useRef, useState } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";

import { WorkspaceBrandLink } from "@/components/layout/workspace-brand-link";
import CreatePage from "@/pages/create";
import { starterAssistantHandler, useCanvasStarterNavigation } from "@/pages/canvas/use-canvas-starter-navigation";

const params = new URLSearchParams(window.location.search);
const embedded = params.get("embedded") === "1";
if (embedded) {
    window.__BEEFTV_HARNESS__ = { embedded: true, apiBase: "/beeftv/app/api", basePath: "/beeftv/app", parentOrigin: window.location.origin };
}
const mode = params.get("mode") || "starter";
const initialRoute = params.get("route") || "/";

function RouteEcho() {
    const location = useLocation();
    return (
        <>
            <output id="pathname">{location.pathname}</output>
            <WorkspaceBrandLink className="brand-link" />
        </>
    );
}

function Harness() {
    const [searchParams, setSearchParams] = useState(new URLSearchParams(window.location.search));
    const [assistantCalls, setAssistantCalls] = useState(0);
    const containerRef = useRef<HTMLDivElement>(null);
    const nodesRef = useRef([]);
    useCanvasStarterNavigation({
        projectLoaded: true,
        searchParams,
        setSearchParams: (next) => setSearchParams(new URLSearchParams(next as URLSearchParams)),
        containerRef,
        nodesRef,
        createNode: () => {},
        fitCanvasSelection: () => {},
        createDirectorShot: () => {},
        openAssistant: starterAssistantHandler(() => setAssistantCalls((value) => value + 1)),
    });
    return (
        <>
            <div ref={containerRef} style={{ width: 240, height: 180 }} />
            <output id="calls">{assistantCalls}</output>
            <output id="start">{searchParams.get("start") ?? ""}</output>
        </>
    );
}

createRoot(document.getElementById("root")!).render(
    mode === "create-home" ? (
        <MemoryRouter initialEntries={[initialRoute]}>
            <Routes>
                <Route path="/" element={<CreatePage />} />
                <Route path="/create" element={<CreatePage />} />
                <Route path="/project" element={<RouteEcho />} />
                <Route path="/canvas/:id" element={<RouteEcho />} />
            </Routes>
        </MemoryRouter>
    ) : (
        <MemoryRouter>
            <Harness />
        </MemoryRouter>
    ),
);
