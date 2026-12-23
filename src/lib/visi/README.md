# visi

The faces of the agents on a call. `core/` is the core of [visi](https://github.com/joshkim456/visi)
(`visi-react` 0.2.0, commit `a33c738`), MIT, © 2026 joshkim456 — see `LICENSE`.

Changed here:

- `core/render.ts`: every face is drawn by one WebGL context (`stage.ts`) and copied to its own 2D
  canvas. Upstream opens a context per face and never gives it back; WebKit keeps about sixteen, which
  one call with a large team uses up. A face also has a frame rate, a `beat` called before each frame,
  a `reach` for how far it turns to an element, an `auto` framing (`framing.ts`, `shouldersFrame`), and one loop shared with the others.
- `core/express.ts` (the tool a model calls to show a feeling) and the React component are left out:
  `components/crew/call/AgentFace.tsx` is ours.
- `core/accents.ts`: one unused parameter renamed, for this repository's compiler settings.

`stage.ts` and `cast.ts` are CodeFlow's.
