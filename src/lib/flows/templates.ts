import type { TranslationKey } from "../i18n/translations";
import type { FlowConnection, FlowNodeSpec, FlowSpec } from "./spec";

/**
 * Flows to start from — each one a working shape the user fills in (a URL, a repository, a table)
 * rather than an empty canvas. Built when used, so node names come out in the language of the moment.
 *
 * Like an import, a template that runs code arrives **not reviewed**: it is the app's text, but the
 * point of the review is that nothing runs a command nobody looked at.
 */
export interface FlowTemplate {
  id: string;
  /** The node type whose glyph stands for the template. */
  icon: string;
  build: (t: (key: TranslationKey) => string) => FlowSpec;
}

type Translate = (key: TranslationKey) => string;

function node(id: string, type: string, name: string, x: number, y: number, params: Record<string, unknown> = {}): FlowNodeSpec {
  return { id, type, name, pos: [x, y], params, settings: {}, disabled: false };
}

function wire(from: string, to: string, out = 0, input = 0): FlowConnection {
  return { from, out, to, in: input };
}

function flow(nodes: FlowNodeSpec[], connections: FlowConnection[]): FlowSpec {
  return { schema: 1, nodes, connections, notes: [], settings: {} };
}

const n = (t: Translate, key: string) => t(`flows.tpl.node.${key}` as TranslationKey);


/** Dynatrace problems and Kubernetes events as one kind of signal, each with the key that makes the
 *  same failure the same incident whatever the hour, the pod or the numbers: the entity (the workload,
 *  never the pod) and the kind of failure. Closed problems are left out. */
const NORMALIZE_SIGNALS = `const out = [];
const pick = (o, ...keys) => {
  for (const key of keys) {
    const v = key.split(".").reduce((a, part) => (a == null ? a : a[part]), o);
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return "";
};
const workload = (name) => String(name).replace(/-[a-z0-9]{8,10}-[a-z0-9]{5}$/, "").replace(/-[a-z0-9]{5}$/, "");
for (const item of $input.all()) {
  const j = item.json;
  if (j.event && j.kind) {
    const service = workload(j.name);
    const kind = j.reason || j.event;
    out.push({ json: { source: "kubernetes", service, entity: (j.namespace || "") + "/" + service, category: kind, title: service + ": " + kind, evidence: j } });
    continue;
  }
  let list = j.result !== undefined ? j.result : j;
  if (!Array.isArray(list)) list = list.problems || list.records || list.items || [list];
  for (const p of list) {
    if (String(pick(p, "status")).toUpperCase() === "CLOSED") continue;
    const service = String(pick(p, "rootCauseEntity.name", "affectedEntities.0.name", "impactedEntities.0.name", "entityName") || "desconocido");
    out.push({ json: {
      source: "dynatrace",
      service,
      entity: service,
      category: String(pick(p, "eventCategory", "severityLevel", "category") || "PROBLEM"),
      title: String(pick(p, "title", "displayName", "name") || service),
      problemId: pick(p, "problemId", "displayId"),
      evidence: p,
    } });
  }
}
for (const o of out) {
  const raw = (o.json.entity + "|" + o.json.category).toLowerCase();
  let h = 0;
  for (const c of raw) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  o.json.key = "inc-" + h.toString(36);
}
return out;`;

/** Impact × urgency → priority, and what each priority promises. The policy is yours: edit it here. */
const PRIORITY_MATRIX = `const MATRIX = {
  alto: { alta: "P1", media: "P2", baja: "P3" },
  medio: { alta: "P2", media: "P3", baja: "P3" },
  bajo: { alta: "P3", media: "P4", baja: "P4" },
};
const POLICY = {
  P1: { priority: 1, severity: "1 - Critical", respond: "15 min", fix: "4 h" },
  P2: { priority: 2, severity: "2 - High", respond: "1 h", fix: "1 día" },
  P3: { priority: 3, severity: "3 - Medium", respond: "4 h", fix: "3 días" },
  P4: { priority: 4, severity: "4 - Low", respond: "1 día", fix: "2 semanas" },
};
return $input.all().map((item) => {
  const d = item.json.data || {};
  const code = (MATRIX[d.impact] || MATRIX.medio)[d.urgency] || "P3";
  return { json: { ...item.json, priorityCode: code, ...POLICY[code] } };
});`;

const CLASSIFY_FIELDS = [
  { name: "category", type: "string", description: "caida | error_aplicacion | sobrecarga | latencia | dependencia_externa | infraestructura | configuracion", required: true },
  { name: "impact", type: "string", description: "alto (usuarios sin servicio) | medio (degradado) | bajo (sin impacto visible)", required: true },
  { name: "urgency", type: "string", description: "alta (empeora o es continuo) | media | baja", required: true },
  { name: "codeFixable", type: "boolean", description: "true solo si la causa probable está en el código del servicio y no en la infraestructura, una dependencia externa o la capacidad", required: true },
  { name: "title", type: "string", description: "Título corto del problema, sin el nombre del pod", required: true },
  { name: "description", type: "string", description: "Qué se detectó, desde cuándo, a quién afecta y la causa probable con su evidencia", required: true },
];

export const FLOW_TEMPLATES: FlowTemplate[] = [
  {
    id: "webhookNotify",
    icon: "trigger.webhook",
    build: (t) =>
      flow(
        [
          node("hook", "trigger.webhook", n(t, "webhook"), 0, 0, { method: "POST", hookPath: "avisos", auth: "none", respond: "immediately" }),
          node("notify", "app.notify", n(t, "notify"), 260, 0, { title: "={{ $json.body.title || 'Aviso' }}", body: "={{ $json.body.message }}" }),
        ],
        [wire("hook", "notify")],
      ),
  },
  {
    id: "hourlyCheck",
    icon: "net.http",
    build: (t) =>
      flow(
        [
          node("every", "trigger.schedule", n(t, "everyHour"), 0, 0, { mode: "interval", every: 1, unit: "hours" }),
          node("status", "net.http", n(t, "status"), 260, 0, { method: "GET", url: "https://api.example.com/status" }),
          node("down", "logic.if", n(t, "notOk"), 520, 0, {
            conditions: { combinator: "and", ignoreCase: false, conditions: [{ left: "={{ $json.status }}", op: "notEquals", right: "ok" }] },
          }),
          node("notify", "app.notify", n(t, "notify"), 780, -60, { title: n(t, "apiDown"), body: "={{ JSON.stringify($json) }}" }),
        ],
        [wire("every", "status"), wire("status", "down"), wire("down", "notify", 0)],
      ),
  },
  {
    id: "commitSummary",
    icon: "ai.summarize",
    build: (t) =>
      flow(
        [
          node("evening", "trigger.schedule", n(t, "weekdays18"), 0, 0, { mode: "times", at: ["18:00"], days: ["mon", "tue", "wed", "thu", "fri"] }),
          node("log", "files.git", n(t, "todaysCommits"), 260, 0, { operation: "log", maxCount: 50 }),
          node("join", "transform.aggregate", n(t, "together"), 520, 0, {}),
          node("summary", "ai.summarize", n(t, "summary"), 780, 0, { text: "={{ JSON.stringify($json) }}", summaryStyle: "bullets" }),
          node("note", "app.note", n(t, "toNote"), 1040, 0, { operation: "create", title: "={{ 'Commits ' + $now.toFormat('yyyy-LL-dd') }}", content: "={{ $json.summary }}" }),
        ],
        [wire("evening", "log"), wire("log", "join"), wire("join", "summary"), wire("summary", "note")],
      ),
  },
  {
    id: "csvBatches",
    icon: "logic.loop",
    build: (t) =>
      flow(
        [
          node("start", "trigger.manual", n(t, "manual"), 0, 0),
          node("sheet", "data.sheet", n(t, "readCsv"), 260, 0, { operation: "read", path: "~/Documentos/pedidos.csv", header: true }),
          node("batches", "logic.loop", n(t, "batches"), 520, 0, { batchSize: 50 }),
          node("send", "net.http", n(t, "sendBatch"), 780, -40, {
            method: "POST",
            url: "https://api.example.com/import",
            body: "json",
            bodyJson: "={{ JSON.stringify($input.all().map((it) => it.json)) }}",
          }),
          node("done", "app.notify", n(t, "notify"), 780, 120, { title: n(t, "imported"), body: "={{ $input.all().length + ' items' }}" }),
        ],
        [wire("start", "sheet"), wire("sheet", "batches"), wire("batches", "send", 0), wire("send", "batches"), wire("batches", "done", 1)],
      ),
  },
  {
    id: "approveDeploy",
    icon: "logic.approval",
    build: (t) =>
      flow(
        [
          node("start", "trigger.manual", n(t, "manual"), 0, 0),
          node("ask", "logic.approval", n(t, "approve"), 260, 0, { message: n(t, "approveMessage"), timeoutHours: 4, onTimeout: "reject" }),
          node("deploy", "code.shell", n(t, "deploy"), 520, -60, { shell: "auto", script: "echo \"deploy\"", output: "auto" }),
          node("rejected", "app.notify", n(t, "notify"), 520, 100, { title: n(t, "rejected"), body: "={{ $json.approval.comment }}" }),
        ],
        [wire("start", "ask"), wire("ask", "deploy", 0), wire("ask", "rejected", 1)],
      ),
  },
  {
    id: "tableBackup",
    icon: "data.sql",
    build: (t) =>
      flow(
        [
          node("night", "trigger.schedule", n(t, "nightly"), 0, 0, { mode: "times", at: ["03:00"], days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] }),
          node("rows", "data.sql", n(t, "readTable"), 260, 0, { queryText: "SELECT * FROM pedidos", runFor: "once" }),
          node("csv", "transform.convert", n(t, "toCsv"), 520, 0, { operation: "toCsv", allItems: true, header: true }),
          node("write", "files.file", n(t, "writeFile"), 780, 0, {
            operation: "write",
            path: "={{ '~/Respaldos/pedidos-' + $now.toFormat('yyyy-LL-dd') + '.csv' }}",
            content: "={{ $json.csv }}",
            createFolders: true,
          }),
        ],
        [wire("night", "rows"), wire("rows", "csv"), wire("csv", "write")],
      ),
  },
  {
    id: "prReview",
    icon: "ai.prReview",
    build: (t) =>
      flow(
        [
          node("opened", "trigger.pr", n(t, "prOpened"), 0, 0, { event: "opened", intervalSec: 120 }),
          // CodeFlow's own PR analyzer: its findings published on the PR, its summary as a comment.
          node("review", "ai.prReview", n(t, "review"), 260, 0, { source: "project", prId: "={{ $json.id }}", level: "completo", publish: "findingsAndSummary", minSeverity: "warning" }),
        ],
        [wire("opened", "review")],
      ),
  },
  {
    id: "rereviewOnPush",
    icon: "trigger.pr",
    build: (t) =>
      flow(
        [
          node("pushed", "trigger.pr", n(t, "newCommits"), 0, 0, { event: "prUpdated", intervalSec: 120 }),
          node("review", "ai.prReview", n(t, "review"), 260, 0, { source: "project", prId: "={{ $json.id }}", level: "completo", force: true, publish: "findings", minSeverity: "warning" }),
          node("notify", "app.notify", n(t, "notify"), 520, 0, { title: n(t, "reviewed"), body: "={{ $('" + n(t, "newCommits") + "').item.json.title }}" }),
        ],
        [wire("pushed", "review"), wire("review", "notify")],
      ),
  },
  {
    id: "telegramBot",
    icon: "trigger.bot",
    build: (t) =>
      flow(
        [
          node("bot", "trigger.bot", n(t, "bot"), 0, 0, { platform: "botTelegram", chats: "", textFilter: "", commandsOnly: false }),
          node("answer", "ai.agent", n(t, "answer"), 260, 0, { prompt: "={{ $json.text }}", workIn: "temp", access: "readOnly", output: "text" }),
          node("reply", "net.connector", n(t, "reply"), 520, 0, {
            call: { connector: "telegram", operation: "sendMessage", fields: { chat_id: "={{ $('" + n(t, "bot") + "').item.json.chat }}", text: "={{ $json.text }}" } },
          }),
        ],
        [wire("bot", "answer"), wire("answer", "reply")],
      ),
  },
  {
    id: "dailyDigest",
    icon: "data.state",
    build: (t) =>
      flow(
        [
          node("event", "trigger.webhook", n(t, "webhook"), 0, 0, { method: "POST", hookPath: "eventos", auth: "none", respond: "immediately" }),
          node("keep", "data.state", n(t, "collect"), 260, 0, { operation: "collect", key: "digest", value: "={{ $json.body }}", keepAtMost: 500 }),
          node("evening", "trigger.schedule", n(t, "weekdays18"), 0, 220, { mode: "times", at: ["18:00"], days: ["mon", "tue", "wed", "thu", "fri"] }),
          node("all", "data.state", n(t, "takeAll"), 260, 220, { operation: "takeAll", key: "digest", target: "events" }),
          node("summary", "ai.summarize", n(t, "summary"), 520, 220, { text: "={{ JSON.stringify($json.events) }}", summaryStyle: "bullets" }),
          node("notify", "app.notify", n(t, "notify"), 780, 220, { title: n(t, "digest"), body: "={{ $json.summary }}" }),
        ],
        [wire("event", "keep"), wire("evening", "all"), wire("all", "summary"), wire("summary", "notify")],
      ),
  },
  {
    id: "invoiceOcr",
    icon: "ai.vision",
    build: (t) =>
      flow(
        [
          node("arrived", "trigger.file", n(t, "newInvoice"), 0, 0, { watchPath: "~/Documentos/Facturas", events: ["created"], pattern: "*.pdf" }),
          node("read", "ai.vision", n(t, "readInvoice"), 260, 0, {
            imagePath: "={{ $json.path }}",
            visionTask: "visionExtract",
            schemaFields: [
              { name: "proveedor", type: "string", description: "", required: true },
              { name: "total", type: "number", description: "", required: true },
              { name: "fecha", type: "string", description: "AAAA-MM-DD", required: false },
            ],
            visionEngine: "visionCli",
            target: "factura",
          }),
          node("save", "data.sheet", n(t, "toSheet"), 520, 0, { operation: "write", path: "~/Documentos/Facturas/facturas.csv", header: true }),
        ],
        [wire("arrived", "read"), wire("read", "save")],
      ),
  },
  {
    id: "meetingNotes",
    icon: "ai.transcribe",
    build: (t) =>
      flow(
        [
          node("recorded", "trigger.file", n(t, "newRecording"), 0, 0, { watchPath: "~/Grabaciones", events: ["created"], pattern: "*.m4a" }),
          node("transcribe", "ai.transcribe", n(t, "transcribe"), 260, 0, { audioPath: "={{ $json.path }}", transcribeEngine: "openaiApi", audioLanguage: "es", target: "transcript" }),
          node("summary", "ai.summarize", n(t, "summary"), 520, 0, { text: "={{ $json.transcript }}", summaryLength: "standard", summaryStyle: "bullets" }),
          node("note", "app.note", n(t, "toNote"), 780, 0, { operation: "create", title: "={{ 'Reunión ' + $now.toFormat('yyyy-LL-dd HH:mm') }}", content: "={{ $json.summary + '\\n\\n---\\n\\n' + $json.transcript }}" }),
        ],
        [wire("recorded", "transcribe"), wire("transcribe", "summary"), wire("summary", "note")],
      ),
  },
  {
    id: "feedToSlack",
    icon: "trigger.feed",
    build: (t) =>
      flow(
        [
          node("feed", "trigger.feed", n(t, "newPost"), 0, 0, { feedUrl: "https://example.com/feed.xml", intervalMin: 30 }),
          node("post", "net.connector", n(t, "toSlack"), 260, 0, {
            call: { connector: "slack", operation: "postMessage", fields: { channel: "#novedades", text: "={{ $json.title + ' — ' + $json.link }}" } },
          }),
        ],
        [wire("feed", "post")],
      ),
  },
  {
    id: "supportTriage",
    icon: "transform.redact",
    build: (t) =>
      flow(
        [
          node("mail", "trigger.email", n(t, "supportMail"), 0, 0, { mailbox: "INBOX", imapCriteria: "UNSEEN", intervalSec: 120 }),
          // What reaches the model has no emails, phones, RUTs, cards or keys in it.
          node("hide", "transform.redact", n(t, "hide"), 260, 0, { detect: ["piiEmail", "piiPhone", "piiRut", "piiCard", "piiSecret"], redactMode: "redactPlaceholder", reportField: "_redacted" }),
          node("kind", "ai.classify", n(t, "classify"), 520, 0, {
            text: "={{ $json.subject + '\\n\\n' + $json.text }}",
            categories: [
              { name: "bug", description: n(t, "bugDesc") },
              { name: "cobros", description: n(t, "billingDesc") },
            ],
            routing: "routeBranch",
            allowOther: true,
          }),
          node("issue", "net.connector", n(t, "openIssue"), 800, -100, {
            call: { connector: "github", operation: "createIssue", fields: { owner: "acme", repo: "app", title: "={{ $json.subject }}", body: "={{ $json.text }}" } },
          }),
          node("billing", "app.notify", n(t, "notify"), 800, 40, { title: n(t, "billingMail"), body: "={{ $json.subject }}" }),
        ],
        [wire("mail", "hide"), wire("hide", "kind"), wire("kind", "issue", 0), wire("kind", "billing", 1)],
      ),
  },
  {
    id: "mcpTool",
    icon: "trigger.tool",
    build: (t) =>
      flow(
        [
          node("tool", "trigger.tool", n(t, "tool"), 0, 0, {
            toolName: "buscar_pedido",
            toolDescription: n(t, "toolDesc"),
            fields: [{ name: "id", label: "id", type: "text", required: true }],
          }),
          node("find", "data.sql", n(t, "readTable"), 260, 0, { queryText: "SELECT * FROM pedidos WHERE id = $1", queryParams: ["={{ $json.id }}"] }),
        ],
        [wire("tool", "find")],
      ),
  },
  {
    // «Como Flujo programado: todos los días a las 9:00 te deja el daily listo, sin publicarlo solo»
    // (user, 2026-10-23): the summary node keeps the note itself; the notification only says so.
    id: "dailyAt9",
    icon: "app.worklog",
    build: (t) =>
      flow(
        [
          node("morning", "trigger.schedule", n(t, "weekdays9"), 0, 0, { mode: "times", at: ["09:00"], days: ["mon", "tue", "wed", "thu", "fri"] }),
          node("daily", "app.worklog", n(t, "worklog"), 260, 0, {
            worklogPeriod: "previousWorkday",
            worklogFormat: "standup",
            worklogScope: "allWorkspaces",
            worklogWriter: "writeWithAi",
            worklogSaveNote: true,
          }),
          node("notify", "app.notify", n(t, "dailyReady"), 520, 0, { title: n(t, "dailyReady"), body: "={{ $json.title }}" }),
        ],
        [wire("morning", "daily"), wire("daily", "notify")],
      ),
  },
  {
    id: "pushToPhone",
    icon: "trigger.app",
    build: (t) =>
      flow(
        [
          node("pushed", "trigger.app", n(t, "pushedMain"), 0, 0, { event: "gitPushed", branch: "main" }),
          node("ntfy", "net.connector", n(t, "toPhone"), 260, 0, {
            call: { connector: "ntfy", operation: "publish", fields: { topic: "mis-deploys", title: n(t, "pushed"), message: "={{ ($json.project || '') + ' → ' + ($json.branch || 'main') }}", tags: "[\"rocket\"]" } },
          }),
        ],
        [wire("pushed", "ntfy")],
      ),
  },
  {
    // Watches Dynatrace (any MCP) and the cluster; one incident per failure, however often it is seen.
    id: "incidentMonitor",
    icon: "net.mcp",
    build: (t) => {
      const prio = n(t, "incPriority");
      return flow(
        [
          node("every", "trigger.schedule", n(t, "incEvery5"), 0, 0, { mode: "interval", every: 5, unit: "minutes" }),
          node("k8s", "trigger.k8s", n(t, "incCluster"), 0, 180, {
            k8sEvents: ["podCrashLoop", "podFailed", "podRestarted", "deployDegraded", "nodeNotReady"],
            intervalSec: 60,
          }),
          node("problems", "net.mcp", n(t, "incProblems"), 260, 0, { mcpCall: { server: "dynatrace", tool: "list_problems", args: {} }, runFor: "once" }),
          node("signals", "code.js", n(t, "incSignals"), 520, 90, { mode: "all", code: NORMALIZE_SIGNALS }),
          node("register", "data.table", n(t, "incRegister"), 780, 90, {
            tableName: "incidentes",
            tableOp: "tableInsertNew",
            rowKey: "={{ $json.key }}",
            rowData:
              "={{ { key: $json.key, service: $json.service, title: $json.title, category: $json.category, source: $json.source, problemId: $json.problemId || '', evidence: JSON.stringify($json.evidence).slice(0, 4000), firstSeen: $now.toISO(), lastSeen: $now.toISO(), count: 1 } }}",
          }),
          node("isNew", "logic.if", n(t, "incIsNew"), 1040, 90, {
            conditions: { combinator: "and", ignoreCase: false, conditions: [{ left: "={{ $json._created }}", op: "isTrue", right: "" }] },
          }),
          node("seen", "data.table", n(t, "incSeen"), 1300, 240, {
            tableName: "incidentes",
            tableOp: "tableUpdate",
            rowKey: "={{ $json.key }}",
            rowData: "={{ { count: ($json.count || 1) + 1, lastSeen: $now.toISO() } }}",
          }),
          node("classify", "ai.extract", n(t, "incClassify"), 1300, 0, {
            text: "={{ JSON.stringify($json) }}",
            schemaFields: CLASSIFY_FIELDS,
            instructions: n(t, "incClassifyHow"),
            target: "data",
          }),
          node("priority", "code.js", prio, 1560, 0, { mode: "all", code: PRIORITY_MATRIX }),
          node("story", "net.connector", n(t, "incStory"), 1820, 0, {
            call: {
              connector: "azuredevops",
              operation: "createWorkItem",
              fields: {
                organization: "",
                project: "",
                type: "Bug",
                title: "={{ '[' + $json.priorityCode + '] ' + $json.service + ': ' + ($json.data.title || $json.title) }}",
                description:
                  "={{ '<p>' + $json.data.description + '</p><ul><li><b>Categoría:</b> ' + $json.data.category + '</li><li><b>Prioridad:</b> ' + $json.priorityCode + ' · responder en ' + $json.respond + ' · arreglo estimado ' + $json.fix + '</li><li><b>Fuente:</b> ' + $json.source + ' ' + ($json.problemId || '') + '</li><li><b>Reparable con código:</b> ' + ($json.data.codeFixable ? 'sí' : 'no') + '</li></ul><pre>' + String($json.evidence || '').slice(0, 3000) + '</pre>' }}",
                priority: "={{ $json.priority }}",
                severity: "={{ $json.severity }}",
                tags: "={{ 'codeflow; incidente; cf-' + $json.key + '; ' + $json.data.category }}",
              },
            },
            credential: "",
          }),
          node("save", "data.table", n(t, "incSave"), 2080, 0, {
            tableName: "incidentes",
            tableOp: "tableUpdate",
            rowKey: "={{ $('" + prio + "').item.json.key }}",
            rowData: "={{ { workItemId: $json.id, priority: $('" + prio + "').item.json.priorityCode, codeFixable: $('" + prio + "').item.json.data.codeFixable } }}",
          }),
          node("fixable", "logic.if", n(t, "incFixable"), 2340, 0, {
            conditions: { combinator: "and", ignoreCase: false, conditions: [{ left: "={{ $json.codeFixable }}", op: "isTrue", right: "" }] },
          }),
          node("repair", "logic.subflow", n(t, "incRepair"), 2600, -60, { flow: "", mode: "fire", subflowInput: "sendItems" }),
          node("notify", "app.notify", n(t, "incNotify"), 2600, 120, {
            title: "={{ 'Incidente ' + $json.priority + ': ' + $json.service }}",
            body: "={{ 'Historia #' + $json.workItemId + ' · ' + $json.title }}",
            perItem: true,
          }),
        ],
        [
          wire("every", "problems"),
          wire("problems", "signals"),
          wire("k8s", "signals"),
          wire("signals", "register"),
          wire("register", "isNew"),
          wire("isNew", "classify", 0),
          wire("isNew", "seen", 1),
          wire("classify", "priority"),
          wire("priority", "story"),
          wire("story", "save"),
          wire("save", "fixable"),
          wire("fixable", "repair", 0),
          wire("save", "notify"),
        ],
      );
    },
  },
  {
    // Called by «Monitor de incidentes» for one that code can fix: the team works in a worktree and
    // the PR is linked to the story. It stops at the PR: merging is a person's call.
    id: "incidentRepair",
    icon: "ai.team",
    build: (t) => {
      const start = n(t, "incStart");
      const repo = n(t, "incRepo");
      return flow(
        [
          node("start", "trigger.subflow", start, 0, 0, { fields: [] }),
          node("repo", "data.table", repo, 260, 0, { tableName: "servicios", tableOp: "tableGet", rowKey: "={{ $json.service }}", onMissing: "emit" }),
          node("known", "logic.if", n(t, "incKnown"), 520, 0, {
            conditions: { combinator: "and", ignoreCase: false, conditions: [{ left: "={{ $json.project }}", op: "notEmpty", right: "" }] },
          }),
          node("team", "ai.team", n(t, "incTeam"), 780, -80, {
            team: "",
            project: "={{ $json.project }}",
            targetBranch: "={{ 'hotfix/' + $('" + start + "').item.json.key }}",
            title: "={{ 'Hotfix ' + $('" + start + "').item.json.service }}",
            prompt: "={{ " + JSON.stringify(n(t, "incTeamPrompt")) + " + '\\n\\n' + $('" + start + "').item.json.title + '\\n\\nEvidencia:\\n' + String($('" + start + "').item.json.evidence || '').slice(0, 4000) }}",
            waitEnd: true,
            decideIn: "inFlow",
            timeoutHours: 4,
          }),
          node("pr", "files.pr", n(t, "incPr"), 1040, -80, {
            project: "={{ $('" + repo + "').item.json.project }}",
            operation: "create",
            title: "={{ '[Hotfix] ' + $('" + start + "').item.json.title }}",
            description: "={{ 'Incidente ' + $('" + start + "').item.json.key + ' · historia #' + $('" + start + "').item.json.workItemId + '\\n\\n' + ($json.summary || $json.text || '') }}",
            sourceBranch: "={{ 'hotfix/' + $('" + start + "').item.json.key }}",
            targetBranch: "={{ $('" + repo + "').item.json.branch || 'main' }}",
            draft: false,
            workItems: "={{ $('" + start + "').item.json.workItemId }}",
          }),
          node("noRepo", "app.notify", n(t, "incNoRepo"), 780, 120, {
            title: n(t, "incNoRepo"),
            body: "={{ $('" + start + "').item.json.service + ': agrégalo a la tabla «servicios» (clave = servicio, columnas project y branch)' }}",
          }),
          node("done", "app.notify", n(t, "incPrReady"), 1300, -80, { title: n(t, "incPrReady"), body: "={{ $json.url || $json.title || '' }}" }),
        ],
        [wire("start", "repo"), wire("repo", "known"), wire("known", "team", 0), wire("known", "noRepo", 1), wire("team", "pr"), wire("pr", "done")],
      );
    },
  },
];
