// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installEscBack } from '../src/web/escBack.js';
import { installArrowNavigation } from '../src/web/arrowNav.js';

// jsdom has no layout: an element is "on screen" when it has data-rect="left,top,width,height"
beforeAll(() => {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const [left, top, width, height] = (this.getAttribute('data-rect') ?? '0,0,0,0').split(',').map(Number);
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} } as DOMRect;
  };
  Element.prototype.scrollIntoView = function () {};
  installArrowNavigation();
  installEscBack();
});
beforeEach(() => { document.body.innerHTML = ''; });

const esc = (target: Element = document.activeElement ?? document.body, opts: KeyboardEventInit = {}) => {
  const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...opts });
  target.dispatchEvent(ev);
  return ev;
};
/** A screen with a Back button that counts its clicks */
function screen(extra = '') {
  document.body.innerHTML = `<form><button type="button" id="back" data-esc-back data-rect="0,0,80,30">Back</button>
    <input id="name" data-rect="0,40,200,30"></form>${extra}`;
  let clicks = 0;
  document.getElementById('back')!.addEventListener('click', () => { clicks += 1; });
  return () => clicks;
}

describe('Esc works as the Back button', () => {
  it('Esc presses the Back button – also while typing in a box', () => {
    const clicks = screen();
    const input = document.getElementById('name') as HTMLInputElement;
    input.focus();
    const ev = esc(input);
    expect(clicks()).toBe(1);
    expect(ev.defaultPrevented).toBe(true);
    esc(document.body);
    expect(clicks()).toBe(2);
  });

  it('an open pop-up window gets Esc first (it closes; the screen behind stays)', () => {
    const clicks = screen(`<div class="fixed inset-0" data-rect="0,0,1000,800"><button id="x" data-rect="10,10,40,30">×</button></div>`);
    esc(document.getElementById('x')!);
    expect(clicks()).toBe(0);
  });

  it('an open drop-down menu gets Esc first', () => {
    const clicks = screen(`<div data-esc-layer data-rect="600,0,300,400">Account menu</div>`);
    esc();
    expect(clicks()).toBe(0);
    document.querySelector('[data-esc-layer]')!.setAttribute('data-rect', '0,0,0,0'); // menu closed
    esc();
    expect(clicks()).toBe(1);
  });

  it('leaves Esc alone when the screen already used it, or with Ctrl / Shift', () => {
    const clicks = screen();
    const input = document.getElementById('name')!;
    input.addEventListener('keydown', (e) => e.preventDefault()); // e.g. closing a suggestion list
    esc(input);
    esc(document.body, { shiftKey: true });
    esc(document.body, { ctrlKey: true });
    expect(clicks()).toBe(0);
  });

  it('date box: first Esc leaves the box (arrows move on, the date is not changed), next Esc is Back', () => {
    const clicks = screen(`<input type="date" id="from" data-rect="0,80,150,30"><input type="date" id="to" data-rect="170,80,150,30">`);
    const from = document.getElementById('from') as HTMLInputElement;
    from.focus();
    const arrow = (key: string) => { const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); (document.activeElement as HTMLElement).dispatchEvent(ev); return ev; };

    // while editing, the arrows belong to the date box
    expect(arrow('ArrowRight').defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(from);

    // first Esc: leaves the box, no Back
    const ev = esc(from);
    expect(ev.defaultPrevented).toBe(true);
    expect(clicks()).toBe(0);
    expect(document.activeElement).toBe(from);
    expect(from.hasAttribute('data-arrow-free')).toBe(true);

    // now → moves to the next box; ↓ with nothing below still never changes the date
    expect(arrow('ArrowRight').defaultPrevented).toBe(true);
    expect((document.activeElement as HTMLElement).id).toBe('to');
    expect(from.hasAttribute('data-arrow-free')).toBe(false); // left the box → normal again

    // Esc in the second box, then Esc again = Back
    esc(document.activeElement!);
    expect(clicks()).toBe(0);
    expect(arrow('ArrowDown').defaultPrevented).toBe(true);
    esc(document.activeElement!);
    expect(clicks()).toBe(1);
  });

  it('date box: typing after Esc goes back to editing the date', () => {
    screen(`<input type="date" id="d" data-rect="0,80,150,30">`);
    const d = document.getElementById('d') as HTMLInputElement;
    d.focus();
    esc(d);
    expect(d.hasAttribute('data-arrow-free')).toBe(true);
    d.dispatchEvent(new KeyboardEvent('keydown', { key: '5', bubbles: true, cancelable: true }));
    expect(d.hasAttribute('data-arrow-free')).toBe(false);
  });

  it('date box inside a pop-up: first Esc only leaves the box – the window stays open', () => {
    document.body.innerHTML = `<div class="fixed inset-0" data-rect="0,0,1000,800"><input type="date" id="d" data-rect="10,10,150,30"></div>`;
    let closed = 0;
    const onWin = (e: KeyboardEvent) => { if (e.key === 'Escape') closed += 1; };
    window.addEventListener('keydown', onWin);
    const d = document.getElementById('d')!;
    d.focus();
    esc(d);
    expect(closed).toBe(0);  // window did not close
    esc(d);
    expect(closed).toBe(1);  // second Esc closes it, as before
    window.removeEventListener('keydown', onWin);
  });

  it('does nothing when there is no Back button (or it is hidden / disabled)', () => {
    document.body.innerHTML = `<button id="hidden" data-esc-back data-rect="0,0,0,0">Back</button>
      <button id="off" data-esc-back disabled data-rect="0,0,80,30">Back</button>`;
    let clicked = false;
    document.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { clicked = true; }));
    const ev = esc();
    expect(clicked).toBe(false);
    expect(ev.defaultPrevented).toBe(false);
  });
});
