// CodeFlow's hands and ears in a «Navegador» tab — see `browser_page/mod.rs`.
//
// Injected at document start into every page the browser window opens (the main frame), and again
// in front of every call the app makes into the page, so a page that somehow started without it
// still answers. Idempotent: the second run finds `__cfDev` and does nothing.
//
// Two halves:
// - `__cfDev`, the log: fetch and XMLHttpRequest calls (method, address, headers, bodies up to a
//   size, status, timing), the other resources the page loaded (from the Resource Timing API: kind,
//   address, size, time) and the console (every level, uncaught errors, rejected promises, files that
//   failed to load). Kept in the page, bounded, and taken by the app with `take(since)`.
// - `__cfAgent`, the hands: a snapshot of what is on screen with a number for every control, and
//   click, type, key and scroll on those numbers, each answering with where the page is now.
//
// Rules for everything here: never throw into the page, never change what the page's own calls do
// or return, keep nothing unbounded. A page can read and overwrite all of this — it runs in the
// page's world — so the app treats what comes back as what the page says about itself.
(() => {
  if (window.__cfDev) return;

  const MAX_ENTRIES = 400;
  const MAX_BODY = 32768;
  const MAX_TEXT = 4000;
  const doc = Math.random().toString(36).slice(2, 10);
  let rev = 0;
  let nextId = 0;
  const requests = [];

  const now = () => Date.now();
  // When the page's own calls (fetch/XHR) last started or ended — for "wait until the network is idle".
  let lastNet = Date.now();
  const touch = (entry) => {
    entry.rev = ++rev;
    if (entry.kind === "fetch" || entry.kind === "xhr") lastNet = Date.now();
    return entry;
  };
  const push = (list, entry) => {
    entry.id = ++nextId;
    touch(entry);
    list.push(entry);
    if (list.length > MAX_ENTRIES) list.splice(0, list.length - MAX_ENTRIES);
    return entry;
  };
  const clip = (text, max = MAX_BODY) =>
    typeof text === "string" && text.length > max ? `${text.slice(0, max)}\n[… ${text.length - max} more characters]` : text;
  const textual = (type) => /json|text|xml|javascript|x-www-form-urlencoded|graphql/i.test(type || "");
  const absolute = (url) => {
    try {
      return new URL(String(url), location.href).href;
    } catch {
      return String(url);
    }
  };
  const bodyOf = (body) => {
    try {
      if (body == null) return undefined;
      if (typeof body === "string") return clip(body);
      if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return clip(body.toString());
      if (typeof FormData !== "undefined" && body instanceof FormData) {
        const parts = [];
        for (const [key, value] of body) parts.push(`${key}=${typeof value === "string" ? value : `[file ${value.name || ""}]`}`);
        return clip(parts.join("&"));
      }
      if (typeof Blob !== "undefined" && body instanceof Blob) return `[blob, ${body.size} bytes]`;
      if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return `[binary, ${body.byteLength} bytes]`;
      return `[${Object.prototype.toString.call(body)}]`;
    } catch {
      return undefined;
    }
  };
  const headersOf = (headers) => {
    const out = {};
    try {
      if (!headers) return out;
      if (typeof Headers !== "undefined" && headers instanceof Headers) headers.forEach((value, key) => (out[key.toLowerCase()] = value));
      else if (Array.isArray(headers)) for (const [key, value] of headers) out[String(key).toLowerCase()] = String(value);
      else for (const key of Object.keys(headers)) out[key.toLowerCase()] = String(headers[key]);
    } catch {
      /* what could be read is kept */
    }
    return out;
  };

  // ---- an agent's mocks: answers, failures and delays for the page's own calls ------------------
  // Kept in sessionStorage so they outlive a reload of the tab (and only of this tab and origin).
  const MOCKS_KEY = "__cfMocks";
  const DIALOGS_KEY = "__cfDialogs";
  const OWN_KEYS = [MOCKS_KEY, DIALOGS_KEY];
  const readSession = (key, fallback) => {
    try {
      const raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  };
  const writeSession = (key, value) => {
    try {
      if (value == null || (Array.isArray(value) && !value.length)) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* a sandboxed page: the rule holds until it navigates */
    }
  };
  let mocks = readSession(MOCKS_KEY, []);
  if (!Array.isArray(mocks)) mocks = [];
  let nextMock = mocks.reduce((max, rule) => Math.max(max, Number(rule.id) || 0), 0);
  const mockMatches = (rule, method, url) => {
    if (rule.method && String(rule.method).toUpperCase() !== method) return false;
    const pattern = String(rule.match || "");
    // /a regex/flags — only with flags a regex takes, so a path such as /api/rules stays a path.
    const regex = /^\/(.+)\/([dgimsuy]*)$/.exec(pattern);
    if (regex) {
      try {
        if (new RegExp(regex[1], regex[2]).test(url)) return true;
      } catch {
        /* not a regex after all */
      }
    }
    return url.includes(pattern);
  };
  const mockFor = (method, url) => {
    try {
      const rule = mocks.find((candidate) => mockMatches(candidate, method, url));
      if (!rule) return null;
      rule.hits = (rule.hits || 0) + 1;
      if (rule.times && rule.hits >= rule.times) mocks = mocks.filter((candidate) => candidate !== rule);
      writeSession(MOCKS_KEY, mocks);
      return rule;
    } catch {
      return null;
    }
  };
  const after = (ms, fn) => (ms > 0 ? setTimeout(fn, ms) : Promise.resolve().then(fn));

  // ---- dialogs: alert, confirm and prompt -------------------------------------------------------
  // Each is logged. While an agent acts (and a few seconds after), or when it set a policy, the page
  // gets an answer at once: a modal dialog would otherwise stop the page — and the agent — until the
  // user clicked it away.
  let dialogPolicy = readSession(DIALOGS_KEY, null);
  let agentUntil = 0;
  const dialogLog = [];
  const consoleLog = [];
  for (const kind of ["alert", "confirm", "prompt"]) {
    const original = window[kind];
    if (typeof original !== "function") continue;
    window[kind] = function (message, value) {
      const mode = (dialogPolicy && dialogPolicy.mode) || (Date.now() < agentUntil ? "accept" : "user");
      let answer;
      if (mode === "user") answer = original.apply(this, arguments);
      else if (mode === "accept") answer = kind === "alert" ? undefined : kind === "confirm" ? true : dialogPolicy && dialogPolicy.prompt_text != null ? String(dialogPolicy.prompt_text) : String(value ?? "");
      else answer = kind === "alert" ? undefined : kind === "confirm" ? false : null;
      try {
        const text = String(message ?? "").slice(0, 2000);
        const entry = { kind, message: text, answer: answer === undefined ? null : answer, by: mode === "user" ? "user" : "agent", at: now() };
        dialogLog.push(entry);
        if (dialogLog.length > 50) dialogLog.shift();
        push(consoleLog, { level: "info", text: `${kind}(${JSON.stringify(text)}) → ${JSON.stringify(entry.answer)} (answered by ${entry.by === "user" ? "the user" : "CodeFlow for the agent"})`, at: now() });
      } catch {
        /* answered all the same */
      }
      return answer;
    };
  }

  // ---- fetch ------------------------------------------------------------------------------------
  const originalFetch = window.fetch;
  if (typeof originalFetch === "function") {
    window.fetch = function (input, init) {
      let entry = null;
      let rule = null;
      const started = performance.now();
      try {
        const request = typeof Request !== "undefined" && input instanceof Request ? input : null;
        const method = String((init && init.method) || (request && request.method) || "GET").toUpperCase();
        const url = absolute(request ? request.url : input);
        rule = mockFor(method, url);
        entry = push(requests, {
          kind: "fetch",
          method,
          url,
          at: now(),
          requestHeaders: headersOf((init && init.headers) || (request && request.headers)),
          requestBody: bodyOf(init && init.body),
          status: 0,
          state: "pending",
          mocked: rule ? rule.action : undefined,
        });
      } catch {
        entry = null;
      }
      let promise;
      if (rule && rule.action === "respond") {
        promise = new Promise((resolve) =>
          after(rule.delay_ms || 0, () => {
            const status = Number(rule.status) || 200;
            const empty = status === 204 || status === 205 || status === 304;
            resolve(new Response(empty ? null : String(rule.body ?? ""), { status, statusText: rule.status_text || "", headers: rule.headers || {} }));
          }),
        );
      } else if (rule && rule.action === "fail") {
        promise = new Promise((_, reject) => after(rule.delay_ms || 0, () => reject(new TypeError("Failed to fetch (blocked by a CodeFlow mock)"))));
      } else if (rule && rule.action === "delay") {
        const self = this;
        const args = arguments;
        promise = new Promise((resolve) => after(rule.delay_ms || 0, resolve)).then(() => originalFetch.apply(self, args));
      } else {
        promise = originalFetch.apply(this, arguments);
      }
      if (!entry) return promise;
      promise.then(
        (response) => {
          try {
            entry.status = response.status;
            entry.statusText = response.statusText;
            entry.duration = Math.round(performance.now() - started);
            entry.state = "done";
            entry.responseHeaders = headersOf(response.headers);
            entry.type = entry.responseHeaders["content-type"] || "";
            if (response.url) entry.url = response.url;
            const length = Number(entry.responseHeaders["content-length"]);
            if (Number.isFinite(length)) entry.size = length;
            touch(entry);
            // A stream (server-sent events, a long download) is never read: a copy of it would be
            // held for as long as it runs.
            const small = !Number.isFinite(length) || length <= 1048576;
            if (textual(entry.type) && !/event-stream|ndjson/i.test(entry.type) && small) {
              response
                .clone()
                .text()
                .then(
                  (text) => {
                    entry.responseBody = clip(text);
                    if (!Number.isFinite(length)) entry.size = text.length;
                    touch(entry);
                  },
                  () => {},
                );
            }
          } catch {
            /* the page's response is untouched either way */
          }
        },
        (error) => {
          try {
            entry.state = "failed";
            entry.error = String((error && error.message) || error);
            entry.duration = Math.round(performance.now() - started);
            touch(entry);
          } catch {
            /* nothing to add */
          }
        },
      );
      return promise;
    };
  }

  // ---- XMLHttpRequest ---------------------------------------------------------------------------
  try {
    const proto = XMLHttpRequest.prototype;
    const open = proto.open;
    const send = proto.send;
    const setRequestHeader = proto.setRequestHeader;
    proto.open = function (method, url) {
      try {
        this.__cfRequest = { kind: "xhr", method: String(method || "GET").toUpperCase(), url: absolute(url), requestHeaders: {} };
      } catch {
        /* recorded without it */
      }
      return open.apply(this, arguments);
    };
    proto.setRequestHeader = function (key, value) {
      try {
        if (this.__cfRequest) this.__cfRequest.requestHeaders[String(key).toLowerCase()] = String(value);
      } catch {
        /* the header is still set */
      }
      return setRequestHeader.apply(this, arguments);
    };
    proto.send = function (body) {
      const info = this.__cfRequest;
      const rule = info ? mockFor(info.method, info.url) : null;
      if (info && rule) info.mocked = rule.action;
      if (info) {
        try {
          const started = performance.now();
          const entry = push(requests, Object.assign(info, { at: now(), requestBody: bodyOf(body), status: 0, state: "pending" }));
          this.addEventListener("loadend", () => {
            try {
              entry.status = this.status;
              entry.statusText = this.statusText;
              entry.duration = Math.round(performance.now() - started);
              entry.state = this.status ? "done" : "failed";
              if (!this.status) entry.error = "no answer (network error, blocked or cancelled)";
              const headers = {};
              (this.getAllResponseHeaders() || "")
                .trim()
                .split(/[\r\n]+/)
                .forEach((line) => {
                  const at = line.indexOf(":");
                  if (at > 0) headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
                });
              entry.responseHeaders = headers;
              entry.type = headers["content-type"] || "";
              if (this.responseURL) entry.url = this.responseURL;
              if ((this.responseType === "" || this.responseType === "text") && textual(entry.type)) {
                entry.responseBody = clip(this.responseText);
                entry.size = this.responseText.length;
              } else if (this.responseType === "json" && this.response != null) {
                const text = JSON.stringify(this.response);
                entry.responseBody = clip(text);
                entry.size = text.length;
              }
              touch(entry);
            } catch {
              /* what was recorded stays */
            }
          });
        } catch {
          /* sent unrecorded */
        }
      }
      if (rule) {
        const xhr = this;
        const args = arguments;
        const define = (key, value) => Object.defineProperty(xhr, key, { configurable: true, get: () => value });
        const fire = (...types) => types.forEach((type) => xhr.dispatchEvent(new ProgressEvent(type)));
        if (rule.action === "delay") {
          after(rule.delay_ms || 0, () => send.apply(xhr, args));
        } else if (rule.action === "fail") {
          after(rule.delay_ms || 0, () => {
            define("readyState", 4);
            define("status", 0);
            fire("readystatechange", "error", "loadend");
          });
        } else {
          after(rule.delay_ms || 0, () => {
            const headers = rule.headers || {};
            const text = String(rule.body ?? "");
            let response = text;
            if (xhr.responseType === "json") {
              try {
                response = JSON.parse(text);
              } catch {
                response = null;
              }
            } else if (xhr.responseType === "blob") response = new Blob([text], { type: headers["content-type"] || headers["Content-Type"] || "" });
            else if (xhr.responseType === "arraybuffer") response = new TextEncoder().encode(text).buffer;
            else if (xhr.responseType === "document") response = null;
            define("readyState", 4);
            define("status", Number(rule.status) || 200);
            define("statusText", rule.status_text || "");
            define("responseText", text);
            define("response", response);
            define("responseURL", info.url);
            const lines = Object.entries(headers).map(([name, value]) => `${name.toLowerCase()}: ${value}`).join("\r\n");
            xhr.getAllResponseHeaders = () => lines;
            xhr.getResponseHeader = (name) => {
              const found = Object.keys(headers).find((key) => key.toLowerCase() === String(name).toLowerCase());
              return found == null ? null : String(headers[found]);
            };
            fire("readystatechange", "load", "loadend");
          });
        }
        return undefined;
      }
      return send.apply(this, arguments);
    };
  } catch {
    /* no XMLHttpRequest here */
  }

  // ---- everything else the page loaded: the document, scripts, styles, images, fonts -------------
  try {
    const onEntries = (list) => {
      for (const entry of list.getEntries()) {
        if (entry.initiatorType === "fetch" || entry.initiatorType === "xmlhttprequest") continue;
        push(requests, {
          kind: entry.entryType === "navigation" ? "document" : entry.initiatorType || "resource",
          method: "GET",
          url: entry.name,
          at: Math.round(performance.timeOrigin + entry.startTime),
          duration: Math.round(entry.duration),
          status: entry.responseStatus || 0,
          size: entry.transferSize || entry.encodedBodySize || 0,
          state: "done",
          type: "",
        });
      }
    };
    new PerformanceObserver(onEntries).observe({ type: "resource", buffered: true });
    new PerformanceObserver(onEntries).observe({ type: "navigation", buffered: true });
  } catch {
    /* an engine without Resource Timing: fetch and XHR are still there */
  }
  const vitals = { lcp: null, cls: 0, longTasks: 0, longTaskMs: 0 };
  const observe = (type, onEntry) => {
    try {
      new PerformanceObserver((list) => list.getEntries().forEach(onEntry)).observe({ type, buffered: true });
    } catch {
      /* not measured by this engine */
    }
  };
  observe("largest-contentful-paint", (entry) => {
    vitals.lcp = { ms: Math.round(entry.startTime), element: entry.element ? entry.element.tagName.toLowerCase() : "", size: entry.size, url: entry.url || "" };
  });
  observe("layout-shift", (entry) => {
    if (!entry.hadRecentInput) vitals.cls += entry.value;
  });
  observe("longtask", (entry) => {
    vitals.longTasks += 1;
    vitals.longTaskMs += entry.duration;
  });

  // ---- the console ------------------------------------------------------------------------------
  const describe = (value) => {
    try {
      if (typeof value === "string") return value;
      if (value instanceof Error) return value.stack || String(value);
      if (typeof Node !== "undefined" && value instanceof Node) return `<${(value.nodeName || "node").toLowerCase()}>`;
      const json = JSON.stringify(value);
      return json === undefined ? String(value) : json.slice(0, MAX_TEXT);
    } catch {
      return String(value);
    }
  };
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    const original = console[level];
    if (typeof original !== "function") continue;
    console[level] = function () {
      try {
        push(consoleLog, { level, text: clip(Array.from(arguments).map(describe).join(" "), MAX_TEXT), at: now() });
      } catch {
        /* logged without us */
      }
      return original.apply(this, arguments);
    };
  }
  addEventListener(
    "error",
    (event) => {
      try {
        const target = event.target;
        if (target && target !== window && (target.src || target.href)) {
          push(consoleLog, { level: "error", text: `Failed to load ${target.src || target.href}`, at: now() });
          return;
        }
        const where = event.filename ? ` (${event.filename}:${event.lineno}:${event.colno})` : "";
        const stack = event.error && event.error.stack ? `\n${event.error.stack}` : "";
        push(consoleLog, { level: "error", text: clip(`${event.message || "Error"}${where}${stack}`, MAX_TEXT), at: now() });
      } catch {
        /* nothing more to say */
      }
    },
    true,
  );
  addEventListener("unhandledrejection", (event) => {
    try {
      push(consoleLog, { level: "error", text: clip(`Unhandled promise rejection: ${describe(event.reason)}`, MAX_TEXT), at: now() });
    } catch {
      /* nothing more to say */
    }
  });

  const hidden = (name, value) => {
    try {
      Object.defineProperty(window, name, { value, configurable: true, enumerable: false, writable: false });
    } catch {
      window[name] = value;
    }
  };

  hidden("__cfDev", {
    doc,
    /** Everything new or changed since `since` (a `rev`), and where the counter is now. */
    take(since) {
      const after = Number(since) || 0;
      return {
        doc,
        url: location.href,
        rev,
        requests: requests.filter((entry) => entry.rev > after),
        console: consoleLog.filter((entry) => entry.rev > after),
      };
    },
    clear() {
      requests.length = 0;
      consoleLog.length = 0;
      return true;
    },
  });

  // ---- the hands --------------------------------------------------------------------------------
  const refs = new Map();
  const refOf = new WeakMap();
  let nextRef = 0;
  const parked = new Map();
  let nextParked = 0;

  const CONTROLS = [
    "a[href]",
    "button",
    "input:not([type=hidden])",
    "select",
    "textarea",
    "summary",
    "[contenteditable=''],[contenteditable=true]",
    "[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[role=combobox],[role=textbox],[role=searchbox],[role=slider],[role=treeitem]",
    "[onclick]",
    "[tabindex]:not([tabindex='-1'])",
  ].join(",");

  const visible = (el) => {
    try {
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return false;
      const style = getComputedStyle(el);
      return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) !== 0;
    } catch {
      return false;
    }
  };
  const squash = (text, max = 80) => {
    const one = String(text || "").replace(/\s+/g, " ").trim();
    return one.length > max ? `${one.slice(0, max - 1)}…` : one;
  };
  const nameOf = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria) return squash(aria);
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.innerText || "")
        .join(" ");
      if (text.trim()) return squash(text);
    }
    if (el.labels && el.labels.length) return squash(Array.from(el.labels, (label) => label.innerText).join(" "));
    const text = el.innerText || el.textContent;
    if (text && text.trim()) return squash(text);
    return squash(el.getAttribute("title") || el.getAttribute("placeholder") || el.getAttribute("alt") || el.getAttribute("name") || "");
  };
  const roleOf = (el) => {
    const role = el.getAttribute("role");
    if (role) return role;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "input") return `input:${(el.getAttribute("type") || "text").toLowerCase()}`;
    if (el.isContentEditable) return "editable";
    return tag;
  };
  const refFor = (el) => {
    let ref = refOf.get(el);
    if (!ref) {
      ref = ++nextRef;
      refOf.set(el, ref);
      refs.set(ref, new WeakRef(el));
    }
    return ref;
  };
  const where = (rect) => (rect.bottom < 0 ? "above" : rect.top > innerHeight ? "below" : rect.right < 0 || rect.left > innerWidth ? "beside" : "on screen");

  const scrollerOf = (el) => {
    for (let node = el; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (/(auto|scroll|overlay)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) return node;
    }
    return null;
  };
  const metricsOf = (scroller) => {
    if (!scroller || scroller === window) {
      const root = document.scrollingElement || document.documentElement;
      return {
        container: "window",
        y: Math.round(scrollY),
        x: Math.round(scrollX),
        height: root.scrollHeight,
        viewport: innerHeight,
        width: root.scrollWidth,
        atTop: scrollY <= 1,
        atBottom: scrollY + innerHeight >= root.scrollHeight - 2,
      };
    }
    return {
      container: `[${refFor(scroller)}] ${roleOf(scroller)}`,
      y: Math.round(scroller.scrollTop),
      x: Math.round(scroller.scrollLeft),
      height: scroller.scrollHeight,
      viewport: scroller.clientHeight,
      width: scroller.scrollWidth,
      atTop: scroller.scrollTop <= 1,
      atBottom: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2,
    };
  };
  /** The scrollers worth knowing about: the window when it scrolls, and the biggest inner ones —
   *  an app shell that scrolls inside a panel is common, and then the window never moves. */
  const scrollers = () => {
    const found = [];
    const root = document.scrollingElement || document.documentElement;
    if (root.scrollHeight > innerHeight + 1) found.push(metricsOf(window));
    const inner = [];
    for (const el of document.querySelectorAll("body *")) {
      if (el.clientHeight < 80 || el.scrollHeight <= el.clientHeight + 1) continue;
      const style = getComputedStyle(el);
      if (!/(auto|scroll|overlay)/.test(style.overflowY) || !visible(el)) continue;
      inner.push(el);
      if (inner.length > 200) break;
    }
    inner.sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth);
    for (const el of inner.slice(0, 4)) found.push(metricsOf(el));
    return found;
  };

  const find = (target) => {
    if (!target) throw new Error("say which element: ref, selector or text");
    if (typeof target.x === "number" && typeof target.y === "number") {
      const el = document.elementFromPoint(target.x, target.y);
      if (!el) throw new Error(`nothing is at ${target.x},${target.y} — the point is outside the viewport`);
      return el;
    }
    if (target.ref != null) {
      const el = refs.get(Number(target.ref))?.deref();
      if (!el || !el.isConnected) throw new Error(`element [${target.ref}] is gone — take a new snapshot`);
      return el;
    }
    if (target.selector) {
      const el = document.querySelector(target.selector);
      if (!el) throw new Error(`nothing matches ${target.selector}`);
      return el;
    }
    if (target.text) {
      const wanted = String(target.text).toLowerCase().replace(/\s+/g, " ").trim();
      const controls = Array.from(document.querySelectorAll(CONTROLS)).filter(visible);
      const exact = controls.find((el) => nameOf(el).toLowerCase() === wanted);
      if (exact) return exact;
      const partial = controls.find((el) => nameOf(el).toLowerCase().includes(wanted));
      if (partial) return partial;
      // Any visible element whose own text says it, the innermost.
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent.toLowerCase().includes(wanted) && node.parentElement && visible(node.parentElement)) return node.parentElement;
      }
      throw new Error(`no element says "${target.text}"`);
    }
    throw new Error("say which element: ref, selector or text");
  };

  const flash = (el) => {
    try {
      const rect = el.getBoundingClientRect();
      const mark = document.createElement("div");
      mark.setAttribute("aria-hidden", "true");
      mark.style.cssText = `position:fixed;left:${rect.left - 3}px;top:${rect.top - 3}px;width:${rect.width + 6}px;height:${rect.height + 6}px;border:2px solid #8b5cf6;border-radius:6px;box-shadow:0 0 0 4px rgba(139,92,246,.25);pointer-events:none;z-index:2147483647;transition:opacity .4s`;
      document.documentElement.appendChild(mark);
      setTimeout(() => (mark.style.opacity = "0"), 500);
      setTimeout(() => mark.remove(), 950);
    } catch {
      /* only a highlight */
    }
  };

  const describeEl = (el) => ({ ref: refFor(el), role: roleOf(el), name: nameOf(el) });
  /** A CSS selector that names `el` alone: its id, else the path of tags and positions to it. */
  const cssPath = (el) => {
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && parts.length < 12; node = node.parentElement) {
      if (node.id && /^[A-Za-z][\w-]*$/.test(node.id) && document.querySelectorAll(`#${node.id}`).length === 1) {
        parts.unshift(`#${node.id}`);
        break;
      }
      let part = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((child) => child.tagName === node.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      if (part === "body" || part === "html") break;
    }
    return parts.join(" > ");
  };
  const short = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 3).join(".")}` : ""}`;
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  };
  /** While an agent acts (and a moment after), a dialog the page opens is answered for it. */
  const busy = () => (agentUntil = Date.now() + 5000);
  const centre = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const dragEvent = (type, el, point, data) => {
    let event;
    try {
      event = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: point.x, clientY: point.y, dataTransfer: data });
    } catch {
      event = null;
    }
    if (!event || event.dataTransfer !== data) {
      event = new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: point.x, clientY: point.y });
      Object.defineProperty(event, "dataTransfer", { value: data });
    }
    return el.dispatchEvent(event);
  };
  const fromBase64 = (data) => {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  };
  const storeOf = (area) => (area === "session" ? sessionStorage : localStorage);
  const idbOpen = (name) =>
    new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error(`cannot open ${name}`));
      request.onupgradeneeded = () => {
        // It did not exist: opening it would leave an empty database behind.
        request.transaction.abort();
        reject(new Error(`there is no database ${name}`));
      };
    });
  const asked = (request) =>
    new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  const asJson = (value) => {
    try {
      const text = JSON.stringify(value, (_key, field) => (field instanceof Blob ? `[Blob ${field.size} bytes]` : field instanceof ArrayBuffer ? `[ArrayBuffer ${field.byteLength} bytes]` : field));
      return text === undefined ? String(value) : text.length > 200000 ? `[${text.length} characters — too large to show]` : text;
    } catch {
      return String(value);
    }
  };
  const state = () => ({ url: location.href, title: document.title, scroll: metricsOf(window), focused: document.activeElement && document.activeElement !== document.body ? describeEl(document.activeElement) : null });

  const pointerAt = (el, type, init) => {
    const rect = el.getBoundingClientRect();
    const options = { bubbles: true, cancelable: true, composed: true, view: window, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, button: 0, buttons: type.endsWith("down") ? 1 : 0, ...init };
    const Kind = type.startsWith("pointer") && typeof PointerEvent !== "undefined" ? PointerEvent : MouseEvent;
    return el.dispatchEvent(new Kind(type, type.startsWith("pointer") ? { pointerId: 1, pointerType: "mouse", isPrimary: true, ...options } : options));
  };

  const setValue = (el, value) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
  };

  const keyInit = (key) => {
    const named = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34, " ": 32 };
    const code = key.length === 1 ? (/[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /\d/.test(key) ? `Digit${key}` : key === " " ? "Space" : key) : key;
    const keyCode = named[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
    return { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true, composed: true };
  };
  const pressOn = (el, key, modifiers) => {
    const init = { ...keyInit(key), ...modifiers };
    const proceed = el.dispatchEvent(new KeyboardEvent("keydown", init));
    if (key.length === 1) el.dispatchEvent(new KeyboardEvent("keypress", init));
    el.dispatchEvent(new KeyboardEvent("keyup", init));
    if (!proceed) return;
    // What the browser would do itself for a real key — a synthetic one does not do it.
    if (key === "Enter" && el.form && el.tagName !== "TEXTAREA") {
      if (typeof el.form.requestSubmit === "function") el.form.requestSubmit();
      else el.form.submit();
    } else if (key === "Tab") {
      const focusable = Array.from(document.querySelectorAll("a[href],button,input,select,textarea,[tabindex]:not([tabindex='-1'])")).filter((node) => !node.disabled && visible(node));
      const at = focusable.indexOf(el);
      const next = focusable[(at + (modifiers && modifiers.shiftKey ? -1 : 1) + focusable.length) % focusable.length];
      if (next) next.focus();
    } else if (key === "Enter" && (el.tagName === "A" || el.tagName === "BUTTON")) {
      el.click();
    }
  };

  hidden("__cfAgent", {
    /** What is on screen: the text, the controls with their numbers, and how far it scrolls. */
    snapshot(maxText, maxControls) {
      const controls = [];
      const limit = Number(maxControls) || 250;
      let total = 0;
      for (const el of document.querySelectorAll(CONTROLS)) {
        if (!visible(el)) continue;
        total += 1;
        if (controls.length >= limit) continue;
        const rect = el.getBoundingClientRect();
        const item = { ...describeEl(el), where: where(rect) };
        if ("value" in el && el.type !== "button" && el.type !== "submit" && typeof el.value === "string" && el.value) item.value = squash(el.type === "password" ? "•••" : el.value, 60);
        if (el.getAttribute("placeholder")) item.placeholder = squash(el.getAttribute("placeholder"), 60);
        if (el.disabled || el.getAttribute("aria-disabled") === "true") item.disabled = true;
        if (el.checked || el.getAttribute("aria-checked") === "true") item.checked = true;
        if (el.getAttribute("aria-expanded")) item.expanded = el.getAttribute("aria-expanded") === "true";
        if (el.tagName === "A") item.href = el.getAttribute("href");
        controls.push(item);
      }
      const text = (document.body && document.body.innerText) || "";
      const max = Number(maxText) || 20000;
      return {
        ...state(),
        scrollers: scrollers(),
        controls,
        controlsTotal: total,
        text: text.length > max ? `${text.slice(0, max)}\n[… ${text.length - max} more characters — scroll, or ask for more]` : text,
        dialogs: Array.from(document.querySelectorAll("dialog[open],[role=dialog],[role=alertdialog]")).filter(visible).map((el) => squash(nameOf(el), 120)),
      };
    },
    click(target, options) {
      busy();
      const opts = options || {};
      const el = find(target);
      const byPoint = typeof target.x === "number";
      if (!byPoint) el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      flash(el);
      const at = byPoint ? { clientX: target.x, clientY: target.y } : {};
      const button = opts.button === "right" ? 2 : opts.button === "middle" ? 1 : 0;
      const buttons = button === 2 ? 2 : button === 1 ? 4 : 1;
      const once = (detail) => {
        pointerAt(el, "pointerdown", { ...at, button, buttons, detail });
        pointerAt(el, "mousedown", { ...at, button, buttons, detail });
        if (button === 0 && detail === 1 && typeof el.focus === "function") el.focus({ preventScroll: true });
        pointerAt(el, "pointerup", { ...at, button, detail });
        pointerAt(el, "mouseup", { ...at, button, detail });
        if (button === 2) pointerAt(el, "contextmenu", { ...at, button });
        else if (button === 1) pointerAt(el, "auxclick", { ...at, button });
        else if (byPoint || detail > 1 || typeof el.click !== "function") pointerAt(el, "click", { ...at, detail });
        else el.click();
      };
      pointerAt(el, "pointerover", at);
      pointerAt(el, "mouseover", at);
      once(1);
      if (opts.double) {
        once(2);
        pointerAt(el, "dblclick", { ...at, detail: 2 });
      }
      return { clicked: describeEl(el), ...state() };
    },
    hover(target) {
      busy();
      const el = find(target);
      if (typeof target.x !== "number") el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      flash(el);
      const at = typeof target.x === "number" ? { clientX: target.x, clientY: target.y } : {};
      for (const type of ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"]) {
        pointerAt(el, type, { ...at, bubbles: !type.endsWith("enter") });
      }
      return { hovered: describeEl(el), ...state() };
    },
    drag(from, to, steps) {
      busy();
      const source = find(from);
      if (typeof from.x !== "number") source.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const start = typeof from.x === "number" ? { x: from.x, y: from.y } : centre(source);
      let end;
      let target = null;
      if (to && (typeof to.dx === "number" || typeof to.dy === "number")) end = { x: start.x + (to.dx || 0), y: start.y + (to.dy || 0) };
      else {
        target = find(to);
        end = typeof to.x === "number" ? { x: to.x, y: to.y } : centre(target);
      }
      flash(source);
      const point = (p) => ({ clientX: p.x, clientY: p.y });
      pointerAt(source, "pointerover", point(start));
      pointerAt(source, "pointerdown", { ...point(start), buttons: 1 });
      pointerAt(source, "mousedown", { ...point(start), buttons: 1 });
      const count = Math.max(2, Math.min(40, Number(steps) || 12));
      for (let i = 1; i <= count; i += 1) {
        const p = { x: start.x + ((end.x - start.x) * i) / count, y: start.y + ((end.y - start.y) * i) / count };
        const over = document.elementFromPoint(p.x, p.y) || source;
        pointerAt(over, "pointermove", { ...point(p), buttons: 1 });
        pointerAt(over, "mousemove", { ...point(p), buttons: 1 });
      }
      const drop = document.elementFromPoint(end.x, end.y) || target || source;
      pointerAt(drop, "pointerup", point(end));
      pointerAt(drop, "mouseup", point(end));
      // HTML5 drag and drop, which no pointer event starts when synthetic.
      const draggable = source.closest("[draggable=true]") || (source.draggable ? source : null);
      let html5 = false;
      if (draggable && typeof DataTransfer !== "undefined") {
        const data = new DataTransfer();
        dragEvent("dragstart", draggable, start, data);
        dragEvent("drag", draggable, start, data);
        dragEvent("dragenter", drop, end, data);
        dragEvent("dragover", drop, end, data);
        dragEvent("drop", drop, end, data);
        dragEvent("dragend", draggable, end, data);
        html5 = true;
      }
      if (target) flash(target);
      return { dragged: describeEl(source), onto: describeEl(drop), html5, from: start, to: end, ...state() };
    },
    upload(target, files) {
      busy();
      let el = target ? find(target) : document.querySelector("input[type=file]");
      if (!el) throw new Error("the page has no file field — say which element to drop the files on");
      if (!(el instanceof HTMLInputElement && el.type === "file")) {
        const inner = el.querySelector && el.querySelector("input[type=file]");
        const labelled = el.closest && el.closest("label") && el.closest("label").control;
        if (inner) el = inner;
        else if (labelled && labelled.type === "file") el = labelled;
      }
      const data = new DataTransfer();
      for (const file of files || []) data.items.add(new File([fromBase64(file.data)], file.name, { type: file.type || "", lastModified: Date.now() }));
      if (el instanceof HTMLInputElement && el.type === "file") {
        if (!el.multiple && data.files.length > 1) throw new Error("this field takes one file");
        el.files = data.files;
        el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        flash(el.offsetParent ? el : el.parentElement || el);
        return { into: describeEl(el), how: "field", files: Array.from(el.files, (f) => ({ name: f.name, size: f.size, type: f.type })), ...state() };
      }
      el.scrollIntoView({ block: "center", behavior: "instant" });
      flash(el);
      const p = centre(el);
      dragEvent("dragenter", el, p, data);
      dragEvent("dragover", el, p, data);
      dragEvent("drop", el, p, data);
      return { into: describeEl(el), how: "drop", files: Array.from(data.files, (f) => ({ name: f.name, size: f.size, type: f.type })), ...state() };
    },
    /** One element as a developer looks at it: box, styles, attributes, what covers it, its HTML. */
    inspect(target, styles, maxHtml) {
      const el = find(target);
      const box = rectOf(el);
      const style = getComputedStyle(el);
      const names = Array.isArray(styles) && styles.length ? styles : ["display", "position", "box-sizing", "width", "height", "margin", "padding", "border", "color", "background-color", "font-family", "font-size", "font-weight", "line-height", "opacity", "visibility", "overflow", "z-index", "flex", "grid-template-columns", "gap", "align-items", "justify-content", "transform", "pointer-events", "cursor"];
      const computed = {};
      for (const name of names) computed[name] = style.getPropertyValue(name);
      const c = centre(el);
      let coveredBy = null;
      if (c.x >= 0 && c.y >= 0 && c.x < innerWidth && c.y < innerHeight) {
        const top = document.elementFromPoint(c.x, c.y);
        if (top && top !== el && !el.contains(top)) coveredBy = { ...describeEl(top), element: short(top), selector: cssPath(top) };
      }
      const ancestors = [];
      for (let node = el.parentElement; node && ancestors.length < 8; node = node.parentElement) ancestors.push(short(node));
      const html = el.outerHTML || "";
      const max = Number(maxHtml) || 6000;
      return {
        ...describeEl(el),
        element: short(el),
        selector: cssPath(el),
        box,
        where: where(el.getBoundingClientRect()),
        visible: visible(el),
        coveredBy,
        attributes: Object.fromEntries(Array.from(el.attributes, (a) => [a.name, a.value.length > 300 ? `${a.value.slice(0, 300)}…` : a.value])),
        state: {
          value: "value" in el && typeof el.value === "string" ? (el.type === "password" ? "•••" : el.value.slice(0, 500)) : undefined,
          checked: "checked" in el ? el.checked : undefined,
          disabled: "disabled" in el ? el.disabled : undefined,
          focused: document.activeElement === el,
          validity: el.validity && !el.validity.valid ? el.validationMessage : undefined,
        },
        computed,
        children: el.children.length,
        ancestors,
        text: squash(el.innerText || el.textContent || "", 500),
        html: html.length > max ? `${html.slice(0, max)}… [${html.length - max} more characters]` : html,
      };
    },
    /** Every element matching a selector (or saying a text), with a number to act on it by. */
    query(selector, text, limit) {
      const max = Math.min(Number(limit) || 50, 300);
      let found;
      if (selector) found = Array.from(document.querySelectorAll(selector));
      else {
        const wanted = String(text || "").toLowerCase();
        if (!wanted) throw new Error("give selector or text");
        found = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.textContent.toLowerCase().includes(wanted) && node.parentElement && !found.includes(node.parentElement)) found.push(node.parentElement);
        }
      }
      return {
        total: found.length,
        items: found.slice(0, max).map((el) => ({ ...describeEl(el), element: short(el), selector: cssPath(el), box: rectOf(el), visible: visible(el), where: where(el.getBoundingClientRect()), text: squash(el.innerText || el.textContent || "", 120) })),
      };
    },
    /** The page's storage: localStorage, sessionStorage, IndexedDB, Cache Storage, service workers. */
    async storage(op, area, key, value, extra) {
      if (area === "local" || area === "session") {
        const store = storeOf(area);
        const own = (name) => area === "session" && OWN_KEYS.includes(name);
        if (op === "list") {
          const items = [];
          for (let i = 0; i < store.length; i += 1) {
            const name = store.key(i);
            if (own(name)) continue;
            const text = store.getItem(name) || "";
            // Whole, so CodeFlow can mask it by its structure before a model reads it; clipped there.
            items.push({ key: name, size: text.length, value: text.length > 200000 ? `[${text.length} characters — too large to show]` : text });
          }
          return { origin: location.origin, area, items };
        }
        if (op === "get") return { origin: location.origin, area, key, value: store.getItem(key) };
        busy();
        if (op === "set") store.setItem(key, String(value ?? ""));
        else if (op === "remove") store.removeItem(key);
        else if (op === "clear") {
          const keep = OWN_KEYS.map((name) => [name, area === "session" ? store.getItem(name) : null]);
          store.clear();
          for (const [name, kept] of keep) if (kept != null) store.setItem(name, kept);
        } else throw new Error(`unknown op ${op}`);
        return { origin: location.origin, area, done: op, length: store.length };
      }
      if (area === "indexeddb") {
        if (typeof indexedDB === "undefined") throw new Error("this page has no IndexedDB");
        if (!key) {
          const list = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
          return { origin: location.origin, area, databases: list.map((db) => ({ name: db.name, version: db.version })) };
        }
        const db = await idbOpen(key);
        try {
          const stores = Array.from(db.objectStoreNames);
          if (!value) {
            const counts = [];
            for (const name of stores) counts.push({ store: name, count: await asked(db.transaction(name, "readonly").objectStore(name).count()) });
            return { origin: location.origin, area, database: key, version: db.version, stores: counts };
          }
          if (!stores.includes(value)) throw new Error(`${key} has no store ${value} — it has: ${stores.join(", ")}`);
          if (op === "clear") {
            busy();
            await asked(db.transaction(value, "readwrite").objectStore(value).clear());
            return { origin: location.origin, area, database: key, store: value, done: "clear" };
          }
          const store = db.transaction(value, "readonly").objectStore(value);
          const limit = Math.min(Number(extra) || 20, 200);
          const [keys, values] = await Promise.all([asked(store.getAllKeys(null, limit)), asked(store.getAll(null, limit))]);
          return { origin: location.origin, area, database: key, store: value, keyPath: store.keyPath, records: keys.map((k, i) => ({ key: asJson(k), value: asJson(values[i]) })) };
        } finally {
          db.close();
        }
      }
      if (area === "cache") {
        if (typeof caches === "undefined") throw new Error("this page has no Cache Storage (it needs https or localhost)");
        const names = await caches.keys();
        if (op === "clear") {
          busy();
          for (const name of key ? [key] : names) await caches.delete(name);
          return { origin: location.origin, area, done: "clear", deleted: key ? [key] : names };
        }
        const out = [];
        for (const name of key ? [key] : names) {
          const cache = await caches.open(name);
          const requests = await cache.keys();
          out.push({ cache: name, entries: requests.length, sample: requests.slice(0, 20).map((r) => r.url) });
        }
        return { origin: location.origin, area, caches: out };
      }
      if (area === "service_workers") {
        if (!navigator.serviceWorker) return { origin: location.origin, area, registrations: [] };
        const registrations = await navigator.serviceWorker.getRegistrations();
        if (op === "clear") {
          busy();
          for (const registration of registrations) await registration.unregister();
          return { origin: location.origin, area, done: "unregister", count: registrations.length };
        }
        return {
          origin: location.origin,
          area,
          controlled: !!navigator.serviceWorker.controller,
          registrations: registrations.map((r) => ({ scope: r.scope, active: r.active ? r.active.scriptURL : null, state: r.active ? r.active.state : r.installing ? "installing" : r.waiting ? "waiting" : "none" })),
        };
      }
      throw new Error(`unknown area ${area}`);
    },
    mock(op, rule) {
      if (op === "add") {
        const next = { id: ++nextMock, match: String(rule.match || ""), method: rule.method ? String(rule.method).toUpperCase() : "", action: rule.action || "respond", status: rule.status, status_text: rule.status_text, headers: rule.headers || {}, body: rule.body, delay_ms: Number(rule.delay_ms) || 0, times: Number(rule.times) || 0, hits: 0 };
        if (!next.match) throw new Error("give match: a part of the address, or /a regex/");
        mocks.push(next);
      } else if (op === "remove") mocks = mocks.filter((candidate) => candidate.id !== Number(rule && rule.id));
      else if (op === "clear") mocks = [];
      else if (op !== "list") throw new Error(`unknown op ${op}`);
      writeSession(MOCKS_KEY, mocks);
      return { origin: location.origin, rules: mocks.map(({ body, ...shown }) => ({ ...shown, body: body == null ? undefined : String(body).slice(0, 300) })) };
    },
    dialogs(policy) {
      if (policy) {
        dialogPolicy = policy.mode === "user" ? null : { mode: policy.mode, prompt_text: policy.prompt_text };
        writeSession(DIALOGS_KEY, dialogPolicy);
      }
      return { policy: dialogPolicy ? dialogPolicy.mode : "user (answered for the agent while it acts)", prompt_text: dialogPolicy ? dialogPolicy.prompt_text : undefined, seen: dialogLog.slice(-20) };
    },
    /** How fast the page loaded and how heavy it is; with `sampleMs`, frames and long tasks over that time. */
    performance(sampleMs) {
      const nav = performance.getEntriesByType("navigation")[0];
      const paint = {};
      for (const entry of performance.getEntriesByType("paint")) paint[entry.name] = Math.round(entry.startTime);
      const resources = performance.getEntriesByType("resource");
      const byKind = {};
      for (const entry of resources) {
        const kind = entry.initiatorType || "other";
        const bucket = (byKind[kind] = byKind[kind] || { count: 0, bytes: 0, ms: 0 });
        bucket.count += 1;
        bucket.bytes += entry.transferSize || entry.encodedBodySize || 0;
        bucket.ms = Math.max(bucket.ms, Math.round(entry.duration));
      }
      const row = (entry) => ({ url: entry.name, kind: entry.initiatorType, ms: Math.round(entry.duration), bytes: entry.transferSize || entry.encodedBodySize || 0 });
      const memory = performance.memory ? { usedMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1), totalMB: +(performance.memory.totalJSHeapSize / 1048576).toFixed(1), limitMB: +(performance.memory.jsHeapSizeLimit / 1048576).toFixed(0) } : null;
      const report = {
        url: location.href,
        navigation: nav
          ? {
              type: nav.type,
              protocol: nav.nextHopProtocol,
              redirects: nav.redirectCount,
              dnsMs: Math.round(nav.domainLookupEnd - nav.domainLookupStart),
              connectMs: Math.round(nav.connectEnd - nav.connectStart),
              ttfbMs: Math.round(nav.responseStart),
              responseMs: Math.round(nav.responseEnd - nav.responseStart),
              domInteractiveMs: Math.round(nav.domInteractive),
              domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd),
              loadMs: Math.round(nav.loadEventEnd),
              transferBytes: nav.transferSize,
            }
          : null,
        paint,
        lcp: vitals.lcp,
        cls: +vitals.cls.toFixed(3),
        longTasks: { count: vitals.longTasks, totalMs: Math.round(vitals.longTaskMs) },
        domNodes: document.getElementsByTagName("*").length,
        memory,
        resources: { count: resources.length, byKind, slowest: [...resources].sort((a, b) => b.duration - a.duration).slice(0, 8).map(row), largest: [...resources].sort((a, b) => (b.transferSize || b.encodedBodySize || 0) - (a.transferSize || a.encodedBodySize || 0)).slice(0, 8).map(row) },
      };
      const ms = Math.min(Number(sampleMs) || 0, 15000);
      if (!ms) return report;
      return new Promise((resolve) => {
        const startTasks = vitals.longTasks;
        const startTaskMs = vitals.longTaskMs;
        let frames = 0;
        let worst = 0;
        let last = performance.now();
        const begin = last;
        let done = false;
        const finish = (t) => {
          if (done) return;
          done = true;
          const span = Math.max(1, t - begin);
          resolve({
            ...report,
            sample: {
              ms: Math.round(span),
              fps: +((frames * 1000) / span).toFixed(1),
              worstFrameMs: Math.round(worst),
              longTasks: vitals.longTasks - startTasks,
              longTaskMs: Math.round(vitals.longTaskMs - startTaskMs),
              note: frames < 2 ? "the page was hardly drawn in that time: it is hidden, or the main thread was blocked" : undefined,
            },
          });
        };
        const tick = (t) => {
          if (done) return;
          frames += 1;
          worst = Math.max(worst, t - last);
          last = t;
          if (t - begin < ms) requestAnimationFrame(tick);
          else finish(t);
        };
        requestAnimationFrame(tick);
        // A page that is not drawn (hidden, minimised) gets no frames: the sample still ends.
        setTimeout(() => finish(performance.now()), ms + 500);
      });
    },
    /** Whether a wait is over: an element there (or gone), the address, a quiet network. */
    ready(cond) {
      const c = cond || {};
      if (c.url_contains && !location.href.includes(c.url_contains)) return false;
      if (c.target) {
        let there = false;
        try {
          there = visible(find(c.target));
        } catch {
          there = false;
        }
        if (there === !!c.gone) return false;
      }
      if (c.network_idle_ms) {
        if (requests.some((entry) => (entry.kind === "fetch" || entry.kind === "xhr") && entry.state === "pending")) return false;
        if (Date.now() - lastNet < c.network_idle_ms) return false;
      }
      if (c.page_loaded && document.readyState !== "complete") return false;
      return true;
    },
    /** The part of the page that scrolls (the window, or its biggest inner panel), for a full capture. */
    pageArea() {
      const root = document.scrollingElement || document.documentElement;
      if (root.scrollHeight > innerHeight + 1) return { container: "window", box: { x: 0, y: 0, width: innerWidth, height: innerHeight }, ...metricsOf(window), innerWidth, innerHeight };
      const inner = scrollers().find((entry) => entry.container !== "window");
      const el = inner && refs.get(Number(inner.container.slice(1, inner.container.indexOf("]"))))?.deref();
      if (!el) return { container: "window", box: { x: 0, y: 0, width: innerWidth, height: innerHeight }, ...metricsOf(window), innerWidth, innerHeight };
      const box = rectOf(el);
      return { ...metricsOf(el), container: String(refFor(el)), box: { x: box.x, y: box.y, width: el.clientWidth, height: el.clientHeight }, innerWidth, innerHeight };
    },
    scrollArea(container, y) {
      const el = container === "window" ? document.scrollingElement || document.documentElement : refs.get(Number(container))?.deref();
      if (!el) throw new Error("the panel went away");
      el.scrollTop = Number(y) || 0;
      return Math.round(el.scrollTop);
    },
    /** An element brought on screen, and where it is now — for a capture of it alone. */
    frame(target) {
      const el = find(target);
      el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      return { ...describeEl(el), box: rectOf(el), innerWidth, innerHeight };
    },
    type(target, text, clear, submit) {
      busy();
      const el = target ? find(target) : document.activeElement;
      if (!el || el === document.body) throw new Error("nothing has the focus — say which element");
      el.scrollIntoView({ block: "center", behavior: "instant" });
      flash(el);
      if (typeof el.focus === "function") el.focus({ preventScroll: true });
      const value = String(text ?? "");
      if (el instanceof HTMLSelectElement) {
        const option = Array.from(el.options).find((o) => o.value === value) || Array.from(el.options).find((o) => o.text.trim().toLowerCase() === value.toLowerCase());
        if (!option) throw new Error(`the list has no option "${value}" — it has: ${Array.from(el.options, (o) => o.text.trim()).slice(0, 30).join(", ")}`);
        setValue(el, option.value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      } else if (el.isContentEditable) {
        if (clear !== false) document.execCommand("selectAll", false);
        document.execCommand("insertText", false, value);
      } else if ("value" in el) {
        const next = clear === false ? `${el.value}${value}` : value;
        setValue(el, next);
        el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: value }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        throw new Error(`[${refFor(el)}] ${roleOf(el)} does not take text`);
      }
      if (submit) pressOn(el, "Enter");
      return { typed: describeEl(el), ...state() };
    },
    key(key, modifiers) {
      busy();
      const el = document.activeElement && document.activeElement !== document.documentElement ? document.activeElement : document.body;
      pressOn(el, String(key), modifiers || {});
      return { pressed: String(key), ...state() };
    },
    scroll(options) {
      const opts = options || {};
      let scroller = window;
      if (opts.ref != null || opts.selector || opts.text) {
        const el = find({ ref: opts.ref, selector: opts.selector, text: opts.text });
        const own = el.scrollHeight > el.clientHeight + 1 && /(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY);
        if (own && !opts.into) scroller = el;
        else {
          el.scrollIntoView({ block: "center", behavior: "instant" });
          flash(el);
          return { ...state(), scroll: metricsOf(scrollerOf(el) || window) };
        }
      } else {
        const root = document.scrollingElement || document.documentElement;
        // The window does not scroll: the page scrolls inside its biggest panel.
        if (root.scrollHeight <= innerHeight + 1) {
          const inner = scrollers().find((entry) => entry.container !== "window");
          if (inner) scroller = refs.get(Number(inner.container.slice(1, inner.container.indexOf("]"))))?.deref() || window;
        }
      }
      const target = scroller === window ? document.scrollingElement || document.documentElement : scroller;
      const page = scroller === window ? innerHeight : scroller.clientHeight;
      if (opts.to === "top") target.scrollTop = 0;
      else if (opts.to === "bottom") target.scrollTop = target.scrollHeight;
      else if (typeof opts.y === "number") target.scrollTop = opts.y;
      else target.scrollTop += typeof opts.by === "number" ? opts.by : page * 0.85;
      return { ...state(), scroll: metricsOf(scroller) };
    },
    exists(target) {
      try {
        const el = find(target);
        return visible(el);
      } catch {
        return false;
      }
    },
    /** A result that is a promise, kept until it settles — see `claim`. */
    park(value) {
      const id = ++nextParked;
      const slot = { done: false };
      parked.set(id, slot);
      Promise.resolve(value).then(
        (result) => Object.assign(slot, { done: true, result }),
        (error) => Object.assign(slot, { done: true, error: String((error && error.stack) || error) }),
      );
      return id;
    },
    claim(id) {
      const slot = parked.get(Number(id));
      if (!slot) return { done: true, error: "that result is gone (the page navigated?)" };
      if (slot.done) parked.delete(Number(id));
      return slot;
    },
  });
})();
