import { useEffect, useRef, useState } from "react";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { useOpenPrimary } from "./hostMenu";
import {
  Cloud,
  FolderOpen,
  KeyRound,
  Monitor,
  MonitorSmartphone,
  RotateCw,
  ScrollText,
  Terminal,
  Waypoints,
  X,
} from "lucide-react";
import { EmptyState } from "../common/EmptyState";
import { HostKeyDialog } from "../common/HostKeyDialog";
import { TerminalPane } from "../terminal/TerminalPane";
import { HostExplorer } from "./HostExplorer";
import { HostDetailsPanel } from "./HostDetailsPanel";
import { ImportSshConfigModal } from "./ImportSshConfigModal";
import { ForwardsPanel } from "./ForwardsPanel";
import { AllForwardsPanel } from "./AllForwardsPanel";
import { FileBrowser } from "./FileBrowser";
import { AzureAccountPanel } from "./AzureAccountPanel";
import { LogPanel } from "./LogPanel";
import { ScreenPanel } from "./ScreenPanel";
import { HostGallery } from "./HostGallery";
import { ConnectBar } from "./ConnectBar";
import { CARD } from "./remoteChrome";
import { buttonClass, iconButtonClass } from "../common/Button";
import { docStripClass, docTabClass } from "../common/recipes";
import { Tooltip } from "../common/Tooltip";
import {
  ensureRemoteStoreLoaded,
  FORWARD_POLL_MS,
  useRemoteStore,
  type RemoteTab,
} from "../../state/remoteStore";
import { useUiStore } from "../../state/uiStore";
import { preventMiddleClickAutoscroll } from "../../lib/pointerDrag";
import { parseHostSpec, type RemoteAuth } from "../../types/remote";
import { onTerminalExit } from "../../lib/tauri/events";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useT } from "../../state/languageStore";

/**
 * The Remote workspace's shell: host inventory, tab strip, and whichever panel the active tab
 * wants.
 *
 * It sits in the workspace menu rather than the tab bar for the same reason the API client and the
 * database workspace do — a host belongs to the environment a workspace's repositories deploy to,
 * not to the repository you happen to have selected, and a tab beside Graph/Changes/Editor would
 * imply it reloaded when you clicked a different repo.
 *
 * **Session panes are mounted for as long as their tab exists and only ever hidden with CSS.** A
 * pty is a live process with scrollback: unmounting the xterm to switch tabs would throw away every
 * line the shell has written. This is the same rule `App.tsx` applies to whole views, one level
 * down.
 */
export function RemoteView() {
  const tabs = useRemoteStore((s) => s.tabs);
  const background = useRemoteStore((s) => s.background);
  const activeTabId = useRemoteStore((s) => s.activeTabId);
  const workspaceId = useRemoteStore((s) => s.workspaceId);
  const pollForwards = useRemoteStore((s) => s.pollForwards);
  const markExited = useRemoteStore((s) => s.markExited);
  const recordCommand = useRemoteStore((s) => s.recordCommand);
  const closeTab = useRemoteStore((s) => s.closeTab);
  const reconnect = useRemoteStore((s) => s.reconnect);
  const activeView = useUiStore((s) => s.activeView);
  const t = useT();

  const [importing, setImporting] = useState(false);

  useEffect(() => {
    void ensureRemoteStoreLoaded();
  }, []);

  // A session whose `ssh` ended — the far side logged out, the network dropped, the user typed
  // `exit`. The tab stays: its scrollback is often the reason you want to look at it, and closing
  // it out from under the user would take the error message with it.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void onTerminalExit((event) => markExited(event.id)).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [markExited]);

  // Only while this view is on screen. The list is advisory and re-read on every action that could
  // change it, so polling behind a workspace the user isn't looking at buys nothing.
  useEffect(() => {
    if (activeView !== "remote") return;
    // Once immediately, then on the interval. `setInterval` waits a full period for its first tick,
    // and the moment this view comes back is exactly when the answer is oldest — the dots and the
    // Disconnect entry are read from this data, so four seconds of stale dots is four seconds of a
    // host offering a disconnect it no longer needs, or hiding one it does.
    void pollForwards();
    const timer = window.setInterval(() => void pollForwards(), FORWARD_POLL_MS);
    return () => window.clearInterval(timer);
  }, [activeView, pollForwards]);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;

  // The workspace's keys (scope `remote`). ⌘Enter opens the host picked in the tree or the gallery
  // the way a double click does — a shell for an SSH host — but not from inside a shell, where it
  // is a keystroke for the program. ⌘W closes the tab on screen, ⌃Tab walks the tabs, and ⌥⌘P types
  // the saved password into the shell on screen (the tab's key button).
  const rootRef = useRef<HTMLDivElement>(null);
  const openPrimary = useOpenPrimary();
  const step = (by: 1 | -1) => {
    if (tabs.length < 2) return false;
    const at = tabs.findIndex((tab) => tab.id === activeTabId);
    useRemoteStore.getState().setActiveTab(tabs[(at + by + tabs.length) % tabs.length].id);
  };
  useShortcutHandlers(
    {
      "remote.openShell": (event) => {
        if (event.target instanceof Element && event.target.closest(".xterm")) return false;
        const { selectedHostId, hosts } = useRemoteStore.getState();
        const host = hosts.find((entry) => entry.id === selectedHostId);
        if (!host) return false;
        openPrimary(host);
      },
      "remote.closeSession": () => {
        if (!activeTabId) return false;
        void closeTab(activeTabId);
      },
      "remote.nextSession": () => step(1),
      "remote.prevSession": () => step(-1),
      "remote.typePassword": () => {
        const host = activeTab ? useRemoteStore.getState().hosts.find((entry) => entry.id === activeTab.hostId) : undefined;
        if (!activeTab || activeTab.kind !== "session" || activeTab.exited || !host || parseHostSpec(host).auth !== "password") return false;
        void useRemoteStore.getState().typePassword(activeTab.id);
      },
    },
    { root: rootRef },
  );

  if (!workspaceId) {
    return (
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--cf-surface)]">
        <EmptyState
          icon={MonitorSmartphone}
          title={t("remote.noWorkspace")}
          subtitle={t("remote.noWorkspaceHint")}
        />
      </div>
    );
  }

  return (
    <>
      {/* The outer column is what makes the row below fill the window: `App.tsx` hands each
          workspace view a plain block of `h-full`, so a `flex-1` with no flex parent to resolve
          against collapses the whole view to the height of its own content. Every other workspace
          view carries this same wrapper for the same reason. */}
      <div ref={rootRef} className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--cf-surface)]">
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <HostExplorer onImport={() => setImporting(true)} />

          <div className={`flex min-w-0 flex-1 flex-col overflow-hidden ${CARD}`}>
            {/* Above the tabs, not inside them: it belongs to the whole workspace, and it is the
                first thing to reach for whether or not anything is open. */}
            <ConnectBar />
            {tabs.length > 0 && <RemoteTabStrip />}

            <div className="relative min-h-0 flex-1">
              {tabs.length === 0 && <HostGallery />}
              {/* Sessions: always mounted, hidden with CSS. See the note at the top — and the
                  shells kept for other workspaces are sessions too, mounted here beside the
                  rest, or switching workspace would throw away their scrollback and everything
                  they print while nobody looks. The key carries the session id, so a Reconnect
                  is a fresh terminal rather than the new shell drawn over the old one's text. */}
              {[...tabs, ...background].map((tab) =>
                tab.kind === "session" ? (
                  <div
                    key={`${tab.id}:${tab.sessionId}`}
                    className={`absolute inset-0 ${tab.id === activeTabId ? "" : "hidden"}`}
                  >
                    <TerminalPane
                      sessionId={tab.sessionId}
                      visible={tab.id === activeTabId}
                      onCommand={(line) => recordCommand(tab.sessionId, line)}
                      onClose={() => void closeTab(tab.id)}
                    />
                    {/* Where the eye already is when a session ends — the tab strip only says
                        it, in strikethrough. */}
                    {tab.exited && tab.id === activeTabId && (
                      <button
                        type="button"
                        onClick={() => void reconnect(tab.id)}
                        className={buttonClass({
                          variant: "primary",
                          className: "absolute bottom-3 right-4 shadow-[var(--cf-shadow-modal)]",
                        })}
                      >
                        <RotateCw size={13} />
                        {t("remote.reconnect")}
                      </button>
                    )}
                  </div>
                ) : null,
              )}
              {/* Outside the gallery's condition, unlike everything below: a workspace with no tabs
                  of its own still has other workspaces' shells mounted here, hidden. */}
              {tabs.length > 0 && (
                <>
                  {/* The other two are stateless views over the store, so they render on demand. */}
                  {activeTab?.kind === "forwards" && (
                    <div className="absolute inset-0">
                      <ForwardsPanel tab={activeTab} />
                    </div>
                  )}
                  {activeTab?.kind === "screen" && (
                    <div className="absolute inset-0">
                      <ScreenPanel tab={activeTab} />
                    </div>
                  )}
                  {/*
                    Browsers: mounted per tab and hidden with CSS, exactly like the sessions above.

                    **Rendering only the active one was a correctness bug, not a saving.** With two
                    storage accounts open, React reconciled the *same* `AzureAccountPanel` instance
                    across the switch — same position, same type — so `hostId` changed under a panel
                    that was still holding the previous account's selected table, and the first
                    thing the new account got asked for was a table it has never had. The user sees
                    "404 — The table specified does not exist" against a tree that is plainly
                    showing something else. Keying by `tab.id` is what makes two tabs two panels.

                    Kept mounted rather than merely keyed for the same reason a terminal is: a tab
                    holds a place — the container you are three folders deep in, the query you just
                    ran — and re-listing it every time you glance at another account is both slower
                    and lossier than the CSS.
                  */}
                  {tabs.map((tab) =>
                    tab.kind === "sftp" ? (
                      <div
                        key={tab.id}
                        className={`absolute inset-0 ${tab.id === activeTabId ? "" : "hidden"}`}
                      >
                        <FileBrowser hostId={tab.hostId} />
                      </div>
                    ) : tab.kind === "azure" ? (
                      <div
                        key={tab.id}
                        className={`absolute inset-0 ${tab.id === activeTabId ? "" : "hidden"}`}
                      >
                        {/* A whole storage account — the four services in one tab. See
                            `AzureAccountPanel` for why it wraps the three panels above rather than
                            replacing them. */}
                        <AzureAccountPanel tab={tab} />
                      </div>
                    ) : null,
                  )}
                  {activeTab?.kind === "log" && (
                    <div className="absolute inset-0">
                      <LogPanel />
                    </div>
                  )}
                  {activeTab?.kind === "all-forwards" && (
                    <div className="absolute inset-0">
                      <AllForwardsPanel />
                    </div>
                  )}
                </>
              )}
            </div>

            <RemoteStatusBar />
          </div>

          {/* A third column, not an overlay: the point of the panel is that the tree and the
              session stay visible while you edit. */}
          <HostDetailsPanel />
        </div>
      </div>

      {importing && <ImportSshConfigModal onClose={() => setImporting(false)} />}
      {/* "Trust this host?", for the file browser, a forward or a screen's tunnel meeting a host
          `known_hosts` has never seen. Only while this view is on screen: the database view mounts
          one too, and two kept-mounted copies would both answer the same store — the hidden one
          taking the focus trap's top layer from the one being looked at. */}
      {activeView === "remote" && <HostKeyDialog />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function tabIcon(tab: RemoteTab) {
  if (tab.kind === "forwards" || tab.kind === "all-forwards") return Waypoints;
  if (tab.kind === "sftp") return FolderOpen;
  // The account's tab keeps one icon whichever page is showing: it is one connection, and a tab
  // whose icon changed as you clicked the rail would read as four tabs in one slot.
  if (tab.kind === "azure") return Cloud;
  if (tab.kind === "log") return ScrollText;
  if (tab.kind === "screen") return tab.launch?.protocol === "rdp" ? MonitorSmartphone : Monitor;
  return Terminal;
}

/**
 * The open sessions, as document tabs: the active one melts into the sheet below it.
 *
 * The host's colour rides on each tab's glyph — every tab, not only the active one — so a shell on
 * production is marked as one before it is the tab you are typing into.
 */
function RemoteTabStrip() {
  const tabs = useRemoteStore((s) => s.tabs);
  const activeTabId = useRemoteStore((s) => s.activeTabId);
  const setActiveTab = useRemoteStore((s) => s.setActiveTab);
  const closeTab = useRemoteStore((s) => s.closeTab);
  const typePassword = useRemoteStore((s) => s.typePassword);
  const hosts = useRemoteStore((s) => s.hosts);
  const t = useT();

  return (
    <div role="tablist" className={docStripClass}>
      {tabs.map((tab) => {
        const Icon = tabIcon(tab);
        const host = hosts.find((entry) => entry.id === tab.hostId);
        const active = tab.id === activeTabId;
        const exited = tab.kind === "session" && tab.exited;
        // Only a live shell on a host that signs in with a password has one to type — the one field
        // a saved password can come from.
        const typable = tab.kind === "session" && !tab.exited && !!host && parseHostSpec(host).auth === "password";
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            tabIndex={0}
            onClick={() => setActiveTab(tab.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setActiveTab(tab.id);
              }
            }}
            // Cancels the middle button's *default* (Windows/Linux autoscroll) so the `auxclick`
            // below is all that press does — see `preventMiddleClickAutoscroll`.
            onMouseDown={preventMiddleClickAutoscroll}
            // Middle click closes, the way every tab strip in this app does.
            onAuxClick={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                void closeTab(tab.id);
              }
            }}
            className={docTabClass(active, "cursor-default")}
          >
            <Icon
              size={14}
              className={`shrink-0 ${exited ? "opacity-50" : ""}`}
              style={{ color: host?.color?.trim() || "var(--cf-text-faint)" }}
            />
            <span className={`min-w-0 truncate ${exited ? "line-through opacity-60" : ""}`}>
              {tab.name}
            </span>
            {tab.kind === "forwards" && (
              <span className="shrink-0 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
                {t("remote.tabForwardsShort")}
              </span>
            )}
            {typable && (
              <Tooltip label={t("remote.typePassword")} description={t("remote.typePasswordHint")}>
                <button
                  type="button"
                  aria-label={t("remote.typePassword")}
                  // Keeps the terminal's focus: the keys go to the pty, and the caret should still be
                  // there for the next thing typed.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void typePassword(tab.id);
                  }}
                  className={`${iconButtonClass({ size: "xs" })} ${
                    active ? "" : "opacity-0 focus:opacity-100 group-hover/doctab:opacity-100"
                  }`}
                >
                  <KeyRound size={12} />
                </button>
              </Tooltip>
            )}
            <Tooltip label={t("common.close")}>
              <button
                type="button"
                aria-label={t("common.close")}
                onClick={(e) => {
                  e.stopPropagation();
                  void closeTab(tab.id);
                }}
                className={`${iconButtonClass({ size: "xs" })} ${
                  active ? "" : "opacity-0 focus:opacity-100 group-hover/doctab:opacity-100"
                }`}
              >
                <X size={13} />
              </button>
            </Tooltip>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

/** How the selected host authenticates, said in the status bar — the honest half of what the
 *  original mockup promised, since the other half (`known_hosts ok`) would mean parsing a file this
 *  app deliberately leaves to `ssh`. */
const AUTH_LABEL: Record<RemoteAuth, TranslationKey> = {
  agent: "remote.authAgent",
  key: "remote.authKey",
  password: "remote.authPassword",
};

/**
 * The one line that says what is actually running.
 *
 * Sessions and forwards are counted separately because they fail separately — a tunnel dropping
 * leaves the shell working, and a shell exiting leaves an auto forward's tunnel gone with it. A
 * single "connected" light would hide both.
 */
function RemoteStatusBar() {
  const forwards = useRemoteStore((s) => s.forwards);
  const sessions = useRemoteStore(
    (s) => s.tabs.filter((tab) => tab.kind === "session" && !tab.exited).length,
  );
  // Shells still running in workspaces not on screen — said here so a running command is never
  // entirely out of sight. See `background`.
  const elsewhere = useRemoteStore((s) => s.background.filter((tab) => !tab.exited).length);
  const openAllForwards = useRemoteStore((s) => s.openAllForwards);
  const latency = useRemoteStore((s) => s.latency);
  const selected = useRemoteStore((s) =>
    s.hosts.find((host) => host.id === s.selectedHostId) ?? null,
  );
  const auth = useRemoteStore((s) => {
    const host = s.hosts.find((entry) => entry.id === s.selectedHostId);
    return host ? parseHostSpec(host).auth : null;
  });
  const t = useT();

  if (sessions === 0 && elsewhere === 0 && forwards.length === 0 && latency === null) return null;

  // Spaced rather than dotted apart: each fact is a word and a number, and the gaps are enough to
  // keep them separate. The forwards sit at the far edge, because they are the one part you click.
  return (
    <div className="flex h-[30px] shrink-0 items-center gap-3.5 border-t border-[var(--cf-border)] px-3 text-[12px] text-[var(--cf-text-muted)]">
      {sessions > 0 && (
        <span className="flex shrink-0 items-center gap-1.5">
          <span aria-hidden className="h-[7px] w-[7px] rounded-full bg-[var(--cf-success)]" />
          {sessions === 1 ? t("remote.statusSessionsOne") : t("remote.statusSessions", { n: String(sessions) })}
        </span>
      )}
      {elsewhere > 0 && (
        <Tooltip label={t("remote.statusElsewhereHint")}>
          <span className="shrink-0 text-[var(--cf-text-faint)]">
            {elsewhere === 1 ? t("remote.statusElsewhereOne") : t("remote.statusElsewhere", { n: String(elsewhere) })}
          </span>
        </Tooltip>
      )}
      {latency !== null && selected && (
        <Tooltip label={t("remote.latencyHint", { name: selected.name })}>
          <span className="shrink-0 font-mono tabular-nums">
            {t("remote.latency", { ms: String(latency) })}
          </span>
        </Tooltip>
      )}
      {auth && selected && (
        <Tooltip label={t("remote.statusAuthHint")}>
          <span className="min-w-0 truncate">{t(AUTH_LABEL[auth])}</span>
        </Tooltip>
      )}
      {forwards.length > 0 && (
        <>
          <button
            type="button"
            onClick={openAllForwards}
            className="ml-auto shrink-0 rounded px-1 text-[var(--cf-accent)] underline-offset-2 hover:underline"
          >
            {forwards.length === 1
              ? t("remote.statusForwardsOne")
              : t("remote.statusForwards", { n: String(forwards.length) })}
          </button>
          <span className="min-w-0 truncate font-mono text-[var(--cf-text-faint)]">
            {forwards
              .slice(0, 3)
              .map((forward) =>
                forward.kind === "dynamic"
                  ? `SOCKS :${forward.listen_port}`
                  : `${forward.listen_port} → ${forward.target_host}:${forward.target_port}`,
              )
              .join("  ·  ")}
          </span>
        </>
      )}
    </div>
  );
}
