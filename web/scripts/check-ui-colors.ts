// Validate the whole CSS contract, then check newly introduced opaque neutrals.
// PALETTE_BASE can point at the merge base in CI. Include staged and untracked work locally.
import { execFileSync } from "node:child_process";
import { workspacePalette } from "../src/lib/workspace-palette";

const names = new Set(Object.keys(workspacePalette.light).map(key => "--ui-" + key.replace(/[A-Z]/g, c => "-" + c.toLowerCase())));
const errors = new Set<string>();
for await (const path of new Bun.Glob("src/**/*.css").scan()) {
    const css = await Bun.file(path).text();
    for (const [ref] of css.matchAll(/--ui-[\w-]+/g)) {
        if (!names.has(ref)) errors.add(path + " references an unknown color " + ref);
    }
    if (!path.endsWith("/workspace-palette.css") && /--ui-[\w-]+\s*:/.test(css)) {
        errors.add(path + " redefines a shared color. Use a component alias instead.");
    }
}

function checkLine(path: string, line: string) {
    // White/black overlays on media, QR codes, and alpha compositing have their own contrast needs.
    const pattern = /\b(?:background(?:-color|Color)?|color|border-color|borderColor)\s*:\s*["']?(#[\da-f]{6}\b|#[\da-f]{3}\b|rgb\(\s*\d+[, ]+\d+[, ]+\d+\s*\))/gi;
    for (const [, value] of line.matchAll(pattern)) {
        const channels = value.startsWith("#")
            ? (value.slice(1).match(value.length === 4 ? /./g : /../g) ?? []).map(v => parseInt(v.length === 1 ? v + v : v, 16))
            : (value.match(/\d+/g) ?? []).map(Number);
        if (Math.max(...channels) - Math.min(...channels) > 10) continue;
        if (channels.every(v => v === 0) || channels.every(v => v === 255)) continue;
        errors.add(path + " adds " + value + ". Use a semantic color from workspace-palette.");
    }
}

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
if (Bun.which("git") && Bun.spawnSync(["git", "rev-parse", "--verify", "HEAD"]).success) {
    const files = ["src/**/*.css", "src/**/*.tsx", "src/**/*.ts"];
    const diff = git("diff", "--relative", "--no-color", "--unified=0", process.env.PALETTE_BASE || "HEAD", "--", ...files);
    let path = "";
    for (const line of diff.split("\n")) {
        if (line.startsWith("+++ b/")) path = line.slice(6);
        else if (line.startsWith("+")) checkLine(path, line);
    }
    for (const file of git("ls-files", "--others", "--exclude-standard", "-z", "--", ...files).split("\0").filter(Boolean)) {
        for (const line of (await Bun.file(file).text()).split("\n")) checkLine(file, line);
    }
}
if (errors.size) throw new Error([...errors].join("\n"));
console.log("Workspace palette checks passed.");
