import { describe, expect, it } from 'vitest';
import { pickNext, type Box } from '../src/web/arrowNav.js';

const box = (left: number, top: number, w = 100, h = 30): Box => ({ left, top, right: left + w, bottom: top + h });

describe('Arrow keys pick the nearest box in that direction', () => {
  // A two-column form:   [A] [B]
  //                      [C] [D]
  //                      [  E (wide)  ]
  const A = box(0, 0, 200), B = box(220, 0, 200), C = box(0, 50, 200), D = box(220, 50, 200), E = box(0, 100, 420);
  const all = [A, B, C, D, E];
  const pick = (from: Box, dir: Parameters<typeof pickNext>[1]) => {
    const others = all.filter((x) => x !== from);
    const i = pickNext(from, dir, others);
    return i < 0 ? null : others[i];
  };

  it('moves right / left within the same row', () => {
    expect(pick(A, 'right')).toBe(B);
    expect(pick(B, 'left')).toBe(A);
    expect(pick(C, 'right')).toBe(D);
  });

  it('moves down / up within the same column', () => {
    expect(pick(A, 'down')).toBe(C);
    expect(pick(B, 'down')).toBe(D);
    expect(pick(D, 'up')).toBe(B);
    expect(pick(C, 'down')).toBe(E);
    expect(pick(D, 'down')).toBe(E);
  });

  it('going up from a wide box picks the box straight above its middle-ish, not something far away', () => {
    const r = pick(E, 'up');
    expect([C, D]).toContain(r);
  });

  it('returns nothing when there is no box that way', () => {
    expect(pick(A, 'up')).toBeNull();
    expect(pick(A, 'left')).toBeNull();
    expect(pick(B, 'right')).toBeNull();
    expect(pick(E, 'down')).toBeNull();
  });

  it('prefers a box in the same row even if one in another row is closer', () => {
    // [X]          [Y]     ← Y is far but in the same row
    //     [Z]              ← Z is nearer but one row down
    const X = box(0, 0), Y = box(400, 0), Z = box(120, 40);
    const i = pickNext(X, 'right', [Y, Z]);
    expect(i).toBe(0);
  });

  it('a row of tabs: right always goes to the next tab', () => {
    const tabs = [box(0, 0, 80), box(90, 0, 80), box(180, 0, 80), box(270, 0, 80)];
    expect(pickNext(tabs[1], 'right', [tabs[0], tabs[2], tabs[3]])).toBe(1); // tabs[2]
    expect(pickNext(tabs[1], 'left', [tabs[0], tabs[2], tabs[3]])).toBe(0);  // tabs[0]
  });

  it('a bill grid: down goes to the same column on the next row', () => {
    // row 1: qty(200) rate(300)   row 2: qty(200) rate(300)
    const q1 = box(200, 0, 80), r1 = box(300, 0, 80), q2 = box(200, 40, 80), r2 = box(300, 40, 80);
    expect(pickNext(r1, 'down', [q1, q2, r2])).toBe(2); // r2
    expect(pickNext(q2, 'up', [q1, r1, r2])).toBe(0);   // q1
  });
});
