/**
 * What the right-click menu and its keys do — on the canvas and in the layers list alike: copy,
 * cut, paste, duplicate, layer order, frame a selection and take it out again, rename, make a
 * component, delete; and for a screen, rename, duplicate and delete it. The edits themselves are
 * built in `lib/design/actions.ts`; this is where they meet the store, the DOM and the words.
 */
import type { LucideIcon } from "lucide-react";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  ClipboardPaste,
  Component as ComponentIcon,
  Copy,
  CopyPlus,
  Frame,
  Pencil,
  Scissors,
  SquareDashed,
  Trash2,
  Type,
  Ungroup,
  CornerLeftUp,
  BoxSelect,
} from "lucide-react";
import type { MenuItem } from "../common/ContextMenu";
import type { Translate } from "../../state/languageStore";
import { useDesignStore } from "../../state/designStore";
import { promptAction } from "../../state/promptStore";
import { confirmAction } from "../../state/confirmStore";
import { translate } from "../../state/languageStore";
import { pushSuccessToast } from "../../state/toastStore";
import { usesOf } from "../../lib/design/components";
import { findInDoc, parentOf, screenOf } from "../../lib/design/tree";
import { canOrder, duplicateOps, duplicateScreenOp, editable, groupOps, orderOps, pasteOps, ungroupOps, type Order } from "../../lib/design/actions";

type T = Translate;

const state = () => useDesignStore.getState();

/** The width an edit goes to: an override when the canvas shows another width than the screen's. */
function breakpointOf(id: string): number | undefined {
  const { current, breakpoint } = state();
  const screen = current ? findInDoc(current.doc, id)?.screen : null;
  return breakpoint && screen && breakpoint !== screen.width ? breakpoint : undefined;
}

/** A node's size on the canvas, in design pixels. */
function sizeOf(id: string): { w: number; h: number } | null {
  const el = document.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const z = state().zoom || 1;
  return { w: r.width / z, h: r.height / z };
}

const isRootId = (id: string) => {
  const doc = state().current?.doc;
  return !!doc && doc.pages.some((p) => p.screens.some((s) => s.root.id === id));
};

export const designActions = {
  copy(ids = state().selection): boolean {
    const doc = state().current?.doc;
    if (!doc) return false;
    const nodes = editable(doc, ids).map((i) => i.node);
    if (!nodes.length) return false;
    state().setClipboard(nodes);
    return true;
  },

  async cut(ids = state().selection) {
    if (!designActions.copy(ids)) return;
    await designActions.remove(ids);
  },

  /** Into the node given (a frame: inside it; anything else: after it), or the selected one, or the screen. */
  async paste(target?: string | null) {
    const { current, clipboard, selection, activeScreen } = state();
    if (!current || !clipboard.length) return;
    const into = target ?? (selection.length === 1 ? selection[0] : null) ?? (activeScreen ? screenOf(current.doc, activeScreen)?.root.id : null) ?? null;
    // A paste into the frame the copies came from lands beside them, not on them.
    const from = clipboard.map((n) => findInDoc(current.doc, n.id)).filter(Boolean);
    const r = pasteOps(current.doc, clipboard, into, { offset: from.length > 0 });
    if (!r) return;
    const out = await state().apply(r.ops);
    if (out.every((o) => o.ok)) state().select(r.ids);
  },

  async duplicate(ids = state().selection) {
    const doc = state().current?.doc;
    if (!doc) return;
    const r = duplicateOps(doc, ids);
    if (!r.ops.length) return;
    const out = await state().apply(r.ops);
    if (out.every((o) => o.ok)) state().select(r.ids);
  },

  async remove(ids = state().selection) {
    const doc = state().current?.doc;
    if (!doc) return;
    const items = editable(doc, ids);
    // A component's own root, picked in the gallery or the list, deletes the component.
    const components = doc.components.filter((c) => ids.includes(c.root.id));
    if (!items.length && !components.length) return;
    // Its own root, open on its artboard: deleting it is deleting the component, said first.
    if (components.length) {
      for (const c of components) await designActions.removeComponent(c.id);
      if (!items.length) return;
    }
    await state().apply(items.map((i) => ({ op: "remove_node" as const, id: i.node.id })));
    state().select([]);
  },

  /**
   * Deletes a component. Its uses stay as plain nodes that look the same (Rust's `remove_component`);
   * with uses, asked first. Undone with ⌘Z like any change.
   */
  async removeComponent(id: string) {
    const doc = state().current?.doc;
    const component = doc?.components.find((c) => c.id === id);
    if (!doc || !component) return;
    const uses = usesOf(doc, id);
    const count = uses.ids.length + uses.inComponents;
    if (count > 0 && !(await confirmAction(translate("design.deleteComponentConfirm", { name: component.name, count }), true, translate("design.deleteComponentKeep")))) return;
    const out = await state().apply([{ op: "remove_component", id }]);
    if (!out.every((o) => o.ok)) return;
    if (state().editingComponent === id) state().editComponent(null);
    state().select([]);
    pushSuccessToast(translate(count ? "design.componentDeletedKept" : "design.componentDeleted", { name: component.name }));
  },

  /** «Ver usos»: its instances selected, on the first screen that holds one. */
  showUses(id: string) {
    const doc = state().current?.doc;
    if (!doc) return;
    const uses = usesOf(doc, id);
    if (uses.firstScreen) state().setScreen(uses.firstScreen);
    state().select(uses.ids);
  },

  async order(to: Order, ids = state().selection) {
    const doc = state().current?.doc;
    if (!doc) return;
    const ops = orderOps(doc, ids, to);
    if (ops.length) await state().apply(ops);
  },

  async group(t: T, ids = state().selection) {
    const doc = state().current?.doc;
    if (!doc || !ids.length) return;
    const r = groupOps(doc, ids, breakpointOf(ids[0]), t("design.kind.frame"), sizeOf);
    if (!r) return;
    const out = await state().apply(r.ops);
    if (out.every((o) => o.ok)) state().select([r.id]);
  },

  async ungroup(id: string) {
    const doc = state().current?.doc;
    if (!doc) return;
    const r = ungroupOps(doc, id, breakpointOf(id));
    if (!r) return;
    const out = await state().apply(r.ops);
    if (out.every((o) => o.ok)) state().select(r.ids);
  },

  selectAll() {
    const { current, activeScreen, selection } = state();
    if (!current) return;
    // The siblings of what is selected, or everything placed on the active screen.
    const first = selection[0] ? findInDoc(current.doc, selection[0]) : null;
    const root = first?.screen?.root ?? (activeScreen ? screenOf(current.doc, activeScreen)?.root : null);
    if (!root) return;
    const parent = first && first.node.id !== root.id ? parentOf(root, first.node.id) : root;
    state().select((parent?.children ?? []).map((c) => c.id));
  },

  async rename(t: T, id: string) {
    const doc = state().current?.doc;
    const found = doc ? findInDoc(doc, id) : null;
    if (!found) return;
    const name = await promptAction(t("design.rename"), { initial: found.node.name ?? "", confirmLabel: t("design.rename"), allowEmpty: true });
    if (name !== null && name !== undefined) await state().apply([{ op: "update_node", id, name: name.trim() }]);
  },

  async renameScreen(t: T, screenId: string) {
    const doc = state().current?.doc;
    const screen = doc ? screenOf(doc, screenId) : null;
    if (!screen) return;
    const name = await promptAction(t("design.rename"), { initial: screen.name, confirmLabel: t("design.rename") });
    if (name?.trim()) await state().apply([{ op: "update_screen", id: screenId, name: name.trim() }]);
  },

  async renameComponent(t: T, id: string) {
    const component = state().current?.doc.components.find((c) => c.id === id);
    if (!component) return;
    const name = await promptAction(t("design.rename"), { initial: component.name, confirmLabel: t("design.rename") });
    if (name?.trim() && name.trim() !== component.name) await state().apply([{ op: "update_component", id, name: name.trim() }]);
  },

  async duplicateScreen(t: T, screenId: string) {
    const doc = state().current?.doc;
    const screen = doc ? screenOf(doc, screenId) : null;
    const op = doc && screen ? duplicateScreenOp(doc, screenId, t("design.copyOf", { name: screen.name })) : null;
    if (op) await state().apply([op]);
  },
};

const item = (label: string, icon: LucideIcon, onClick: () => void, extra: Partial<MenuItem> = {}): MenuItem => ({ label, icon, onClick, ...extra });

/** The menu for what was right-clicked. `ids`: the nodes it acts on (the selection, when the click was on it). */
export function nodeMenu(t: T, ids: string[]): MenuItem[] {
  const { current, clipboard } = state();
  const doc = current?.doc;
  if (!doc || !ids.length) return [];
  // A screen's root: the screen itself.
  if (ids.length === 1 && isRootId(ids[0])) {
    const screen = findInDoc(doc, ids[0])?.screen;
    if (!screen) return [];
    return [
      item(t("design.paste"), ClipboardPaste, () => void designActions.paste(ids[0]), { disabled: !clipboard.length }),
      item(t("design.selectAll"), BoxSelect, () => {
        state().setScreen(screen.id);
        state().select((screen.root.children ?? []).map((c) => c.id));
      }, { disabled: !screen.root.children?.length }),
      item(t("design.renameScreen"), Pencil, () => void designActions.renameScreen(t, screen.id), { separated: true }),
      item(t("design.duplicateScreen"), CopyPlus, () => void designActions.duplicateScreen(t, screen.id)),
      item(t("design.deleteScreen"), Trash2, () => void state().apply([{ op: "remove_screen", id: screen.id }]), { danger: true, separated: true }),
    ];
  }
  // A component's root: the component itself.
  const component = ids.length === 1 ? doc.components.find((c) => c.root.id === ids[0]) : undefined;
  if (component) return [item(t("design.deleteComponent"), Trash2, () => void designActions.removeComponent(component.id), { danger: true })];
  const items = editable(doc, ids);
  if (!items.length) return [];
  const one = items.length === 1 ? items[0] : null;
  const node = one?.node;
  const textLike = !!node && (node.type === "text" || typeof node.props?.text === "string");
  const groupable = items.every((i) => i.parent.id === items[0].parent.id);
  const out: MenuItem[] = [];
  if (textLike && one?.screen) out.push(item(t("design.editText"), Type, () => state().editText(node!.id)));
  out.push(
    item(t("design.copy"), Copy, () => designActions.copy(ids), { separated: out.length > 0 }),
    item(t("design.cut"), Scissors, () => void designActions.cut(ids)),
    item(t("design.paste"), ClipboardPaste, () => void designActions.paste(ids.length === 1 ? ids[0] : null), { disabled: !clipboard.length }),
    item(t("design.duplicateAction"), CopyPlus, () => void designActions.duplicate(ids)),
    item(t("design.bringToFront"), ArrowUpToLine, () => void designActions.order("front", ids), { separated: true, disabled: !canOrder(doc, ids, "front") }),
    item(t("design.bringForward"), ArrowUp, () => void designActions.order("forward", ids), { disabled: !canOrder(doc, ids, "forward") }),
    item(t("design.sendBackward"), ArrowDown, () => void designActions.order("backward", ids), { disabled: !canOrder(doc, ids, "backward") }),
    item(t("design.sendToBack"), ArrowDownToLine, () => void designActions.order("back", ids), { disabled: !canOrder(doc, ids, "back") }),
    item(t("design.groupInFrame"), Frame, () => void designActions.group(t, ids), { separated: true, disabled: !groupable }),
  );
  if (node?.type === "frame" && node.children?.length) out.push(item(t("design.ungroup"), Ungroup, () => void designActions.ungroup(node.id)));
  if (one && one.parent.id !== one.root.id) out.push(item(t("design.selectParent"), CornerLeftUp, () => state().select([one.parent.id])));
  if (node && node.type === "frame" && node.children?.length) out.push(item(t("design.selectChildren"), SquareDashed, () => state().select(node.children!.map((c) => c.id))));
  if (node) out.push(item(t("design.rename"), Pencil, () => void designActions.rename(t, node.id), { separated: true }));
  if (node && node.type !== "instance" && one?.screen)
    out.push(item(t("design.makeComponent"), ComponentIcon, () => void state().apply([{ op: "make_component", node: node.id, name: node.name ?? t("design.component") }])));
  out.push(item(t("design.delete"), Trash2, () => void designActions.remove(ids), { danger: true, separated: true }));
  return out;
}

/** What a right-click on `id` acts on: the whole selection when `id` is in it, else `id` alone (and it becomes the selection). */
export function menuTargets(id: string): string[] {
  const { selection, select } = state();
  if (selection.includes(id)) return selection;
  select(isRootId(id) ? [] : [id]);
  return [id];
}
