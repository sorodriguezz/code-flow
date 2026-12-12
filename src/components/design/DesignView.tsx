/**
 * «Diseño»: UI/UX design inside CodeFlow, driven by AI. The home lists the workspace's designs; a
 * design opens on the canvas with its layers on the left and, on the right, the inspector, the
 * tokens and the AI. The toolbar switches between designing, the UX flow and the prototype, picks
 * the width a screen is seen (and edited) at, and takes the design to a repository.
 */
import { useEffect, useRef, useState } from "react";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import type { ShortcutHandler } from "../../lib/shortcutTypes";
import type { ShortcutId } from "../../lib/shortcuts";
import { chordLabel, isTypingTarget } from "../../lib/keys";
import { bindingFor, useShortcutsStore } from "../../state/shortcutsStore";
import {
  ArrowLeft,
  Frame,
  Image as ImageIcon,
  Moon,
  MousePointerClick,
  Palette,
  PenTool,
  Play,
  Plus,
  Redo2,
  Shapes,
  SlidersHorizontal,
  Link2,
  Sparkles,
  Sun,
  TextCursorInput,
  Trash2,
  Type,
  Undo2,
  Waypoints,
  Smartphone,
  Tablet,
  Monitor,
  FolderGit2,
  Frame as FrameIcon,
  ScanLine,
  Rocket,
  ScanEye,
  FileDown,
  AppWindow,
  MousePointer2,
  Square,
  Circle,
  PanelRightClose,
} from "lucide-react";
import { useDesignStore, listenForDesignChanges, type DesignMode, type DesignTool } from "../../state/designStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import { isFree, numberOf } from "../../lib/design/tools";
import { layoutAt } from "./DesignCanvas";
import { useWorkspaceStore, useActiveProjects } from "../../state/workspaceStore";
import { useT } from "../../state/languageStore";
import { findInDoc, parentOf, screenOf } from "../../lib/design/tree";
import { designOpenFromRepo, designRepoFiles } from "../../lib/tauri/designCommands";
import { pushErrorToast } from "../../state/toastStore";
import { openSatellite } from "../../lib/tauri/windows";
import { prototypeWindowRef } from "./PrototypeWindow";
import { promptAction } from "../../state/promptStore";
import { designActions } from "./designActions";
import { Button, iconButtonClass } from "../common/Button";
import { Segmented } from "../common/Segmented";
import { Tooltip } from "../common/Tooltip";
import { ResizeHandle } from "../common/ResizeHandle";
import { CollapsedPanelBar } from "../common/CollapsedPanelBar";
import { useLayoutStore } from "../../state/layoutStore";
import { DesignCanvas } from "./DesignCanvas";
import { LayersPanel } from "./LayersPanel";
import { Inspector } from "./Inspector";
import { TokensPanel } from "./TokensPanel";
import { DesignAiPanel } from "./DesignAiPanel";
import { FlowMap } from "./FlowMap";
import { PrototypePlayer } from "./PrototypePlayer";
import { ProjectDialog } from "./ProjectDialog";
import { FigmaDialog } from "./FigmaDialog";
import { CompareDialog } from "./CompareDialog";
import { RelatedPanel } from "../links/RelatedPanel";

/** Whether a side panel of the editor is open, remembered across designs and restarts. */
function usePanelOpen(key: string): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(key) !== "0";
    } catch {
      return true;
    }
  });
  const set = (next: boolean) => {
    setOpen(next);
    try {
      localStorage.setItem(key, next ? "1" : "0");
    } catch {
      /* not remembered, still applied */
    }
  };
  return [open, set];
}

export function DesignView() {
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const load = useDesignStore((s) => s.load);
  const current = useDesignStore((s) => s.current);

  useEffect(() => {
    listenForDesignChanges();
    void load(workspaceId);
  }, [workspaceId, load]);

  return <div className="flex h-full min-h-0 flex-col bg-[var(--cf-bg)]">{current ? <Editor /> : <Home />}</div>;
}

function Home() {
  const t = useT();
  const list = useDesignStore((s) => s.list);
  const open = useDesignStore((s) => s.open);
  const create = useDesignStore((s) => s.create);
  const remove = useDesignStore((s) => s.remove);
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const projects = useActiveProjects();
  const [repoFiles, setRepoFiles] = useState<Array<{ projectId: string; project: string; path: string }>>([]);

  useEffect(() => {
    let alive = true;
    Promise.all(projects.map((p) => designRepoFiles(p.id).then((files) => files.map((path) => ({ projectId: p.id, project: p.name, path }))).catch(() => [])))
      .then((all) => alive && setRepoFiles(all.flat()))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [projects]);

  const newDesign = async (width: number) => {
    const name = await promptAction(t("design.newName"), { initial: t("design.untitled"), confirmLabel: t("design.create") });
    if (name) await create(name, width);
  };

  const notOpen = repoFiles.filter((f) => !list.some((d) => d.originProjectId === f.projectId && d.originPath === f.path));

  return (
    <div className="mx-auto w-full max-w-[1040px] overflow-y-auto p-8">
      <div className="mb-1 flex items-center gap-2">
        <PenTool size={18} className="text-[var(--cf-accent)]" />
        <h1 className="text-[18px] font-semibold text-[var(--cf-text)]">{t("tabbar.design")}</h1>
      </div>
      <p className="mb-6 max-w-[680px] text-[13px] leading-relaxed text-[var(--cf-text-muted)]">{t("design.homeIntro")}</p>
      <div className="mb-8 grid grid-cols-3 gap-3">
        {([
          [390, Smartphone, "design.newPhone"],
          [768, Tablet, "design.newTablet"],
          [1440, Monitor, "design.newDesktop"],
        ] as const).map(([w, Icon, key]) => (
          <button key={w} type="button" onClick={() => void newDesign(w)} className="flex items-center gap-3 rounded-xl border border-dashed border-[var(--cf-border-strong)] p-4 text-left hover:border-[var(--cf-accent)] hover:bg-[var(--cf-hover)]">
            <Icon size={20} className="text-[var(--cf-accent)]" />
            <span>
              <span className="block text-[13px] font-medium text-[var(--cf-text)]">{t(key)}</span>
              <span className="text-[11.5px] text-[var(--cf-text-muted)]">{w}px</span>
            </span>
            <Plus size={14} className="ml-auto text-[var(--cf-text-muted)]" />
          </button>
        ))}
      </div>
      <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">{t("design.yourDesigns")}</div>
      {list.length === 0 && <div className="rounded-xl border border-[var(--cf-border)] p-6 text-center text-[12.5px] text-[var(--cf-text-muted)]">{t("design.empty")}</div>}
      <div className="grid grid-cols-3 gap-3">
        {list.map((d) => (
          <div key={d.id} role="button" tabIndex={0} onClick={() => void open(d.id)} onKeyDown={(e) => e.key === "Enter" && void open(d.id)} className="group cursor-pointer rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface)] p-4 hover:border-[var(--cf-accent)]">
            <div className="mb-1 flex items-center gap-2">
              <FrameIcon size={14} className="text-[var(--cf-accent)]" />
              <span className="truncate text-[13px] font-medium text-[var(--cf-text)]">{d.name}</span>
              {d.pending > 0 && <span className="ml-auto rounded-full bg-[var(--cf-accent)] px-1.5 text-[10.5px] text-[var(--cf-on-accent)]">{d.pending}</span>}
            </div>
            <div className="text-[11.5px] text-[var(--cf-text-muted)]">{t("design.counts", { screens: d.screens, components: d.components })}</div>
            {d.originPath && (
              <div className="mt-1 flex items-center gap-1 truncate text-[11px] text-[var(--cf-text-faint)]">
                <FolderGit2 size={11} /> {projects.find((p) => p.id === d.originProjectId)?.name} · {d.originPath}
              </div>
            )}
            <button
              type="button"
              className="mt-2 hidden items-center gap-1 text-[11px] leading-none text-[var(--cf-text-muted)] hover:text-[var(--cf-danger)] group-hover:inline-flex"
              onClick={async (e) => {
                e.stopPropagation();
                const ok = await promptAction(t("design.confirmDelete", { name: d.name }), { initial: "", placeholder: d.name, confirmLabel: t("design.delete"), validate: (v) => (v === d.name ? null : t("design.typeName")) });
                if (ok) await remove(d.id);
              }}
            >
              <Trash2 size={11} className="shrink-0" /> {t("design.delete")}
            </button>
          </div>
        ))}
      </div>
      {notOpen.length > 0 && (
        <>
          <div className="mb-2 mt-8 text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">{t("design.inRepos")}</div>
          <div className="grid gap-1">
            {notOpen.map((f) => (
              <button
                key={`${f.projectId}:${f.path}`}
                type="button"
                onClick={async () => {
                  if (!workspaceId) return;
                  try {
                    const row = await designOpenFromRepo(workspaceId, f.projectId, f.path);
                    await useDesignStore.getState().load(workspaceId);
                    await open(row.id);
                  } catch (e) {
                    pushErrorToast(String(e));
                  }
                }}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
              >
                <FolderGit2 size={13} className="text-[var(--cf-text-muted)]" /> {f.project} · {f.path}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** The drawing tools of the toolbar, with the key that picks each (Figma's where it has one). */
/** `command`: the registry command that picks the tool — its key, as the user has it, is the hint. */
const TOOLS: Array<{ tool: DesignTool; key: TranslationKey; icon: typeof Frame; command?: ShortcutId }> = [
  { tool: "select", key: "design.tool.select", icon: MousePointer2, command: "design.toolSelect" },
  { tool: "frame", key: "design.kind.frame", icon: Frame, command: "design.toolFrame" },
  { tool: "rect", key: "design.tool.rect", icon: Square, command: "design.toolRect" },
  { tool: "ellipse", key: "design.tool.ellipse", icon: Circle, command: "design.toolEllipse" },
  { tool: "text", key: "design.kind.text", icon: Type, command: "design.toolText" },
  { tool: "button", key: "design.button", icon: MousePointerClick },
  { tool: "input", key: "design.kind.input", icon: TextCursorInput },
  { tool: "image", key: "design.kind.image", icon: ImageIcon },
  { tool: "icon", key: "design.kind.icon", icon: Shapes },
];

/** What the right panel's folded bar is labelled: the tab it will open on. */
const SIDE_LABEL = { inspect: "design.inspect", tokens: "design.tokens", ai: "design.ai", links: "links.title" } as const;

function Editor() {
  const t = useT();
  const current = useDesignStore((s) => s.current)!;
  const mode = useDesignStore((s) => s.mode);
  const setMode = useDesignStore((s) => s.setMode);
  const open = useDesignStore((s) => s.open);
  const rename = useDesignStore((s) => s.rename);
  const undo = useDesignStore((s) => s.undo);
  const redo = useDesignStore((s) => s.redo);
  const canUndo = useDesignStore((s) => s.past.length > 0);
  const canRedo = useDesignStore((s) => s.future.length > 0);
  const apply = useDesignStore((s) => s.apply);
  const selection = useDesignStore((s) => s.selection);
  const select = useDesignStore((s) => s.select);
  const activeScreen = useDesignStore((s) => s.activeScreen);
  const breakpoint = useDesignStore((s) => s.breakpoint);
  const setBreakpoint = useDesignStore((s) => s.setBreakpoint);
  const wireframe = useDesignStore((s) => s.wireframe);
  const dark = useDesignStore((s) => s.dark);
  const zoom = useDesignStore((s) => s.zoom);
  const setView = useDesignStore((s) => s.setView);
  const preview = useDesignStore((s) => s.preview);
  const tool = useDesignStore((s) => s.tool);
  const setTool = useDesignStore((s) => s.setTool);
  const pending = useDesignStore((s) => s.proposals.filter((p) => p.status === "pending").length);
  const [side, setSide] = useState<"inspect" | "tokens" | "ai" | "links">("inspect");
  const [leftOpen, setLeftOpen] = usePanelOpen("cf.design.leftPanel");
  const [rightOpen, setRightOpen] = usePanelOpen("cf.design.rightPanel");
  const layersWidth = useLayoutStore((s) => s.sizes.designLayersWidth);
  const sideWidth = useLayoutStore((s) => s.sizes.designSideWidth);
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  const openSide = (next: "inspect" | "tokens" | "ai" | "links") => {
    setSide(next);
    setRightOpen(true);
  };
  const [dialog, setDialog] = useState<null | "implement" | "export" | "attach" | "figma" | "compare">(null);
  const screen = activeScreen ? screenOf(current.doc, activeScreen) : null;

  // A new proposal from a chat brings the AI side forward.
  useEffect(() => {
    if (pending > 0) openSide("ai");
  }, [pending]);

  /**
   * The editor's keys, through the registry (`design` and `canvas.design` in `shortcutCatalog/docs`).
   *
   * The ⌘ ones fire in fields too, so each declines there and the field keeps its own ⌘Z or ⌘C;
   * the bare ones (the tools, Enter) never reach a field at all — the dispatcher keeps typing out of
   * them. Delete, Escape and the arrows stay below as the canvas's own keys, the way a list keeps its
   * arrows: they act on what is selected rather than being commands of their own.
   */
  const panelsOpen = leftOpen || rightOpen;
  const editing = () => !useDesignStore.getState().preview;
  const one = () => (selection.length === 1 ? selection[0] : null);
  const guarded = (run: () => boolean | void): ShortcutHandler => (event) => {
    if (isTypingTarget(event.target)) return false;
    return run();
  };
  const pick = (next: DesignTool): ShortcutHandler => () => {
    if (useDesignStore.getState().mode !== "design" || !editing()) return false;
    setTool(next);
  };
  const order = (to: "forward" | "backward" | "front" | "back") =>
    guarded(() => {
      if (!selection.length || !editing()) return false;
      void designActions.order(to);
    });
  const stepMode = (by: number) => {
    const modes: DesignMode[] = ["design", "flow", "prototype"];
    setMode(modes[(modes.indexOf(useDesignStore.getState().mode) + by + modes.length) % modes.length]);
  };
  const bodyRef = useRef<HTMLDivElement>(null);
  useShortcutHandlers(
    {
      // ⌘. (and Figma's ⌘\) fold both side panels away, or bring them back.
      "design.togglePanels": () => {
        setLeftOpen(!panelsOpen);
        setRightOpen(!panelsOpen);
      },
      "design.nextMode": () => stepMode(1),
      "design.prevMode": () => stepMode(-1),
      // Figma's ⌥⌘Enter presents the prototype; here, in its own window.
      "design.prototype": () =>
        void openSatellite("app", prototypeWindowRef(current.id), `${t("design.prototypeWindow")} · ${current.name}`, useWorkspaceStore.getState().activeWorkspaceId).catch((e) => pushErrorToast(String(e))),
      "design.undo": guarded(() => void undo()),
      "design.redo": guarded(() => void redo()),
      // The clipboard keys, as the right-click menu: copy, cut, paste, duplicate, select all.
      "design.copy": guarded(() => editing() && selection.length > 0 && designActions.copy()),
      "design.cut": guarded(() => {
        if (!editing() || !selection.length) return false;
        void designActions.cut();
      }),
      "design.paste": guarded(() => {
        if (!editing() || !useDesignStore.getState().clipboard.length) return false;
        void designActions.paste();
      }),
      "design.duplicate": guarded(() => {
        if (!editing() || !selection.length) return false;
        void designActions.duplicate();
      }),
      "design.selectAll": guarded(() => {
        if (!editing()) return false;
        designActions.selectAll();
      }),
      // One layer up or down; with ⌥, to the front or the back.
      "design.bringForward": order("forward"),
      "design.sendBackward": order("backward"),
      "design.bringToFront": order("front"),
      "design.sendToBack": order("back"),
      // ⌥⌘G puts the selection in a frame; ⇧⌘G takes a frame's contents out of it.
      "design.frameSelection": guarded(() => {
        if (!selection.length) return false;
        void designActions.group(t);
      }),
      "design.ungroup": guarded(() => {
        const id = one();
        if (!id) return false;
        void designActions.ungroup(id);
      }),
      "design.renameLayer": guarded(() => {
        const id = one();
        if (!id || !editing()) return false;
        void designActions.rename(t, id);
      }),
      // As the right-click menu's «Crear componente»: a node on a screen, not already a use of one.
      "design.createComponent": guarded(() => {
        const id = one();
        const doc = useDesignStore.getState().current?.doc;
        const found = id && doc ? findInDoc(doc, id) : null;
        if (!found || !found.screen || found.node.type === "instance" || !editing()) return false;
        void apply([{ op: "make_component", node: found.node.id, name: found.node.name ?? t("design.component") }]);
      }),
      "design.toolSelect": pick("select"),
      "design.toolFrame": pick("frame"),
      "design.toolRect": pick("rect"),
      "design.toolEllipse": pick("ellipse"),
      "design.toolText": pick("text"),
      // Enter goes into what is selected — the text of a text node, the children of a frame — and
      // ⇧Enter back out to its parent, as in Figma. The canvas's (`canvas.design`): on a focused
      // button Enter is the button's.
      "design.selectChildren": () => {
        const id = one();
        const doc = useDesignStore.getState().current?.doc;
        const found = id && doc && editing() ? findInDoc(doc, id) : null;
        if (!found) return false;
        if (found.screen && (found.node.type === "text" || typeof found.node.props?.text === "string")) {
          useDesignStore.getState().editText(found.node.id);
          return;
        }
        if (!found.node.children?.length) return false;
        select(found.node.children.map((c) => c.id));
      },
      "design.selectParent": () => {
        const id = selection[0];
        const doc = useDesignStore.getState().current?.doc;
        const found = id && doc && editing() ? findInDoc(doc, id) : null;
        const root = found ? (found.screen?.root ?? found.component?.root ?? null) : null;
        const parent = root && id ? parentOf(root, id) : null;
        // A screen's root is the artboard, not a layer to land on.
        if (!parent || parent.id === root?.id) return false;
        select([parent.id]);
      },
    },
    { root: bodyRef },
  );

  // The canvas's own keys: delete, escape and the nudging arrows.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingTarget(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.key === "Delete" || e.key === "Backspace") && selection.length) {
        e.preventDefault();
        void designActions.remove();
      } else if (e.key === "Escape") {
        // First the tool, then the selection, then the component open on its artboard.
        if (useDesignStore.getState().tool !== "select") setTool("select");
        else if (selection.length || !useDesignStore.getState().editingComponent) select([]);
        else useDesignStore.getState().editComponent(null);
      } else if (e.key.startsWith("Arrow") && selection.length && !useDesignStore.getState().preview) {
        // Arrows nudge what sits free by a pixel, ten with ⇧.
        const doc = useDesignStore.getState().current!.doc;
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        const ops = selection.flatMap((id) => {
          const found = findInDoc(doc, id);
          if (!found?.screen) return [];
          const bp = breakpoint && breakpoint !== found.screen.width ? breakpoint : undefined;
          const layout = layoutAt(found.node, bp);
          if (!isFree({ ...found.node, layout })) return [];
          return [{ op: "update_node" as const, id, breakpoint: bp, layout: { x: numberOf(layout.x) + dx, y: numberOf(layout.y) + dy } }];
        });
        if (ops.length) {
          e.preventDefault();
          void apply(ops);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, apply, select, setTool, breakpoint]);

  const overrides = useShortcutsStore((s) => s.overrides);
  const panelsChord = bindingFor("design.togglePanels", overrides);
  const panelsHint = panelsChord ? ` (${chordLabel(panelsChord)})` : "";
  const toolHint = (command: ShortcutId | undefined) => {
    const chord = command ? bindingFor(command, overrides) : null;
    return chord ? chordLabel(chord) : "";
  };

  const widths = Array.from(new Set([screen?.width ?? 390, 390, 768, 1440, ...(screen?.breakpoints ?? [])])).sort((a, b) => a - b);

  return (
    <>
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-[var(--cf-border)] bg-[var(--cf-surface)] px-2">
        <Tooltip label={t("design.allDesigns")}>
          <button type="button" className={iconButtonClass({ size: "sm" })} onClick={() => void open(null)} aria-label={t("design.allDesigns")}>
            <ArrowLeft size={15} />
          </button>
        </Tooltip>
        <button
          type="button"
          className="max-w-[220px] truncate rounded px-1.5 text-[13px] font-medium text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
          onClick={async () => {
            const name = await promptAction(t("design.rename"), { initial: current.name, confirmLabel: t("design.rename") });
            if (name) await rename(current.id, name);
          }}
        >
          {current.name}
        </button>
        {current.originPath && (
          <Tooltip label={current.originPath}>
            <FolderGit2 size={13} className="text-[var(--cf-text-muted)]" />
          </Tooltip>
        )}
        <div className="mx-1 h-5 w-px bg-[var(--cf-border)]" />
        <Segmented<DesignMode>
          layoutId="design-mode"
          size="sm"
          value={mode}
          onChange={setMode}
          options={[
            { value: "design", label: t("design.mode.design"), icon: PenTool },
            { value: "flow", label: t("design.mode.flow"), icon: Waypoints },
            { value: "prototype", label: t("design.mode.prototype"), icon: Play },
          ]}
        />
        {mode === "design" && (
          <>
            <div className="mx-1 h-5 w-px bg-[var(--cf-border)]" />
            {TOOLS.map((x) => (
              <Tooltip key={x.tool} label={toolHint(x.command) ? `${t(x.key)} (${toolHint(x.command)})` : t(x.key)}>
                <button
                  type="button"
                  disabled={!!preview}
                  data-tool={x.tool}
                  className={iconButtonClass({ size: "sm", active: tool === x.tool })}
                  onClick={() => setTool(tool === x.tool && x.tool !== "select" ? "select" : x.tool)}
                  aria-label={t(x.key)}
                  aria-pressed={tool === x.tool}
                >
                  <x.icon size={15} />
                </button>
              </Tooltip>
            ))}
          </>
        )}
        <div className="mx-1 h-5 w-px bg-[var(--cf-border)]" />
        <select
          value={breakpoint ?? ""}
          onChange={(e) => setBreakpoint(e.target.value ? Number(e.target.value) : null)}
          title={t("design.viewWidth")}
          className="h-7 rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-1 text-[12px] text-[var(--cf-text)]"
        >
          <option value="">{t("design.baseWidth", { width: screen?.width ?? "—" })}</option>
          {widths
            .filter((w) => w !== screen?.width)
            .map((w) => (
              <option key={w} value={w}>
                {w}px
              </option>
            ))}
        </select>
        <Tooltip label={t("design.wireframe")}>
          <button type="button" className={iconButtonClass({ size: "sm", active: wireframe })} onClick={() => setView({ wireframe: !wireframe })} aria-label={t("design.wireframe")}>
            <ScanLine size={15} />
          </button>
        </Tooltip>
        <Tooltip label={dark ? t("design.lightMode") : t("design.darkMode")}>
          <button type="button" className={iconButtonClass({ size: "sm" })} onClick={() => setView({ dark: !dark })} aria-label={t("design.darkMode")}>
            {dark ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </Tooltip>
        <span className="w-11 text-center text-[11.5px] tabular-nums text-[var(--cf-text-muted)]">{Math.round(zoom * 100)}%</span>
        <Tooltip label={t("design.prototypeWindowOpen")}>
          <button
            type="button"
            className={iconButtonClass({ size: "sm" })}
            aria-label={t("design.prototypeWindowOpen")}
            onClick={() => void openSatellite("app", prototypeWindowRef(current.id), `${t("design.prototypeWindow")} · ${current.name}`, useWorkspaceStore.getState().activeWorkspaceId).catch((e) => pushErrorToast(String(e)))}
          >
            <AppWindow size={15} />
          </button>
        </Tooltip>
        <div className="ml-auto flex items-center gap-1">
          <Tooltip label={t("design.undo")}>
            <button type="button" disabled={!canUndo} className={iconButtonClass({ size: "sm" })} onClick={() => void undo()} aria-label={t("design.undo")}>
              <Undo2 size={15} />
            </button>
          </Tooltip>
          <Tooltip label={t("design.redo")}>
            <button type="button" disabled={!canRedo} className={iconButtonClass({ size: "sm" })} onClick={() => void redo()} aria-label={t("design.redo")}>
              <Redo2 size={15} />
            </button>
          </Tooltip>
          <Button size="sm" variant="ghost" onClick={() => setDialog("figma")}>
            <FileDown size={13} /> Figma
          </Button>
          <Tooltip label={t("design.compareHint")}>
            <Button size="sm" variant="ghost" disabled={!screen} onClick={() => setDialog("compare")}>
              <ScanEye size={13} /> {t("design.compare")}
            </Button>
          </Tooltip>
          <Button size="sm" variant="ghost" onClick={() => setDialog("export")}>
            {t("design.exportCode")}
          </Button>
          <Button size="sm" variant="primary" onClick={() => setDialog("implement")}>
            <Rocket size={13} /> {t("design.implement")}
          </Button>
        </div>
      </div>
      <div ref={bodyRef} className="flex min-h-0 flex-1">
        {mode === "design" &&
          (leftOpen ? (
            <>
              <LayersPanel width={layersWidth} onCollapse={() => setLeftOpen(false)} />
              {/* Seamless: the panel already draws its own border, and a second line a pixel away
                  reads as a doubled edge. Dragged well past the minimum, it folds like ⌘. does. */}
              <ResizeHandle
                axis="x"
                seamless
                value={layersWidth}
                min={200}
                max={440}
                onChange={(v) => setSize("designLayersWidth", v)}
                onCommit={(v) => commitSize("designLayersWidth", v)}
                collapseBeyond={80}
                onCollapse={() => setLeftOpen(false)}
              />
            </>
          ) : (
            // Folded to the same bar the Diagramas sidebar folds to: the whole height one button.
            <CollapsedPanelBar label={t("design.layers")} title={`${t("design.showLayers")}${panelsHint}`} onExpand={() => setLeftOpen(true)} />
          ))}
        {mode === "design" ? <DesignCanvas /> : mode === "flow" ? <FlowMap /> : <PrototypePlayer />}
        {!rightOpen ? (
          <CollapsedPanelBar
            side="right"
            label={pending ? `${t(SIDE_LABEL[side])} · ${pending}` : t(SIDE_LABEL[side])}
            title={`${t("design.expandPanel")}${panelsHint}`}
            onExpand={() => setRightOpen(true)}
          />
        ) : (
        <>
        {/* Anchored to the right edge, so dragging left (toward the canvas) widens it. */}
        <ResizeHandle
          axis="x"
          seamless
          invert
          value={sideWidth}
          min={260}
          max={560}
          onChange={(v) => setSize("designSideWidth", v)}
          onCommit={(v) => commitSize("designSideWidth", v)}
          collapseBeyond={80}
          onCollapse={() => setRightOpen(false)}
        />
        <div style={{ width: sideWidth }} className="cf-fade-in flex min-h-0 shrink-0 flex-col border-l border-[var(--cf-border)] bg-[var(--cf-surface)]">
          <div className="flex items-center gap-1 border-b border-[var(--cf-border)] p-1.5">
            <Tooltip label={`${t("design.collapsePanel")}${panelsHint}`}>
              <button type="button" className={iconButtonClass({ size: "sm" })} onClick={() => setRightOpen(false)} aria-label={t("design.collapsePanel")}>
                <PanelRightClose size={15} />
              </button>
            </Tooltip>
            <div className="min-w-0 flex-1">
            <Segmented
              layoutId="design-side"
              size="sm"
              full
              value={side}
              onChange={setSide}
              options={[
                { value: "inspect", label: t("design.inspect"), icon: SlidersHorizontal },
                { value: "tokens", label: t("design.tokens"), icon: Palette },
                { value: "ai", label: pending ? `${t("design.ai")} · ${pending}` : t("design.ai"), icon: Sparkles },
              ]}
            />
            </div>
            {/* «Hilo» beside the three, not among them: four labels do not fit this width. */}
            <Tooltip label={t("links.title")}>
              <button
                type="button"
                aria-pressed={side === "links"}
                aria-label={t("links.title")}
                onClick={() => setSide(side === "links" ? "inspect" : "links")}
                className={`${iconButtonClass({ size: "sm" })} ${side === "links" ? "bg-[var(--cf-accent-soft)] !text-[var(--cf-accent)]" : ""}`}
              >
                <Link2 size={15} />
              </button>
            </Tooltip>
          </div>
          {preview && side !== "ai" && (
            <div className="border-b border-[var(--cf-border)] bg-[var(--cf-accent-soft)] px-3 py-1.5 text-[11.5px] text-[var(--cf-accent)]">
              {t("design.previewing")}
            </div>
          )}
          {side === "inspect" && <Inspector />}
          {side === "tokens" && <TokensPanel />}
          {side === "ai" && <DesignAiPanel />}
          {/* «Hilo»: the story this design draws, the note it came from, the chat that made it. */}
          {side === "links" && <RelatedPanel target={`design:${current.id}`} workspaceId={current.workspaceId} className="flex-1 pt-1" />}
        </div>
        </>
        )}
      </div>
      {dialog === "figma" && <FigmaDialog onClose={() => setDialog(null)} />}
      {dialog === "compare" && <CompareDialog onClose={() => setDialog(null)} />}
      {dialog && dialog !== "figma" && dialog !== "compare" && <ProjectDialog initial={dialog} onClose={() => setDialog(null)} />}
    </>
  );
}
