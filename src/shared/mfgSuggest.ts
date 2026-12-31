/**
 * Built-in (offline) raw-material suggester for a product that has never been made.
 * 1. The product name decides the raw materials: the rule whose word comes LAST in the name wins
 *    ("Soap box" → box → a container; "Stator housing" → housing → a steel part).
 * 2. The price to quote, less the target margin, is the raw-material budget per unit; it is shared
 *    out between the raw materials and turned into a quantity with each material's rate.
 * Rates: last purchase rate → the product's standard cost → a rough typical market rate (estimate).
 */

export type SuggestProduct = { id: number | string; name: string; unit: string; category: string; standard_cost?: number };
export type Suggested = { product_id: string; share: number; rate: number; estimated: boolean };
export type Suggestion = { reason: string; lines: Suggested[] };

type Rule = { words: RegExp; reason: string; mats: (name: string) => Array<[keyword: string, share: number]> };

const has = (name: string, re: RegExp) => re.test(name);

const RULES: Rule[] = [
  {
    words: /\b(box|boxes|case|container|dish|holder|tray|crate|bucket|tub|bin|jar|lid|cap|basket|stand)\b/,
    reason: 'a container / holder',
    mats: (n) => has(n, /\b(steel|metal|tin|iron)\b/) ? [['steel', 0.9], ['zinc', 0.1]]
      : has(n, /\bglass\b/) ? [['glass', 1]]
      : has(n, /\b(wood|wooden)\b/) ? [['lumber', 0.9], ['plant resins', 0.1]]
      : has(n, /\b(paper|card|carton|cardboard|corrugated)\b/) ? [['wood pulp', 0.9], ['clay', 0.1]]
      : has(n, /\b(bamboo|cane)\b/) ? [['bamboo', 1]]
      : [['polypropylene', 0.85], ['polyethylene', 0.15]],
  },
  { words: /\b(soap|soaps|detergent|shampoo)\b/, reason: 'soap', mats: () => [['vegetable oils', 0.6], ['caustic soda', 0.25], ['salt', 0.15]] },
  { words: /\b(candle|candles)\b/, reason: 'a candle', mats: () => [['beeswax', 0.9], ['cotton', 0.1]] },
  { words: /\b(motor|stator|rotor|coil|transformer|winding|armature)\b/, reason: 'an electrical machine part', mats: () => [['steel', 0.6], ['copper', 0.4]] },
  { words: /\b(housing|frame|bracket|panel|enclosure|chassis|sheet|plate|shaft|gear|bolt|nut|screw|hinge|rod|part)\b/, reason: 'a metal part', mats: () => [['steel', 0.9], ['zinc', 0.1]] },
  { words: /\b(wire|cable|cord)\b/, reason: 'wire / cable', mats: () => [['copper', 0.8], ['polyvinyl chloride', 0.2]] },
  { words: /\b(pipe|pipes|tube|fitting|hose)\b/, reason: 'a pipe', mats: (n) => has(n, /\b(steel|metal|iron)\b/) ? [['steel', 1]] : [['polyvinyl chloride', 1]] },
  { words: /\b(bottle|bottles)\b/, reason: 'a bottle', mats: (n) => has(n, /\bglass\b/) ? [['sand', 0.75], ['limestone', 0.25]] : [['pet', 1]] },
  { words: /\b(bag|bags|sack|sacks|pouch)\b/, reason: 'a bag', mats: (n) => has(n, /\bjute\b/) ? [['jute', 1]] : has(n, /\bcotton|cloth\b/) ? [['cotton', 1]] : has(n, /\bleather\b/) ? [['leather', 0.85], ['natural rubber', 0.15]] : [['polypropylene', 1]] },
  { words: /\b(shirt|t-shirt|tshirt|cloth|fabric|garment|towel|yarn|thread|saree|dress|kurta)\b/, reason: 'textile', mats: (n) => has(n, /\b(silk)\b/) ? [['silk', 1]] : has(n, /\b(wool|woollen|woolen)\b/) ? [['wool', 1]] : [['cotton', 0.9], ['nylon', 0.1]] },
  { words: /\b(rope|twine)\b/, reason: 'a rope', mats: () => [['jute', 0.6], ['sisal', 0.4]] },
  { words: /\b(mat|doormat|mattress)\b/, reason: 'a mat', mats: () => [['coir', 0.9], ['natural rubber', 0.1]] },
  { words: /\b(tyre|tire|gasket|seal|rubber|glove|gloves)\b/, reason: 'a rubber item', mats: () => [['natural rubber', 0.7], ['coal', 0.25], ['sulfur', 0.05]] },
  { words: /\b(chair|table|door|cabinet|shelf|bed|desk|furniture|cupboard|almirah)\b/, reason: 'furniture', mats: (n) => has(n, /\b(steel|metal|iron)\b/) ? [['steel', 1]] : [['lumber', 0.8], ['steel', 0.15], ['plant resins', 0.05]] },
  { words: /\b(brick|bricks|tile|tiles|pot|pots|pottery)\b/, reason: 'clay ware', mats: () => [['clay', 0.85], ['sand', 0.15]] },
  { words: /\b(concrete|block|blocks|cement|mortar)\b/, reason: 'concrete', mats: () => [['sand', 0.5], ['gravel', 0.3], ['limestone', 0.2]] },
  { words: /\b(glass|mirror|window)\b/, reason: 'glass', mats: () => [['sand', 0.7], ['limestone', 0.2], ['high-purity quartz', 0.1]] },
  { words: /\b(paper|notebook|carton|envelope|book)\b/, reason: 'paper', mats: () => [['wood pulp', 0.9], ['clay', 0.1]] },
  { words: /\b(shoe|shoes|belt|wallet|purse|sandal|chappal)\b/, reason: 'leather goods', mats: () => [['leather', 0.85], ['natural rubber', 0.15]] },
  { words: /\b(ring|chain|necklace|bangle|jewellery|jewelry|earring)\b/, reason: 'jewellery', mats: (n) => has(n, /\bsilver\b/) ? [['silver', 1]] : [['gold', 0.9], ['silver', 0.1]] },
  { words: /\b(battery|batteries|cell)\b/, reason: 'a battery', mats: () => [['lithium', 0.3], ['graphite', 0.3], ['nickel', 0.2], ['cobalt', 0.2]] },
  { words: /\b(curd|paneer|ghee|butter|cheese|yogurt|milk)\b/, reason: 'a dairy product', mats: () => [['raw milk', 1]] },
  { words: /\b(flour|atta|bread|biscuit|biscuits|cake|rusk)\b/, reason: 'a bakery / flour product', mats: () => [['grains', 0.8], ['sugarcane', 0.1], ['vegetable oils', 0.1]] },
  { words: /\b(sugar|jaggery|gur)\b/, reason: 'sugar', mats: () => [['sugarcane', 1]] },
  { words: /\b(plastic|moulded|molded)\b/, reason: 'a plastic item', mats: () => [['polypropylene', 0.7], ['polyethylene', 0.3]] },
];

/** Rough typical rates (₹ per the material's unit) – only used until the material is bought. */
const TYPICAL: Record<string, number> = {
  'iron ore': 8, bauxite: 5, copper: 850, gold: 12000, silver: 150, lithium: 1500, cobalt: 3000, nickel: 1500, zinc: 280,
  'rare earth elements': 5000, 'crude oil': 50, 'natural gas': 45, coal: 10, sand: 2, 'high-purity quartz': 50, clay: 3,
  limestone: 3, gravel: 1.5, granite: 15, marble: 20, graphite: 150, salt: 10, timber: 2000, logs: 1200, lumber: 2500,
  'wood pulp': 70, cork: 400, bamboo: 80, cotton: 160, jute: 60, hemp: 250, flax: 300, sisal: 120, coir: 40, grains: 30,
  sugarcane: 4, 'natural rubber': 190, 'plant resins': 150, 'vegetable oils': 140, wool: 400, silk: 4500, leather: 120,
  cashmere: 15000, alpaca: 8000, mohair: 6000, 'feathers / down': 1500, 'raw milk': 55, meat: 350, eggs: 7, bones: 20,
  beeswax: 600, 'polyethylene (pe)': 110, 'polypropylene (pp)': 115, 'polyvinyl chloride (pvc)': 95, polystyrene: 130,
  pet: 120, nylon: 300, sulfur: 25, chlorine: 30, ammonia: 50, 'caustic soda': 55, 'industrial solvents': 90, steel: 65,
  glass: 40, 'recycled secondary materials': 30,
};
export const typicalRate = (name: string) => TYPICAL[name.trim().toLowerCase()] ?? 0;

const words = (s: string) => s.toLowerCase().replace(/[()]/g, ' ');

/**
 * Raw materials for a product name, from the raw-material master.
 * A keyword is matched to the material whose name contains it – one in stock first, then one already bought.
 */
export function suggestRawMaterials(
  productName: string,
  raws: SuggestProduct[],
  info: { stock: (id: string) => number; lastRate: (id: string) => number },
): Suggestion | null {
  const name = words(productName);
  let best: { rule: Rule; at: number } | null = null;
  for (const rule of RULES) {
    const re = new RegExp(rule.words.source, 'g');
    let m: RegExpExecArray | null;
    let at = -1;
    while ((m = re.exec(name))) at = m.index;
    if (at >= 0 && (!best || at > best.at)) best = { rule, at };
  }
  if (!best) return null;
  const lines: Suggested[] = [];
  for (const [kw, share] of best.rule.mats(name)) {
    const re = new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
    const cands = raws.filter((p) => re.test(words(p.name)) && !lines.some((l) => l.product_id === String(p.id)));
    if (!cands.length) continue;
    const score = (p: SuggestProduct) => (info.stock(String(p.id)) > 0 ? 2 : 0) + (info.lastRate(String(p.id)) > 0 ? 1 : 0);
    const p = [...cands].sort((a, b) => score(b) - score(a) || a.name.length - b.name.length)[0];
    const bought = info.lastRate(String(p.id)) || p.standard_cost || 0;
    const rate = bought || typicalRate(p.name);
    lines.push({ product_id: String(p.id), share, rate, estimated: !bought });
  }
  if (!lines.length) return null;
  // shares of the materials found add up to 1
  const total = lines.reduce((s, l) => s + l.share, 0);
  return { reason: best.rule.reason, lines: lines.map((l) => ({ ...l, share: Math.round((l.share / total) * 1e6) / 1e6 })) };
}

/** Quantity of a material so its cost = its share of (price × (1 − margin)) × quantity to make. */
export function sizeByPrice(share: number, rate: number, qtyToMake: number, pricePerUnit: number, marginPct: number): number {
  if (!(rate > 0) || !(qtyToMake > 0) || !(pricePerUnit > 0)) return 0;
  const budget = pricePerUnit * (1 - Math.min(Math.max(marginPct, 0), 95) / 100) * qtyToMake;
  return Math.round(((share * budget) / rate) * 1000) / 1000;
}
