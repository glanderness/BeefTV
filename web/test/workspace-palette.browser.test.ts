import { expect, test } from "bun:test";
import { chromium } from "playwright";
import { workspacePalette } from "../src/lib/workspace-palette";
import { compileAppStyles, readStyleSheet } from "./helpers/app-styles";

test("library text, selection and keyboard focus follow a live theme change", async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        await page.setContent(`
            <section class="recycle-bin-dialog">
                <header class="recycle-bin-header"><h2>回收站</h2></header>
                <article class="recycle-bin-card is-selected"></article>
                <footer class="recycle-bin-footer">
                    <label class="recycle-bin-select-all"><input type="checkbox" checked>全选</label>
                    <span class="recycle-bin-selected-count">1</span>
                </footer>
            </section>
            <div class="collection-header">
                <button class="assets-kind-tab">图片<span>12</span></button>
            </div>
            <p class="generation-history-end">已显示全部</p>
            <div class="app-menu-surface"><button class="app-menu-row">查看</button></div>
            <div class="assets-cover-text"><p>文字素材</p></div>`);
        await page.addStyleTag({ content: await compileAppStyles([
            readStyleSheet("../src/styles/collection-header.css"),
            readStyleSheet("../src/styles/assets-reference-baseline.css"),
        ]) });
        await page.addStyleTag({ content: "* { transition: none !important }" });
        for (const theme of ["light", "dark", "light"] as const) {
            const ui = workspacePalette[theme];
            await page.evaluate(t => document.documentElement.classList.toggle("dark", t === "dark"), theme);
            const rgb = (hex: string) => Bun.color(hex, "rgb");
            const style = (selector: string) => page.locator(selector).evaluate(el => {
                const s = getComputedStyle(el);
                return { color: s.color, size: s.fontSize, border: s.borderTopColor, bg: s.backgroundColor };
            });
            expect(await style("h2")).toMatchObject({ color: rgb(ui.ink), size: "22px" });
            expect(await style("label")).toMatchObject({ color: rgb(ui.body), size: "14px" });
            expect(await style(".recycle-bin-selected-count")).toMatchObject({ color: rgb(ui.muted), size: "12px" });
            expect(await style("article")).toMatchObject({ border: rgb(ui.focus), bg: rgb(ui.selected) });
            expect((await style(".assets-cover-text")).bg).toBe(rgb(ui.control));
            expect((await style(".assets-cover-text p")).color).toBe(rgb(ui.body));
            expect((await style("input")).bg).toBe(rgb(ui.ink));
            expect((await style(".assets-kind-tab span")).color).toBe(rgb(ui.muted));
            expect((await style(".generation-history-end")).color).toBe(rgb(ui.muted));
            await page.locator("input").focus();
            await page.keyboard.press("Tab");
            const outline = () => page.evaluate(() => getComputedStyle(document.activeElement!).outlineColor);
            expect(await outline()).toBe(rgb(ui.focus));
            const opposite = theme === "dark" ? "light" : "dark";
            await page.locator(".app-menu-surface").evaluate((el, mode) => {
                el.className = "app-menu-surface app-menu-" + mode;
            }, opposite);
            await page.keyboard.press("Tab");
            expect(await outline()).toBe(rgb(workspacePalette[opposite].focus));
            expect((await style(".app-menu-surface")).bg).toBe(rgb(workspacePalette[opposite].control));
        }
    } finally {
        await browser.close();
    }
}, 30000);
