import { BookText, FileCode2, Network } from "lucide-react";
import type { DocScope } from "../../../types/domain";

export const FIELD =
  "w-full rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2 py-1.5 text-[12px] outline-none focus:border-[var(--cf-accent)]";

/** The two kinds of document, drawn the same wherever one is named. */
export const SCOPE_ICON: Record<DocScope, typeof BookText> = { repo: FileCode2, workspace: Network };
