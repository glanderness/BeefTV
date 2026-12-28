import { isFrameNode } from "@/lib/canvas/canvas-frame";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasNodeData, ViewportTransform } from "@/types/canvas";
import type { CanvasLodDragOffset } from "./canvas-lod";

const SOFTWARE_RENDERER_PATTERN = /swiftshader|llvmpipe|software|microsoft basic render driver/i;

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aRect;   // x, y, w, h in world coords
layout(location = 2) in vec4 aFill;   // r, g, b, a
layout(location = 3) in vec4 aStroke; // r, g, b, a
layout(location = 4) in vec2 aStyle;  // cornerRadiusWorld, strokeWidthWorld

uniform vec2 uViewportOffset;
uniform float uScale;
uniform vec2 uResolution;

out vec2 vLocalPx;
out vec2 vSizePx;
out vec4 vFill;
out vec4 vStroke;
out float vRadiusPx;
out float vStrokePx;

void main() {
    vec2 screenPos = aRect.xy * uScale + uViewportOffset;
    vec2 screenSize = aRect.zw * uScale;
    vec2 posPx = screenPos + aCorner * screenSize;
    vec2 ndc = (posPx / uResolution) * 2.0 - 1.0;
    gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
    vLocalPx = aCorner * screenSize;
    vSizePx = screenSize;
    vFill = aFill;
    vStroke = aStroke;
    vRadiusPx = min(aStyle.x * uScale, min(screenSize.x, screenSize.y) * 0.5);
    vStrokePx = aStyle.y * uScale;
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vLocalPx;
in vec2 vSizePx;
in vec4 vFill;
in vec4 vStroke;
in float vRadiusPx;
in float vStrokePx;

out vec4 outColor;

float sdRoundBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

void main() {
    vec2 halfSize = vSizePx * 0.5;
    float d = sdRoundBox(vLocalPx - halfSize, halfSize, vRadiusPx);
    float aa = 0.75;
    float outerAlpha = 1.0 - smoothstep(-aa, aa, d);
    if (outerAlpha <= 0.001) discard;
    float innerEdge = -max(vStrokePx, 0.0);
    float borderMix = vStroke.a > 0.001 && vStrokePx > 0.01
        ? smoothstep(innerEdge - aa, innerEdge + aa, d)
        : 0.0;
    vec4 col = mix(vFill, vStroke, borderMix);
    float a = col.a * outerAlpha;
    outColor = vec4(col.rgb * a, a);
}
`;

export function isSoftwareWebGLRenderer(renderer: string | null | undefined): boolean {
    if (!renderer) return false;
    return SOFTWARE_RENDERER_PATTERN.test(renderer);
}

export function acquireHardwareWebGL2(canvas: HTMLCanvasElement): WebGL2RenderingContext | null {
    if (typeof window === "undefined") return null;
    try {
        const gl = canvas.getContext("webgl2", {
            alpha: true,
            antialias: true,
            premultipliedAlpha: true,
            failIfMajorPerformanceCaveat: true,
            powerPreference: "high-performance",
        });
        if (!gl) return null;
        const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
        if (debugInfo) {
            const renderer = String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || "");
            if (isSoftwareWebGLRenderer(renderer)) {
                gl.getExtension("WEBGL_lose_context")?.loseContext();
                return null;
            }
        }
        return gl;
    } catch {
        return null;
    }
}

type RgbaTuple = readonly [number, number, number, number];

function parseCanvasColor(css: string, fallback: RgbaTuple): RgbaTuple {
    if (!css) return fallback;
    const s = css.trim();
    if (s.startsWith("#")) {
        const hex = s.slice(1);
        if (hex.length === 6) {
            return [
                Number.parseInt(hex.slice(0, 2), 16) / 255,
                Number.parseInt(hex.slice(2, 4), 16) / 255,
                Number.parseInt(hex.slice(4, 6), 16) / 255,
                1,
            ];
        }
        if (hex.length === 3) {
            return [
                Number.parseInt(hex[0] + hex[0], 16) / 255,
                Number.parseInt(hex[1] + hex[1], 16) / 255,
                Number.parseInt(hex[2] + hex[2], 16) / 255,
                1,
            ];
        }
    }
    const match = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i);
    if (match) {
        return [
            Number(match[1]) / 255,
            Number(match[2]) / 255,
            Number(match[3]) / 255,
            match[4] !== undefined ? Number(match[4]) : 1,
        ];
    }
    return fallback;
}

const FLOATS_PER_INSTANCE = 14; // 4 rect + 4 fill + 4 stroke + 2 style
const NODE_CORNER_RADIUS_WORLD = 12;

export class CanvasLodWebGLRenderer {
    private gl: WebGL2RenderingContext;
    private program: WebGLProgram;
    private vao: WebGLVertexArrayObject;
    private quadBuf: WebGLBuffer;
    private instanceBuf: WebGLBuffer;
    private uViewportOffset: WebGLUniformLocation | null;
    private uScale: WebGLUniformLocation | null;
    private uResolution: WebGLUniformLocation | null;
    private data = new Float32Array(2048 * FLOATS_PER_INSTANCE);

    constructor(gl: WebGL2RenderingContext) {
        this.gl = gl;
        const vs = this.compile(gl.VERTEX_SHADER, VERT_SRC);
        const fs = this.compile(gl.FRAGMENT_SHADER, FRAG_SRC);
        const program = gl.createProgram();
        if (!program) throw new Error("WebGL2 program creation failed");
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            const info = gl.getProgramInfoLog(program) || "WebGL2 link failed";
            gl.deleteProgram(program);
            throw new Error(info);
        }
        this.program = program;
        this.uViewportOffset = gl.getUniformLocation(program, "uViewportOffset");
        this.uScale = gl.getUniformLocation(program, "uScale");
        this.uResolution = gl.getUniformLocation(program, "uResolution");

        const vao = gl.createVertexArray();
        const quadBuf = gl.createBuffer();
        const instanceBuf = gl.createBuffer();
        if (!vao || !quadBuf || !instanceBuf) {
            if (vao) gl.deleteVertexArray(vao);
            if (quadBuf) gl.deleteBuffer(quadBuf);
            if (instanceBuf) gl.deleteBuffer(instanceBuf);
            gl.deleteProgram(program);
            throw new Error("WebGL2 buffer allocation failed");
        }
        this.vao = vao;
        this.quadBuf = quadBuf;
        this.instanceBuf = instanceBuf;

        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuf);
        const stride = FLOATS_PER_INSTANCE * 4;
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
        gl.vertexAttribDivisor(1, 1);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 16);
        gl.vertexAttribDivisor(2, 1);
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 32);
        gl.vertexAttribDivisor(3, 1);
        gl.enableVertexAttribArray(4);
        gl.vertexAttribPointer(4, 2, gl.FLOAT, false, stride, 48);
        gl.vertexAttribDivisor(4, 1);
        gl.bindVertexArray(null);

        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    private compile(type: number, source: string) {
        const gl = this.gl;
        const shader = gl.createShader(type);
        if (!shader) throw new Error("WebGL2 shader allocation failed");
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            const info = gl.getShaderInfoLog(shader) || "WebGL2 shader compile failed";
            gl.deleteShader(shader);
            throw new Error(info);
        }
        return shader;
    }

    draw({
        nodes,
        viewport,
        width,
        height,
        dpr,
        theme,
        selectedNodeIds,
        pinnedNodeIds,
        drag,
    }: {
        nodes: readonly CanvasNodeData[];
        viewport: ViewportTransform;
        width: number;
        height: number;
        dpr: number;
        theme: CanvasTheme;
        selectedNodeIds: ReadonlySet<string>;
        pinnedNodeIds?: ReadonlySet<string>;
        drag: CanvasLodDragOffset;
    }): boolean {
        const gl = this.gl;
        if (gl.isContextLost()) return false;
        const pixelW = Math.max(1, Math.round(width * dpr));
        const pixelH = Math.max(1, Math.round(height * dpr));
        if (gl.canvas.width !== pixelW) gl.canvas.width = pixelW;
        if (gl.canvas.height !== pixelH) gl.canvas.height = pixelH;

        gl.viewport(0, 0, pixelW, pixelH);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        const k = Math.max(viewport.k, 0.05);
        const viewLeft = -viewport.x / k;
        const viewTop = -viewport.y / k;
        const viewRight = viewLeft + width / k;
        const viewBottom = viewTop + height / k;

        if (this.data.length < nodes.length * FLOATS_PER_INSTANCE) {
            this.data = new Float32Array(nodes.length * 2 * FLOATS_PER_INSTANCE);
        }

        const nodeFill = parseCanvasColor(theme.node.fill, [0.14, 0.14, 0.16, 1]);
        const nodeStroke = parseCanvasColor(theme.node.stroke, [0.28, 0.28, 0.32, 1]);
        const activeStroke = parseCanvasColor(theme.node.activeStroke, [0.95, 0.95, 0.95, 1]);
        const dangerStroke = parseCanvasColor(theme.accent.danger, [0.98, 0.44, 0.52, 1]);
        const frameFill = parseCanvasColor(theme.frame.fill, [nodeFill[0], nodeFill[1], nodeFill[2], 0.04]);
        const frameStroke = parseCanvasColor(theme.frame.stroke, [nodeStroke[0], nodeStroke[1], nodeStroke[2], 0.55]);
        const radiusWorld = NODE_CORNER_RADIUS_WORLD * k >= 1.5 ? NODE_CORNER_RADIUS_WORLD : 0;
        const pixelWorld = 1 / k;

        let count = 0;
        const out = this.data;
        for (let i = 0; i < nodes.length; i += 1) {
            const node = nodes[i];
            if (pinnedNodeIds?.has(node.id)) continue;
            const frame = isFrameNode(node);
            const selected = selectedNodeIds.has(node.id);
            if (frame && selected) continue;
            const moved = drag?.nodeIds.has(node.id);
            const x = node.position.x + (moved ? drag!.x : 0);
            const y = node.position.y + (moved ? drag!.y : 0);
            const w = node.width;
            const h = node.height;
            if (x > viewRight || y > viewBottom || x + w < viewLeft || y + h < viewTop) continue;
            const fill = frame ? frameFill : nodeFill;
            const isError = node.metadata?.status === "error";
            const stroke = selected ? activeStroke : (isError ? dangerStroke : (frame ? frameStroke : nodeStroke));
            const o = count * FLOATS_PER_INSTANCE;
            out[o] = x;
            out[o + 1] = y;
            out[o + 2] = w;
            out[o + 3] = h;
            out[o + 4] = fill[0];
            out[o + 5] = fill[1];
            out[o + 6] = fill[2];
            out[o + 7] = fill[3];
            out[o + 8] = stroke[0];
            out[o + 9] = stroke[1];
            out[o + 10] = stroke[2];
            out[o + 11] = stroke[3];
            out[o + 12] = radiusWorld;
            out[o + 13] = selected || isError ? 2 * pixelWorld : pixelWorld;
            count += 1;
        }
        if (count === 0) return true;

        gl.useProgram(this.program);
        gl.uniform2f(this.uViewportOffset, viewport.x * dpr, viewport.y * dpr);
        gl.uniform1f(this.uScale, k * dpr);
        gl.uniform2f(this.uResolution, pixelW, pixelH);

        gl.bindVertexArray(this.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuf);
        gl.bufferData(gl.ARRAY_BUFFER, out.subarray(0, count * FLOATS_PER_INSTANCE), gl.STREAM_DRAW);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        gl.bindVertexArray(null);
        return true;
    }

    destroy() {
        const gl = this.gl;
        if (!gl.isContextLost()) {
            gl.deleteProgram(this.program);
            gl.deleteBuffer(this.quadBuf);
            gl.deleteBuffer(this.instanceBuf);
            gl.deleteVertexArray(this.vao);
        }
    }
}
