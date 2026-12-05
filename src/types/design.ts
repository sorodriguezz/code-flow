/**
 * «Diseño»: the design document, mirroring `src-tauri/src/design/doc.rs`. One tree of nodes the
 * canvas draws, the prototype plays and the export turns into React. Changes are `DesignOp`s,
 * applied in Rust and nowhere else.
 */

export type NodeKind = "frame" | "text" | "image" | "icon" | "input" | "instance" | "vector";

export type StyleMap = Record<string, string | number | boolean | null>;

export interface DesignOverride {
  layout?: StyleMap;
  style?: StyleMap;
  hidden?: boolean;
}

export interface DesignInteraction {
  on: "click" | "hover" | "submit";
  action: "navigate" | "back" | "toggle" | "overlay" | "url";
  target?: string;
  transition?: string;
}

export interface DesignNode {
  id: string;
  type: NodeKind;
  name?: string;
  layout?: StyleMap;
  style?: StyleMap;
  props?: Record<string, unknown>;
  overrides?: Record<string, DesignOverride>;
  interactions?: DesignInteraction[];
  component?: string;
  variant?: string;
  children?: DesignNode[];
}

export interface DesignScreen {
  id: string;
  name: string;
  width: number;
  height?: number;
  breakpoints: number[];
  x: number;
  y: number;
  root: DesignNode;
}

export interface DesignPage {
  id: string;
  name: string;
  screens: DesignScreen[];
}

export interface DesignToken {
  value: string | number;
  dark?: string | number;
}

export interface DesignComponent {
  id: string;
  name: string;
  description?: string;
  props?: Record<string, unknown>;
  variants?: Record<string, Record<string, DesignOverride>>;
  root: DesignNode;
}

export interface DesignFlow {
  id: string;
  from: string;
  to: string;
  label?: string;
}

export interface DesignDoc {
  version: number;
  tokens: Record<string, Record<string, DesignToken>>;
  components: DesignComponent[];
  pages: DesignPage[];
  flows: DesignFlow[];
  /** The art direction, in Markdown, sent with every AI request. */
  direction?: string;
}

export const TOKEN_GROUPS = ["color", "font", "size", "spacing", "radius", "shadow"] as const;
export type TokenGroup = (typeof TOKEN_GROUPS)[number];

export type DesignOp =
  | { op: "add_page"; page: DesignPage; index?: number }
  | { op: "update_page"; id: string; name: string }
  | { op: "remove_page"; id: string }
  | { op: "add_screen"; page: string; screen: Partial<DesignScreen> & { root: DesignNode }; index?: number }
  | { op: "update_screen"; id: string; name?: string; width?: number; height?: number | null; breakpoints?: number[]; x?: number; y?: number }
  | { op: "remove_screen"; id: string }
  | { op: "add_node"; parent: string; node: DesignNode; index?: number }
  | {
      op: "update_node";
      id: string;
      breakpoint?: number;
      name?: string;
      layout?: StyleMap;
      style?: StyleMap;
      props?: Record<string, unknown>;
      hidden?: boolean;
      variant?: string;
    }
  | { op: "remove_node"; id: string }
  | { op: "move_node"; id: string; parent: string; index?: number }
  | { op: "set_interactions"; id: string; interactions: DesignInteraction[] }
  | { op: "set_token"; group: string; name: string; value: string | number | null; dark?: string | number | null }
  | { op: "add_component"; component: DesignComponent }
  | { op: "update_component"; id: string; name?: string; description?: string; props?: Record<string, unknown>; variants?: DesignComponent["variants"] }
  | { op: "remove_component"; id: string }
  | { op: "make_component"; node: string; name: string; id?: string }
  | { op: "add_flow"; flow: DesignFlow }
  | { op: "remove_flow"; id: string }
  | { op: "set_direction"; direction: string };

export interface DesignOutcome {
  index: number;
  ok: boolean;
  error?: string;
}

export interface DesignRow {
  id: string;
  workspaceId: string;
  name: string;
  doc: DesignDoc;
  originProjectId: string | null;
  originPath: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DesignSummary {
  id: string;
  workspaceId: string;
  name: string;
  screens: number;
  components: number;
  pending: number;
  originProjectId: string | null;
  originPath: string | null;
  updatedAt: string;
}

export interface DesignProposal {
  id: string;
  docId: string;
  /** ai, critique, a11y (the app's panel), chat (a repository or workspace chat). */
  origin: string;
  prompt: string;
  summary: string;
  ops: DesignOp[];
  status: "pending" | "accepted" | "partial" | "rejected";
  createdAt: string;
}

export interface DesignA11yFinding {
  severity: "error" | "warning" | "info";
  rule: string;
  screen: string;
  node: string | null;
  message: string;
}

export interface DesignFlowEdge {
  from: string;
  to: string;
  node: string | null;
  label: string;
}

export interface DesignExportFile {
  path: string;
  content: string;
  /** `content` is base64 of a binary file — an image the design holds inside itself. */
  binary?: boolean;
}

export interface DesignStack {
  styling: "css-modules" | "tailwind";
  react: boolean;
  lucide: boolean;
  typescript: boolean;
}

export interface FoundToken {
  group: string;
  name: string;
  value: string;
  dark: string | null;
  source: string;
}
