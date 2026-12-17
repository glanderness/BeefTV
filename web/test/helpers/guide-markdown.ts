import type { BunPlugin } from "bun";

// Match Vite's raw imports when a browser harness bundles a route with a guide.
export const guideMarkdown: BunPlugin = {
    name: "guide-markdown",
    setup(builder) {
        builder.onResolve({ filter: /\.mdx\?raw$/ }, args => ({
            path: Bun.resolveSync(args.path.slice(0, -4), args.resolveDir),
            namespace: "guide-markdown",
        }));
        builder.onLoad({ filter: /.*/, namespace: "guide-markdown" }, async ({ path }) => ({
            contents: await Bun.file(path).text(),
            loader: "text",
        }));
    },
};
