import { leaveDateField, topModal } from './arrowNav';

/**
 * Esc = Back.
 *
 * Pressing Esc does what the screen's Back button does (any button marked data-esc-back):
 * vendor form → vendor list, quotation form → quotation list, a Settings page → Settings.
 *
 * In a date / time box the first Esc leaves the box (it stays highlighted and ↑ ↓ ← → move on instead of changing the date);
 * the next Esc is Back. Typing in the box again edits the date as usual.
 *
 * Esc keeps its own job first – it does nothing here when:
 *  • a pop-up window is open (Esc closes that window, as before)
 *  • a drop-down panel is open (marked data-esc-layer: the account menu, notifications) – Esc closes it
 *  • the screen already used the key (e.g. closing the product suggestion list)
 *  • there is no Back button on the screen
 */
function visible(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return false;
  const st = getComputedStyle(el);
  return st.visibility !== 'hidden' && st.display !== 'none';
}

export function backButton(): HTMLButtonElement | null {
  const list = [...document.querySelectorAll<HTMLButtonElement>('[data-esc-back]')].filter((b) => !b.disabled && visible(b));
  return list[0] ?? null;
}

export function hasEscLayer(): boolean {
  return [...document.querySelectorAll<HTMLElement>('[data-esc-layer]')].some(visible);
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  // In a date / time box: the first Esc only leaves the box (arrows then move on); the next Esc is Back / close.
  // stopPropagation keeps pop-up windows (they listen on window) from closing on this first press.
  if (leaveDateField()) { e.preventDefault(); e.stopPropagation(); return; }
  if (topModal()) return;
  if ([...document.querySelectorAll<HTMLElement>('[data-esc-layer]')].some(visible)) return;
  const back = backButton();
  if (!back) return;
  e.preventDefault();
  back.click();
}

let installed = false;
/** Turn on Esc = Back for the page. Returns a function that turns it off. */
export function installEscBack(): () => void {
  if (installed) return () => {};
  installed = true;
  // Bubble phase on document: runs after the app's own key handlers (they can claim Esc with preventDefault)
  document.addEventListener('keydown', onKeyDown);
  return () => { document.removeEventListener('keydown', onKeyDown); installed = false; };
}
