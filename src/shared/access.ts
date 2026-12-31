/**
 * Tabs (modules) an employee login can be given. The Owner / Admin ticks these when creating the login;
 * the screen shows only the ticked tabs and the server refuses work in the others.
 */
export const ACCESS_TABS = [
  { id: 'stage1', label: 'Buying', sub: 'Vendors, quotations, purchase orders, purchase bills, credit notes, supplier payments' },
  { id: 'stage2', label: 'Receiving goods', sub: 'Check in deliveries' },
  { id: 'stage3', label: 'Production', sub: 'Production bills – raw materials used, product made' },
  { id: 'stage4', label: 'Stock control', sub: 'Current stock, moving stock, vendor returns' },
  { id: 'sales', label: 'Sales', sub: 'Customers, sales invoices, estimates, debit notes' },
  { id: 'reports', label: 'Reports', sub: 'Ledgers, statements, stock, production, GST, daily work' },
  { id: 'whatsapp', label: 'WhatsApp settings', sub: 'Link their own WhatsApp by scanning a QR code (in Settings)' },
] as const;

export type AccessTab = (typeof ACCESS_TABS)[number]['id'];
export const ACCESS_TAB_IDS = ACCESS_TABS.map((t) => t.id) as AccessTab[];
export const accessLabel = (id: string) => ACCESS_TABS.find((t) => t.id === id)?.label ?? id;

/** Roles an employee login can have. */
export const STAFF_ROLES = ['PURCHASE_MANAGER', 'MANAGER', 'ADMIN'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

/** Which tab a request belongs to. Writes are checked for every tab; reports are checked for reading too. null = open to all. */
export function tabForRequest(method: string, path: string): AccessTab | null {
  const p = path.toLowerCase();
  if (p.startsWith('/api/reports') || p.startsWith('/api/gst')) return 'reports';
  if (p === '/api/whatsapp' || p.startsWith('/api/whatsapp/')) return 'whatsapp'; // reading too: the QR is private
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null;
  const starts = (...xs: string[]) => xs.some((x) => p === x || p.startsWith(`${x}/`));
  if (starts('/api/vendors', '/api/quotations', '/api/purchase-orders', '/api/purchase-entries', '/api/purchase-returns', '/api/supplier-payments')) return 'stage1';
  if (starts('/api/receipts', '/api/grns', '/api/grn-lines', '/api/invoices')) return 'stage2';
  if (starts('/api/manufacturing', '/api/production')) return 'stage3';
  if (starts('/api/stock', '/api/vendor-returns')) return 'stage4';
  if (starts('/api/customers', '/api/sales-invoices', '/api/sales-returns', '/api/sales-estimates')) return 'sales';
  return null;
}
