// A smooth curve drawn towards points, for a body's outline from a few of them. No React, no DOM.

type Point = readonly [number, number];

/** One stretch of a uniform cubic B-spline between four guide values, at `t` from 0 to 1. */
function stretch(a: number, b: number, c: number, d: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return ((1 - 3 * t + 3 * t2 - t3) * a + (4 - 6 * t2 + 3 * t3) * b + (1 + 3 * t + 3 * t2 - 3 * t3) * c + t3 * d) / 6;
}

/**
 * A curve guided by `points` (x rising). Its bend changes gradually along the whole length.
 * A curve through the points keeps its direction at each one and changes its bend there at once, and the eye reads that as a corner.
 * This one is pulled towards the points and passes near them, inside the shape they outline, so it never overshoots.
 * It starts level at the first point's x. A neck that carries on above it joins without a corner. It ends on the last point.
 */
export function curve(points: readonly Point[]): (at: number) => number {
  const n = points.length;
  // A guide before the first point, mirrored across it, starts the curve level. One past the last, straight on, ends the curve on the last point.
  const before: Point = [2 * points[0][0] - points[1][0], points[1][1]];
  const after: Point = [2 * points[n - 1][0] - points[n - 2][0], 2 * points[n - 1][1] - points[n - 2][1]];
  const guides = [before, ...points, after];
  const xAt = (i: number, t: number) => stretch(guides[i][0], guides[i + 1][0], guides[i + 2][0], guides[i + 3][0], t);
  const yAt = (i: number, t: number) => stretch(guides[i][1], guides[i + 1][1], guides[i + 2][1], guides[i + 3][1], t);
  // Where each stretch starts along x. The guides' x rise, so x rises along the curve.
  const starts: number[] = [];
  for (let i = 0; i < n - 1; i++) starts.push(xAt(i, 0));
  const first = starts[0];
  const last = xAt(n - 2, 1);

  return (at) => {
    if (at <= first) return yAt(0, 0);
    if (at >= last) return yAt(n - 2, 1);
    let i = 0;
    while (i < n - 2 && at > starts[i + 1]) i++;
    // The place along this stretch where x is `at`, by halving.
    let low = 0;
    let high = 1;
    for (let step = 0; step < 32; step++) {
      const mid = (low + high) / 2;
      if (xAt(i, mid) < at) low = mid;
      else high = mid;
    }
    return yAt(i, (low + high) / 2);
  };
}
