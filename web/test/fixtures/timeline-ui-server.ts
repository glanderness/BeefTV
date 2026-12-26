import { resolve } from "node:path";

export async function startTimelineServer() {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/timeline-ui-harness.tsx"], target: "browser",
        define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "encoder-task-failure-boundaries", setup(build) {
            build.onResolve({ filter: /^(?:@\/services\/api\/(?:task-center|timeline-tasks)|file-saver)$/ }, () => ({ path: import.meta.dir + "/timeline-ui-runtime.ts" }));
            // Resolve remaining source aliases explicitly on the CI-pinned Bun 1.3.9.
            build.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync(resolve(import.meta.dir, "../../src", args.path.slice(2)), import.meta.dir) }));
        } }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const jsOut = build.outputs.find((item) => item.path.endsWith(".js")) ?? build.outputs[0];
    const cssOut = build.outputs.find((item) => item.path.endsWith(".css"));
    const script = await jsOut.text();
    const css = cssOut ? await cssOut.text() : "";
    // 夹具不加载 Tailwind：拖动用例需要片段按 style.left 真正绝对定位（否则片段只是竖直堆叠，
    // 指针一旦离开片段盒或 DOM 顺序翻转就会落到别的片段上），这里按需补上这几个工具类。
    const dragStyles = '<link rel="stylesheet" href="/harness.css"><style>.relative{position:relative}.absolute{position:absolute}.timeline-clip{top:3px;bottom:3px}.top-0{top:0}.bottom-0{bottom:0}.left-0{left:0}.right-0{right:0}.w-2{width:.5rem}.opacity-0{opacity:0}.pointer-events-none{pointer-events:none}</style>';
    const mobileStyles = `${dragStyles}<style>body{margin:0}.flex{display:flex}.inline-flex{display:inline-flex}.flex-col{flex-direction:column}.flex-wrap{flex-wrap:wrap}.flex-1{flex:1 1 0%}.shrink-0{flex-shrink:0}.items-center{align-items:center}.min-h-0{min-height:0}.min-h-44{min-height:11rem}.min-w-0{min-width:0}.w-24{width:6rem}.ml-auto{margin-left:auto}.overflow-hidden{overflow:hidden}.overflow-y-auto{overflow-y:auto}.overflow-auto{overflow:auto}.touch-none{touch-action:none}.select-none{user-select:none}.hidden{display:none}.invisible{visibility:hidden}</style>`;
    return Bun.serve({ port: 0, fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        if (url.pathname === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        const mode = url.searchParams.get("mode");
        const extraHead = mode === "canvas-layout" || mode === "canvas-mobile" || mode === "subtitle-theme" || mode === "canvas-empty-native" || mode === "timeline-plugins" || mode === "subtitle-sync" ? mobileStyles : mode === "canvas-drag" ? dragStyles : "";
        return new Response(`<!doctype html><meta charset="UTF-8">${extraHead}<div id="root"></div><script type="module" src="/harness.js"></script>`, { headers: { "Content-Type": "text/html" } });
    } });
}
