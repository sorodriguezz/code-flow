import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Eye, Lock, RotateCcw, Settings2, ShieldCheck, ShieldOff } from "lucide-react";
import { Select, type SelectGroup } from "../common/Select";
import { Tooltip } from "../common/Tooltip";
import { Kbd, iconButtonClass } from "../common/Button";
import { useApiStore } from "../../state/apiStore";
import { useApiModalStore } from "../../state/apiModalStore";
import { useT } from "../../state/languageStore";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { useShortcutChord } from "../../lib/useShortcutHint";
import { inMonaco } from "../db/shortcutTargets";
import { lookupVariable } from "../../lib/api/variables";
import type { VariableContext } from "../../lib/api/variables";
import { VARIABLE_SCOPE_ORDER } from "../../types/api";
import type { ApiEnvironment, VariableScope } from "../../types/api";
import type { TranslationKey } from "../../lib/i18n/translations";

/**
 * The environment picker and its variable quick look, at the end of the tab strip: over the address
 * they change, and on screen whether the explorer is folded or not.
 */

const NO_ENVIRONMENT = "";
/** Entries of the picker that do something instead of choosing an environment. */
const MANAGE = "action:manage";
const TOGGLE_PROTECTION = "action:protect";

/** One colour per environment, by its place in the list, so which one is on is seen before it is
 *  read. A protected one is always the danger colour. */
const ENVIRONMENT_HUES = ["#3fb68b", "#5b8def", "#d99a2b", "#a66be0", "#39a9c0", "#d9608f"];

export function environmentHue(environments: ApiEnvironment[], id: string): string {
  const list = environments.filter((environment) => !environment.is_global);
  const index = list.findIndex((environment) => environment.id === id);
  if (list[index]?.protected) return "var(--cf-danger)";
  return ENVIRONMENT_HUES[Math.max(0, index) % ENVIRONMENT_HUES.length];
}

/** How far the quick look panel keeps from the viewport edges when it can't sit flush left. */
const PANEL_WIDTH = 340;
const VIEWPORT_MARGIN = 8;

const SCOPE_LABEL: Record<VariableScope, TranslationKey> = {
  local: "api.scope.local",
  data: "api.scope.data",
  environment: "api.scope.environment",
  collection: "api.scope.collection",
  global: "api.scope.global",
};

interface QuickLookRow {
  key: string;
  value: string;
  secret: boolean;
  /** A lower-precedence scope also defines this name, so this row is not what a send would use. */
  shadowed: boolean;
  /** A stored row, so its current value can be changed right here. Script and runner values are
   *  rewritten on every run and have nothing behind them to write to. */
  editable: boolean;
  /** The initial value, when the current one overrides it with something else — what "back to the
   *  initial value" restores. `null` when nothing is overridden. */
  overrides: string | null;
}

function rowsForScope(scope: VariableScope, ctx: VariableContext): QuickLookRow[] {
  const shadowed = (key: string) => lookupVariable(key, ctx)?.scope !== scope;
  if (scope === "local" || scope === "data") {
    return Object.entries(ctx[scope]).map(([key, value]) => ({
      key,
      value,
      secret: false,
      shadowed: shadowed(key),
      editable: false,
      overrides: null,
    }));
  }
  return ctx[scope]
    .filter((variable) => variable.enabled && variable.key.trim() !== "")
    .map((variable) => ({
      key: variable.key,
      value: variable.currentValue !== "" ? variable.currentValue : variable.initialValue,
      secret: variable.secret,
      shadowed: shadowed(variable.key),
      editable: true,
      overrides:
        variable.currentValue !== "" && variable.currentValue !== variable.initialValue ? variable.initialValue : null,
    }));
}

/**
 * One row's value, and the fast way to change it: click it, type, Enter.
 *
 * Only the **current** value is written (`setVariable`), the one a send uses and scripts write —
 * the initial value, which is what an export shares and "Restablecer" goes back to, stays exactly
 * as it was (user's call). Leaving the field saves too; Escape abandons the edit.
 */
function QuickLookValue({
  row,
  scope,
  collectionId,
}: {
  row: QuickLookRow;
  scope: VariableScope;
  collectionId: string | null;
}) {
  const t = useT();
  const setVariable = useApiStore((s) => s.setVariable);
  const [draft, setDraft] = useState<string | null>(null);
  /** Escape blurs the field like Enter does; this is what tells the blur not to save. */
  const abandon = useRef(false);

  const commit = () => {
    const next = draft;
    setDraft(null);
    if (abandon.current || next === null || next === row.value) {
      abandon.current = false;
      return;
    }
    void setVariable(scope, row.key, next, collectionId);
  };

  const shown = row.secret ? "••••••••" : row.value;

  if (draft !== null) {
    return (
      <input
        autoFocus
        type={row.secret ? "password" : "text"}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          else if (e.key === "Escape") {
            // The panel closes on Escape elsewhere; here it only means "not this value".
            e.stopPropagation();
            abandon.current = true;
            e.currentTarget.blur();
          }
        }}
        aria-label={t("api.env.currentValue")}
        spellCheck={false}
        autoCapitalize="off"
        className="min-w-0 flex-1 rounded border border-[var(--cf-accent)] bg-[var(--cf-field)] px-1.5 py-0.5 font-mono text-[12px] text-[var(--cf-text)] outline-none"
      />
    );
  }

  if (!row.editable) {
    return <span className="min-w-0 flex-1 truncate text-right font-mono text-[12px] text-[var(--cf-text)]">{shown}</span>;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setDraft(row.value)}
        title={t("api.env.editValue")}
        className="min-w-0 flex-1 cursor-text truncate rounded px-1 text-right font-mono text-[12px] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
      >
        {shown === "" ? <span className="text-[var(--cf-text-faint)]">—</span> : shown}
      </button>
      {row.overrides !== null && (
        <Tooltip label={t("api.env.backToInitial", { value: row.secret ? "••••••••" : row.overrides || "—" })}>
          <button
            type="button"
            // An empty current value is "not overridden" — the initial one shows through again.
            onClick={() => void setVariable(scope, row.key, "", collectionId)}
            aria-label={t("api.env.backToInitial", { value: row.secret ? "••••••••" : row.overrides || "—" })}
            className={iconButtonClass({ size: "xs" })}
          >
            <RotateCcw size={12} />
          </button>
        </Tooltip>
      )}
    </>
  );
}

/**
 * Postman's eye icon: every variable currently in scope, in the precedence order a send resolves
 * them, so "why is `{{baseUrl}}` still the staging host" is one click to answer.
 *
 * The panel is portalled and hangs under its button, ending at the button's right edge: the strip it
 * sits in is the top of the page and close to the window's right.
 */
function VariableQuickLook({ collectionId }: { collectionId: string | null }) {
  const t = useT();
  const openModal = useApiModalStore((s) => s.openApiModal);
  const collections = useApiStore((s) => s.collections);
  const environments = useApiStore((s) => s.environments);
  const activeEnvironmentId = useApiStore((s) => s.activeEnvironmentId);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const open = pos !== null;

  const place = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPos({
      left: Math.max(VIEWPORT_MARGIN, Math.min(rect.right - PANEL_WIDTH, window.innerWidth - PANEL_WIDTH - VIEWPORT_MARGIN)),
      top: rect.bottom + 4,
      maxHeight: Math.max(160, window.innerHeight - rect.bottom - 12),
    });
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setPos(null);
    };
    const onReflow = () => setPos(null);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onReflow);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onReflow);
    };
  }, [open]);

  // `variableContext()` returns a fresh object per call, so it can never be a selector — it is
  // rebuilt only when one of the things it reads changes.
  const context = useMemo(
    () => useApiStore.getState().variableContext(collectionId),
    [collectionId, collections, environments, activeEnvironmentId],
  );

  const sections = VARIABLE_SCOPE_ORDER.map((scope) => ({ scope, rows: rowsForScope(scope, context) }))
    .filter((section) => section.rows.length > 0);

  return (
    <>
      <Tooltip label={t("api.env.quickLook")}>
        <button
          type="button"
          ref={triggerRef}
          onClick={() => (open ? setPos(null) : place())}
          aria-label={t("api.env.quickLook")}
          aria-expanded={open}
          className={iconButtonClass({ size: "sm", active: open })}
        >
          <Eye size={15} />
        </button>
      </Tooltip>

      {pos &&
        createPortal(
          <div
            ref={panelRef}
            style={{
              position: "fixed",
              left: pos.left,
              top: pos.top,
              width: PANEL_WIDTH,
              maxHeight: Math.min(420, pos.maxHeight),
            }}
            className="z-[9999] flex flex-col overflow-hidden rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] shadow-[var(--cf-shadow)]"
          >
            <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-[var(--cf-border)] pl-3 pr-1.5">
              <span className="flex-1 truncate text-[13px] font-semibold text-[var(--cf-text)]">
                {t("api.env.quickLook")}
              </span>
              <Tooltip label={t("api.env.manage")}>
                <button
                  type="button"
                  aria-label={t("api.env.manage")}
                  onClick={() => {
                    setPos(null);
                    openModal({ kind: "environments" });
                  }}
                  className={iconButtonClass({ size: "sm" })}
                >
                  <Settings2 size={15} />
                </button>
              </Tooltip>
            </div>

            <div className="min-h-0 flex-1 overflow-auto p-1.5">
              {sections.length === 0 ? (
                <p className="px-1.5 py-3 text-center text-[12px] text-[var(--cf-text-muted)]">
                  {t("api.env.noVariables")}
                </p>
              ) : (
                sections.map(({ scope, rows }) => (
                  <div key={scope} className="mb-2 last:mb-0">
                    <p className="px-1.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
                      {t(SCOPE_LABEL[scope])}
                    </p>
                    {rows.map((row) => (
                      <div
                        key={`${scope}:${row.key}`}
                        title={row.shadowed ? t("api.env.shadowed") : undefined}
                        className={`flex items-center gap-2 rounded-md px-1.5 py-0.5 ${
                          row.shadowed ? "opacity-45 line-through" : ""
                        }`}
                      >
                        <span className="min-w-0 max-w-[45%] shrink-0 truncate font-mono text-[12px] text-[var(--cf-accent)]">
                          {row.key}
                        </span>
                        <QuickLookValue row={row} scope={scope} collectionId={collectionId} />
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

export function EnvironmentBar() {
  const t = useT();
  const environments = useApiStore((s) => s.environments);
  const activeEnvironmentId = useApiStore((s) => s.activeEnvironmentId);
  const setActiveEnvironment = useApiStore((s) => s.setActiveEnvironment);
  const setEnvironmentProtected = useApiStore((s) => s.setEnvironmentProtected);
  const chord = useShortcutChord();
  const openTabs = useApiStore((s) => s.openTabs);
  const entityTabs = useApiStore((s) => s.entityTabs);
  const activeTabId = useApiStore((s) => s.activeTabId);

  const openModal = useApiModalStore((s) => s.openApiModal);
  const active = environments.find((environment) => environment.id === activeEnvironmentId && !environment.is_global) ?? null;
  const hue = active ? environmentHue(environments, active.id) : null;

  const groups = useMemo<SelectGroup[]>(() => {
    const mark = (environment: ApiEnvironment) =>
      environment.protected ? (
        <Lock size={12} className="shrink-0 text-[var(--cf-danger)]" />
      ) : (
        <span
          aria-hidden
          className="mx-[2px] h-2 w-2 shrink-0 rounded-full"
          style={{ background: environmentHue(environments, environment.id) }}
        />
      );
    return [
      {
        label: t("api.environments"),
        options: [
          {
            value: NO_ENVIRONMENT,
            label: t("api.env.noEnvironment"),
            leading: <span aria-hidden className="mx-[2px] h-2 w-2 shrink-0 rounded-full border border-[var(--cf-text-faint)]" />,
          },
          ...environments
            .filter((environment) => !environment.is_global)
            .map((environment) => ({ value: environment.id, label: environment.name, leading: mark(environment) })),
        ],
      },
      {
        label: t("api.env.actions"),
        options: [
          ...(active
            ? [
                {
                  value: TOGGLE_PROTECTION,
                  label: t(active.protected ? "api.env.unprotect" : "api.env.protect", { name: active.name }),
                  icon: active.protected ? ShieldOff : ShieldCheck,
                },
              ]
            : []),
          { value: MANAGE, label: t("api.env.manage"), icon: Settings2 },
        ],
      },
    ];
  }, [active, environments, t]);

  const pick = (value: string) => {
    if (value === MANAGE) openModal({ kind: "environments" });
    else if (value === TOGGLE_PROTECTION) {
      if (active) void setEnvironmentProtected(active.id, !active.protected);
    } else setActiveEnvironment(value === NO_ENVIRONMENT ? null : value);
  };

  // A settings tab counts too: with a collection open, its own variables are the collection scope
  // the picker should be showing.
  const collectionId =
    openTabs.find((tab) => tab.id === activeTabId)?.collectionId ??
    entityTabs.find((tab) => tab.id === activeTabId)?.collectionId ??
    null;

  // ⌘E opens the picker, focused, so the arrows and Enter pick the environment without the mouse.
  const barRef = useRef<HTMLDivElement>(null);
  useShortcutHandlers(
    {
      "api.environment": (e) => {
        // In a code editor ⌘E is Monaco's "find with the selection".
        if (inMonaco(e)) return false;
        const trigger = barRef.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
        if (!trigger || trigger.disabled) return false;
        trigger.focus();
        if (trigger.getAttribute("aria-expanded") !== "true") trigger.click();
      },
    },
    { root: barRef },
  );

  return (
    <div
      ref={barRef}
      data-tour="api-env"
      className="flex min-w-0 shrink-0 items-center gap-1 border-l border-[var(--cf-border)] px-1.5"
    >
      <Tooltip
        label={active?.protected ? t("api.env.protectedOne", { name: active.name }) : t("api.env.select")}
        description={active?.protected ? t("api.env.protectedHint") : undefined}
        trailing={chord("api.environment") ? <Kbd>{chord("api.environment")}</Kbd> : undefined}
        side="bottom"
      >
        <div className="w-[clamp(110px,14vw,170px)] min-w-0">
          <Select
            size="sm"
            value={active?.id ?? NO_ENVIRONMENT}
            onChange={pick}
            options={groups}
            ariaLabel={t("api.env.select")}
            style={
              hue
                ? {
                    borderColor: `color-mix(in oklab, ${hue} 45%, transparent)`,
                    backgroundColor: `color-mix(in oklab, ${hue} 12%, transparent)`,
                  }
                : undefined
            }
          />
        </div>
      </Tooltip>
      <VariableQuickLook collectionId={collectionId} />
    </div>
  );
}
