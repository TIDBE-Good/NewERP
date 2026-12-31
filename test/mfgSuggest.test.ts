import { describe, expect, it } from 'vitest';
import { sizeByPrice, suggestRawMaterials } from '../src/shared/mfgSuggest.js';

const raws = [
  { id: 1, name: 'Polypropylene (PP)', unit: 'KG', category: 'RAW_MATERIAL' },
  { id: 2, name: 'Polyethylene (PE)', unit: 'KG', category: 'RAW_MATERIAL' },
  { id: 3, name: 'Steel', unit: 'KG', category: 'RAW_MATERIAL' },
  { id: 4, name: 'Cold Rolled Steel Sheet (2mm)', unit: 'KG', category: 'RAW_MATERIAL', standard_cost: 85 },
  { id: 5, name: 'Zinc', unit: 'KG', category: 'RAW_MATERIAL' },
  { id: 6, name: 'Vegetable oils', unit: 'LTR', category: 'RAW_MATERIAL' },
  { id: 7, name: 'Caustic soda', unit: 'KG', category: 'RAW_MATERIAL' },
  { id: 8, name: 'Salt', unit: 'KG', category: 'RAW_MATERIAL' },
];
const info = { stock: (id: string) => (id === '4' ? 100 : 0), lastRate: (id: string) => (id === '4' ? 80 : 0) };

describe('built-in raw material suggester', () => {
  it('the last word of the name decides: Soap box is a plastic container, Soap is soap', () => {
    const box = suggestRawMaterials('Soap box', raws, info)!;
    expect(box.reason).toMatch(/container/);
    expect(box.lines.map((l) => [l.product_id, l.share, l.rate, l.estimated])).toEqual([['1', 0.85, 115, true], ['2', 0.15, 110, true]]);
    expect(suggestRawMaterials('Bath Soap', raws, info)!.lines.map((l) => l.product_id)).toEqual(['6', '7', '8']);
  });

  it('prefers the material in stock / already bought, with its purchase rate', () => {
    const s = suggestRawMaterials('Heavy Duty Stator Housing', raws, info)!;
    expect(s.lines[0]).toEqual({ product_id: '4', share: 0.9, rate: 80, estimated: false });
    expect(suggestRawMaterials('Widget', raws, info)).toBeNull();
  });

  it('sizes the quantity from the price to quote less the margin', () => {
    // 100 pcs × ₹25 × 80% = ₹2000; 85% of it on PP at ₹115/kg = 14.783 kg
    expect(sizeByPrice(0.85, 115, 100, 25, 20)).toBe(14.783);
    expect(sizeByPrice(0.85, 0, 100, 25, 20)).toBe(0);
    expect(sizeByPrice(0.85, 115, 100, 0, 20)).toBe(0);
  });
});
