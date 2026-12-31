import type { Db } from './db.js';
import { itemCodeFor } from './purchaseEntries.js';
import { logAudit } from './workflow.js';

/**
 * Raw materials & feedstocks list (from the owner's sheet "raw_materials_and_feedstocks").
 * Added once to the product master as RAW_MATERIAL, grouped "Main category › Subcategory".
 * HSN is left empty and the rate 0 – fill them in when the material is first bought.
 */
type Item = [name: string, unit: string, note?: string];
const LIST: Array<{ group: string; items: Item[] }> = [
  { group: 'Mined & Earth-Based › Metals & Ores', items: [
    ['Iron ore', 'KG', 'Hematite, magnetite'], ['Bauxite', 'KG', 'Aluminum'], ['Copper', 'KG'], ['Gold', 'GM'], ['Silver', 'GM'],
    ['Lithium', 'KG'], ['Cobalt', 'KG'], ['Nickel', 'KG'], ['Zinc', 'KG'], ['Rare earth elements', 'KG'],
  ] },
  { group: 'Mined & Earth-Based › Fossil Fuels', items: [['Crude oil', 'LTR', 'Petroleum'], ['Natural gas', 'SCM'], ['Coal', 'KG']] },
  { group: 'Mined & Earth-Based › Minerals & Rocks', items: [
    ['Sand', 'KG'], ['High-purity quartz', 'KG'], ['Clay', 'KG'], ['Limestone', 'KG'], ['Gravel', 'KG'],
    ['Granite', 'KG'], ['Marble', 'KG'], ['Graphite', 'KG'], ['Salt', 'KG'],
  ] },
  { group: 'Plant-Based (Agricultural & Forestry) › Wood & Paper', items: [
    ['Timber', 'CFT'], ['Logs', 'CFT'], ['Lumber', 'CFT'], ['Wood pulp', 'KG'], ['Cork', 'KG'], ['Bamboo', 'PCS'],
  ] },
  { group: 'Plant-Based (Agricultural & Forestry) › Natural Fibers', items: [
    ['Cotton', 'KG'], ['Jute', 'KG'], ['Hemp', 'KG'], ['Flax', 'KG', 'Linen'], ['Sisal', 'KG'], ['Coir', 'KG'],
  ] },
  { group: 'Plant-Based (Agricultural & Forestry) › Crops & Extracts', items: [
    ['Grains', 'KG', 'Wheat, corn, rice'], ['Sugarcane', 'KG'], ['Natural rubber', 'KG', 'Latex'], ['Plant resins', 'KG'], ['Vegetable oils', 'LTR'],
  ] },
  { group: 'Animal-Based › Textiles & Hides', items: [
    ['Wool', 'KG'], ['Silk', 'KG'], ['Leather', 'SQFT'], ['Cashmere', 'KG'], ['Alpaca', 'KG'], ['Mohair', 'KG'], ['Feathers / down', 'KG'],
  ] },
  { group: 'Animal-Based › Food & Byproducts', items: [['Raw milk', 'LTR'], ['Meat', 'KG'], ['Eggs', 'PCS'], ['Bones', 'KG'], ['Beeswax', 'KG']] },
  { group: 'Synthetic & Semi-Processed Feedstocks › Plastics & Polymers', items: [
    ['Polyethylene (PE)', 'KG'], ['Polypropylene (PP)', 'KG'], ['Polyvinyl chloride (PVC)', 'KG'], ['Polystyrene', 'KG'], ['PET', 'KG'], ['Nylon', 'KG'],
  ] },
  { group: 'Synthetic & Semi-Processed Feedstocks › Industrial Chemicals', items: [
    ['Sulfur', 'KG'], ['Chlorine', 'KG'], ['Ammonia', 'KG'], ['Caustic soda', 'KG'], ['Industrial solvents', 'LTR'],
  ] },
  { group: 'Synthetic & Semi-Processed Feedstocks › Refined Basics', items: [
    ['Steel', 'KG'], ['Glass', 'KG'], ['Recycled secondary materials', 'KG', 'Scrap metal, cullet, recovered paper'],
  ] },
];

export const RAW_MATERIAL_COUNT = LIST.reduce((s, g) => s + g.items.length, 0);

export function migrateMaterialGroups(db: Db): void {
  const cols = new Set((db.prepare(`PRAGMA table_info(products)`).all() as any[]).map((c) => c.name));
  if (!cols.has('material_group')) db.exec(`ALTER TABLE products ADD COLUMN material_group TEXT NOT NULL DEFAULT ''`);
  if (!cols.has('notes')) db.exec(`ALTER TABLE products ADD COLUMN notes TEXT NOT NULL DEFAULT ''`);
}

/** Adds the list once (products with the same name are kept, only their group is filled in). */
export function seedRawMaterialList(db: Db): number {
  const KEY = 'raw_material_list_v1';
  if (db.prepare(`SELECT 1 FROM admin_settings WHERE key = ?`).get(KEY)) return 0;
  let added = 0;
  const find = db.prepare(`SELECT id, material_group FROM products WHERE lower(name) = lower(?)`);
  const ins = db.prepare(`INSERT INTO products (sku, name, category, unit, hsn_code, gst_rate, standard_cost, reorder_level, purchase_unit, conversion, material_group, notes)
                          VALUES (?, ?, 'RAW_MATERIAL', ?, '', 18, 0, 0, ?, 1, ?, ?)`);
  const setGroup = db.prepare(`UPDATE products SET material_group = ? WHERE id = ? AND material_group = ''`);
  db.exec('BEGIN');
  try {
    for (const g of LIST) {
      for (const [name, unit, note] of g.items) {
        const have = find.get(name) as any;
        if (have) { setGroup.run(g.group, have.id); continue; }
        ins.run(itemCodeFor(db, name), name, unit, unit, g.group, note ?? '');
        added++;
      }
    }
    db.prepare(`INSERT INTO admin_settings (key, value) VALUES (?, ?)`).run(KEY, new Date().toISOString());
    if (added) logAudit(db, 'MASTERS', 'CREATE_PRODUCT', 'product', 0, `${added} raw materials added from the raw materials & feedstocks list.`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return added;
}
