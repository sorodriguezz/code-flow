import { useEffect, useMemo, useRef, useState } from "react";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { useShortcutHint } from "../../lib/useShortcutHint";
import { clipboardReadText } from "../../lib/tauri/commands";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ChevronDown, ClipboardPaste, Copy, Eye, EyeOff, FolderOpen, Loader2, Play, Plus, ShieldCheck, X } from "lucide-react";
import { Button } from "../common/Button";
import { Checkbox } from "../common/Checkbox";
import { Select } from "../common/Select";
import { fieldClass } from "../common/recipes";
import { Dialog, Field, FormSection, NO_ROWS } from "./ui";
import { ImageCombo } from "./pageBits";
import { containersRun, containersText } from "../../lib/tauri/containersCommands";
import { listKey, useContainersStore } from "../../state/containersStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { containersPolicyCheck } from "../../lib/tauri/containersSandboxCommands";
import type { PolicyCheck } from "../../types/containersSandbox";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useT } from "../../state/languageStore";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import type { ContainerRow, NetworkRow, RestartPolicy, RunSpec, RuntimeInfo, VolumeRow } from "../../types/containers";

/**
 * «Ejecutar contenedor» — a `docker run -d` from a form, lite-dock's dialog: an image from this
 * engine or from Docker Hub (and the tag to run), the ports to publish (with the one another
 * container already holds pointed out, and a free one a click away), volumes, variables (a `.env`
 * pasted in one go), the restart policy, limits, the hardening options (user, read-only root,
 * capabilities, no-new-privileges, seccomp, tmpfs, process limit) with a one-click hardened profile,
 * a healthcheck, and the command it all amounts to, to copy.
 */

/** A comma- or space-separated list as the form keeps it. */
const words = (raw: string) => raw.split(/[\s,]+/).map((w) => w.trim()).filter(Boolean);

type PortRow = { id: number; host: string; container: string; protocol: "tcp" | "udp" };
type VolumeFormRow = { id: number; kind: "volume" | "bind"; source: string; target: string; readOnly: boolean };
type EnvRow = { id: number; key: string; value: string; shown: boolean };

const SECRET = /(pass|pwd|secret|token|key|credential|auth)/i;
let seq = 0;
const nextId = () => ++seq;

/** The host side of a port row is `8080` or `127.0.0.1:8080`: the port is its last part. */
const hostPortOf = (host: string) => host.trim().split(":").pop() ?? "";

/** How a value reads in the command line shown — quoted only when a shell would need it. */
function quote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `"${value.replace(/(["\\$`])/g, "\\$1")}"`;
}

export function RunContainerDialog({ runtime, context, initialImage = "", onClose }: { runtime: RuntimeInfo; context: string | null; initialImage?: string; onClose: () => void }) {
  const t = useT();
  const refreshList = useContainersStore((s) => s.refreshList);
  const select = useContainersStore((s) => s.select);
  const volumes = (useContainersStore((s) => s.lists[listKey(runtime.id, context, null, "volumes")])?.rows ?? NO_ROWS) as VolumeRow[];
  const networks = (useContainersStore((s) => s.lists[listKey(runtime.id, context, null, "networks")])?.rows ?? NO_ROWS) as NetworkRow[];
  const containers = (useContainersStore((s) => s.lists[listKey(runtime.id, context, null, "containers")])?.rows ?? NO_ROWS) as ContainerRow[];

  const [image, setImage] = useState(initialImage);
  const [name, setName] = useState("");
  const [ports, setPorts] = useState<PortRow[]>([{ id: nextId(), host: "", container: "", protocol: "tcp" }]);
  const [publishAll, setPublishAll] = useState(false);
  const [vols, setVols] = useState<VolumeFormRow[]>([]);
  const [env, setEnv] = useState<EnvRow[]>([]);
  const [restart, setRestart] = useState<RestartPolicy>("no");
  const [autoRemove, setAutoRemove] = useState(false);
  const [pullAlways, setPullAlways] = useState(false);
  const [network, setNetwork] = useState("");
  const [workdir, setWorkdir] = useState("");
  const [command, setCommand] = useState("");
  const [memoryMb, setMemoryMb] = useState("");
  const [cpus, setCpus] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [security, setSecurity] = useState(false);
  const [user, setUser] = useState("");
  const [readOnly, setReadOnly] = useState(false);
  const [noNewPrivileges, setNoNewPrivileges] = useState(false);
  const [capDrop, setCapDrop] = useState("");
  const [capAdd, setCapAdd] = useState("");
  const [tmpfs, setTmpfs] = useState("");
  const [seccomp, setSeccomp] = useState("");
  const [pidsLimit, setPidsLimit] = useState("");
  const [shmMb, setShmMb] = useState("");
  const [healthCmd, setHealthCmd] = useState("");
  const [healthInterval, setHealthInterval] = useState("");
  const [healthTimeout, setHealthTimeout] = useState("");
  const [healthRetries, setHealthRetries] = useState("");
  const [healthOff, setHealthOff] = useState(false);
  const [running, setRunning] = useState(false);
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const [policy, setPolicy] = useState<PolicyCheck | null>(null);
  /** «Perfil endurecido»: what a service that needs nothing special runs with — every field stays editable. */
  const harden = () => {
    setSecurity(true);
    if (!user.trim()) setUser("1000");
    setReadOnly(true);
    setNoNewPrivileges(true);
    setCapDrop("ALL");
    if (!capAdd.trim()) setCapAdd("NET_BIND_SERVICE");
    if (!tmpfs.trim()) setTmpfs("/tmp:size=64m");
    if (!pidsLimit.trim()) setPidsLimit("256");
    if (!memoryMb.trim()) setMemoryMb("512");
    if (!cpus.trim()) setCpus("1");
  };

  useEffect(() => {
    for (const what of ["images", "volumes", "networks", "containers"]) void refreshList(runtime.id, what);
  }, [runtime.id, refreshList]);

  /** A local image's EXPOSE, as port rows — host port the same unless taken. */
  const prefillPorts = async (reference: string) => {
    try {
      const text = await containersText({ runtime: runtime.id, context, object: "image", id: reference, view: "inspect" });
      const doc = JSON.parse(text) as unknown;
      const first = Array.isArray(doc) ? doc[0] : doc;
      const exposed = Object.keys((first as { Config?: { ExposedPorts?: Record<string, unknown> } })?.Config?.ExposedPorts ?? {});
      if (!exposed.length) return;
      setPorts((current) => {
        if (current.some((p) => p.container.trim())) return current;
        const taken = new Set<string>();
        return exposed.map((spec) => {
          const [port, proto] = spec.split("/");
          const protocol = proto === "udp" ? "udp" : "tcp";
          let host = Number(port);
          while (usedPorts.has(`${host}/${protocol}`) || taken.has(`${host}/${protocol}`)) host += 1;
          taken.add(`${host}/${protocol}`);
          return { id: nextId(), host: String(host), container: port, protocol };
        });
      });
    } catch {
      // No EXPOSE to read: the rows stay as they are.
    }
  };
  // ---- ports another container already holds
  const usedPorts = useMemo(() => {
    const used = new Map<string, string>();
    for (const row of containers) {
      if (row.state !== "running") continue;
      for (const port of row.ports) if (port.hostPort) used.set(`${port.hostPort}/${port.protocol === "udp" ? "udp" : "tcp"}`, row.name);
    }
    return used;
  }, [containers]);
  const clashOf = (row: PortRow) => {
    const port = hostPortOf(row.host);
    return port ? (usedPorts.get(`${port}/${row.protocol}`) ?? null) : null;
  };
  const freeFrom = (row: PortRow) => {
    let port = Number(hostPortOf(row.host)) + 1;
    const mine = new Set(ports.filter((p) => p.id !== row.id).map((p) => `${hostPortOf(p.host)}/${p.protocol}`));
    while (usedPorts.has(`${port}/${row.protocol}`) || mine.has(`${port}/${row.protocol}`)) port += 1;
    return port;
  };

  const pasteEnv = async () => {
    try {
      // Natively: WebKit answers `navigator.clipboard.readText()` with its own «Paste» bubble.
      const text = await clipboardReadText();
      const rows = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#") && line.includes("="))
        .map((line) => {
          const at = line.indexOf("=");
          return {
            id: nextId(),
            key: line.slice(0, at).replace(/^export\s+/, "").trim(),
            value: line.slice(at + 1).trim().replace(/^(['"])(.*)\1$/, "$2"),
            shown: false,
          };
        });
      if (!rows.length) {
        pushErrorToast(t("containers.m.run.noEnvInClipboard"));
        return;
      }
      setEnv((current) => [...current.filter((r) => r.key.trim()), ...rows]);
      pushSuccessToast(t("containers.m.run.envPasted", { count: rows.length }));
    } catch {
      pushErrorToast(t("containers.m.run.clipboardFailed"));
    }
  };

  const number = (raw: string): number | null => {
    const value = Number(raw.trim().replace(",", "."));
    return raw.trim() && Number.isFinite(value) && value > 0 ? value : null;
  };
  const spec: RunSpec = {
    image: image.trim(),
    name: name.trim(),
    ports: ports.filter((p) => p.container.trim()).map((p) => ({ host: p.host.trim(), container: p.container.trim(), protocol: p.protocol })),
    publishAll,
    env: env.filter((r) => r.key.trim()).map((r) => ({ key: r.key.trim(), value: r.value })),
    volumes: vols.filter((v) => v.source.trim() && v.target.trim()).map((v) => ({ kind: v.kind, source: v.source.trim(), target: v.target.trim(), readOnly: v.readOnly })),
    restart: autoRemove ? "no" : restart,
    autoRemove,
    pull: pullAlways ? "always" : "missing",
    command: command.trim(),
    workdir: workdir.trim(),
    network,
    memoryMb: number(memoryMb),
    cpus: number(cpus),
    readOnly,
    user: user.trim(),
    capDrop: words(capDrop),
    capAdd: words(capAdd),
    noNewPrivileges,
    seccomp: seccomp.trim(),
    tmpfs: words(tmpfs),
    pidsLimit: number(pidsLimit),
    shmSizeMb: number(shmMb),
    health: { command: healthCmd.trim(), intervalS: number(healthInterval), timeoutS: number(healthTimeout), startPeriodS: null, retries: number(healthRetries), disabled: healthOff },
  };
  // The workspace's security policy, checked as the form changes: what it forbids blocks «Ejecutar»,
  // the rest is shown as advice. Settled first — a signature check may run cosign.
  const specKey = JSON.stringify(spec);
  useEffect(() => {
    if (!spec.image) {
      setPolicy(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      containersPolicyCheck(workspaceId ?? null, runtime.id, context, spec)
        .then((found) => alive && setPolicy(found))
        .catch(() => alive && setPolicy(null));
    }, 600);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [specKey, workspaceId, runtime.id, context]);
  const blocked = !!policy?.blocked;
  const hardenedCount = [readOnly, noNewPrivileges, !!user.trim(), words(capDrop).length > 0, !!number(pidsLimit)].filter(Boolean).length;

  const program = runtime.id === "podman" ? "podman" : runtime.id === "nerdctl" ? "nerdctl" : "docker";
  // The flag the run itself passes for a context that is not the engine's own (`Target::global_args`):
  // a Docker context, a Podman connection, a containerd namespace.
  const contextFlag = runtime.id === "podman" ? "--connection" : runtime.id === "nerdctl" ? "--namespace" : "--context";
  const preview = useMemo(() => {
    const parts = [program];
    if (context && context !== runtime.currentContext) parts.push(`${contextFlag} ${quote(context)}`);
    parts.push("run -d");
    if (spec.name) parts.push(`--name ${quote(spec.name)}`);
    if (spec.autoRemove) parts.push("--rm");
    else if (spec.restart !== "no") parts.push(`--restart ${spec.restart}`);
    if (spec.pull === "always") parts.push("--pull always");
    if (spec.publishAll) parts.push("-P");
    for (const p of spec.ports) parts.push(`-p ${p.host ? `${p.host}:` : ""}${p.container}${p.protocol === "udp" ? "/udp" : ""}`);
    for (const v of spec.volumes) parts.push(`-v ${quote(`${v.source}:${v.target}${v.readOnly ? ":ro" : ""}`)}`);
    for (const e of spec.env) parts.push(`-e ${quote(`${e.key}=${SECRET.test(e.key) && e.value ? "••••••" : e.value}`)}`);
    if (spec.network) parts.push(`--network ${quote(spec.network)}`);
    if (spec.workdir) parts.push(`-w ${quote(spec.workdir)}`);
    if (spec.memoryMb) parts.push(`--memory ${Math.round(spec.memoryMb)}m`);
    if (spec.cpus) parts.push(`--cpus ${spec.cpus}`);
    if (spec.pidsLimit) parts.push(`--pids-limit ${spec.pidsLimit}`);
    if (spec.shmSizeMb) parts.push(`--shm-size ${Math.round(spec.shmSizeMb)}m`);
    if (spec.user) parts.push(`--user ${quote(spec.user)}`);
    if (spec.readOnly) parts.push("--read-only");
    for (const m of spec.tmpfs ?? []) parts.push(`--tmpfs ${quote(m)}`);
    for (const c of spec.capDrop ?? []) parts.push(`--cap-drop ${c.toUpperCase().replace(/^CAP_/, "")}`);
    for (const c of spec.capAdd ?? []) parts.push(`--cap-add ${c.toUpperCase().replace(/^CAP_/, "")}`);
    if (spec.noNewPrivileges) parts.push("--security-opt no-new-privileges");
    if (spec.seccomp && spec.seccomp !== "default") parts.push(`--security-opt ${quote(`seccomp=${spec.seccomp}`)}`);
    const h = spec.health;
    if (h?.disabled) parts.push("--no-healthcheck");
    else if (h) {
      if (h.command) parts.push(`--health-cmd=${quote(h.command)}`);
      if (h.intervalS) parts.push(`--health-interval=${h.intervalS}s`);
      if (h.timeoutS) parts.push(`--health-timeout=${h.timeoutS}s`);
      if (h.retries) parts.push(`--health-retries=${h.retries}`);
    }
    parts.push(spec.image || "<imagen>");
    if (spec.command) parts.push(spec.command);
    return parts.join(" ");
  }, [program, contextFlag, context, runtime.currentContext, JSON.stringify(spec)]);

  const formRef = useRef<HTMLDivElement>(null);
  const runHint = useShortcutHint();
  // ⌘Enter runs it from anywhere in the form — the registry's key, so it is ⌘ on the Mac and Ctrl
  // elsewhere (⌃Enter on the Mac used to run it too) and it can be rebound.
  useShortcutHandlers({ "containers.submit": () => void submit() }, { root: formRef });

  const submit = async () => {
    if (!spec.image || running || blocked) return;
    setRunning(true);
    try {
      const id = await containersRun(runtime.id, context, spec);
      pushSuccessToast(t("containers.done.run", { name: spec.image }));
      await refreshList(runtime.id, "containers");
      onClose();
      if (id && !spec.autoRemove) select({ runtime: runtime.id, context, namespace: null, object: "container", id, name: spec.name || id.slice(0, 12) });
    } catch (error) {
      pushErrorToast(String(error));
    } finally {
      setRunning(false);
    }
  };

  const input = fieldClass({ size: "sm", className: "w-full" });
  const mono = fieldClass({ size: "sm", className: "w-full font-mono" });
  return (
    <Dialog
      title={t("containers.m.runContainer")}
      onClose={onClose}
      width={720}
      shortcutScope="containerForm"
      footer={
        <>
          <span className="mr-auto text-[11px] text-[var(--cf-text-faint)]">{runHint("containers.submit", t("containers.m.run.run"))}</span>
          <Button size="md" variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button size="md" variant="primary" onClick={() => void submit()} disabled={!spec.image || running || blocked} title={blocked ? t("containers.m.run.policyBlocked") : undefined}>
            {running ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
            {running ? t("containers.m.run.running") : t("containers.m.run.run")}
          </Button>
        </>
      }
    >
      <div ref={formRef} className="flex flex-col gap-4">
        <div className="grid grid-cols-[1fr_200px] gap-3">
          <Field label={t("containers.m.run.image")}>
            <ImageCombo runtime={runtime} context={context} value={image} onChange={setImage} onPickLocal={(reference) => void prefillPorts(reference)} autoFocus />
          </Field>
          <Field label={t("containers.m.run.name")}>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("containers.m.run.optional")} spellCheck={false} className={mono} />
          </Field>
        </div>

        <FormSection
          title={t("containers.m.run.ports")}
          trailing={
            <button onClick={() => setPorts((p) => [...p, { id: nextId(), host: "", container: "", protocol: "tcp" }])} className="flex items-center gap-1 text-[11.5px] text-[var(--cf-accent)] hover:underline">
              <Plus size={11} />
              {t("containers.m.run.addPort")}
            </button>
          }
        >
          {ports.map((row) => {
            const clash = clashOf(row);
            return (
              <div key={row.id} className="flex flex-col gap-1">
                <div className="grid grid-cols-[1fr_auto_1fr_90px_auto] items-center gap-2">
                  <input
                    value={row.host}
                    onChange={(e) => setPorts((all) => all.map((p) => (p.id === row.id ? { ...p, host: e.target.value } : p)))}
                    placeholder={t("containers.m.run.hostPort")}
                    inputMode="numeric"
                    className={fieldClass({ size: "sm", className: `w-full font-mono ${clash ? "!border-[var(--cf-warning)]" : ""}` })}
                  />
                  <span className="text-[var(--cf-text-faint)]">→</span>
                  <input
                    value={row.container}
                    onChange={(e) => setPorts((all) => all.map((p) => (p.id === row.id ? { ...p, container: e.target.value } : p)))}
                    placeholder={t("containers.m.run.containerPort")}
                    inputMode="numeric"
                    className={mono}
                  />
                  <Select
                    size="sm"
                    value={row.protocol}
                    onChange={(protocol) => setPorts((all) => all.map((p) => (p.id === row.id ? { ...p, protocol: protocol as "tcp" | "udp" } : p)))}
                    options={[
                      { value: "tcp", label: "TCP" },
                      { value: "udp", label: "UDP" },
                    ]}
                    ariaLabel={t("containers.m.run.protocol")}
                  />
                  <button onClick={() => setPorts((all) => all.filter((p) => p.id !== row.id))} aria-label={t("containers.remove")} className="rounded p-1 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]">
                    <X size={13} />
                  </button>
                </div>
                {clash && (
                  <div className="flex items-center gap-2 rounded-md bg-[color-mix(in_srgb,var(--cf-warning)_12%,transparent)] px-2 py-1 text-[11.5px] text-[var(--cf-text)]">
                    <span className="min-w-0 flex-1">{t("containers.m.run.portTaken", { port: hostPortOf(row.host), name: clash })}</span>
                    <button onClick={() => setPorts((all) => all.map((p) => (p.id === row.id ? { ...p, host: String(freeFrom(row)) } : p)))} className="shrink-0 text-[var(--cf-accent)] hover:underline">
                      {t("containers.m.run.useFree", { port: freeFrom(row) })}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          <label className="flex items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
            <Checkbox checked={publishAll} onChange={setPublishAll} />
            {t("containers.m.run.publishAll")}
          </label>
        </FormSection>

        <FormSection
          title={t("containers.m.run.volumes")}
          trailing={
            <button onClick={() => setVols((v) => [...v, { id: nextId(), kind: "volume", source: "", target: "", readOnly: false }])} className="flex items-center gap-1 text-[11.5px] text-[var(--cf-accent)] hover:underline">
              <Plus size={11} />
              {t("containers.m.run.addVolume")}
            </button>
          }
        >
          {vols.length === 0 && <p className="text-[11.5px] text-[var(--cf-text-faint)]">{t("containers.m.run.noVolumes")}</p>}
          {vols.map((row) => (
            <div key={row.id} className="grid grid-cols-[130px_1fr_auto_1fr_auto_auto] items-center gap-2">
              <Select
                size="sm"
                value={row.kind}
                onChange={(kind) => setVols((all) => all.map((v) => (v.id === row.id ? { ...v, kind: kind as "volume" | "bind", source: "" } : v)))}
                options={[
                  { value: "volume", label: t("containers.m.run.namedVolume") },
                  { value: "bind", label: t("containers.m.run.folder") },
                ]}
                ariaLabel={t("containers.m.run.volumeKind")}
              />
              <div className="flex min-w-0 gap-1">
                <input
                  value={row.source}
                  list={row.kind === "volume" ? `volumes-${row.id}` : undefined}
                  onChange={(e) => setVols((all) => all.map((v) => (v.id === row.id ? { ...v, source: e.target.value } : v)))}
                  placeholder={row.kind === "bind" ? "/Users/…/datos" : t("containers.m.run.volumeName")}
                  spellCheck={false}
                  className={mono}
                />
                {row.kind === "volume" && (
                  <datalist id={`volumes-${row.id}`}>
                    {volumes.map((v) => (
                      <option key={v.name} value={v.name} />
                    ))}
                  </datalist>
                )}
                {row.kind === "bind" && (
                  <button
                    onClick={async () => {
                      const dir = await openDialog({ directory: true, title: t("containers.m.run.pickFolder") });
                      if (typeof dir === "string") setVols((all) => all.map((v) => (v.id === row.id ? { ...v, source: dir } : v)));
                    }}
                    title={t("containers.m.run.pickFolder")}
                    className="shrink-0 rounded-md border border-[var(--cf-field-border)] px-1.5 text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
                  >
                    <FolderOpen size={13} />
                  </button>
                )}
              </div>
              <span className="text-[var(--cf-text-faint)]">→</span>
              <input
                value={row.target}
                onChange={(e) => setVols((all) => all.map((v) => (v.id === row.id ? { ...v, target: e.target.value } : v)))}
                placeholder="/datos"
                spellCheck={false}
                className={mono}
              />
              <label className="flex items-center gap-1 text-[11px] text-[var(--cf-text-muted)]" title={t("containers.m.run.readOnlyHint")}>
                <Checkbox checked={row.readOnly} onChange={(readOnly) => setVols((all) => all.map((v) => (v.id === row.id ? { ...v, readOnly } : v)))} />
                {t("containers.m.run.readOnly")}
              </label>
              <button onClick={() => setVols((all) => all.filter((v) => v.id !== row.id))} aria-label={t("containers.remove")} className="rounded p-1 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]">
                <X size={13} />
              </button>
            </div>
          ))}
        </FormSection>

        <FormSection
          title={t("containers.m.run.env")}
          trailing={
            <span className="flex items-center gap-3">
              <button onClick={() => void pasteEnv()} className="flex items-center gap-1 text-[11.5px] text-[var(--cf-accent)] hover:underline">
                <ClipboardPaste size={11} />
                {t("containers.m.run.pasteEnv")}
              </button>
              <button onClick={() => setEnv((e) => [...e, { id: nextId(), key: "", value: "", shown: false }])} className="flex items-center gap-1 text-[11.5px] text-[var(--cf-accent)] hover:underline">
                <Plus size={11} />
                {t("containers.m.run.addEnv")}
              </button>
            </span>
          }
        >
          {env.length === 0 && <p className="text-[11.5px] text-[var(--cf-text-faint)]">{t("containers.m.run.noEnv")}</p>}
          {env.map((row) => {
            const secret = SECRET.test(row.key);
            return (
              <div key={row.id} className="grid grid-cols-[200px_1fr_auto] items-center gap-2">
                <input
                  value={row.key}
                  onChange={(e) => setEnv((all) => all.map((r) => (r.id === row.id ? { ...r, key: e.target.value } : r)))}
                  placeholder="CLAVE"
                  spellCheck={false}
                  className={mono}
                />
                <div className="flex min-w-0 gap-1" data-codi-private={secret || undefined}>
                  <input
                    type={secret && !row.shown ? "password" : "text"}
                    value={row.value}
                    onChange={(e) => setEnv((all) => all.map((r) => (r.id === row.id ? { ...r, value: e.target.value } : r)))}
                    placeholder={t("containers.m.run.value")}
                    spellCheck={false}
                    className={mono}
                  />
                  {secret && (
                    <button
                      onClick={() => setEnv((all) => all.map((r) => (r.id === row.id ? { ...r, shown: !r.shown } : r)))}
                      aria-label={row.shown ? t("containers.hideValue") : t("containers.showValue")}
                      className="shrink-0 rounded p-1 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
                    >
                      {row.shown ? <EyeOff size={13} /> : <Eye size={13} />}
                    </button>
                  )}
                </div>
                <button onClick={() => setEnv((all) => all.filter((r) => r.id !== row.id))} aria-label={t("containers.remove")} className="rounded p-1 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]">
                  <X size={13} />
                </button>
              </div>
            );
          })}
        </FormSection>

        <FormSection title={t("containers.m.run.behaviour")}>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("containers.m.run.restart")}>
              <Select
                size="sm"
                value={autoRemove ? "no" : restart}
                onChange={(value) => setRestart(value as RestartPolicy)}
                disabled={autoRemove}
                options={[
                  { value: "no", label: t("containers.m.run.restartNo") },
                  { value: "unless-stopped", label: t("containers.m.run.restartUnlessStopped") },
                  { value: "always", label: t("containers.m.run.restartAlways") },
                  { value: "on-failure", label: t("containers.m.run.restartOnFailure") },
                ]}
                ariaLabel={t("containers.m.run.restart")}
              />
            </Field>
            <Field label={t("containers.m.run.network")}>
              <Select
                size="sm"
                value={network}
                onChange={setNetwork}
                options={[{ value: "", label: t("containers.m.run.defaultNetwork") }, ...networks.filter((n) => n.name !== "none").map((n) => ({ value: n.name, label: n.name }))]}
                ariaLabel={t("containers.m.run.network")}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12px] text-[var(--cf-text-muted)]">
            <label className="flex items-center gap-2" title={t("containers.m.run.autoRemoveHint")}>
              <Checkbox checked={autoRemove} onChange={setAutoRemove} />
              {t("containers.m.run.autoRemove")}
            </label>
            <label className="flex items-center gap-2">
              <Checkbox checked={pullAlways} onChange={setPullAlways} />
              {t("containers.m.run.pullAlways")}
            </label>
          </div>
          <button onClick={() => setAdvanced((a) => !a)} className="flex w-fit items-center gap-1 text-[11.5px] text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]">
            <ChevronDown size={12} className={advanced ? "" : "-rotate-90"} />
            {t("containers.m.run.advanced")}
          </button>
          {advanced && (
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("containers.m.run.command")} hint={t("containers.m.run.commandHint")}>
                <input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npm start" spellCheck={false} className={mono} />
              </Field>
              <Field label={t("containers.m.run.workdir")}>
                <input value={workdir} onChange={(e) => setWorkdir(e.target.value)} placeholder="/app" spellCheck={false} className={mono} />
              </Field>
              <Field label={t("containers.m.run.memory")} hint={t("containers.m.run.noLimit")}>
                <input value={memoryMb} onChange={(e) => setMemoryMb(e.target.value)} placeholder="512" inputMode="numeric" className={input} />
              </Field>
              <Field label={t("containers.m.run.cpus")} hint={t("containers.m.run.noLimit")}>
                <input value={cpus} onChange={(e) => setCpus(e.target.value)} placeholder="1,5" inputMode="decimal" className={input} />
              </Field>
            </div>
          )}
        </FormSection>

        <FormSection
          title={t("containers.m.run.security")}
          trailing={
            <span className="flex items-center gap-3">
              <button onClick={harden} className="flex items-center gap-1 text-[11.5px] text-[var(--cf-accent)] hover:underline" title={t("containers.m.run.hardenHint")}>
                <ShieldCheck size={11} />
                {t("containers.m.run.harden")}
              </button>
              <button onClick={() => setSecurity((v) => !v)} className="flex items-center gap-1 text-[11.5px] text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]" aria-expanded={security}>
                <ChevronDown size={12} className={security ? "" : "-rotate-90"} />
                {security ? t("containers.m.run.hide") : hardenedCount ? t("containers.m.run.securitySet", { count: hardenedCount }) : t("containers.m.run.show")}
              </button>
            </span>
          }
        >
          {security && (
            <>
              <div className="grid grid-cols-3 gap-3">
                <Field label={t("containers.m.run.user")} hint={t("containers.m.run.userHint")}>
                  <input value={user} onChange={(e) => setUser(e.target.value)} placeholder={t("containers.m.run.userPlaceholder")} spellCheck={false} className={mono} />
                </Field>
                <Field label={t("containers.m.run.pidsLimit")} hint={t("containers.m.run.noLimit")}>
                  <input value={pidsLimit} onChange={(e) => setPidsLimit(e.target.value)} placeholder="256" inputMode="numeric" className={input} />
                </Field>
                <Field label={t("containers.m.run.shm")} hint={t("containers.m.run.shmHint")}>
                  <input value={shmMb} onChange={(e) => setShmMb(e.target.value)} placeholder="64" inputMode="numeric" className={input} />
                </Field>
              </div>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12px] text-[var(--cf-text-muted)]">
                <label className="flex items-center gap-2" title={t("containers.m.run.readOnlyRootHint")}>
                  <Checkbox checked={readOnly} onChange={setReadOnly} />
                  {t("containers.m.run.readOnlyRoot")}
                </label>
                <label className="flex items-center gap-2" title={t("containers.m.run.noNewPrivilegesHint")}>
                  <Checkbox checked={noNewPrivileges} onChange={setNoNewPrivileges} />
                  {t("containers.m.run.noNewPrivileges")}
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t("containers.m.run.capDrop")} hint={t("containers.m.run.capHint")}>
                  <input value={capDrop} onChange={(e) => setCapDrop(e.target.value)} placeholder="ALL" spellCheck={false} className={mono} />
                </Field>
                <Field label={t("containers.m.run.capAdd")}>
                  <input value={capAdd} onChange={(e) => setCapAdd(e.target.value)} placeholder="NET_BIND_SERVICE" spellCheck={false} className={mono} />
                </Field>
                <Field label={t("containers.m.run.tmpfs")} hint={t("containers.m.run.tmpfsHint")}>
                  <input value={tmpfs} onChange={(e) => setTmpfs(e.target.value)} placeholder="/tmp:size=64m" spellCheck={false} className={mono} />
                </Field>
                <Field label={t("containers.m.run.seccomp")}>
                  <div className="flex min-w-0 gap-1">
                    <Select
                      size="sm"
                      value={seccomp === "" || seccomp === "unconfined" ? seccomp : "file"}
                      onChange={async (value) => {
                        if (value !== "file") return setSeccomp(value);
                        const file = await openDialog({ title: t("containers.m.run.seccompPick"), filters: [{ name: "JSON", extensions: ["json"] }] }).catch(() => null);
                        if (typeof file === "string") setSeccomp(file);
                      }}
                      options={[
                        { value: "", label: t("containers.m.run.seccompDefault") },
                        { value: "unconfined", label: t("containers.m.run.seccompOff") },
                        { value: "file", label: seccomp && seccomp !== "unconfined" ? seccomp.split(/[\\/]/).pop() || seccomp : t("containers.m.run.seccompFile") },
                      ]}
                      ariaLabel={t("containers.m.run.seccomp")}
                    />
                    {seccomp && seccomp !== "unconfined" && (
                      <button onClick={() => setSeccomp("")} aria-label={t("containers.remove")} className="shrink-0 rounded p-1 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]">
                        <X size={13} />
                      </button>
                    )}
                  </div>
                </Field>
              </div>
              <div className="flex flex-col gap-2 border-t border-[var(--cf-border)] pt-3">
                <span className="text-[11.5px] font-medium text-[var(--cf-text-muted)]">{t("containers.m.run.health")}</span>
                <Field label={t("containers.m.run.healthCmd")} hint={t("containers.m.run.healthCmdHint")}>
                  <input value={healthCmd} onChange={(e) => setHealthCmd(e.target.value)} placeholder="curl -fsS http://localhost:8080/health || exit 1" spellCheck={false} disabled={healthOff} className={mono} />
                </Field>
                <div className="grid grid-cols-3 gap-3">
                  <Field label={t("containers.m.run.healthInterval")}>
                    <input value={healthInterval} onChange={(e) => setHealthInterval(e.target.value)} placeholder="30" inputMode="decimal" disabled={healthOff} className={input} />
                  </Field>
                  <Field label={t("containers.m.run.healthTimeout")}>
                    <input value={healthTimeout} onChange={(e) => setHealthTimeout(e.target.value)} placeholder="30" inputMode="decimal" disabled={healthOff} className={input} />
                  </Field>
                  <Field label={t("containers.m.run.healthRetries")}>
                    <input value={healthRetries} onChange={(e) => setHealthRetries(e.target.value)} placeholder="3" inputMode="numeric" disabled={healthOff} className={input} />
                  </Field>
                </div>
                <label className="flex items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
                  <Checkbox checked={healthOff} onChange={setHealthOff} />
                  {t("containers.m.run.healthOff")}
                </label>
              </div>
            </>
          )}
        </FormSection>

        {policy && policy.violations.length > 0 && (
          <div
            className={`flex flex-col gap-1 rounded-md px-3 py-2 text-[12px] ${blocked ? "bg-[color-mix(in_srgb,var(--cf-danger)_10%,transparent)]" : "bg-[var(--cf-warning-soft)]"}`}
          >
            <span className={`font-medium ${blocked ? "text-[var(--cf-danger)]" : "text-[var(--cf-warning-text)]"}`}>
              {blocked ? t("containers.m.run.policyBlocked") : t("containers.m.run.policyAdvice")}
            </span>
            {policy.violations.map((v, i) => (
              <span key={`${v.rule}|${i}`} className="text-[var(--cf-text)]">
                {v.blocking ? "✕ " : "· "}
                {t(`containers.sandbox.rule.${v.rule}` as TranslationKey)}
                {v.detail && <span className="ml-1 font-mono text-[11px] text-[var(--cf-text-muted)]">{v.detail}</span>}
              </span>
            ))}
          </div>
        )}

        <FormSection
          title={t("containers.m.run.equivalent")}
          trailing={
            <button
              onClick={() => {
                void navigator.clipboard.writeText(preview).catch(() => {});
                pushSuccessToast(t("containers.m.run.copied"));
              }}
              className="flex items-center gap-1 text-[11.5px] text-[var(--cf-accent)] hover:underline"
            >
              <Copy size={11} />
              {t("containers.copyAll")}
            </button>
          }
        >
          <pre className="whitespace-pre-wrap break-all rounded-md bg-[var(--cf-hover)] px-2.5 py-2 font-mono text-[11.5px] text-[var(--cf-text)]">{preview}</pre>
        </FormSection>
      </div>
    </Dialog>
  );
}
