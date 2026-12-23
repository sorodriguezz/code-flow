/** One line of the list of Especificación, whatever it is about. */
export interface SpecRow {
  kind: "batch" | "review" | "doc";
  id: string;
  title: string;
  /** What the board calls it (`#482`, `PROJ-12`), for a review. */
  ref?: string;
  /** ISO time of the last change. */
  when: string;
  /** Where it is, in words. */
  state: string;
  tone?: "due" | "error" | "running";
  /** Set when it waits for the person: what the button on the home screen says, and what it opens. */
  todo?: { label: string; open: () => void };
}
