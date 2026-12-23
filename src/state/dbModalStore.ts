import { create } from "zustand";

import type { DbColumn, DbFilterTarget, DbForeignKey, DbKind, DbNode, DbNodeRef } from "../types/database";
import type { ParamValue, QueryParam } from "../lib/db/queryParams";

/**
 * Which of the database workspace's modals is on screen.
 *
 * Same reasoning as `apiModalStore`: they are opened from places that can't see each other — the
 * explorer header, a connection's context menu, the empty state, and a console's toolbar — and the
 * connection dialog has to outlive the menu that opened it. `DatabaseView` is the sole renderer.
 */
export type DbModal =
  /** The connection dialog on a blank form for a driver already chosen. The driver is picked
   * *before* the dialog opens — from the menu the `+` expands — because it decides what every field
   * in the dialog means, and a dialog that opens on Postgres when you came for IRIS asks you to
   * undo a choice you never made. `driver` is a catalogue id (`lib/db/drivers`). */
  /** `group` is where in the tree it lands — set when the dialog was opened from a folder's own
   * menu, so "new connection here" files it there rather than dropping it in ungrouped for the
   * user to drag back. Absent means ungrouped. */
  | { kind: "newConnection"; driver: string; group?: string }
  /** The connection dialog on its Drivers list — on one driver, when `driverId` names it. */
  | { kind: "drivers"; driverId?: string }
  /** The connection dialog on an existing connection. */
  | { kind: "connection"; connectionId: string }
  /** The connection dialog with nothing in particular selected — "manage my connections", which is
   * how it opens from the workspace rather than from one connection's menu. */
  | { kind: "connections" }
  /** A saved connection as a link to send to someone, with or without its password. */
  | { kind: "shareConnection"; connectionId: string }
  /** A link someone shared, saved as a new connection after a preview. `text` prefills the box (a
   * link opened from outside); `group` is where it lands. */
  | { kind: "importConnection"; text?: string; group?: string }
  /** The name filter on one level of the tree. `target` *is* the scope — it comes from whatever was
   * right-clicked, and the dialog neither asks about it nor offers to change it. */
  | { kind: "objectFilter"; connectionId: string; target: DbFilterTarget }
  /** One cell's full value, for the ones a grid row can't show. */
  | {
      kind: "cell";
      column: string;
      /** The column's type, when known: a JSON column only takes well-formed JSON. */
      type?: string;
      value: string | null;
      editable: boolean;
      onSave?: (value: string | null) => void;
    }
  /**
   * Rows read down instead of across — one field per line.
   *
   * A grid is the wrong shape for a wide table: forty columns means reading one row is horizontal
   * scrolling, and comparing two of them is impossible. This is the same rows turned on their side,
   * which is how you actually read a record.
   */
  | {
      kind: "records";
      title: string;
      /**
       * Whose rules the fields are read by — what counts as an identity here, whether a type on a
       * column describes the field or only the record that answered, whether references exist at
       * all. See `lib/db/engineModel`.
       */
      engine: DbKind;
      columns: DbColumn[];
      /** The chosen rows, each carrying its own number in the page it came from. */
      records: { index: number; values: (string | null)[] }[];
      /**
       * What a catalog read knows about these fields.
       *
       * Absent when the rows came from a console: an arbitrary query has no one table to resolve
       * against, so the only identity left to mark is the one the engine names by convention. The
       * table browser has both and passes both.
       */
      primaryKeys?: Set<string>;
      foreignKeys?: Map<string, DbForeignKey>;
    }
  /**
   * One document, edited as a document.
   *
   * Confirming stages a replacement (or an insert, when cloning) — it does not write. See
   * `DocumentEditorModal` for why a document can't be edited as a row of cells.
   */
  | {
      kind: "document";
      title: string;
      text: string;
      mode: "edit" | "clone";
      onSave: (text: string) => void;
    }
  /** A data tab's staged edits, value by value and as the exact statements, before they run.
   *  `onDone` hears whether they were saved — `false` too when the dialog is simply closed. */
  | { kind: "preview"; tabId: string; reload?: boolean; onDone?: (saved: boolean) => void }
  /** A console statement that writes on production, or one with no `WHERE`, before it is sent. */
  | {
      kind: "confirmRun";
      tabId: string;
      statement: string;
      production: boolean;
      /** The statements that would touch every row of their table. */
      unguarded: string[];
      /** Whether «Ejecutar y confirmar después» is on offer. */
      canHold: boolean;
      /** `null` when it was closed without an answer. */
      onAnswer: (answer: "run" | "hold" | null) => void;
    }
  /** A CSV file into the table a data tab shows; the tab reloads when rows were kept. */
  | { kind: "importCsv"; connectionId: string; node: DbNodeRef; tabId: string }
  /** The values for a console statement's placeholders (`:name`, `${name}`, `?`), before it runs. */
  | {
      kind: "params";
      params: QueryParam[];
      language: "sql" | "javascript" | "redis";
      onRun: (values: Record<string, ParamValue>) => void;
    }
  /** The console's snippets — with `draft` filled in when "save selection as snippet" opened it. */
  | { kind: "snippets"; draft?: { body: string; language: "sql" | "javascript" | "redis" } }
  /** What is running on the server right now, and what is blocking what. */
  | { kind: "sessions"; connectionId: string; database: string | null }
  /** Go to any table, view or routine of the connected servers by name — ⌘O. */
  | { kind: "objectSearch" }
  /** A table's columns, keys and indexes as a form that writes the `CREATE`/`ALTER` for you. */
  | { kind: "tableDesigner"; connectionId: string; node: DbNodeRef }
  /** Backup or restore through the engine's own tools. */
  | { kind: "backup"; connectionId: string; database: string | null; mode: "backup" | "restore" }
  /** Plausible rows for a table, as INSERTs to run or to open in a console. */
  | { kind: "fakeData"; connectionId: string; node: DbNode }
  /** Two schemas side by side, and the script that makes one look like the other. */
  | { kind: "schemaCompare"; connectionId: string; database: string | null; schema: string | null };

/** How many `DatabaseView`s are drawing these modals. With none, a question asked from elsewhere —
 *  Codi running a statement with the client closed — would wait for an answer nobody can give. */
let hosts = 0;

export function registerDbModalHost(): () => void {
  hosts += 1;
  return () => {
    hosts -= 1;
  };
}

export const hasDbModalHost = () => hosts > 0;

/** Tells whoever is waiting on a dialog that it is gone. Harmless after a real answer: a promise
 *  only takes its first. */
function dismiss(modal: DbModal | null) {
  if (modal?.kind === "confirmRun") modal.onAnswer(null);
  if (modal?.kind === "preview") modal.onDone?.(false);
}

interface DbModalState {
  modal: DbModal | null;
  openDbModal: (modal: DbModal) => void;
  closeDbModal: () => void;
}

export const useDbModalStore = create<DbModalState>((set, get) => ({
  modal: null,
  openDbModal: (modal) => {
    const before = get().modal;
    set({ modal });
    dismiss(before);
  },
  closeDbModal: () => {
    const before = get().modal;
    set({ modal: null });
    dismiss(before);
  },
}));
