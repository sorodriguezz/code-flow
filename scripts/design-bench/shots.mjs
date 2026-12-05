#!/usr/bin/env node
// The design bench's photo step (see src-tauri/src/design/bench.rs): every page the drawing step
// wrote becomes a PNG, the layout checker runs on it, and an index.html puts them side by side —
// with a second bench folder, before against after.
//
//   PLAYWRIGHT_CORE=<path to playwright-core> node scripts/design-bench/shots.mjs <bench> [<bench to compare>]
//
// Uses an installed Chrome (`channel: "chrome"`); nothing is downloaded.
import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve, basename } from "node:path";
import { pathToFileURL } from "node:url";

const [benchArg, compareArg] = process.argv.slice(2);
if (!benchArg) {
  console.error("uso: node scripts/design-bench/shots.mjs <bench> [<bench a comparar>]");
  process.exit(2);
}
const bench = resolve(benchArg);
const core = process.env.PLAYWRIGHT_CORE;
if (!core) {
  console.error("PLAYWRIGHT_CORE=<ruta a playwright-core>");
  process.exit(2);
}
const { chromium } = await import(pathToFileURL(join(core, "index.mjs")).href);

async function photograph(dir) {
  const checker = readFileSync(join(dir, "layoutCheck.js"), "utf8");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const results = {};
  for (const key of readdirSync(dir).sort()) {
    const folder = join(dir, key);
    if (!statSync(folder).isDirectory()) continue;
    for (const file of readdirSync(folder).filter((f) => f.endsWith(".html")).sort()) {
      const [engine, screen, mode] = file.replace(/\.html$/, "").split(".");
      const width = Number(/body\{width:(\d+)px\}/.exec(readFileSync(join(folder, file), "utf8"))?.[1] ?? 1280);
      const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
      await page.goto(pathToFileURL(join(folder, file)).href, { waitUntil: "networkidle" }).catch(() => {});
      await page.evaluate(() => document.fonts?.ready);
      await page.addScriptTag({ content: checker });
      const report = await page.evaluate(() => window.layoutCheck(document.querySelector("[data-screen-id]")));
      const png = file.replace(/\.html$/, ".png");
      await page.screenshot({ path: join(folder, png), fullPage: true });
      await page.close();
      (results[key] ??= {})[engine] ??= [];
      results[key][engine].push({ screen, mode, png: `${key}/${png}`, report });
    }
  }
  await browser.close();
  writeFileSync(join(dir, "report.json"), JSON.stringify(results, null, 2));
  return results;
}

function runInfo(dir, key, engine) {
  const f = join(dir, key, `${engine}.json`);
  if (!existsSync(f)) return null;
  const r = JSON.parse(readFileSync(f, "utf8"));
  return { seconds: r.seconds, ops: r.ops, failed: r.failed?.length ?? 0, error: r.error, summary: r.summary, ask: r.ask };
}

const tally = (shots) => {
  const light = shots.filter((s) => s.mode === "light");
  const f = light.flatMap((s) => s.report.findings);
  const by = (k) => f.filter((x) => x.kind === k).length;
  const flat = light.length ? Math.max(...light.map((s) => s.report.flatness)) : 0;
  return { overflow: by("overflow") + by("clipped"), overlap: by("overlap"), offscreen: by("offscreen"), target: by("target"), measure: by("measure"), flat };
};

const now = await photograph(bench);
const before = compareArg ? JSON.parse(readFileSync(join(resolve(compareArg), "report.json"), "utf8")) : null;
const rel = (dir, p) => (dir === bench ? p : `${resolve(dir)}/${p}`);

let rows = "";
const totals = { now: [], before: [] };
for (const key of Object.keys(now).sort()) {
  for (const engine of Object.keys(now[key]).sort()) {
    const shots = now[key][engine];
    const info = runInfo(bench, key, engine);
    const t = tally(shots);
    totals.now.push(t);
    const cell = (list, dir) =>
      list
        .filter((s) => s.mode === "light")
        .map((s) => `<a href="${rel(dir, s.png)}"><img src="${rel(dir, s.png)}" loading="lazy"></a>`)
        .join("") +
      list
        .filter((s) => s.mode === "dark")
        .map((s) => `<a href="${rel(dir, s.png)}"><img class="dark" src="${rel(dir, s.png)}" loading="lazy"></a>`)
        .join("");
    const prev = before?.[key]?.[engine];
    if (prev) totals.before.push(tally(prev));
    const tb = prev ? tally(prev) : null;
    const stat = (x) => `desborde ${x.overflow} · encima ${x.overlap} · fuera ${x.offscreen} · táctil ${x.target} · línea ${x.measure} · plano ${(x.flat * 100).toFixed(0)}%`;
    rows += `<section><h2>${key} · ${engine}</h2><p class="ask">«${info?.ask ?? ""}» · ${info?.seconds ?? "?"}s · ${info?.ops ?? 0} ops${info?.failed ? ` · ${info.failed} fallidas` : ""}${info?.error ? ` · ERROR ${info.error}` : ""}</p>`;
    rows += `<div class="pair">${prev ? `<div><h3>antes · ${stat(tb)}</h3>${cell(prev, compareArg)}</div>` : ""}<div><h3>${prev ? "después" : "resultado"} · ${stat(t)}</h3>${cell(shots, bench)}</div></div>`;
    rows += `<details><summary>resumen del modelo</summary><p>${(info?.summary ?? "").replace(/</g, "&lt;")}</p></details></section>`;
  }
}
const sum = (list) => list.reduce((a, t) => ({ overflow: a.overflow + t.overflow, overlap: a.overlap + t.overlap, offscreen: a.offscreen + t.offscreen, target: a.target + t.target, flat: a.flat + t.flat / list.length }), { overflow: 0, overlap: 0, offscreen: 0, target: 0, flat: 0 });
const head = (label, s) => `<b>${label}</b>: desbordes ${s.overflow} · encimados ${s.overlap} · fuera de pantalla ${s.offscreen} · táctiles chicos ${s.target} · jerarquía plana media ${(s.flat * 100).toFixed(0)}%`;
const html = `<!doctype html><meta charset="utf-8"><title>Banco de Diseño · ${basename(bench)}</title>
<style>body{font:14px system-ui;margin:24px;background:#f4f4f5;color:#18181b}section{background:#fff;border-radius:12px;padding:16px;margin:0 0 20px}
h2{margin:0 0 4px;font-size:16px}h3{font-size:12px;font-weight:500;color:#52525b;margin:8px 0}.ask{color:#52525b;margin:0}
.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:16px}img{max-width:100%;max-height:560px;border:1px solid #e4e4e7;border-radius:8px;margin:0 8px 8px 0;vertical-align:top}img.dark{max-width:48%}
.totals{background:#18181b;color:#fafafa;border-radius:12px;padding:12px 16px;margin-bottom:20px;line-height:1.7}</style>
<h1>Banco de Diseño · ${basename(bench)}</h1>
<div class="totals">${before ? head("antes", sum(totals.before)) + "<br>" : ""}${head(before ? "después" : "resultado", sum(totals.now))}</div>
${rows}`;
writeFileSync(join(bench, "index.html"), html);
console.log(`${join(bench, "index.html")}`);
