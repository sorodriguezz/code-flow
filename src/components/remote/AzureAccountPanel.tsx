import { useEffect, useMemo, useState } from "react";
import { Ban, RotateCw } from "lucide-react";
import { ObjectBrowser } from "./ObjectBrowser";
import { QueuePanel } from "./QueuePanel";
import { TablePanel } from "./TablePanel";
import { AZURE_SERVICE_ICON, AZURE_SERVICE_LABEL } from "./remoteChrome";
import { useRemoteStore, type RemoteAzureTab } from "../../state/remoteStore";
import { useT } from "../../state/languageStore";
import { buttonClass } from "../common/Button";
import {
  AZURE_SERVICES,
  azureEndpoint,
  azureServiceRoot,
  parseHostSpec,
  type AzureService,
  type RemoteHostSpec,
} from "../../types/remote";

/**
 * One Azure Storage account, with its four services down the side.
 *
 * **This is the shape the service actually has.** An account is one name and one credential, and
 * blob, file, queue and table are four endpoints on it that differ by a subdomain. CodeFlow used to
 * model each as its own host row, which meant four rows, four copies of the key in the keychain and
 * four things to fix when it rotated — and no single place that showed you what was in the account.
 * Storage Explorer has never worked that way and neither should this.
 *
 * **What is new here is only the rail.** Blob and Files are the existing dual-pane browser pointed
 * at `/blob` and `/files` — the service is the first segment of the path, so the breadcrumb, the
 * transfers and the drag-and-drop all work without knowing this panel exists (see
 * `remotes::cloud::account`). Queues and Tables are the panels that were already written for them.
 * The alternative — a bespoke tree with four kinds of node — would be a second file browser to keep
 * in step with the first.
 *
 * **A visited page stays mounted.** Switching to Queues and back should not re-list the container
 * you were three folders deep in, so pages are mounted on first visit and hidden with CSS
 * afterwards — the same rule `RemoteView` applies to terminal sessions, for the same reason.
 * Nothing is mounted before it is asked for, which is what keeps opening an account to one request
 * rather than four.
 */
export function AzureAccountPanel({ tab }: { tab: RemoteAzureTab }) {
  const host = useRemoteStore((s) => s.hosts.find((entry) => entry.id === tab.hostId) ?? null);
  const openAzure = useRemoteStore((s) => s.openAzure);
  const checkCloud = useRemoteStore((s) => s.checkCloud);
  const status = useRemoteStore((s) => s.cloudStatus[tab.hostId]);
  const t = useT();
  // Services the account's check found closed — no private endpoint for them, or a role scoped to
  // another. Marked on the rail and explained in place of the page, instead of the page's own 403.
  // «Abrir igual» lifts it for this panel: the check is a snapshot, and a network that changed
  // since (the VPN came up) deserves a real attempt.
  const [forced, setForced] = useState<AzureService[]>([]);
  const closedOf = (service: AzureService) =>
    forced.includes(service) ? undefined : status?.services.find((check) => check.service === service && !check.ok);

  // Which pages have been opened. `service` is on the tab, so a menu entry that opens the account
  // on Queues mounts Queues and nothing else.
  const [visited, setVisited] = useState<AzureService[]>([tab.service]);
  useEffect(() => {
    setVisited((current) => (current.includes(tab.service) ? current : [...current, tab.service]));
  }, [tab.service]);

  const spec = useMemo(() => (host ? parseHostSpec(host) : null), [host]);
  if (!host || !spec) return null;

  return (
    <div className="flex h-full min-h-0">
      {/* Wide enough for the longest label in the longest language, which is not English: "Blob
          containers" fits in 168px and "Contenedores de blob" does not. A rail sized to the
          language it was written in truncates every entry in every other one. */}
      <nav className="flex w-[204px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-[var(--cf-border)] p-2">
        <p className="truncate px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">
          {spec.azure.account.trim() || host.name}
        </p>
        {AZURE_SERVICES.map((service) => {
          const Icon = AZURE_SERVICE_ICON[service];
          const active = service === tab.service;
          const closed = closedOf(service);
          return (
            <button
              key={service}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => openAzure(tab.hostId, service)}
              // The endpoint each page will actually talk to. Cheap to show and the fastest way to
              // catch a suffix typed for the wrong cloud — the request would otherwise fail with a
              // DNS error that names nothing the user typed.
              title={closed ? `${t("remote.azServiceClosed")} — ${closed.error}` : azureEndpoint(spec, ENDPOINT_OF[service])}
              className={`flex shrink-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors ${
                active
                  ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]"
                  : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
              }`}
            >
              <Icon size={13} className={`shrink-0 ${closed ? "opacity-50" : ""}`} />
              <span className={`min-w-0 flex-1 truncate ${closed ? "opacity-60" : ""}`}>{t(AZURE_SERVICE_LABEL[service])}</span>
              {closed && <Ban size={11} className="shrink-0 text-[var(--cf-warning)]" aria-label={t("remote.azServiceClosed")} />}
            </button>
          );
        })}
      </nav>

      <div className="relative min-w-0 flex-1">
        {visited.map((service) => (
          <div
            key={service}
            className={`absolute inset-0 ${service === tab.service ? "" : "hidden"}`}
          >
            {closedOf(service) ? (
              <div className="flex h-full items-center justify-center p-6">
                <div className="flex max-w-[460px] flex-col gap-2.5 rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface)] p-5">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--cf-text)]">
                    <Ban size={15} className="shrink-0 text-[var(--cf-warning)]" />
                    {t("remote.azServiceClosedTitle", { service: t(AZURE_SERVICE_LABEL[service]) })}
                  </div>
                  <p className="m-0 text-[12px] leading-relaxed text-[var(--cf-text-muted)]">{t("remote.azServiceClosedHint")}</p>
                  <p className="m-0 break-words rounded-md border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[var(--cf-text)]">
                    {closedOf(service)!.error}
                  </p>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <button
                      type="button"
                      disabled={status?.checking}
                      onClick={() => void checkCloud(tab.hostId)}
                      className={buttonClass({ size: "sm" })}
                    >
                      <RotateCw size={12} className={status?.checking ? "animate-spin" : ""} />
                      {t("remote.azServiceRetry")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setForced((current) => [...current, service])}
                      className={buttonClass({ variant: "ghost", size: "sm" })}
                    >
                      {t("remote.azServiceOpenAnyway")}
                    </button>
                  </div>
                </div>
              </div>
            ) : service === "blob" || service === "files" ? (
              <ObjectBrowser
                hostId={tab.hostId}
                root={azureServiceRoot(service)}
                title={t(AZURE_SERVICE_LABEL[service])}
                rootChild={service === "files" ? "share" : "container"}
                // Snapshots, tiers and properties are Blob's alone — a file share has none of them,
                // and a toolbar that offered them there would be offering a 400.
                blobFeatures={service === "blob"}
                linkFor={(entry) => blobUrl(spec, service, entry.path)}
              />
            ) : service === "queues" ? (
              <QueuePanel hostId={tab.hostId} />
            ) : (
              <TablePanel hostId={tab.hostId} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The address of one entry, for the browser's Copy URL.
 *
 * The path the browser holds is `/blob/container/key` — the service in front, which is this panel's
 * doing (see `remotes::cloud::account`). The URL is the service's own endpoint with that first
 * segment taken back off, and it is the thing people actually paste into a ticket, a `curl` or an
 * SDK. It is not a credential: reaching it still needs the key or a SAS.
 */
function blobUrl(spec: RemoteHostSpec, service: AzureService, path: string): string {
  const base = azureEndpoint(spec, ENDPOINT_OF[service]).replace(/\/+$/, "");
  const inner = path.replace(/^\/+/, "").split("/").slice(1).join("/");
  if (!base || !inner) return path;
  return `${base}/${inner}`;
}

/** Which endpoint a page talks to. The service names differ from the rail's ids by a plural — the
 *  wire calls it `queue`, the rail calls it Queues — and this is the one place that knows. */
const ENDPOINT_OF: Record<AzureService, "blob" | "file" | "queue" | "table"> = {
  blob: "blob",
  files: "file",
  queues: "queue",
  tables: "table",
};
