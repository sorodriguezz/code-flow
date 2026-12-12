import { ToolInstallationLink } from "../common/ToolInstallationLink";
import { useEffect, useRef, type ReactNode } from "react";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { Loader2 } from "lucide-react";
import { ContainersNav, useNav } from "./ContainersNav";
import { ContainersPage } from "./ContainersPage";
import { ContainersDetail } from "./ContainersDetail";
import { KubeKindPage, KubeOverviewPage } from "./KubePage";
import { KubeTopologyPage } from "./KubeTopologyPage";
import { HelmPage } from "./HelmPage";
import { AzurePane } from "./AzurePages";
import { KubeAddCluster } from "./KubeAddCluster";
import { AddEngineDialog } from "./AddEngineDialog";
import { OverviewPage } from "./OverviewPage";
import { ImagesPage } from "./ImagesPage";
import { VolumesPage } from "./VolumesPage";
import { NetworksPage } from "./NetworksPage";
import { ComposePage } from "./ComposePage";
import { BuildPage } from "./BuildPage";
import { SandboxesPage } from "./SandboxesPage";
import { EnvsPage } from "./EnvsPage";
import { MarketPage } from "./MarketPage";
import { JobsPanel } from "./JobsPanel";
import { useContainersOnScreen, useInterval } from "./containerBits";
import { EmptyLine } from "./ui";
import { useContainersStore } from "../../state/containersStore";
import { useT } from "../../state/languageStore";
import { onContainersChanged, onContainersWatchEnded } from "../../lib/tauri/events";
import type { ContainerRow } from "../../types/containers";

/**
 * The Contenedores app (see `ContainersView`, an app of the rail since 2026-11-19) — Docker, Podman, containerd and Kubernetes, found on
 * this computer and operated through their own tools (see `src-tauri/src/containers`).
 *
 * A manager in lite-dock's shape: the list column is the navigation (each runtime and what it holds,
 * see `ContainersNav`), and the pane beside it is the page picked there — a table to act on, with a
 * row's detail page opening over it and a back arrow to return. IntelliJ's Services view is still the
 * principle: nothing is registered by hand, what exists is shown.
 */

/** Reads the lists while the panel is on screen; nothing while it is not. */
/** How long after the containers panel comes up its first refresh waits — past its entrance. */
const FIRST_PULSE_DELAY_MS = 250;

export function useContainersPulse(visible: boolean) {
  const loadPrefs = useContainersStore((s) => s.loadPrefs);
  const detect = useContainersStore((s) => s.detect);
  const pulse = useContainersStore((s) => s.pulse);
  const loadForwards = useContainersStore((s) => s.loadForwards);
  const detected = useContainersStore((s) => s.detected);
  useEffect(() => {
    if (!visible) return;
    // A moment after the panel comes up, not in its first frame: what the store already holds is on
    // screen at once, and the refresh — an engine round trip and a re-render — would otherwise land
    // in the middle of the panel's own entrance.
    const timer = window.setTimeout(() => {
      void (async () => {
        await loadPrefs();
        if (!useContainersStore.getState().detected) await detect();
        await pulse();
        void loadForwards();
      })();
    }, FIRST_PULSE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [visible, loadPrefs, detect, pulse, loadForwards]);
  // An engine says when something happens in it (`containers::watch`): followed while the panel
  // is on screen, read when it speaks. Not followed while it is not — the stream is a process.
  const follow = useContainersStore((s) => s.follow);
  const unfollow = useContainersStore((s) => s.unfollow);
  const unfollowed = useContainersStore((s) => s.unfollowed);
  const onScreen = useContainersOnScreen();
  const following = visible && detected && onScreen;
  useEffect(() => {
    if (!following) return;
    let gone = false;
    const stops: (() => void)[] = [];
    const keep = (stop: () => void) => {
      if (gone) stop();
      else stops.push(stop);
    };
    void onContainersChanged((event) => void pulse({ only: event.runtime })).then(keep);
    void onContainersWatchEnded((event) => unfollowed(event.runtime)).then(keep);
    return () => {
      gone = true;
      for (const stop of stops) stop();
      unfollow();
    };
  }, [following, pulse, unfollow, unfollowed]);
  // The lists every few seconds — for a followed engine, only every half minute (`pulse`); the
  // runtimes themselves (one started, one stopped) less often.
  useInterval(
    () => {
      void follow();
      void pulse({ tick: true });
    },
    4000,
    visible && detected,
  );
  useInterval(() => void detect(), 30000, visible && detected);
  useInterval(() => void loadForwards(), 5000, visible && detected);
}

export function projectOptions(rows: ContainerRow[]) {
  const first = rows.find((r) => r.projectDir || r.configFiles);
  return { projectDir: first?.projectDir ?? "", configFiles: first?.configFiles ?? "" };
}

/** The navigation, in the app's explorer column. */
export function ContainersList() {
  const setDialog = useContainersStore((s) => s.setDialog);
  return <ContainersNav onAddCluster={() => setDialog("cluster")} onAddEngine={() => setDialog("engine")} />;
}

/** The page picked in the navigation — or, over it, the detail of a row picked on that page. */
export function ContainersPane() {
  const t = useT();
  const detected = useContainersStore((s) => s.detected);
  const runtimes = useContainersStore((s) => s.runtimes);
  const selection = useContainersStore((s) => s.selection);
  const dialog = useContainersStore((s) => s.dialog);
  const setDialog = useContainersStore((s) => s.setDialog);
  const detect = useContainersStore((s) => s.detect);
  const setContext = useContainersStore((s) => s.setContext);
  const setNav = useContainersStore((s) => s.setNav);
  const kubeContext = useContainersStore((s) => s.contextOf("kubernetes"));
  const nav = useNav();
  const runtime = runtimes.find((r) => r.id === nav.runtime);
  const paneRef = useRef<HTMLDivElement>(null);
  // «Volver a la lista» (⌃- on the Mac, Alt+← elsewhere) while a row's page is open over its list —
  // the detail's back arrow. With no detail open the key keeps its app-wide meaning.
  const select = useContainersStore((s) => s.select);
  useShortcutHandlers(
    {
      "nav.back": () => {
        if (!selection || selection.runtime !== runtime?.id) return false;
        select(null);
      },
    },
    { root: paneRef },
  );
  let page: ReactNode;
  if (nav.runtime === "azure") {
    page = <AzurePane section={nav.section} />;
  } else if (!detected) {
    page = (
      <div className="flex flex-1 items-center justify-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
        <Loader2 size={13} className="animate-spin" />
        {t("containers.detecting")}
      </div>
    );
  } else if (!runtime) {
    page = (
      <EmptyLine>
        {t("containers.noRuntimes")}{" "}
        <ToolInstallationLink tool="docker" />
      </EmptyLine>
    );
  } else if (selection && selection.runtime === runtime.id) {
    page = <ContainersDetail selection={selection} />;
  } else if (runtime.id === "kubernetes") {
    // Disconnected, a kind's page has no cluster to read: the clusters' page is where one is picked.
    page =
      nav.section === "overview" || !kubeContext ? (
        <KubeOverviewPage runtime={runtime} onAddCluster={() => setDialog("cluster")} />
      ) : nav.section === "topology" ? (
        <KubeTopologyPage />
      ) : nav.section === "helm" ? (
        <HelmPage />
      ) : (
        <KubeKindPage kind={nav.section} />
      );
  } else {
    page = <EnginePage section={nav.section} runtimeId={runtime.id} />;
  }
  return (
    <div ref={paneRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {page}
      <JobsPanel />
      {dialog === "engine" && <AddEngineDialog onClose={() => setDialog(null)} />}
      {dialog === "cluster" && (
        <KubeAddCluster
          onClose={() => setDialog(null)}
          onAdded={(added) => {
            // The cluster just added is the one the user wants to look at: read the contexts again,
            // then open it. The dialog stays up for its warnings and its test.
            void detect().then(() => {
              const first = added.contexts[0];
              if (!first) return;
              setContext("kubernetes", first);
              setNav({ runtime: "kubernetes", section: "overview" });
            });
          }}
        />
      )}
    </div>
  );
}

/** One section of an engine. */
function EnginePage({ section, runtimeId }: { section: string; runtimeId: string }) {
  const runtime = useContainersStore((s) => s.runtimes.find((r) => r.id === runtimeId));
  if (!runtime) return null;
  switch (section) {
    case "overview":
      return <OverviewPage runtime={runtime} />;
    case "images":
      return <ImagesPage runtime={runtime} />;
    case "volumes":
      return <VolumesPage runtime={runtime} />;
    case "networks":
      return <NetworksPage runtime={runtime} />;
    case "compose":
      return <ComposePage runtime={runtime} />;
    case "build":
      return <BuildPage runtime={runtime} />;
    case "envs":
      return <EnvsPage runtime={runtime} />;
    case "market":
      return <MarketPage runtime={runtime} />;
    case "sandboxes":
      return <SandboxesPage runtime={runtime} />;
    default:
      return <ContainersPage runtime={runtime} />;
  }
}
