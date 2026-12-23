/**
 * The one WebGL context every face is drawn with, and the one loop that draws them.
 *
 * A browser keeps a limited number of contexts (about sixteen in WebKit) and drops the oldest beyond
 * it, so a face each is not an option on a call with a large team. A face is drawn here and copied to
 * its own canvas in the same turn, before the buffer is cleared.
 */
import { createProgram, type Program } from "./core/gl.ts";

interface Stage {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  /** `null` while the context is lost. */
  program: Program | null;
}

let stage: Stage | null = null;

/** The shared context. Throws where there is no WebGL or the shader does not compile. */
export function sharedStage(): Stage {
  if (stage) return stage;
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl", { antialias: false, premultipliedAlpha: true });
  if (!gl) throw new Error("visi: WebGL is not available");
  const made: Stage = { canvas, gl, program: createProgram(gl) };
  gl.clearColor(0, 0, 0, 0);
  canvas.addEventListener("webglcontextlost", (event) => {
    // Without this the browser never gives it back.
    event.preventDefault();
    made.program = null;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    try {
      made.program = createProgram(gl);
      gl.clearColor(0, 0, 0, 0);
    } catch (error) {
      console.error(error);
    }
  });
  stage = made;
  return made;
}

/** Draws one frame of `width` × `height` pixels and copies it to `out`. */
export function drawOn(out: CanvasRenderingContext2D, width: number, height: number, paint: (program: Program) => void): void {
  const { canvas, gl, program } = sharedStage();
  if (!program) return;
  // Only ever grows: faces of different sizes take turns on it.
  if (canvas.width < width || canvas.height < height) {
    canvas.width = Math.max(canvas.width, width);
    canvas.height = Math.max(canvas.height, height);
  }
  gl.viewport(0, 0, width, height);
  gl.clear(gl.COLOR_BUFFER_BIT);
  paint(program);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  out.clearRect(0, 0, width, height);
  // WebGL counts rows from the bottom.
  out.drawImage(canvas, 0, canvas.height - height, width, height, 0, 0, width, height);
}

const frames = new Set<(now: number) => void>();
let raf = 0;
function run(now: number): void {
  for (const frame of [...frames]) frame(now);
  raf = frames.size ? requestAnimationFrame(run) : 0;
}

/** Calls `frame` before every repaint, until what it answers is called. */
export function onFrame(frame: (now: number) => void): () => void {
  frames.add(frame);
  if (!raf) raf = requestAnimationFrame(run);
  return () => void frames.delete(frame);
}
