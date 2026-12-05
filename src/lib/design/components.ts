/**
 * Where a component is used: its instances on the screens and inside other components. The
 * Componentes tab shows it on each card, «Ver usos» selects them, and deleting one says how many
 * uses stay behind as plain nodes.
 */
import type { DesignDoc, DesignNode } from "../../types/design";
import { allScreens } from "./tree";

export interface ComponentUses {
  /** Instance ids on screens, in screen order. */
  ids: string[];
  /** Names of the screens that use it, once each. */
  screens: string[];
  /** The first screen holding one, to show it. */
  firstScreen: string | null;
  /** Instances inside other components. */
  inComponents: number;
}

function instancesIn(node: DesignNode, id: string, out: string[]) {
  if (node.type === "instance" && node.component === id) out.push(node.id);
  for (const c of node.children ?? []) instancesIn(c, id, out);
}

export function usesOf(doc: DesignDoc, id: string): ComponentUses {
  const ids: string[] = [];
  const screens: string[] = [];
  let firstScreen: string | null = null;
  for (const s of allScreens(doc)) {
    const here: string[] = [];
    instancesIn(s.root, id, here);
    if (!here.length) continue;
    ids.push(...here);
    screens.push(s.name);
    firstScreen ??= s.id;
  }
  let inComponents = 0;
  for (const c of doc.components) {
    if (c.id === id) continue;
    const here: string[] = [];
    instancesIn(c.root, id, here);
    inComponents += here.length;
  }
  return { ids, screens, firstScreen, inComponents };
}
