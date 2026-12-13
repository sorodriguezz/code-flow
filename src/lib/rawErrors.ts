/**
 * Raw messages from git, the file system, the network and spawned programs, said the way a person
 * would — with what to do next.
 *
 * Most errors reach a toast as the tool printed them («cannot set HEAD to reference … linked
 * repository», «getaddrinfo ENOTFOUND api.github.com»). The ones users actually hit are matched here
 * and replaced; anything unknown passes through with only its noise prefixes (`Error: `, `fatal: `,
 * Rust's `Os { … }`) taken off, so nothing is ever hidden. The toast keeps the original behind
 * «Ver detalle» whenever a rule rewrote it.
 */

type Phrase = [es: string, en: string];

/** The HTTP status a message carries, when it says it as a status rather than as any number. */
const STATUS = String.raw`(?:HTTP(?:\/[\d.]+)?|status(?: code)?:?|returned error:?|code:?)\s*`;

/** Order matters: the specific before the general (a refused SSH key before any "permission
 * denied", a rate limit before a plain 403, a missing program before a missing file). */
const RULES: { test: RegExp; say: (m: RegExpMatchArray) => Phrase }[] = [
  // --- git ---------------------------------------------------------------------------------------
  {
    test: /cannot (?:set HEAD to reference|delete branch) '?refs\/heads\/([^' ]+)'? as it is the current HEAD of a linked repository/i,
    say: (m) => [
      `La rama «${m[1]}» está abierta en otro worktree. Una rama vive en una sola copia a la vez: ábrela ahí o elimina ese worktree primero.`,
      `The branch «${m[1]}» is checked out in another worktree. A branch lives in one working copy at a time: open it there or remove that worktree first.`,
    ],
  },
  {
    test: /failed to resolve path '([^']+)': No such file or directory/i,
    say: (m) => [
      `La carpeta ${m[1]} ya no existe (se integró o se borró). Ábrela de nuevo desde su tarea o elimínala de la lista.`,
      `The folder ${m[1]} no longer exists (it was merged or removed). Open it again from its task or remove it from the list.`,
    ],
  },
  {
    test: /'([^']+)' is already checked out at '([^']+)'/i,
    say: (m) => [`La rama «${m[1]}» ya está abierta en ${m[2]}.`, `The branch «${m[1]}» is already checked out at ${m[2]}.`],
  },
  {
    test: /could not lock config file|index\.lock'?: File exists/i,
    say: () => [
      "Otro proceso de git está usando el repositorio. Espera un momento y vuelve a intentarlo.",
      "Another git process is using the repository. Wait a moment and try again.",
    ],
  },
  {
    test: /Authentication failed|could not read Username|Permission denied \(publickey|HTTP Basic: Access denied|terminal prompts disabled|Invalid username or password/i,
    say: () => [
      "El servidor rechazó tus credenciales. Revisa la cuenta conectada en Configuración › Cuentas.",
      "The server refused your credentials. Check the connected account in Settings › Accounts.",
    ],
  },
  {
    test: /\(fetch first\)|non-fast-forward|Updates were rejected because|failed to push some refs/i,
    say: () => [
      "El remoto tiene cambios que aún no tienes. Trae esos cambios (pull) y vuelve a subir los tuyos.",
      "The remote has changes you don't have yet. Pull them first, then push yours again.",
    ],
  },
  {
    test: /would be overwritten by (?:merge|checkout|rebase)|Please commit your changes or stash them|Your local changes to the following files/i,
    say: () => [
      "Tienes cambios sin guardar en un commit que se perderían. Haz commit o guárdalos aparte (stash) y vuelve a intentarlo.",
      "You have uncommitted changes that would be lost. Commit or stash them, then try again.",
    ],
  },
  {
    // Case-sensitive: git prints these exactly so, and an app sentence saying "in conflict (…)" is not one.
    test: /CONFLICT \(|Automatic merge failed|Merge conflict in|fix conflicts and then commit/,
    say: () => [
      "Hay conflictos entre los cambios. Resuélvelos en los archivos marcados y confirma el resultado.",
      "The changes conflict. Resolve the marked files, then commit the result.",
    ],
  },
  {
    test: /has no upstream branch|no upstream configured|There is no tracking information for the current branch/i,
    say: () => [
      "Esta rama aún no está enlazada a una rama del remoto. Súbela una vez para enlazarla.",
      "This branch isn't linked to a remote branch yet. Push it once to link it.",
    ],
  },
  {
    test: /not a git repository \(or any|could not find repository at|repository path '[^']*' is not owned/i,
    say: () => [
      "Esta carpeta no es un repositorio de git (o ya no lo es). Ábrela de nuevo o inicializa el repositorio.",
      "This folder isn't a git repository (or no longer is). Open it again or initialise the repository.",
    ],
  },
  {
    test: /No such remote '([^']+)'|remote '([^']+)' does not exist|remote ([\w.-]+) not found/i,
    say: (m) => {
      const name = m[1] ?? m[2] ?? m[3];
      return [`El remoto «${name}» no existe en este repositorio.`, `The remote «${name}» doesn't exist in this repository.`];
    },
  },
  {
    test: /Repository not found|repository '[^']*' not found|does not appear to be a git repository|remote: Not Found/i,
    say: () => [
      "No se encontró el repositorio remoto. Revisa la dirección y que tu cuenta tenga acceso.",
      "The remote repository wasn't found. Check the address and that your account has access.",
    ],
  },

  // --- network -----------------------------------------------------------------------------------
  {
    test: /SSL certificate problem|certificate verify failed|unable to get local issuer certificate|self[- ]signed certificate in certificate chain|SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_HAS_EXPIRED|invalid peer certificate|InvalidCertificate|certificate has expired/i,
    say: () => [
      "No se pudo verificar el certificado del servidor. Si usas un proxy o una red corporativa, revisa su certificado.",
      "The server's certificate couldn't be verified. If you're behind a proxy or a corporate network, check its certificate.",
    ],
  },
  {
    test: /Could not resolve host|ENOTFOUND|Name or service not known|nodename nor servname provided|failed to lookup address|dns error|Temporary failure in name resolution/i,
    say: () => [
      "No se encontró el servidor. Revisa tu conexión a internet y la dirección.",
      "The server couldn't be found. Check your internet connection and the address.",
    ],
  },
  {
    test: /Network is unreachable|ENETUNREACH|EHOSTUNREACH|No route to host|Internet connection appears to be offline|ERR_INTERNET_DISCONNECTED/i,
    say: () => ["No hay conexión de red. Revisa tu conexión a internet.", "There's no network connection. Check your internet connection."],
  },
  {
    test: /Connection refused|ECONNREFUSED|actively refused/i,
    say: () => [
      "El servidor rechazó la conexión: puede que no esté en marcha o que el puerto sea otro.",
      "The server refused the connection: it may not be running, or the port may be different.",
    ],
  },
  {
    test: /ECONNRESET|Connection reset by peer|connection was reset|connection closed before message completed/i,
    say: () => ["Se cortó la conexión con el servidor. Vuelve a intentarlo.", "The connection to the server dropped. Try again."],
  },
  {
    test: /(?:connection|operation|request|connect|read|write|handshake|ssh) timed out|ETIMEDOUT|timeout of \d+ ?ms exceeded|deadline has elapsed/i,
    say: () => [
      "El servidor tardó demasiado en responder. Revisa tu conexión y vuelve a intentarlo.",
      "The server took too long to answer. Check your connection and try again.",
    ],
  },
  {
    test: /Failed to fetch|NetworkError when attempting to fetch|^(?:TypeError: )?Load failed$/i,
    say: () => [
      "No se pudo conectar con el servidor. Revisa tu conexión a internet.",
      "Couldn't connect to the server. Check your internet connection.",
    ],
  },
  {
    test: new RegExp(String.raw`Too Many Requests|rate[ _-]?limit(?:ed|_error| exceeded| reached| hit)|${STATUS}429\b`, "i"),
    say: () => [
      "El servicio está limitando las peticiones. Espera un poco y vuelve a intentarlo.",
      "The service is limiting requests. Wait a little and try again.",
    ],
  },
  {
    test: new RegExp(String.raw`${STATUS}401\b|401 Unauthorized|\bUnauthorized\b`, "i"),
    say: () => [
      "El servicio no aceptó tus credenciales. Vuelve a iniciar sesión o revisa el token.",
      "The service didn't accept your credentials. Sign in again or check the token.",
    ],
  },
  {
    test: new RegExp(String.raw`${STATUS}403\b|403 Forbidden|\bForbidden\b`, "i"),
    say: () => [
      "El servicio no te da permiso para esto. Revisa los permisos de tu cuenta o del token.",
      "The service doesn't allow you to do this. Check your account's or the token's permissions.",
    ],
  },
  {
    test: new RegExp(
      String.raw`${STATUS}(5\d\d)\b|\b(5\d\d) (?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout`,
      "i",
    ),
    say: (m) => {
      const code = m[1] ?? m[2];
      return code
        ? [`El servicio está fallando de su lado (${code}). Prueba de nuevo en un rato.`, `The service is failing on its side (${code}). Try again in a while.`]
        : ["El servicio está fallando de su lado. Prueba de nuevo en un rato.", "The service is failing on its side. Try again in a while."];
    },
  },

  // --- programs ----------------------------------------------------------------------------------
  {
    // Tauri's own answer when the frontend calls a command this build doesn't have.
    test: /\bCommand [\w.:-]+ not found\b/,
    say: () => [
      "Esta función no está disponible en esta versión de la app. Reinicia CodeFlow o actualízalo.",
      "This feature isn't available in this version of the app. Restart CodeFlow or update it.",
    ],
  },
  {
    test: /(?:zsh|bash|sh|fish): (?:command not found: ([\w.-]+)|([\w.-]+): command not found)|spawn ([\w./\\-]+) ENOENT|'([^']+)' is not recognized as an internal or external command|failed to (?:spawn|start|launch|run|execute) [«'"`]?([\w.-]+)[»'"`]?: (?:No such file or directory|program not found|The system cannot find the file specified)/i,
    say: (m) => {
      const name = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "").split(/[\\/]/).pop();
      return [
        `No se encontró el programa «${name}». Instálalo o comprueba que esté en el PATH.`,
        `The program «${name}» wasn't found. Install it or check that it's on your PATH.`,
      ];
    },
  },
  {
    test: /command not found|program not found/i,
    say: () => [
      "No se encontró el programa que hacía falta. Instálalo o comprueba que esté en el PATH.",
      "The program this needs wasn't found. Install it or check that it's on your PATH.",
    ],
  },

  // --- file system -------------------------------------------------------------------------------
  {
    test: /ENOSPC|No space left on device|os error 28\b|not enough space on the disk/i,
    say: () => [
      "El disco está lleno. Libera espacio y vuelve a intentarlo.",
      "The disk is full. Free up some space and try again.",
    ],
  },
  {
    test: /EACCES|EPERM|Permission denied|Operation not permitted|Access is denied|os error 13\b/i,
    say: () => [
      "No hay permiso para leer o escribir ahí. Revisa los permisos del archivo o la carpeta.",
      "There's no permission to read or write there. Check the file's or folder's permissions.",
    ],
  },
  {
    test: /'([^']+)' already exists/i,
    say: (m) => [`«${m[1]}» ya existe. Elige otro nombre o quita el que hay.`, `«${m[1]}» already exists. Pick another name or remove the existing one.`],
  },
  {
    test: /EEXIST|File exists \(os error|os error 17\b/i,
    say: () => [
      "Ya existe algo con ese nombre. Elige otro nombre o quita el que hay.",
      "Something with that name already exists. Pick another name or remove the existing one.",
    ],
  },
  {
    test: /ENOENT: no such file or directory, \w+ '([^']+)'/i,
    say: (m) => [`No existe ${m[1]} (quizá se movió o se borró).`, `${m[1]} doesn't exist (it may have been moved or deleted).`],
  },
  {
    test: /ENOENT|No such file or directory|os error 2\b|cannot find the (?:file|path) specified/i,
    say: () => [
      "El archivo o la carpeta no existe (quizá se movió o se borró).",
      "The file or folder doesn't exist (it may have been moved or deleted).",
    ],
  },

  // --- data --------------------------------------------------------------------------------------
  {
    // WebKit (the macOS webview) says "JSON Parse error", V8 quotes the text before "is not valid JSON",
    // serde says where it stopped. An app sentence like "The row is not valid JSON" is none of them.
    test: /Unexpected token .* in JSON|" is not valid JSON|Unexpected end of JSON input|JSON Parse error|JSON\.parse:|expected value at line \d+ column \d+|EOF while parsing a|Unexpected non-whitespace character after JSON/i,
    say: () => [
      "Los datos recibidos no tienen el formato esperado (JSON inválido).",
      "The data received isn't in the expected format (invalid JSON).",
    ],
  },
];

/** Prefixes that name no context, only that something failed — never kept in front of a phrase. */
const NOISE = /^(?:error|fatal|warning|hint|remote|git|io error|os error|uncaught|typeerror|command failed)\b/i;

/**
 * The app's own words in front of a raw error («No se pudo guardar el token: fatal: …»), kept so the
 * plain sentence still says *what* failed. Only a sentence a person wrote counts: it starts with a
 * capital, has more than one word and carries no paths or quoted names, which is how raw tool text
 * («failed to resolve path '/tmp/wt'») tells itself apart.
 */
function contextBefore(raw: string, at: number): string | null {
  if (at <= 0) return null;
  const cut = raw.slice(0, at).indexOf(": ");
  if (cut <= 0) return null;
  const context = raw.slice(0, cut).trim();
  if (context.length > 90 || !/\s/.test(context) || !/^[A-ZÁÉÍÓÚÑ¿¡]/.test(context)) return null;
  if (NOISE.test(context) || /[/\\"`{}()[\]]|'[^'\s]+'/.test(context)) return null;
  return context;
}

/** `raw` without the wrappers that only say "this is an error" — kept when nothing else matches. */
function stripNoise(raw: string): string {
  let text = raw.replace(/Os \{ code: \d+, kind: \w+, message: "([^"]*)" \}/g, "$1");
  for (;;) {
    const next = text.replace(/(^|:\s)(?:Uncaught )?(?:Error|error|ERROR|fatal|Fatal|FATAL):\s+/, "$1");
    if (next === text) break;
    text = next;
  }
  text = text.trim();
  return text || raw;
}

export interface Explained {
  text: string;
  /** A rule rewrote it: the original is worth keeping behind «Ver detalle». */
  matched: boolean;
}

/** `raw` in plain words (and whether a rule recognised it), or `raw` with its noise taken off. */
export function explainRaw(raw: string, spanish: boolean): Explained {
  for (const rule of RULES) {
    const match = raw.match(rule.test);
    if (!match) continue;
    const phrase = rule.say(match)[spanish ? 0 : 1];
    const context = contextBefore(raw, match.index ?? 0);
    return { text: context ? `${context}: ${phrase}` : phrase, matched: true };
  }
  return { text: stripNoise(raw), matched: false };
}

/** `raw` in plain words, or `raw` itself (minus noise prefixes) when it is not one of the known ones. */
export function humanizeRaw(raw: string, spanish: boolean): string {
  return explainRaw(raw, spanish).text;
}
