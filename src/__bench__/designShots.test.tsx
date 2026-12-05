/**
 * The design bench's drawing step (see `src-tauri/src/design/bench.rs`): each saved answer's screens
 * as pages, light and dark, drawn by the canvas's own renderer. Skipped unless
 * `DESIGN_BENCH_DIR` names a bench folder; then `scripts/design-bench/shots.mjs` photographs them.
 *
 *   DESIGN_BENCH_DIR=/tmp/bench/antes DESIGN_BENCH_FONTS=0 npx vitest run src/__bench__
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DesignDoc } from "../types/design";
import { drawnScreens, screenHtml } from "../lib/design/screenHtml";
import { layoutCheck } from "../lib/design/layoutCheck";

const dir = process.env.DESIGN_BENCH_DIR;

describe.skipIf(!dir)("design bench pages", () => {
  it("writes a page per screen and mode", () => {
    // The checker goes to the browser as source: `shots.mjs` runs it on each page.
    writeFileSync(join(dir!, "layoutCheck.js"), `window.layoutCheck = ${layoutCheck.toString()};`);
    let pages = 0;
    for (const key of readdirSync(dir!)) {
      const folder = join(dir!, key);
      if (!statSync(folder).isDirectory()) continue;
      for (const file of readdirSync(folder).filter((f) => f.endsWith(".json"))) {
        const run = JSON.parse(readFileSync(join(folder, file), "utf8")) as { doc?: DesignDoc };
        if (!run.doc) continue;
        const engine = file.replace(/\.json$/, "");
        drawnScreens(run.doc).forEach((screen, i) => {
          for (const dark of [false, true]) {
            const html = screenHtml(run.doc!, screen, dark, { fonts: process.env.DESIGN_BENCH_FONTS !== "0" });
            writeFileSync(join(folder, `${engine}.s${i}.${dark ? "dark" : "light"}.html`), html);
            pages++;
          }
        });
      }
    }
    expect(pages).toBeGreaterThanOrEqual(0);
  });
});
