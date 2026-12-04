export interface Interval {
  start: number;
  end: number;
}

// TODO: accept Date values as well as numbers.
export function isValid(interval: Interval): boolean {
  return interval.start < interval.end;
}

/**
 * Whether two reservations overlap. Intervals are half-open, [start, end): one that ends
 * exactly when another starts does not overlap it.
 */
export function overlaps(a: Interval, b: Interval): boolean {
  if (!isValid(a) || !isValid(b)) throw new Error('invalid interval');
  return a.start < b.end && b.start < a.end;
}
