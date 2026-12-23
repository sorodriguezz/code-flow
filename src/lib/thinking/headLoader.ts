/** The drawing of the heads, brought in the first time one is needed: a shader has no place in the app's first frame. */
type Drawing = typeof import("./head");

let loading: Promise<Drawing | null> | null = null;
let drawing: Drawing | null = null;

/** `null` where one cannot be drawn: no WebGL, or a shader that did not compile. */
export function loadHead(): Promise<Drawing | null> {
  loading ??= Promise.all([import("./head"), import("../visi/stage.ts")])
    .then(([made, { sharedStage }]) => {
      sharedStage();
      drawing = made;
      return made;
    })
    .catch((error) => {
      console.error(error);
      return null;
    });
  return loading;
}

export const loadedHead = (): Drawing | null => drawing;
