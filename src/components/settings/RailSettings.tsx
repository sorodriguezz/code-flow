import { useRef, useState, type KeyboardEvent } from "react";
import { Reorder, useDragControls } from "framer-motion";
import { GripVertical } from "lucide-react";
import { useLayoutStore } from "../../state/layoutStore";
import { useT } from "../../state/languageStore";
import { appByKey, type WorkspaceApp } from "../../lib/railApps";
import {
  CUSTOM_PROFILE,
  CUSTOM_PROFILE_ICON,
  WORK_PROFILES,
  arrange,
  arrangeProfile,
  matchProfile,
} from "../../lib/workProfiles";
import { Checkbox } from "../common/Checkbox";
import { chipClass } from "../common/recipes";
import { PaneBlock, onRadioKeys } from "./settingsNav";

/**
 * «Tu espacio»: the rail arranged for the work somebody does.
 *
 * Two blocks over one piece of state, side by side when the pane is wide enough: a work profile is
 * a starting point — an order and a set of apps put away — and the list beside it is the same rail,
 * app by app. Touching the list is what turns a profile into «Personalizado»; nothing is stored
 * about which profile was picked, the name is read off the rail every time (`matchProfile`), so it
 * can not say one thing while the rail shows another.
 *
 * The list is ordered by dragging a row by its grip (user, 2026-12-05: «que para definir el orden
 * sea drag and drop»). The grip is a button, so the keyboard keeps a way in: with it focused, the
 * up and down arrows move the row.
 */
export function RailSettings() {
  const t = useT();
  const railOrder = useLayoutStore((s) => s.railOrder);
  const railHidden = useLayoutStore((s) => s.railHidden);
  const setRailOrder = useLayoutStore((s) => s.setRailOrder);
  const setRailAppHidden = useLayoutStore((s) => s.setRailAppHidden);
  const applyWorkProfile = useLayoutStore((s) => s.applyWorkProfile);

  const current = matchProfile(railOrder, railHidden);
  const rail = arrange(railOrder, railHidden);
  const CustomIcon = CUSTOM_PROFILE_ICON;

  // The order while a row is in the air. It is written to the rail once, on the drop: every
  // crossing would otherwise be a write to the settings and a rebuilt tray menu.
  const [draft, setDraft] = useState<string[] | null>(null);
  const draftRef = useRef<string[] | null>(null);
  const shown = draft ?? rail.visible;
  const track = (next: string[]) => {
    draftRef.current = next;
    setDraft(next);
  };
  const drop = () => {
    const next = draftRef.current;
    draftRef.current = null;
    setDraft(null);
    if (next && next.join("\n") !== rail.visible.join("\n")) setRailOrder([...next, ...rail.hidden]);
  };

  /** Moves a shown app one place up or down among the shown ones — the grip's arrow keys. */
  const step = (key: string, by: -1 | 1) => {
    const from = rail.visible.indexOf(key);
    const to = from + by;
    if (from < 0 || to < 0 || to >= rail.visible.length) return;
    const next = rail.visible.slice();
    [next[from], next[to]] = [next[to], next[from]];
    setRailOrder([...next, ...rail.hidden]);
  };

  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-x-10 gap-y-5 @[900px]:grid-cols-2">
        <div className="min-w-0">
          <PaneBlock title={t("profiles.title")} hint={t("profiles.hint")}>
            <div
              role="radiogroup"
              aria-label={t("profiles.title")}
              onKeyDown={onRadioKeys}
              data-tour="work-profiles"
              className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2"
            >
              {WORK_PROFILES.map((profile) => {
                const Icon = profile.icon;
                const selected = current === profile.id;
                const count = arrangeProfile(profile).visible.length;
                return (
                  <button
                    key={profile.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected || (current === CUSTOM_PROFILE && profile.id === WORK_PROFILES[0].id) ? 0 : -1}
                    onClick={() => applyWorkProfile(profile.id)}
                    className={`flex items-start gap-2.5 rounded-lg p-2.5 text-left transition-[box-shadow,background-color] duration-100 ${
                      selected
                        ? "bg-[var(--cf-accent-soft)] shadow-[0_0_0_2px_var(--cf-accent)]"
                        : "shadow-[0_0_0_1px_var(--cf-border-strong)] hover:bg-[var(--cf-hover)]"
                    }`}
                  >
                    <span
                      aria-hidden
                      className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${
                        selected ? "bg-[var(--cf-accent-fill)] text-[var(--cf-on-accent)]" : "bg-[var(--cf-hover)] text-[var(--cf-text-muted)]"
                      }`}
                    >
                      <Icon size={15} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-[13px] font-medium leading-snug text-[var(--cf-text)]">
                        {t(profile.labelKey)}
                        <span className="ml-auto shrink-0 font-mono text-[10.5px] font-normal text-[var(--cf-text-faint)]">
                          {t("profiles.apps", { count: String(count) })}
                        </span>
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-[var(--cf-text-muted)]">{t(profile.hintKey)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {current === CUSTOM_PROFILE && (
              <p className="mt-3 flex items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
                <span className={chipClass("accent")}>
                  <CustomIcon size={11} />
                  {t("profiles.custom")}
                </span>
                {t("profiles.customHint")}
              </p>
            )}
          </PaneBlock>
        </div>

        <div className="min-w-0">
          <PaneBlock title={t("rail.appsTitle")} hint={t("rail.appsHint")}>
            <div className="overflow-hidden rounded-lg border border-[var(--cf-border)]" data-tour="rail-apps">
              <Reorder.Group axis="y" values={shown} onReorder={track} className="divide-y divide-[var(--cf-border)]">
                {shown.map((key) => {
                  const app = appByKey(key);
                  if (!app) return null;
                  return (
                    <ShownRow
                      key={key}
                      appKey={key}
                      app={app}
                      onDrop={drop}
                      onStep={(by) => step(key, by)}
                      onHide={() => setRailAppHidden(key, true)}
                    />
                  );
                })}
              </Reorder.Group>
              {rail.hidden.length > 0 && (
                <ul className={`divide-y divide-[var(--cf-border)] ${shown.length > 0 ? "border-t border-[var(--cf-border)]" : ""}`}>
                  {rail.hidden.map((key) => {
                    const app = appByKey(key);
                    if (!app) return null;
                    return (
                      <li key={key} className="flex items-center gap-2 py-1.5 pl-2 pr-2.5">
                        {/* Where a shown row has its grip: an app put away has no place to be moved to. */}
                        <span aria-hidden className="w-6 shrink-0" />
                        <RowBody app={app} hidden onToggle={() => setRailAppHidden(key, false)} />
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </PaneBlock>
        </div>
      </div>
    </div>
  );
}

/** A shown app: a row that is dragged by its grip, and only by it — the rest of the row is the
 * checkbox's label, and a press there must stay a press. */
function ShownRow({
  appKey,
  app,
  onDrop,
  onStep,
  onHide,
}: {
  appKey: string;
  app: WorkspaceApp;
  onDrop: () => void;
  onStep: (by: -1 | 1) => void;
  onHide: () => void;
}) {
  const t = useT();
  const controls = useDragControls();
  // Opaque only while it is in the air, so it covers the rows it passes over; at rest the row is
  // the pane's own colour, whatever the theme makes that.
  const [lifted, setLifted] = useState(false);
  const name = t(app.labelKey);
  const onKeys = (event: KeyboardEvent<HTMLButtonElement>) => {
    const by = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (!by) return;
    event.preventDefault();
    onStep(by);
  };
  return (
    <Reorder.Item
      value={appKey}
      dragListener={false}
      dragControls={controls}
      onDragStart={() => setLifted(true)}
      onDragEnd={() => {
        setLifted(false);
        onDrop();
      }}
      className={`relative flex items-center gap-2 py-1.5 pl-2 pr-2.5 ${
        lifted ? "z-10 bg-[var(--cf-surface)] shadow-[0_6px_18px_rgba(0,0,0,0.28),0_0_0_1px_var(--cf-border-strong)]" : ""
      }`}
    >
      <button
        type="button"
        aria-label={t("rail.drag", { name })}
        title={t("rail.drag", { name })}
        onPointerDown={(event) => controls.start(event)}
        onKeyDown={onKeys}
        className="flex h-7 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-[var(--cf-text-faint)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text-muted)] active:cursor-grabbing"
      >
        <GripVertical size={14} />
      </button>
      <RowBody app={app} hidden={false} onToggle={onHide} />
    </Reorder.Item>
  );
}

/** What every row says, shown or put away: the checkbox, the app's icon, its name and what it holds. */
function RowBody({ app, hidden, onToggle }: { app: WorkspaceApp; hidden: boolean; onToggle: () => void }) {
  const t = useT();
  const Icon = app.icon;
  return (
    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
      <Checkbox checked={!hidden} onChange={onToggle} />
      <Icon size={15} className={`shrink-0 ${hidden ? "text-[var(--cf-text-faint)]" : "text-[var(--cf-text-muted)]"}`} />
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-[13px] leading-snug ${hidden ? "text-[var(--cf-text-muted)]" : "text-[var(--cf-text)]"}`}>
          {t(app.labelKey)}
        </span>
        <span className="block truncate text-[11px] leading-snug text-[var(--cf-text-faint)]">{t(app.descriptionKey)}</span>
      </span>
    </label>
  );
}
