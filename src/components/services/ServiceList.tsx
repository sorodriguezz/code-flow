import { useState, type MouseEvent, type ReactNode } from "react";
import {
  AppWindow,
  Bug,
  ChevronDown,
  MessageSquareText,
  ChevronRight,
  CirclePlay,
  Container,
  Copy,
  FolderPlus,
  MoreHorizontal,
  Network,
  Pencil,
  Plus,
  Radar,
  RotateCw,
  Square,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { canDebugService } from "../../lib/serviceDebug";
import { askInWorkspaceChat } from "../../lib/aiPanelNav";
import { serviceLog } from "../../lib/tauri/services";
import { openInCodeFlow } from "../../lib/webPreview";
import { pushErrorToast } from "../../state/toastStore";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { Tooltip } from "../common/Tooltip";
import { confirmAction } from "../../state/confirmStore";
import { promptAction } from "../../state/promptStore";
import { useT } from "../../state/languageStore";
import { UNGROUPED_KEY, deriveRunning, isActive, useServicesStore, type RunningService } from "../../state/servicesStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { runsContainers, serviceDetectedPorts, type ServiceRow, type ServiceRuntime } from "../../types/services";
import { PortChip, StatusGlyph, portsFor, rowHint, shortDuration, statusLabel, useElapsed } from "./serviceBits";

/**
 * A menu glyph that holds still.
 *
 * `ContextMenu` spins a *disabled* item's `icon`, because elsewhere disabled means "in flight". Here
 * it means "nothing to do right now" — restart a group with nothing running — and a spinning glyph
 * on it reads as work happening when none is. `leading` is drawn as given, so it goes through that.
 */
const still = (Icon: LucideIcon) => <Icon size={13} className="mt-[2px] shrink-0 opacity-70" />;

/** A stable "no folds" for a workspace not read yet — a selector that built `[]` would hand back a
 *  new reference on every call, which `useSyncExternalStore` reads as a change. */
const NOTHING_FOLDED: string[] = [];
const ROW_ACTIONS_CLASS = "-ml-1.5 flex max-w-0 shrink-0 items-center gap-0.5 overflow-hidden opacity-0 group-hover/row:ml-0 group-hover/row:max-w-full group-hover/row:overflow-visible group-hover/row:opacity-100 group-focus-within/row:ml-0 group-focus-within/row:max-w-full group-focus-within/row:overflow-visible group-focus-within/row:opacity-100";
const OPEN_ROW_ACTIONS_CLASS = "flex shrink-0 items-center gap-0.5";

/**
 * The list's three ways to add something: detect, a group, a service by hand.
 *
 * Its own component because it is drawn in two places: in the list's heading, and — in the main
 * window, where the services are a panel of their own — in the strip at the top of that panel's
 * column (see `ServicesDock`). Both draw it always, an empty list included: the user had the two
 * big worded buttons the empty list used to show taken out (2026-10-01), so this strip is the
 * empty state too.
 */
export function ServiceActions({
  onNew,
  onImport,
  size,
}: {
  onNew: (groupId: string | null) => void;
  onImport: () => void;
  /** `sm`: the compact strip at the top of the services column. */
  size?: "sm";
}) {
  const t = useT();
  const addGroup = useServicesStore((s) => s.addGroup);
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);

  const newGroup = async () => {
    if (!workspaceId) return;
    const name = await promptAction(t("services.newGroup"), {
      placeholder: t("services.groupNamePlaceholder"),
      confirmLabel: t("services.createGroup"),
    });
    if (name?.trim()) await addGroup(workspaceId, name.trim());
  };

  return (
    <>
      <HeaderButton size={size} onClick={onImport} label={t("services.detect")} description={t("services.detectHint")}>
        <Radar size={11} />
      </HeaderButton>
      <HeaderButton size={size} onClick={() => void newGroup()} label={t("services.newGroup")} description={t("services.newGroupHint")}>
        <FolderPlus size={11} />
      </HeaderButton>
      <HeaderButton size={size} onClick={() => onNew(null)} label={t("services.newService")} description={t("services.newServiceHint")}>
        <Plus size={11} />
      </HeaderButton>
    </>
  );
}

/**
 * The services list: groups of services, and whatever is still running in another workspace.
 *
 * Services only. The machine's listening ports are {@link PortsRow}, which `ServicesDock` pins at the
 * foot of the column, outside this list's scroll — so the top of it is the services and nothing
 * else, however long the list gets (the user's ask).
 *
 * A group is a unit of work in both directions — it starts in dependency order and stops in the
 * reverse — so its header carries both verbs, drawn rather than hover-revealed: they are what the
 * panel is for.
 *
 * `heading={false}` leaves out the list's own "Services" heading, for a panel whose title row
 * already says it and carries {@link ServiceActions} — the word twice, one line apart, was the
 * complaint that once named the whole dock "Terminal".
 */
export function ServiceList({
  selectedId,
  onSelect,
  onEdit,
  onNew,
  onImport,
  heading = true,
}: {
  selectedId: string | null;
  onSelect: (id: string) => void;
  onEdit: (service: ServiceRow) => void;
  onNew: (groupId: string | null) => void;
  onImport: () => void;
  heading?: boolean;
}) {
  const t = useT();
  const services = useServicesStore((s) => s.services);
  const groups = useServicesStore((s) => s.groups);
  const runtime = useServicesStore((s) => s.runtime);
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  // In the store, not in this component: the list unmounts every time the dock closes or another
  // app takes the window, and the folds have to be where the user left them on the way back.
  const collapsed = useServicesStore((s) => (workspaceId ? s.collapsedByWorkspace[workspaceId] : undefined) ?? NOTHING_FOLDED);
  const toggleCollapsed = useServicesStore((s) => s.toggleCollapsed);

  const ungrouped = services.filter((s) => !s.group_id);
  const sections = [
    ...(ungrouped.length ? [{ id: null as string | null, name: t("services.ungrouped"), services: ungrouped }] : []),
    ...groups.map((group) => ({
      id: group.id as string | null,
      name: group.name,
      services: services.filter((s) => s.group_id === group.id),
    })),
  ];
  const elsewhere = deriveRunning(runtime, workspaceId).filter((r) => r.foreign);

  return (
    <>
      {/* Empty or not, the list's ways in are the heading's three glyphs and nothing else — no
          worded buttons, box, heading or paragraph (the user took each of those out). */}
      {heading && (
        <SectionHeader icon={CirclePlay} label={t("services.title")} actions={<ServiceActions onNew={onNew} onImport={onImport} />} />
      )}

      {sections.map((section) => (
        <GroupSection
          key={section.id ?? "ungrouped"}
          groupId={section.id}
          name={section.name}
          services={section.services}
          runtime={runtime}
          collapsed={collapsed.includes(section.id ?? UNGROUPED_KEY)}
          onToggle={() => workspaceId && toggleCollapsed(workspaceId, section.id ?? UNGROUPED_KEY)}
          selectedId={selectedId}
          onSelect={onSelect}
          onEdit={onEdit}
          onNew={() => onNew(section.id)}
        />
      ))}

      {/* Still running, just not from here — a way *back*, not a remote control: it stops, or it
          takes you to where the service lives. */}
      {elsewhere.length > 0 && (
        <>
          <SectionHeader icon={CirclePlay} label={t("services.elsewhere")} />
          {elsewhere.map((run) => (
            <ElsewhereRow key={run.id} run={run} />
          ))}
        </>
      )}
    </>
  );
}

/**
 * The way into the machine's listening ports: one row that swaps the console for the ports view.
 *
 * Machine-wide, which is why it is not in a group: it answers "what is on port 3000" whether or not
 * a service of this workspace put it there. Pinned under the list by `ServicesDock` — the user asked
 * for it "always at the bottom", and then, when it came back as the whole table crammed into the
 * column, for the row they could click, as it was.
 */
export function PortsRow({ selected, onSelect }: { selected: boolean; onSelect: () => void }) {
  const t = useT();
  return (
    <Tooltip side="right" label={t("services.ports.title")} description={t("services.ports.hint")}>
      <button
        onClick={onSelect}
        className={`mx-1 my-1 flex items-center gap-1.5 rounded-md px-2 py-[3px] text-left text-[12px] ${
          selected
            ? "bg-[var(--cf-accent-soft)] text-[var(--cf-text)]"
            : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
        }`}
      >
        <Network size={11} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("services.ports.title")}</span>
        <ChevronRight size={11} className="shrink-0 opacity-50" />
      </button>
    </Tooltip>
  );
}

export function SectionHeader({
  icon: Icon,
  label,
  actions,
}: {
  icon: typeof CirclePlay;
  label: string;
  actions?: ReactNode;
}) {
  return (
    // Not sticky. Two sticky headers in one scroll container pin on top of each other rather than
    // pushing, and the list is short enough that scrolling past a heading is not a way to get lost.
    <div className="mt-1 flex items-center gap-1 border-t border-[var(--cf-border)] bg-[var(--cf-surface)] px-2 py-1 first:mt-0 first:border-t-0">
      <Icon size={10} className="shrink-0 text-[var(--cf-text-muted)]" />
      <span className="min-w-0 flex-1 truncate text-[10.5px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">
        {label}
      </span>
      {actions}
    </div>
  );
}

export function HeaderButton({
  onClick,
  label,
  description,
  disabled,
  size,
  children,
}: {
  onClick: () => void;
  label: string;
  description?: string;
  disabled?: boolean;
  /** `sm`: an 18px square instead of 22px, for a strip that should not compete with the list. */
  size?: "sm";
  children: ReactNode;
}) {
  return (
    <Tooltip side="top" label={label} description={description}>
      <button
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        className={`inline-flex ${size === "sm" ? "h-[18px] w-[18px] rounded" : "h-[22px] w-[22px] rounded-md"} items-center justify-center shrink-0 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] disabled:opacity-40`}
      >
        {children}
      </button>
    </Tooltip>
  );
}

function GroupSection({
  groupId,
  name,
  services,
  runtime,
  collapsed,
  onToggle,
  selectedId,
  onSelect,
  onEdit,
  onNew,
}: {
  groupId: string | null;
  name: string;
  services: ServiceRow[];
  runtime: Record<string, ServiceRuntime>;
  collapsed: boolean;
  onToggle: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onEdit: (service: ServiceRow) => void;
  onNew: () => void;
}) {
  const t = useT();
  const startGroup = useServicesStore((s) => s.startGroup);
  const stopGroup = useServicesStore((s) => s.stopGroup);
  const restartGroup = useServicesStore((s) => s.restartGroup);
  const renameGroup = useServicesStore((s) => s.renameGroup);
  const removeGroup = useServicesStore((s) => s.removeGroup);
  const [menu, setMenu] = useState<{ x: number; y: number; anchor?: DOMRect } | null>(null);

  const states = services.map((s) => runtime[s.id]);
  const activeCount = states.filter(isActive).length;
  // A one-shot that finished is up for the group's purposes: it did what it was for, and what waits
  // for it can go. Counting it as "down" is what kept a fully started group offering to start.
  const upCount = states.filter((r) => r?.status === "ready" || r?.status === "completed").length;
  const leftToStart = states.filter((r) => !isActive(r) && r?.status !== "completed").length;
  const anyFailed = states.some((r) => r?.status === "failed");
  const anyBusy = states.some((r) => r && ["waiting", "starting", "stopping", "restarting"].includes(r.status));
  const allUp = services.length > 0 && upCount === services.length;
  const summaryTone = anyFailed
    ? "var(--cf-danger)"
    : anyBusy
      ? "var(--cf-warning)"
      : allUp
        ? "var(--cf-success)"
        : "var(--cf-text-muted)";

  const rename = async () => {
    if (!groupId) return;
    const next = await promptAction(t("services.renameGroup"), { initial: name });
    if (next?.trim()) await renameGroup(groupId, next.trim());
  };

  const remove = async () => {
    if (!groupId) return;
    // Spelled out, because the obvious fear is the wrong one: the services survive, only the
    // folder goes.
    if (await confirmAction(t("services.deleteGroupConfirm", { name }))) await removeGroup(groupId);
  };

  const menuItems: MenuItem[] = [
    { label: t("services.startGroup"), leading: still(CirclePlay), onClick: () => void startGroup(groupId), disabled: !services.length },
    { label: t("services.restartGroup"), leading: still(RotateCw), onClick: () => void restartGroup(groupId), disabled: !activeCount },
    { label: t("services.stopGroup"), leading: still(Square), onClick: () => void stopGroup(groupId), disabled: !activeCount },
    { label: t("services.newServiceHere"), icon: Plus, onClick: onNew, separated: true },
    ...(groupId
      ? [
          { label: t("services.renameGroup"), icon: Pencil, onClick: () => void rename() },
          { label: t("services.deleteGroup"), icon: Trash2, danger: true, onClick: () => void remove() },
        ]
      : []),
  ];

  return (
    <div className="mb-0.5">
      {/* The whole row is the toggle, and looks it under the pointer (user, 2026-12-11: «debería
          poder seleccionarse la fila y no solo el texto»): the name's button already runs to the
          buttons on the right, and a press on the padding or the gaps between them toggles too. */}
      <div
        className={`group/section mx-1 flex cursor-pointer select-none items-center gap-1 rounded-md py-[3px] pl-1 pr-1 hover:bg-[var(--cf-hover)] ${
          menu ? "bg-[var(--cf-hover)]" : ""
        }`}
        onClick={(e: MouseEvent) => {
          if (e.target === e.currentTarget) onToggle();
        }}
        onContextMenu={(e: MouseEvent) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <button
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-[11px] font-medium text-[var(--cf-text)]"
        >
          {collapsed ? (
            <ChevronRight size={11} className="shrink-0 text-[var(--cf-text-muted)]" />
          ) : (
            <ChevronDown size={11} className="shrink-0 text-[var(--cf-text-muted)]" />
          )}
          <span className="truncate">{name}</span>
          <span
            className="shrink-0 text-[10.5px] font-normal tabular-nums"
            style={{ color: summaryTone }}
            title={
              activeCount > 0 || upCount > 0
                ? t("services.groupCountHint", { up: upCount, total: services.length })
                : services.length === 1
                  ? t("services.groupIdleHintOne")
                  : t("services.groupIdleHint", { count: services.length })
            }
          >
            {activeCount > 0 || upCount > 0 ? `${upCount}/${services.length}` : services.length}
          </span>
        </button>
        {/* Drawn, not hover-revealed: starting and stopping the group are what this panel is for.
            Start stays while anything is down; stop appears once anything is up. */}
        {leftToStart > 0 && (
          <HeaderButton onClick={() => void startGroup(groupId)} label={t("services.startGroup")} description={t("services.startGroupHint")}>
            <CirclePlay size={11} className="text-[var(--cf-success)]" />
          </HeaderButton>
        )}
        {activeCount > 0 && (
          <HeaderButton onClick={() => void stopGroup(groupId)} label={t("services.stopGroup")} description={t("services.stopGroupHint")}>
            <Square size={10} className="text-[var(--cf-danger)]" />
          </HeaderButton>
        )}
        <button
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setMenu({ x: rect.left, y: rect.bottom, anchor: rect });
          }}
          aria-label={t("services.moreActions")}
          className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md shrink-0 text-[var(--cf-text-muted)] opacity-0 hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] focus:opacity-100 group-hover/section:opacity-100"
        >
          <MoreHorizontal size={12} />
        </button>
      </div>
      {!collapsed &&
        services.map((service) => (
          <ServiceRowItem
            key={service.id}
            service={service}
            runtime={runtime[service.id]}
            selected={service.id === selectedId}
            onSelect={() => onSelect(service.id)}
            onEdit={() => onEdit(service)}
          />
        ))}
      {!collapsed && services.length === 0 && (
        <button
          onClick={onNew}
          className="ml-6 text-[11px] text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)]"
        >
          {t("services.emptyGroup")}
        </button>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          anchor={menu.anchor ? { top: menu.anchor.top, bottom: menu.anchor.bottom, left: menu.anchor.left, right: menu.anchor.right, align: "end" } : undefined}
          items={menuItems}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

/** How much of a service's log a question to the chat carries: the end, where a failure says why. */
const LOG_LINES_TO_ASK = 80;

export function ServiceRowItem({
  service,
  runtime,
  selected,
  onSelect,
  onEdit,
}: {
  service: ServiceRow;
  runtime: ServiceRuntime | undefined;
  selected: boolean;
  onSelect: () => void;
  onEdit: () => void;
}) {
  const t = useT();
  const services = useServicesStore((s) => s.services);
  const start = useServicesStore((s) => s.start);
  const debug = useServicesStore((s) => s.debug);
  const debuggable = canDebugService(service.command);
  const stop = useServicesStore((s) => s.stop);
  const restart = useServicesStore((s) => s.restart);
  const remove = useServicesStore((s) => s.remove);
  const add = useServicesStore((s) => s.add);
  const [menu, setMenu] = useState<{ x: number; y: number; anchor?: DOMRect } | null>(null);

  const status = runtime?.status ?? "stopped";
  const active = isActive(runtime);
  const elapsed = useElapsed(status === "starting" ? runtime?.startedAt : null);
  const { ports, live } = portsFor(runtime, serviceDetectedPorts(service));
  const nameOf = (id: string) => services.find((s) => s.id === id)?.name ?? null;
  const blocker = runtime?.blockedBy ? nameOf(runtime.blockedBy) : null;
  const hint = rowHint(service, runtime, nameOf, t);

  const confirmRemove = async () => {
    if (await confirmAction(t("services.deleteConfirm", { name: service.name }))) await remove(service.id);
  };

  const duplicate = () =>
    void add({ ...service, id: "", name: t("services.copyOf", { name: service.name }), detected_ports: "[]" });

  /** «Preguntar al chat del workspace»: the service is the workspace's, not one repository's, so its
   *  question goes to the workspace chat — the command, where it runs, how it ended and the tail of
   *  its log, for the user to finish and send. */
  const askChat = async () => {
    try {
      const log = (await serviceLog(service.id)).text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
      const tail = log.split("\n").slice(-LOG_LINES_TO_ASK).join("\n").trim();
      const ended =
        runtime?.exitCode !== null && runtime?.exitCode !== undefined ? t("services.exitCodeShort", { code: runtime.exitCode }) : statusLabel(status, t);
      const text = t("services.askChatPrompt", { name: service.name, command: service.command, cwd: service.cwd || "—", status: ended });
      askInWorkspaceChat(service.workspace_id, tail ? `${text}\n\n\`\`\`\n${tail}\n\`\`\`\n` : text);
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  const items: MenuItem[] = [
    active
      ? { label: t("services.stop"), leading: still(Square), onClick: () => void stop(service.id), disabled: status === "stopping" }
      : { label: t("services.start"), icon: CirclePlay, onClick: () => void start(service.id) },
    ...(!active && debuggable ? [{ label: t("services.debug"), icon: Bug, onClick: () => void debug(service.id) }] : []),
    { label: t("services.restart"), leading: still(RotateCw), onClick: () => void restart(service.id), disabled: !active },
    // The page it serves, beside the code (`lib/webPreview`): one row per port it is listening on now.
    ...(active && live
      ? ports.map((port, index) => ({
          label: t("browser.openPortInCodeFlow", { port: String(port) }),
          icon: AppWindow,
          separated: index === 0,
          onClick: () => openInCodeFlow(`http://localhost:${port}`),
        }))
      : []),
    { label: t("services.askChat"), icon: MessageSquareText, onClick: () => void askChat(), separated: true },
    { label: t("services.edit"), icon: Pencil, onClick: onEdit, separated: true },
    { label: t("services.duplicate"), icon: Copy, onClick: duplicate },
    { label: t("services.delete"), icon: Trash2, danger: true, onClick: () => void confirmRemove() },
  ];

  let meta: ReactNode = null;
  if (status === "waiting") {
    meta = (
      <span className="min-w-0 shrink truncate text-[10.5px] text-[var(--cf-text-muted)]">
        {blocker ? `↳ ${blocker}` : statusLabel(status, t)}
      </span>
    );
  } else if (status === "starting") {
    meta = (
      <span className="shrink-0 text-[10.5px] tabular-nums text-[var(--cf-warning)]">
        {elapsed !== null ? shortDuration(elapsed) : ""}
      </span>
    );
  } else if (status === "restarting") {
    meta = <span className="shrink-0 text-[10.5px] tabular-nums text-[var(--cf-warning)]">↻ {runtime?.restarts}/3</span>;
  } else if (status === "stopping") {
    meta = <span className="shrink-0 text-[10.5px] text-[var(--cf-warning)]">{statusLabel(status, t)}</span>;
  } else if (status === "failed") {
    meta = (
      <span className="shrink-0 text-[10.5px] text-[var(--cf-danger)]">
        {runtime?.error === "dependencyFailed" || runtime?.error === "dependencyStopped"
          ? `↳ ${blocker ?? "?"}`
          : runtime?.exitCode !== null && runtime?.exitCode !== undefined
            ? t("services.exitCodeShort", { code: runtime.exitCode })
            : statusLabel(status, t)}
      </span>
    );
  }

  return (
    <>
      <div
        onClick={onSelect}
        onDoubleClick={() => !active && void start(service.id)}
        // Opening the menu is not choosing the row: the console on screen stays where it was, by
        // the ⋯ button and by right-click alike (user, 2026-10-01: "no quiero que se autoseleccione,
        // sino que abra el menú flotante nomás"). The row wears the hover tint while its menu is
        // open, so which service the menu is about is still plain.
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        className={`group/row mx-1 flex cursor-pointer select-none items-center gap-1.5 rounded-md py-[3px] pl-4 pr-1 text-[12px] ${
          selected
            ? "bg-[var(--cf-accent-soft)] text-[var(--cf-text)]"
            : menu
              ? "bg-[var(--cf-hover)] text-[var(--cf-text)]"
              : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
        }`}
      >
        {/* The state in words, and what it waits on — on the dot alone, not the whole row: over the
            row it rose on every pass down the list and covered the services below (user,
            2026-12-11: «es útil pero ocupa mucho espacio»). */}
        <span title={hint} className="flex shrink-0">
          <StatusGlyph status={status} />
        </span>
        <span className={`min-w-0 flex-1 truncate ${active || selected ? "text-[var(--cf-text)]" : ""}`}>{service.name}</span>
        <span className="sr-only">{statusLabel(status, t)}</span>
        {runsContainers(service.command) && (
          <Container size={10} className="shrink-0 opacity-50" aria-hidden />
        )}
        {active && runtime?.debug && (
          <Bug size={10} className="shrink-0 text-[var(--cf-accent)]" aria-label={t("services.debugging")} />
        )}
        {/* The actions open to the left of the port, not after it: grown at the row's end they pushed
            the port from under the pointer onto stop or «Más acciones» (2026-12-09). The port and
            the state stay where they are; the name gives way. */}
        <div
          className={menu ? OPEN_ROW_ACTIONS_CLASS : ROW_ACTIONS_CLASS}
        >
          {active ? (
            <>
              <RowButton onClick={() => void restart(service.id)} label={t("services.restart")}>
                <RotateCw size={10} />
              </RowButton>
              <RowButton onClick={() => void stop(service.id)} label={t("services.stop")} danger>
                <Square size={9} />
              </RowButton>
            </>
          ) : (
            <>
              <RowButton onClick={() => void start(service.id)} label={t("services.start")}>
                <CirclePlay size={11} />
              </RowButton>
              {debuggable && (
                <RowButton onClick={() => void debug(service.id)} label={t("services.debug")}>
                  <Bug size={10} />
                </RowButton>
              )}
            </>
          )}
          <RowButton
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setMenu({ x: rect.left, y: rect.bottom, anchor: rect });
            }}
            label={t("services.moreActions")}
            ariaHasPopup
            expanded={!!menu}
          >
            <MoreHorizontal size={11} />
          </RowButton>
        </div>
        {meta}
        {!meta && ports.length > 0 && (
          <span className="flex shrink-0 items-center gap-0.5">
            <PortChip port={ports[0]} dim={!live} />
            {ports.length > 1 && <span className="text-[10.5px] tabular-nums opacity-60">+{ports.length - 1}</span>}
          </span>
        )}
      </div>

      {/* A sibling of the row, not a child. The menu is portalled to the body, but React still
          delivers its events through the component tree — rendered inside the row, a click on
          "Start" bubbled on into the row's own `onClick` and selected it after all, and a quick
          double click on an entry reached `onDoubleClick` and started the service. */}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          anchor={menu.anchor ? { top: menu.anchor.top, bottom: menu.anchor.bottom, left: menu.anchor.left, right: menu.anchor.right, align: "end" } : undefined}
          items={items}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}

/**
 * A service running in a workspace other than the one on screen.
 *
 * Two things only. **Stop** works from here because stopping needs no context — and because the
 * whole reason you found this row is that you forgot it was running. **Go there** switches
 * workspace, which is the honest way to reach everything else.
 */
function ElsewhereRow({ run }: { run: RunningService }) {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const setActiveWorkspace = useWorkspaceStore((s) => s.setActiveWorkspace);
  const stop = useServicesStore((s) => s.stop);
  const t = useT();

  const workspace = workspaces.find((w) => w.id === run.workspaceId) ?? null;

  return (
    <div className="group/row mx-1 flex select-none items-center gap-1.5 rounded-md py-[3px] pl-4 pr-1 text-[12px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]">
      <StatusGlyph status={run.status} />
      <span className="min-w-0 flex-1 truncate">{run.name}</span>
      {/* Stop opens before the workspace's chip, as on the services' own rows: the chip stays put. */}
      <div className={ROW_ACTIONS_CLASS}>
        <RowButton onClick={() => void stop(run.id)} label={t("services.stop")} danger>
          <Square size={9} />
        </RowButton>
      </div>
      {workspace && (
        <button
          onClick={() => setActiveWorkspace(workspace.id)}
          title={t("services.goToWorkspace", { name: workspace.name })}
          className="flex shrink-0 items-center gap-1 rounded border border-[var(--cf-border)] px-1 text-[10.5px] hover:border-[var(--cf-accent)] hover:text-[var(--cf-accent)]"
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: workspace.color }} />
          <span className="max-w-[70px] truncate">{workspace.name}</span>
        </button>
      )}
    </div>
  );
}

/** A row's own small action — start, stop, ⋯ — shared by the ports at the foot of the column, so
 *  the two lists' actions look and behave alike. */
export function RowButton({
  onClick,
  label,
  danger,
  ariaHasPopup,
  expanded,
  children,
}: {
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  label: string;
  danger?: boolean;
  /** For the ⋯ that opens the row's menu. */
  ariaHasPopup?: boolean;
  expanded?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      // The row under it selects on click: the button's own press must stop here, whether it
      // comes from the pointer or from Enter/Space, which a button turns into a click too.
      onClick={(e) => {
        e.stopPropagation();
        onClick(e);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      aria-haspopup={ariaHasPopup ? "menu" : undefined}
      aria-expanded={ariaHasPopup ? !!expanded : undefined}
      title={label}
      aria-label={label}
      className={`flex h-[18px] w-[18px] items-center justify-center rounded hover:bg-[var(--cf-press)] ${
        danger ? "hover:text-[var(--cf-danger)]" : "hover:text-[var(--cf-text)]"
      }`}
    >
      {children}
    </button>
  );
}
