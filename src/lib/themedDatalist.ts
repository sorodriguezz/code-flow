/**
 * The app's own menu for every `<input list="…">`, in place of the one the OS draws.
 *
 * A `<datalist>` is a good contract — the options live next to the field, it filters as you type,
 * and the field stays free text — but its popup is the platform's: unthemed, in the system font,
 * as wide as the window, and on macOS opened only once you start typing (user, 2026-12-11: «ese
 * select debe ser de la app y no del OS», about the snippets' languages). So the markup stays as it
 * is everywhere and this one document-level listener takes over the drawing: on focus it moves the
 * input's `list` to `data-cf-list` (which turns the native popup off) and shows the same options in
 * a menu styled like `Select`'s.
 *
 * A pick writes the value through the native setter and fires an `input` event with
 * `inputType: "insertReplacementText"` — the event a native datalist pick fires — so every React
 * `onChange` sees it as it always did, and a field that wants to act on a pick (the language chips
 * commit it) can tell it from typing.
 *
 * Keys are read in the capture phase on `document`, before React's handlers on the root: while the
 * menu is open, ↑ ↓ move, ⏎ picks the highlighted option and Esc closes the menu — without also
 * submitting a form or closing the dialog the field is in.
 */

const MAX_ROWS = 200;
const EDGE = 8;
const GAP = 4;

let input: HTMLInputElement | null = null;
let menu: HTMLDivElement | null = null;
let matches: { value: string; label: string }[] = [];
let active = -1;

function adopt(el: HTMLInputElement): string | null {
  const id = el.getAttribute("list");
  if (id) {
    el.setAttribute("data-cf-list", id);
    el.removeAttribute("list");
  }
  return el.getAttribute("data-cf-list");
}

function optionsOf(el: HTMLInputElement): { value: string; label: string }[] {
  const id = el.getAttribute("data-cf-list");
  const list = id ? document.getElementById(id) : null;
  if (!(list instanceof HTMLDataListElement)) return [];
  return Array.from(list.options)
    .filter((o) => !o.disabled && o.value)
    .map((o) => ({ value: o.value, label: o.label && o.label !== o.value ? o.label : "" }));
}

function filter(all: { value: string; label: string }[], typed: string) {
  const q = typed.trim().toLowerCase();
  if (!q) return all;
  const starts: typeof all = [];
  const contains: typeof all = [];
  for (const o of all) {
    const v = o.value.toLowerCase();
    if (v.startsWith(q)) starts.push(o);
    else if (v.includes(q) || o.label.toLowerCase().includes(q)) contains.push(o);
  }
  return [...starts, ...contains];
}

function close() {
  menu?.remove();
  menu = null;
  matches = [];
  active = -1;
}

function place() {
  if (!menu || !input) return;
  const rect = input.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom - GAP - EDGE;
  const above = rect.top - GAP - EDGE;
  const up = below < 160 && above > below;
  menu.style.left = `${Math.max(EDGE, Math.min(rect.left, window.innerWidth - EDGE - 180))}px`;
  menu.style.minWidth = `${Math.max(rect.width, 160)}px`;
  menu.style.maxWidth = `${Math.max(rect.width, 360)}px`;
  menu.style.maxHeight = `${Math.min(260, up ? above : below)}px`;
  if (up) {
    menu.style.top = "";
    menu.style.bottom = `${window.innerHeight - rect.top + GAP}px`;
  } else {
    menu.style.bottom = "";
    menu.style.top = `${rect.bottom + GAP}px`;
  }
}

function highlight(next: number) {
  if (!menu) return;
  active = next;
  menu.querySelectorAll<HTMLElement>(".cf-datalist-row").forEach((row, i) => {
    row.toggleAttribute("data-active", i === active);
    if (i === active) row.scrollIntoView({ block: "nearest" });
  });
}

function pick(value: string) {
  const el = input;
  close();
  if (!el) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: value }));
}

function render() {
  if (!input) return close();
  const all = optionsOf(input);
  const typed = input.value;
  matches = filter(all, typed).slice(0, MAX_ROWS);
  // Nothing to offer, or the one option left is what is already written.
  if (matches.length === 0 || (matches.length === 1 && matches[0].value === typed)) return close();

  if (!menu) {
    menu = document.createElement("div");
    menu.className = "cf-datalist-menu";
    menu.setAttribute("role", "listbox");
    // Keep the focus in the field: a press on the menu must not blur it.
    menu.addEventListener("mousedown", (e) => e.preventDefault());
    document.body.appendChild(menu);
  }
  menu.replaceChildren(
    ...matches.map((o, i) => {
      const row = document.createElement("div");
      row.className = "cf-datalist-row";
      row.setAttribute("role", "option");
      if (o.value === typed) row.setAttribute("aria-selected", "true");
      const value = document.createElement("span");
      value.className = "cf-datalist-value";
      value.textContent = o.value;
      row.appendChild(value);
      if (o.label) {
        const label = document.createElement("span");
        label.className = "cf-datalist-label";
        label.textContent = o.label;
        row.appendChild(label);
      }
      row.addEventListener("mouseenter", () => highlight(i));
      row.addEventListener("click", () => pick(o.value));
      return row;
    }),
  );
  active = -1;
  place();
}

function isListInput(target: EventTarget | null): target is HTMLInputElement {
  return target instanceof HTMLInputElement && (target.hasAttribute("list") || target.hasAttribute("data-cf-list"));
}

let started = false;

export function startThemedDatalists() {
  if (started) return;
  started = true;

  document.addEventListener("focusin", (e) => {
    if (!isListInput(e.target)) return;
    if (!adopt(e.target)) return;
    input = e.target;
    render();
  });
  document.addEventListener("focusout", (e) => {
    if (e.target === input) {
      input = null;
      close();
    }
  });
  document.addEventListener("input", (e) => {
    if (e.target !== input || !input) return;
    // A React re-render may have put `list` back while the field had the focus.
    adopt(input);
    if ((e as InputEvent).inputType === "insertReplacementText") return;
    render();
  });
  // Reopen on a click in a field that already has the focus (after Esc, or after a pick).
  document.addEventListener("mousedown", (e) => {
    if (e.target === input && !menu) queueMicrotask(render);
  });
  document.addEventListener(
    "keydown",
    (e) => {
      if (!input || e.target !== input) return;
      if (!menu) {
        if (e.key === "ArrowDown" && !e.altKey) {
          e.preventDefault();
          render();
        }
        return;
      }
      const stop = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (e.key === "ArrowDown") {
        stop();
        highlight(active < matches.length - 1 ? active + 1 : 0);
      } else if (e.key === "ArrowUp") {
        stop();
        highlight(active > 0 ? active - 1 : matches.length - 1);
      } else if (e.key === "Enter" && active >= 0) {
        stop();
        pick(matches[active].value);
      } else if (e.key === "Escape") {
        stop();
        close();
      } else if (e.key === "Tab") {
        close();
      }
    },
    true,
  );
  window.addEventListener("resize", () => place());
  document.addEventListener("scroll", (e) => {
    if (menu && e.target instanceof Node && menu.contains(e.target)) return;
    place();
  }, true);
}
