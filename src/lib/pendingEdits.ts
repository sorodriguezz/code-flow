import { useEffect, useRef } from "react";

/**
 * Text typed but not written yet, app-wide.
 *
 * A field that saves itself a moment after the last key has a moment in which what is on screen is
 * not on disk. Whatever reads the stored copy next — a generation, a publish, opening something
 * else — asks for that moment to be over first, through here, without knowing which field it is.
 */
const pending = new Set<() => Promise<void>>();

export async function flushEdits(): Promise<void> {
  await Promise.all([...pending].map((flush) => flush()));
}

/**
 * Saves `value` a moment after it stops changing, and at once when the field goes away or
 * `flushEdits` asks. `same` says whether it is already what is stored.
 *
 * `save` is kept per edit, not read at the end: a field reused for another record must not write the
 * first one's text into the second.
 */
export function useAutosave<T>(value: T, same: boolean, save: (value: T) => Promise<void> | void, delay = 600): void {
  const next = useRef<{ value: T; save: (value: T) => Promise<void> | void } | null>(null);
  // One after the other: a slow first save must not land over the second.
  const writing = useRef<Promise<void>>(Promise.resolve());
  const flush = useRef(() => {
    const edit = next.current;
    next.current = null;
    if (edit) writing.current = writing.current.then(() => edit.save(edit.value)).catch(() => {});
    return writing.current;
  }).current;
  next.current = same ? null : { value, save };

  useEffect(() => {
    if (same) return;
    const timer = setTimeout(() => void flush(), delay);
    return () => clearTimeout(timer);
    // The value is the edit; a new `save` closure for the same text is not one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, same, delay]);

  useEffect(() => {
    pending.add(flush);
    return () => {
      pending.delete(flush);
      void flush();
    };
  }, [flush]);
}
