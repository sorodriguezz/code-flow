import type { InlineLabel, ShortcutScope } from "./shortcutTypes";

/**
 * "Dónde funciona", in words: what Settings › Atajos and the cheat sheet print under a command so
 * that two commands on one key read as "⌘N — Nueva nota (en Notas)" and "⌘N — Nuevo archivo (en el
 * Editor)" rather than as a conflict nobody can explain. See `lib/shortcutScopes` for what a scope is.
 */
const SCOPE_NAMES: Record<string, InlineLabel> = {
  global: { es: "En toda la app", en: "Everywhere" },
  repo: { es: "En las vistas del repositorio", en: "In the repository views" },
  code: { es: "En el código", en: "In the code" },
  terminal: { es: "En la terminal", en: "In the terminal" },
  editor: { es: "En el Editor", en: "In the Editor" },
  explorer: { es: "En el explorador de archivos", en: "In the file explorer" },
  git: { es: "En Grafo y Cambios", en: "In Graph and Changes" },
  "git.graph": { es: "En el Grafo", en: "In the Graph" },
  "git.changes": { es: "En Cambios", en: "In Changes" },
  pipelines: { es: "En Pipelines", en: "In Pipelines" },
  reviewer: { es: "En el Revisor", en: "In the Reviewer" },
  codemap: { es: "En el Mapa", en: "In the Map" },
  env: { es: "En Entorno", en: "In Environment" },
  api: { es: "En el cliente API", en: "In the API client" },
  db: { es: "En Bases de datos", en: "In Databases" },
  agents: { es: "En Agentes", en: "In Agents" },
  stories: { es: "En Historias", en: "In Stories" },
  remote: { es: "En Remoto", en: "In Remote" },
  notes: { es: "En Notas", en: "In Notes" },
  diagrams: { es: "En Diagramas", en: "In Diagrams" },
  flows: { es: "En Flujos", en: "In Flows" },
  architecture: { es: "En Arquitectura", en: "In Architecture" },
  design: { es: "En Diseño", en: "In Design" },
  toolbox: { es: "En Herramientas", en: "In the Toolbox" },
  containers: { es: "En Contenedores", en: "In Containers" },
  services: { es: "En el panel de servicios", en: "In the services panel" },
  vault: { es: "En la Bóveda", en: "In the Vault" },
  chat: { es: "En el Chat", en: "In the Chat" },
  settings: { es: "En Ajustes", en: "In Settings" },
  browser: { es: "En el Navegador", en: "In the Browser" },
  quality: { es: "En Calidad", en: "In Quality" },
  codi: { es: "En Codi", en: "In Codi" },
  scaffold: { es: "En el generador de proyectos", en: "In the project generator" },
  postits: { es: "En los pósits", en: "In the sticky notes" },
};

/** The last part of a dotted scope (`db.grid` → grid), named where the name is not the word. */
const PART_NAMES: Record<string, InlineLabel> = {
  grid: { es: "tabla de resultados", en: "results grid" },
  console: { es: "consola", en: "console" },
  explorer: { es: "explorador", en: "explorer" },
  list: { es: "lista", en: "list" },
  message: { es: "mensaje", en: "message" },
  composer: { es: "cuadro de mensaje", en: "composer" },
  table: { es: "tabla", en: "table" },
  queue: { es: "cola", en: "queue" },
  fileEditor: { es: "editor de archivos", en: "file editor" },
  form: { es: "formulario", en: "form" },
  item: { es: "entrada", en: "entry" },
  records: { es: "registros", en: "records" },
  question: { es: "pregunta", en: "question" },
  call: { es: "llamada", en: "call" },
  approval: { es: "aprobación", en: "approval" },
};

/** A scope as words, in `language`. Unknown scopes fall back to their nearest known parent. */
export function scopeName(scope: ShortcutScope, language: "es" | "en"): string {
  const pick = (label: InlineLabel) => (language === "es" ? label.es : label.en);
  if (SCOPE_NAMES[scope]) return pick(SCOPE_NAMES[scope]);
  const parts = scope.split(".");
  for (let cut = parts.length - 1; cut > 0; cut--) {
    const parent = parts.slice(0, cut).join(".");
    if (!SCOPE_NAMES[parent]) continue;
    const rest = parts.slice(cut).map((part) => (PART_NAMES[part] ? pick(PART_NAMES[part]) : part));
    return `${pick(SCOPE_NAMES[parent])} · ${rest.join(" · ")}`;
  }
  return scope;
}

/** The repository views — the scopes `repo` sits above (see `scopeChain`). */
const REPO_SCOPES = ["git", "editor", "pipelines", "reviewer", "codemap", "env", "explorer", "code", "terminal"];

function isWithin(inner: ShortcutScope, outer: ShortcutScope): boolean {
  if (inner === outer || inner.startsWith(`${outer}.`)) return true;
  if (outer === "repo") return REPO_SCOPES.some((scope) => inner === scope || inner.startsWith(`${scope}.`));
  return false;
}

/**
 * Whether two scopes can be live at the same time, so one key in both is worth asking about: the same
 * scope, one inside the other (`db` and `db.grid`), or either one `global`. Notes and the Editor are
 * never on screen together as the focus's scope, so ⌘N in both is two keys, not one fought over.
 */
export function scopesLiveTogether(a: ShortcutScope, b: ShortcutScope): boolean {
  if (a === "global" || b === "global") return true;
  return isWithin(a, b) || isWithin(b, a);
}
