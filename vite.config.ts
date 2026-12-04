import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { Plugin } from "vite";
// `vitest/config` re-exports vite's own `defineConfig` — the only thing it adds is the `test`
// key below and the defaults that key has to be spread onto.
import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { contentSecurityPolicy } from "./src/lib/csp";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

/**
 * Fails the build when the emitted chunks import each other in a cycle.
 *
 * A cycle between two chunks is not a style problem, it is a dead app. ES modules evaluate a
 * dependency before the importer's own body runs, so in a cycle one of the two chunks always
 * executes against the other's uninitialised bindings — and when one of them is `vendor`, what
 * that costs is react. There is no warning: rollup emits the cycle happily, the bundle is
 * well-formed, `tauri build` succeeds, the installer installs, and the window comes up blank with
 * a single `TypeError` in a console nobody sees because it is inside a packaged webview.
 *
 * That is precisely how 1.18.17 shipped. `manualChunks` above carries the post-mortem; this is the
 * part that makes the next one impossible to miss, because the invariant it protects used to be a
 * sentence in a comment asking whoever touched the chunking to go and check the build by hand.
 */
function assertNoChunkCycles(): Plugin {
  return {
    name: "assert-no-chunk-cycles",
    apply: "build",
    generateBundle(_options, bundle) {
      const importsOf = new Map<string, string[]>();
      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type === "chunk") importsOf.set(fileName, output.imports);
      }

      // Static imports only. A *dynamic* edge back into an ancestor is the normal shape of a lazy
      // view and evaluates long after the entry has finished, so `dynamicImports` is left out on
      // purpose — including it would fail every build this app has ever produced.
      const VISITING = 1;
      const DONE = 2;
      const state = new Map<string, number>();
      const stack: string[] = [];

      const walk = (chunk: string) => {
        const seen = state.get(chunk);
        if (seen === DONE) return;
        if (seen === VISITING) {
          const cycle = [...stack.slice(stack.indexOf(chunk)), chunk].join(" → ");
          this.error(
            `Chunk cycle: ${cycle}\n` +
              "Two chunks that statically import each other leave one of them running against " +
              "the other's uninitialised bindings, which is a blank window at runtime rather than " +
              "a build error. Give the modules they share an explicit home in `manualChunks` — " +
              "the chunk both sides already depend on — instead of letting rollup place them.",
          );
        }
        state.set(chunk, VISITING);
        stack.push(chunk);
        for (const next of importsOf.get(chunk) ?? []) walk(next);
        stack.pop();
        state.set(chunk, DONE);
      };

      for (const chunk of importsOf.keys()) walk(chunk);

      // Nor may an entry reach the editor statically: anything an entry imports is a modulepreload
      // in its HTML, and Monaco there is 4.5 MB fetched, parsed and run on every launch — which is
      // how a static import of a modal in the AI panel put it back on the boot path, unnoticed.
      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type !== "chunk" || !output.isEntry) continue;
        const from = new Map<string, string | null>([[fileName, null]]);
        const queue = [fileName];
        while (queue.length) {
          const chunk = queue.shift()!;
          if (/(^|\/)monaco(Setup)?-[^/]*\.js$/.test(chunk)) {
            const path: string[] = [];
            for (let at: string | null = chunk; at; at = from.get(at) ?? null) path.unshift(at);
            this.error(
              `The entry ${fileName} statically reaches the editor: ${path.join(" → ")}\n` +
                "Make whatever imports Monaco a lazy import, so the editor loads when it is opened.",
            );
          }
          for (const next of importsOf.get(chunk) ?? []) {
            if (!from.has(next)) {
              from.set(next, chunk);
              queue.push(next);
            }
          }
        }
      }
    },
  };
}

/**
 * Writes the app's Content-Security-Policy into the two HTML entries — at build time only.
 *
 * The policy, and why it is a `<meta>` written here rather than Tauri's `security.csp` (which would
 * reach the bundled draw.io pages too) and never in dev (the React-refresh preamble is an inline
 * script), are in `src/lib/csp.ts`. The phone's page is another Vite project and never passes
 * through this plugin.
 *
 * Right after `<meta charset>` rather than at the very top of `<head>`: a policy governs only what
 * comes after it, and the charset has to stay within the document's first 1024 bytes, which a
 * 700-character policy in front of it would push it past. A page with no charset line is an error
 * rather than a page shipped without its policy.
 */
function contentSecurityPolicyMeta(): Plugin {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy()}" />`;
  return {
    name: "codeflow-content-security-policy",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const charset = /<meta\s+charset=["']?utf-8["']?\s*\/?>/i;
        if (!charset.test(html)) {
          throw new Error(`${ctx.path}: no <meta charset> to put the Content-Security-Policy after`);
        }
        return html.replace(charset, (tag) => `${tag}\n    ${meta}`);
      },
    },
  };
}

/**
 * Serves Excalidraw's fonts from the app itself, at `/excalidraw/fonts/…`.
 *
 * The editor loads its hand-drawn faces at runtime, from `window.EXCALIDRAW_ASSET_PATH` and then from
 * esm.sh — a CDN this app's policy refuses (`font-src 'self'`, see `src/lib/csp.ts`) and a desktop
 * app should not need in the first place. `ExcalidrawEditor` points the path here; this puts the
 * files there: read straight out of `node_modules` by the dev server, and emitted into `dist` by
 * the build, so nothing about them is vendored into the tree or added to a release step.
 *
 * Three families are left out. Xiaolai, the CJK face, is 12 MB of the 13 — two hundred subset files
 * — for a script this app's users are not writing. Cascadia and Liberation are faces the editor
 * itself has retired (it only draws them for text in old files), and their files name no licence
 * the third-party notices could record; see `FONTS` in `scripts/build-third-party-notices.mjs`,
 * which lists the ones that do ship. Text in any of the three falls back to the system's face.
 */
function excalidrawFonts(): Plugin {
  const root = resolve("node_modules/@excalidraw/excalidraw/dist/prod/fonts");
  const SKIPPED = new Set(["Xiaolai", "Cascadia", "Liberation"]);
  const served = (rel: string) => !SKIPPED.has(rel.split(/[\\/]/)[0]);
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walk(path) : [path];
    });
  return {
    name: "codeflow-excalidraw-fonts",
    configureServer(server) {
      server.middlewares.use("/excalidraw/fonts", (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? "").split("?")[0]).replace(/^\/+/, "");
        const file = resolve(root, rel);
        if (!file.startsWith(root + sep) || !served(rel) || !existsSync(file)) return next();
        res.setHeader("Content-Type", "font/woff2");
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const file of walk(root)) {
        const rel = relative(root, file);
        if (!served(rel)) continue;
        this.emitFile({
          type: "asset",
          fileName: `excalidraw/fonts/${rel.split(sep).join("/")}`,
          source: readFileSync(file),
        });
      }
    },
  };
}

/**
 * Mermaid's own prebuilt bundle, served beside the app as a plain file (`/vendor/mermaid.min.js`)
 * and loaded with a `<script>` tag by `lib/diagrams/mermaidRuntime.ts` when a Mermaid diagram is
 * first opened.
 *
 * Never imported, so Rollup never sees it — and that is the point: bundling Mermaid (Cytoscape,
 * KaTeX, d3, a Langium grammar) is what pushed the production build past the 4 GB heap the release
 * workflow gives it (see `src/lib/diagrams/mermaidStub.ts`). Its `dist` file is already minified and
 * self-contained; copying it costs the build nothing.
 */
function mermaidRuntime(): Plugin {
  const file = resolve("node_modules/mermaid/dist/mermaid.min.js");
  return {
    name: "codeflow-mermaid-runtime",
    configureServer(server) {
      server.middlewares.use("/vendor/mermaid.min.js", (_req, res) => {
        res.setHeader("Content-Type", "text/javascript");
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "vendor/mermaid.min.js", source: readFileSync(file) });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [
    react(),
    tailwindcss(),
    excalidrawFonts(),
    mermaidRuntime(),
    assertNoChunkCycles(),
    contentSecurityPolicyMeta(),
  ],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },

  resolve: {
    alias: {
      // Excalidraw's Mermaid converter, swapped for a stub that says it is not included: the real
      // one brings all of Mermaid, and bundling it took the build past the release workflow's 4 GB
      // heap. Why that trade is the right one is in `src/lib/diagrams/mermaidStub.ts`.
      "@excalidraw/mermaid-to-excalidraw": resolve("src/lib/diagrams/mermaidStub.ts"),
    },
  },

  build: {
    // The app genuinely ships a code editor, a terminal emulator and a VNC client. Warning at
    // 500 kB just means a wall of warnings nobody reads; 1 MB is the size at which a chunk here
    // is actually worth a second look.
    chunkSizeWarningLimit: 1000,
    // Only in a debug build. A release build with sourcemaps writes ~20 MB of `.map` next to the
    // bundle and Tauri packages whatever is in `dist`.
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    rollupOptions: {
      // Two entries, not one. `window.html` is what a satellite window loads, and its whole reason
      // for existing is that the shell is not in its module graph: `src/satellite.tsx` never
      // reaches `Sidebar`, `AppRail`, `SettingsView`, `CommandPalette` or the guided tour, so none
      // of them can be fetched, parsed or held resident by a window that shows one thing.
      //
      // `mobile.html` is deliberately absent: it is built by `vite.mobile.config.ts` against a
      // different source tree and a different set of assumptions.
      input: {
        main: "index.html",
        window: "window.html",
      },
      output: {
        // Split by *lifetime*, not by size. Monaco, xterm and noVNC are behind dynamic imports
        // (`App` lazies the Editor, the terminal dock and the Remote view), so naming them here
        // keeps each one in a single file the browser can cache instead of letting Rollup smear
        // them across whichever entry chunks happen to reach them first. `vendor` is the opposite
        // case: react/zustand are on the boot path and change only when a dependency is bumped.
        //
        // # Why this is a function and not the `{ name: [packages] }` object it used to be
        //
        // The object form does not mean "put these packages in this chunk". It means "put these
        // packages *and every module they reach* in this chunk" — and what monaco reaches includes
        // Vite's own virtual `\0vite/preload-helper`, the `__vitePreload` function that every
        // chunk performing a dynamic `import()` needs. Filed under `monaco`, that one helper made
        // the entry chunk statically import 4 MB of editor to get a single function: the built
        // `index.html` carried `<link rel="modulepreload" href="/assets/monaco-*.js">` plus the
        // 162 KB `monaco-*.css`, so the whole editor was fetched, parsed and evaluated before the
        // first frame of *every* launch — including the majority of sessions that never open one.
        // In the emitted entry the entire edge looked like this, and nothing else:
        //
        //     import{_ as Me}from"./monaco-Dkc70ZHx.js"
        //
        // Which is why it survived making `main.tsx`, `apiStore`, `SplitFileDiff` and
        // `ConflictResolveModal` lazy: no source file was importing monaco any more, and the
        // preload was still there. Matching on module ids claims exactly the files named and
        // nothing else.
        //
        // The first rule below is the whole point and must stay first. Returning `undefined` for
        // the helper is *not* enough: an unassigned module is one Rollup then places itself, and
        // what it picks for a module shared by many chunks is a common ancestor — which, for a
        // helper whose heaviest user is monaco's own lazy language loading, was the monaco chunk
        // again. The helper has to be pinned somewhere the entry already depends on, and `vendor`
        // is that place: react is on the boot path by definition, so parking one function beside
        // it costs nothing and every other chunk imports it from there.
        //
        // The `node_modules` check keeps our own sources unassigned, so Rollup goes on splitting
        // them per lazy view, which is what the `React.lazy` calls in `App.tsx` are for.
        //
        // Order matters below it too: `@monaco-editor/react` must be matched before the react
        // rule, which would otherwise claim it for `vendor` and put the editor's React wrapper —
        // and through it the editor — back on the boot path.
        //
        // After touching any of this, check the build: `dist/index.html` must list only `vendor`
        // and `motion` under `modulepreload`, and must not link `monaco-*.css`.
        manualChunks(id: string) {
          if (id.includes("vite/preload-helper")) return "vendor";
          // `commonjsHelpers` is `getDefaultExportFromCjs` and essentially nothing else — the one
          // function react's own ESM facade calls to unwrap its CJS export. Pinned here for the
          // same reason as the line above it, and with the same consequence when it is not.
          if (id.includes("commonjsHelpers")) return "vendor";

          // `@rollup/plugin-commonjs` names the modules it generates after the file they wrap and
          // decorates the name with a `\0` prefix and a `?commonjs-…` suffix:
          //
          //     \0/…/node_modules/react/index.js?commonjs-module
          //
          // Those modules are where `requireReact()` and the `var React = …` facade actually live,
          // so they are react in every sense that matters to a chunking rule and have to land in
          // react's chunk. Undecorating the id is what lets the rules below claim them. Bailing
          // out on `\0` instead — which is what this did — left them unassigned, and that was the
          // whole of the 1.18.17 blank-window bug:
          //
          //   • With one entry, rollup's common-ancestor placement for an unassigned module
          //     happened to land on `vendor`, and nothing was visibly wrong.
          //   • Adding `window.html` as a second entry moved that ancestor, and it landed on
          //     `motion`. The built `vendor` then opened with `import{W as Xn}from"./motion-….js"`
          //     while `motion` opened with `import{r,a,g}from"./vendor-….js"` — a cycle. ES
          //     modules evaluate a dependency before the importer's own body, so `motion` ran
          //     first, called into `vendor` before `vendor` had initialised anything, and the app
          //     died on the first line it executed:
          //
          //         Uncaught TypeError: Cannot set properties of undefined (setting 'Fragment')
          //
          //     A blank window on every launch, with a clean start and a clean shutdown in the
          //     Rust log, because the whole failure is inside the webview.
          //
          // Matching on the file inside the id keeps each package's interop modules in that
          // package's own chunk, which is the only placement that cannot produce a cycle.
          // `assertNoChunkCycles` fails the build if one comes back anyway.
          const file = id
            .replace(/\0/g, "")
            .replace(/^commonjs-[a-z]+:/, "")
            .replace(/\?.*$/, "");

          if (!file.includes("node_modules")) return;
          if (file.includes("/monaco-editor/") || file.includes("/@monaco-editor/")) return "monaco";
          if (file.includes("/@xterm/")) return "xterm";
          if (file.includes("/@novnc/")) return "novnc";
          // `motion-dom` / `motion-utils` are framer-motion's own internals and nothing else
          // imports them. They came along for free under the object form; under this one they
          // have to be named, and they cannot be named as bare specifiers — pnpm does not hoist
          // a transitive dependency to the project root, which is why the old form could only
          // list `framer-motion`.
          if (
            file.includes("/framer-motion/") ||
            file.includes("/motion-dom/") ||
            file.includes("/motion-utils/")
          ) {
            return "motion";
          }
          // Package roots, not any folder of that name. A bare `/react/` also matched
          // `jotai/esm/react/` — the state library of the whiteboard editor, which is lazy — and put
          // 34 KB of it on the boot path of every launch. For the same reason the zustand 4 that the
          // editor's `tunnel-rat` brings stays out: the app's own is 5, and only 5 boots with it.
          if (file.includes("/.pnpm/zustand@4.")) return;
          if (
            file.includes("/node_modules/react/") ||
            file.includes("/node_modules/react-dom/") ||
            file.includes("/node_modules/scheduler/") ||
            file.includes("/node_modules/zustand/")
          ) {
            return "vendor";
          }
          return;
        },
      },
    },
    // No `target` key on purpose. The bundle currently contains zero downlevel helpers, so
    // lowering the target can only add them — and `src/index.css` uses `color-mix(in oklab, …)`,
    // which needs Safari 16.2+ anyway, so there is no older WebKit this could be built for.
    // `cssCodeSplit` is likewise left alone: it is on by default, and turning it off is the
    // opposite of what splitting the views was for.
  },

  test: {
    // Every Claude Code session opens a git worktree under `.claude/worktrees/`, and each one is
    // a full copy of `src` — test files included. Vitest's defaults cover `node_modules` and
    // `.git` and nothing else, so a run from the repo root collected every session's copy of the
    // suite on top of the checkout's own: with ten worktrees open, `vitest run src/lib/remote/`
    // reported 5 files and 46 tests where the checkout has 2 and 19. The multiplier grows with
    // each new session, and a worktree sitting on a half-written test fails the root run for a
    // reason that has nothing to do with the branch being tested.
    //
    // The spread is not decoration: `exclude` replaces vitest's defaults rather than extending
    // them, so writing the pattern on its own would quietly put `node_modules` back in the scan.
    // HDP's example project (`src-tauri/tests/fixtures/hdp_scheduling`) carries its own `node --test`
    // suite: it is material the Rust harness verifies, not tests of this app.
    exclude: [...configDefaults.exclude, "**/.claude/**", "src-tauri/tests/fixtures/**"],
  },
}));
