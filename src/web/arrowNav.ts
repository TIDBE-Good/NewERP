/**
 * Arrow-key navigation for the whole app.
 *
 * ↑ ↓ ← → move the focus to the nearest button / box / link in that direction (like moving around a spreadsheet).
 * Works on every screen and inside pop-up windows (the focus stays inside the open window).
 *
 * The arrows are left alone wherever they already do something useful:
 *  • typing boxes: ← → move the cursor inside the text; they only jump to the next box at the start / end of the text
 *    (or when the whole text is selected, e.g. right after arriving in the box)
 *  • drop-down lists (select): ↑ ↓ still choose an option; ← → move to the next box
 *  • multi-line text, native date pickers, sliders, radio buttons: untouched
 *  • anything that handles the key itself first (product suggestion list, menus …): untouched
 *  • Ctrl / Alt / Shift / ⌘ + arrow: untouched (select text, browser shortcuts)
 * Add data-arrow-nav="off" to an element (or a container) to opt it out.
 */

export type Dir = 'up' | 'down' | 'left' | 'right';
export type Box = { left: number; top: number; right: number; bottom: number };

const KEY_DIR: Record<string, Dir> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';
// Pop-up windows in this app are full-screen "fixed inset-0" overlays; also honour proper dialogs
const MODAL = '[aria-modal="true"], [role="dialog"], .fixed.inset-0';
// Text-like boxes where ← → move the cursor
const CARET_TYPES = new Set(['text', 'search', 'email', 'tel', 'url', 'password', '']);
// Boxes whose arrows always belong to the browser
const NATIVE_TYPES = new Set(['date', 'month', 'week', 'time', 'datetime-local', 'range', 'radio', 'color', 'file']);

/**
 * Pick the best next box in a direction (pure geometry, so it can be tested).
 * Prefers boxes in the same row (for ← →) or the same column (for ↑ ↓), then the nearest one.
 */
export function pickNext(from: Box, dir: Dir, cands: Box[]): number {
  const SLACK = 4; // px of overlap still counted as "beyond"
  const cx = (b: Box) => (b.left + b.right) / 2;
  const cy = (b: Box) => (b.top + b.bottom) / 2;
  let best = -1;
  let bestScore = Infinity;
  cands.forEach((c, i) => {
    let primary: number;   // distance along the direction
    let ortho: number;     // how far off to the side
    let overlap: boolean;  // shares the same row / column
    if (dir === 'down' || dir === 'up') {
      primary = dir === 'down' ? c.top - from.bottom : from.top - c.bottom;
      if (primary < -SLACK) return;
      if (dir === 'down' ? cy(c) <= cy(from) : cy(c) >= cy(from)) return;
      overlap = c.left < from.right && c.right > from.left;
      ortho = overlap ? Math.abs(cx(c) - cx(from)) / 4 : Math.min(Math.abs(c.left - from.right), Math.abs(from.left - c.right));
    } else {
      primary = dir === 'right' ? c.left - from.right : from.left - c.right;
      if (primary < -SLACK) return;
      if (dir === 'right' ? cx(c) <= cx(from) : cx(c) >= cx(from)) return;
      overlap = c.top < from.bottom && c.bottom > from.top;
      ortho = overlap ? Math.abs(cy(c) - cy(from)) / 4 : Math.min(Math.abs(c.top - from.bottom), Math.abs(from.top - c.bottom));
    }
    // Same row / column wins clearly; sideways distance counts more than distance ahead
    const score = Math.max(0, primary) + ortho * 3 + (overlap ? 0 : 10_000);
    if (score < bestScore) { bestScore = score; best = i; }
  });
  return best;
}

function visible(el: HTMLElement): boolean {
  if (el.closest('[aria-hidden="true"], [inert], [data-arrow-nav="off"]')) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const st = getComputedStyle(el);
  return st.visibility !== 'hidden' && st.display !== 'none' && !(st.opacity !== '' && Number(st.opacity) <= 0.01);
}

export function focusables(scope: ParentNode): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
    if ((el as HTMLButtonElement).disabled) return false;
    if (el.tabIndex < 0) return false;
    if (el instanceof HTMLInputElement && el.type === 'hidden') return false;
    if (el.closest('fieldset:disabled')) return false;
    return visible(el);
  });
}

/**
 * Where the arrows may go: the top-most open pop-up window (a window opened from another window comes later in the page),
 * else the whole page. The window behind an open one is never reached.
 */
export function scopeOf(): ParentNode {
  return topModal() ?? document.body;
}

/** Move focus to the next focusable element in reading order (skipping sibling radios in the same radiogroup). */
export function focusNextAfter(el: HTMLElement): boolean {
  const list = focusables(scopeOf());
  const at = list.indexOf(el);
  if (at < 0) return false;
  const rg = el.getAttribute('role') === 'radio' ? el.closest('[role="radiogroup"]') : null;
  for (let i = at + 1; i < list.length; i++) {
    if (rg && rg.contains(list[i])) continue;
    go(list[i]);
    return true;
  }
  return false;
}

/** The top-most open pop-up window, or null when none is open. (Also used by the Esc = Back key.) */
export function topModal(): HTMLElement | null {
  const open = [...document.querySelectorAll<HTMLElement>(MODAL)].filter((m) => {
    const r = m.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(m).visibility !== 'hidden';
  });
  return open.length ? open[open.length - 1] : null;
}

// Date / time boxes keep the arrows for changing the date. Esc "leaves" such a box (it stays focused and highlighted):
// then the arrows move on. Typing (a digit, Enter, Backspace …) goes back into the box.
const DATE_TYPES = new Set(['date', 'month', 'week', 'time', 'datetime-local']);
const FREE = 'data-arrow-free';

/**
 * Esc in a date / time box that is being edited: stop editing it so the arrows can move on.
 * Returns true when it did (the caller then uses up that Esc press).
 */
export function leaveDateField(): boolean {
  const a = document.activeElement;
  if (a instanceof HTMLInputElement && DATE_TYPES.has(a.type) && !a.hasAttribute(FREE) && !a.closest('[data-arrow-nav="off"]')) {
    a.setAttribute(FREE, '');
    return true;
  }
  return false;
}

/** May the arrow leave this element, or does the element need the key itself? */
function canLeave(el: HTMLElement, dir: Dir): boolean {
  if (el.hasAttribute(FREE)) return true; // a date box left with Esc
  if (el.isContentEditable) return false;
  if (el instanceof HTMLTextAreaElement) {
    const val = el.value;
    const s = el.selectionStart ?? 0;
    const e = el.selectionEnd ?? 0;
    if (s === 0 && e === val.length) return true; // whole text selected (or empty)
    if (dir === 'up') return !val.slice(0, s).includes('\n');
    if (dir === 'down') return !val.slice(e).includes('\n');
    return dir === 'left' ? s === 0 && e === 0 : s === val.length && e === val.length;
  }
  if (el.getAttribute('role') === 'combobox' && el.getAttribute('aria-expanded') === 'true' && (dir === 'up' || dir === 'down')) return false;
  if (el instanceof HTMLSelectElement) return dir === 'left' || dir === 'right'; // ↑ ↓ choose an option
  if (el instanceof HTMLInputElement) {
    if (NATIVE_TYPES.has(el.type)) return false;
    if ((dir === 'left' || dir === 'right') && CARET_TYPES.has(el.type)) {
      const len = el.value.length;
      const s = el.selectionStart;
      const e = el.selectionEnd;
      if (s == null || e == null) return true;
      if (s === 0 && e === len) return true;               // whole text selected (or empty)
      return dir === 'left' ? s === 0 && e === 0 : s === len && e === len; // cursor at the edge
    }
  }
  return true;
}

function go(to: HTMLElement) {
  to.focus({ preventScroll: true });
  try { to.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch { /* older browsers */ }
  if (to instanceof HTMLInputElement && (CARET_TYPES.has(to.type) || to.type === 'number')) {
    try { to.select(); } catch { /* some types cannot be selected */ }
  }
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Escape', 'Tab']);
const ENTER_SKIP_TYPES = new Set(['submit', 'button', 'reset', 'file', 'image']);

function onKeyDown(e: KeyboardEvent) {
  const dir = KEY_DIR[e.key];
  const active = document.activeElement as HTMLElement | null;
  // In a date box left with Esc: any typing key goes back to editing the date
  if (!dir && active?.hasAttribute(FREE) && !MODIFIER_KEYS.has(e.key)) active.removeAttribute(FREE);
  if (e.key === 'Enter' && !e.defaultPrevented && !e.isComposing && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    if (active && !active.closest('[data-arrow-nav="off"]')) {
      if (active instanceof HTMLInputElement && !ENTER_SKIP_TYPES.has(active.type)) {
        if (focusNextAfter(active)) e.preventDefault();
      } else if (active.getAttribute('role') === 'radio') {
        active.click();
        if (focusNextAfter(active)) e.preventDefault();
      } else if (active instanceof HTMLButtonElement && active.getAttribute('aria-current') === 'page') {
        const nav = active.closest('nav');
        const list = focusables(scopeOf());
        const at = list.indexOf(active);
        const target = list.slice(at + 1).find((x) => !nav || !nav.contains(x));
        if (target) { e.preventDefault(); go(target); }
      }
    }
    return;
  }
  if (!dir || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  // A date box left with Esc must never change its date with the arrows, even when there is nowhere to move
  if (active?.hasAttribute(FREE)) e.preventDefault();
  const nothingFocused = !active || active === document.body || active === document.documentElement;

  if (!nothingFocused) {
    if (active!.closest('[data-arrow-nav="off"]')) return;
    if (!canLeave(active!, dir)) return;
  }

  const scope = scopeOf();
  const list = focusables(scope);
  if (!list.length) return;

  // Nothing focused yet: start at the first box you can see (↓ →) or the last one (↑ ←) – no jump to the top of the page
  if (nothingFocused || !list.includes(active!)) {
    const onScreen = list.filter((x) => { const b = x.getBoundingClientRect(); return b.bottom > 0 && b.top < window.innerHeight; });
    const pool = onScreen.length ? onScreen : list;
    e.preventDefault();
    go(dir === 'down' || dir === 'right' ? pool[0] : pool[pool.length - 1]);
    return;
  }

  const r = active!.getBoundingClientRect();
  const others = list.filter((x) => x !== active);
  const i = pickNext(r, dir, others.map((x) => x.getBoundingClientRect()));
  if (i >= 0) { e.preventDefault(); go(others[i]); return; }

  // Nothing further that way: ← → continue in reading order (end of a row → start of the next); ↑ ↓ let the page scroll
  if (dir === 'left' || dir === 'right') {
    const at = list.indexOf(active!);
    const next = list[at + (dir === 'right' ? 1 : -1)];
    if (next) { e.preventDefault(); go(next); }
    else {
      e.preventDefault();
      go(dir === 'right' ? list[0] : list[list.length - 1]);
    }
  } else if (others.length) {
    // At the top or bottom edge, wrap to the opposite edge in the closest column.
    const fromX = (r.left + r.right) / 2;
    const boxes = others.map((x) => ({ x, box: x.getBoundingClientRect() }));
    const edge = dir === 'down'
      ? Math.min(...boxes.map(({ box }) => box.top))
      : Math.max(...boxes.map(({ box }) => box.bottom));
    const wrapped = boxes
      .filter(({ box }) => dir === 'down' ? box.top === edge : box.bottom === edge)
      .sort((a, b) => Math.abs((a.box.left + a.box.right) / 2 - fromX) - Math.abs((b.box.left + b.box.right) / 2 - fromX))[0]?.x;
    if (wrapped) { e.preventDefault(); go(wrapped); }
  }
}

const UPPERCASE_SKIP_TYPES = new Set(['password', 'hidden', 'date', 'month', 'week', 'time', 'datetime-local', 'number', 'range', 'color', 'file', 'checkbox', 'radio']);

function onInputCapture(e: Event) {
  if ((e as InputEvent).isComposing) return;
  const el = e.target;
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
  if (el.readOnly || el.disabled || el.closest('[data-uppercase="off"]')) return;
  if (el instanceof HTMLInputElement && UPPERCASE_SKIP_TYPES.has(el.type)) return;
  const up = el.value.toUpperCase();
  if (el.value === up) return;
  const s = el.selectionStart;
  const end = el.selectionEnd;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, up);
  else el.value = up;
  if (s != null && end != null) {
    try { el.setSelectionRange(s, end); } catch { /* some input types disallow selection */ }
  }
}

/** Keep Tab navigation inside the top-most open window, including nested dialogs. */
function trapModalTab(e: KeyboardEvent) {
  if (e.key !== 'Tab' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  const modal = topModal();
  if (!modal) return;
  const list = focusables(modal);
  if (!list.length) {
    e.preventDefault();
    return;
  }
  const active = document.activeElement as HTMLElement | null;
  const at = active ? list.indexOf(active) : -1;
  if (at < 0) {
    e.preventDefault();
    go(e.shiftKey ? list[list.length - 1] : list[0]);
  } else if (e.shiftKey && at === 0) {
    e.preventDefault();
    go(list[list.length - 1]);
  } else if (!e.shiftKey && at === list.length - 1) {
    e.preventDefault();
    go(list[0]);
  }
}

let installed = false;
/** Turn on arrow-key navigation (and uppercase text entry) for the page. Returns a function that turns it off. */
export function installArrowNavigation(): () => void {
  if (installed) return () => {};
  installed = true;
  document.addEventListener('keydown', trapModalTab, true);
  // Bubble phase on document: runs after the app's own key handlers, so e.defaultPrevented tells us they used the key
  document.addEventListener('keydown', onKeyDown);
  // Capture phase on document: converts typed letters to UPPERCASE before React's onChange reads e.target.value
  document.addEventListener('input', onInputCapture, true);
  // Leaving a date box (click elsewhere, Tab, arrows) ends the "left with Esc" state
  const clear = (e: FocusEvent) => { (e.target as HTMLElement | null)?.removeAttribute?.(FREE); };
  document.addEventListener('focusout', clear);
  return () => {
    document.removeEventListener('keydown', trapModalTab, true);
    document.removeEventListener('keydown', onKeyDown);
    document.removeEventListener('input', onInputCapture, true);
    document.removeEventListener('focusout', clear);
    installed = false;
  };
}
