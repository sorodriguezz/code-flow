/** From this width of the console's own column, the results open beside the editor by themselves. */
export const AUTO_SIDE_MIN = 1500;
/** The narrowest either half can be; two of them is what «al lado» needs to be honoured. */
export const MIN_SIDE = 320;

/** Whether the results go beside the editor, for a choice and the width they share. */
export function resultsBeside(layout: "auto" | "below" | "side", width: number): boolean {
  if (layout === "below" || width < MIN_SIDE * 2) return false;
  return layout === "side" || width >= AUTO_SIDE_MIN;
}

/** The results' width: what was dragged, as long as the editor keeps its half. */
export function clampSideWidth(wanted: number, width: number): number {
  return Math.max(MIN_SIDE, Math.min(wanted, Math.max(MIN_SIDE, width - MIN_SIDE)));
}
