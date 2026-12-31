// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installArrowNavigation } from '../src/web/arrowNav.js';

// jsdom has no layout: each element gets its box from data-rect="left,top,width,height"
beforeAll(() => {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const r = (this.getAttribute('data-rect') ?? '0,0,0,0').split(',').map(Number);
    const [left, top, width, height] = r;
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} } as DOMRect;
  };
  Element.prototype.scrollIntoView = function () {};
  installArrowNavigation();
});
beforeEach(() => { document.body.innerHTML = ''; (document.activeElement as HTMLElement | null)?.blur?.(); });

const press = (key: string, opts: KeyboardEventInit = {}) => {
  const target = (document.activeElement as HTMLElement) ?? document.body;
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts });
  target.dispatchEvent(ev);
  return ev;
};
const $ = (id: string) => document.getElementById(id) as HTMLElement;
const focused = () => (document.activeElement as HTMLElement)?.id;

// A two-column form:  a b / c d, then a Save button
const FORM = `
  <input id="a" data-rect="0,0,200,30"><input id="b" data-rect="220,0,200,30">
  <input id="c" data-rect="0,50,200,30"><input id="d" data-rect="220,50,200,30">
  <button id="save" data-rect="0,100,80,30">Save</button>`;

describe('Arrow keys move around the screen', () => {
  it('→ ← ↑ ↓ move between boxes like a grid', () => {
    document.body.innerHTML = FORM;
    $('a').focus();
    press('ArrowRight'); expect(focused()).toBe('b');
    press('ArrowDown'); expect(focused()).toBe('d');
    press('ArrowLeft'); expect(focused()).toBe('c');
    press('ArrowUp'); expect(focused()).toBe('a');
    press('ArrowDown'); press('ArrowDown'); expect(focused()).toBe('save');
  });

  it('← → move the cursor inside typed text, and leave the box only at the start / end', () => {
    document.body.innerHTML = FORM;
    const a = $('a') as HTMLInputElement;
    a.value = 'hello';
    a.focus();
    a.setSelectionRange(2, 2);
    const ev = press('ArrowRight');
    expect(focused()).toBe('a');           // cursor moves inside the text (browser default)
    expect(ev.defaultPrevented).toBe(false);
    a.setSelectionRange(5, 5);
    press('ArrowRight'); expect(focused()).toBe('b');
  });

  it('arriving in a box selects its text, so the next arrow can move on at once', () => {
    document.body.innerHTML = FORM;
    ($('b') as HTMLInputElement).value = '250';
    $('a').focus();
    press('ArrowRight');
    const b = $('b') as HTMLInputElement;
    expect(focused()).toBe('b');
    expect([b.selectionStart, b.selectionEnd]).toEqual([0, 3]);
    press('ArrowLeft'); expect(focused()).toBe('a');
  });

  it('drop-down lists keep ↑ ↓ for choosing; ← → move on', () => {
    document.body.innerHTML = `<select id="s" data-rect="0,0,200,30"><option>1</option><option>2</option></select>
      <input id="x" data-rect="220,0,200,30"><input id="y" data-rect="0,50,200,30">`;
    $('s').focus();
    const ev = press('ArrowDown');
    expect(focused()).toBe('s');
    expect(ev.defaultPrevented).toBe(false);
    press('ArrowRight'); expect(focused()).toBe('x');
  });

  it('skips disabled and hidden boxes', () => {
    document.body.innerHTML = `<input id="a" data-rect="0,0,100,30"><input id="off" disabled data-rect="120,0,100,30">
      <input id="gone" data-rect="0,0,0,0"><input id="pick" tabindex="-1" data-rect="240,0,100,30"><button id="ok" data-rect="360,0,80,30">OK</button>`;
    $('a').focus();
    press('ArrowRight'); expect(focused()).toBe('ok');
  });

  it('stays inside an open pop-up window', () => {
    document.body.innerHTML = `<button id="page" data-rect="0,0,80,30">Page</button>
      <div class="fixed inset-0" data-rect="0,0,1000,800"><div>
        <input id="m1" data-rect="100,100,200,30"><button id="m2" data-rect="320,100,80,30">Close</button>
      </div></div>`;
    $('m1').focus();
    press('ArrowRight'); expect(focused()).toBe('m2');
    press('ArrowLeft'); press('ArrowLeft'); press('ArrowUp');
    expect(focused()).not.toBe('page');
    (document.activeElement as HTMLElement).blur();
    press('ArrowDown'); expect(['m1', 'm2']).toContain(focused()); // nothing focused → starts inside the window
  });

  it('does not touch keys the screen already used, multi-line text, or Shift / Ctrl + arrow', () => {
    document.body.innerHTML = `<input id="combo" role="combobox" aria-expanded="true" data-rect="0,0,200,30">
      <textarea id="t" data-rect="0,50,200,60"></textarea><input id="z" data-rect="0,130,200,30">`;
    const combo = $('combo');
    combo.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') e.preventDefault(); });
    combo.focus();
    press('ArrowDown'); expect(focused()).toBe('combo');     // suggestion list uses ↓ itself
    const ta = $('t') as HTMLTextAreaElement;
    ta.value = 'line 1\nline 2';
    ta.focus();
    ta.setSelectionRange(2, 2);
    press('ArrowDown'); expect(focused()).toBe('t');         // multi-line text keeps its arrows between lines
    ta.setSelectionRange(0, 0);
    press('ArrowUp'); expect(focused()).toBe('combo');       // first line ↑ leaves upward
    $('z').focus();
    press('ArrowUp', { shiftKey: true }); expect(focused()).toBe('z');
    press('ArrowUp', { ctrlKey: true }); expect(focused()).toBe('z');
  });

  it('nothing focused: the first arrow starts at the first item on screen', () => {
    document.body.innerHTML = FORM;
    press('ArrowDown'); expect(focused()).toBe('a');
  });

  it('end of a row: → continues with the first box of the next row', () => {
    document.body.innerHTML = FORM;
    $('b').focus();
    press('ArrowRight'); expect(focused()).toBe('c');
  });

  it('Enter in an input moves to the next input or button in order', () => {
    document.body.innerHTML = `
      <input id="search" data-rect="0,0,150,30">
      <input id="from" type="date" data-rect="160,0,120,30">
      <input id="to" type="date" data-rect="290,0,120,30">
      <button id="billType" type="button" data-rect="420,0,120,30">All</button>`;
    $('search').focus();
    press('Enter'); expect(focused()).toBe('from');
    press('Enter'); expect(focused()).toBe('to');
    press('Enter'); expect(focused()).toBe('billType');
  });

  it('Enter on an active nav tab enters the section, and Enter on a radio skips sibling radios to the next input', () => {
    document.body.innerHTML = `
      <nav>
        <button id="tab1" type="button" aria-current="page" data-rect="0,0,100,30">Vendors</button>
        <button id="tab2" type="button" data-rect="110,0,100,30">Orders</button>
      </nav>
      <button id="create" type="button" data-rect="0,50,200,30">Create new vendor</button>
      <div role="radiogroup">
        <button id="r1" type="button" role="radio" aria-checked="true" data-rect="0,90,100,30">Official</button>
        <button id="r2" type="button" role="radio" aria-checked="false" data-rect="110,90,100,30">Manual</button>
      </div>
      <input id="company" data-rect="0,130,200,30">
      <input id="gstin" data-rect="220,130,200,30">`;
    $('tab1').focus();
    press('Enter'); expect(focused()).toBe('create');
    $('r1').focus();
    press('Enter'); expect(focused()).toBe('company');
    press('Enter'); expect(focused()).toBe('gstin');
  });

  it('converts typed letters to uppercase in text inputs and textareas, leaving passwords untouched', () => {
    document.body.innerHTML = `<input id="txt" type="text"><textarea id="ta"></textarea><input id="pw" type="password">`;
    const txt = $('txt') as HTMLInputElement;
    txt.value = 'abc';
    txt.setSelectionRange(3, 3);
    txt.dispatchEvent(new Event('input', { bubbles: true }));
    expect(txt.value).toBe('ABC');

    const ta = $('ta') as HTMLTextAreaElement;
    ta.value = 'need vendor';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    expect(ta.value).toBe('NEED VENDOR');

    const pw = $('pw') as HTMLInputElement;
    pw.value = 'Secret1';
    pw.dispatchEvent(new Event('input', { bubbles: true }));
    expect(pw.value).toBe('Secret1');
  });
});
