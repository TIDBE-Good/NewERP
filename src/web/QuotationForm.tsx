import React, { useEffect, useState } from 'react';
import { fullAddress } from './states';
import { createPortal } from 'react-dom';
import { FileText, Printer, X } from 'lucide-react';
import { api } from './api';
import { invoiceTypeLabel } from './PurchaseEntry';

const inr = (n: number | null | undefined) =>
  n == null ? '—' : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qtyFmt = (n: number) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const dateFmt = (d?: string | null) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');

const STATUS_CLS: Record<string, string> = {
  DRAFT: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300',
  APPROVED: 'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-800 dark:text-indigo-200',
  CONVERTED: 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-200',
  REJECTED: 'bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-200',
};
const STATUS_LABEL: Record<string, string> = { DRAFT: 'Draft', APPROVED: 'Approved', CONVERTED: 'Converted to PO', REJECTED: 'Rejected' };
const VENDOR_STATUS: Record<string, string> = {
  PENDING_APPROVAL: 'Waiting for manager approval',
  APPROVED: 'Approved – not yet sent',
  REJECTED: 'Rejected',
  ACTIVE: 'Active',
};

/** Quotation form: what rate was quoted for each item, the tax on it, and who the vendor is. Printable. */
export function QuotationFormModal({ quotationId, onClose }: { quotationId: number; onClose: () => void }) {
  const [q, setQ] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api(`/api/quotations/${quotationId}`).then(setQ).catch((e) => setErr(e.message));
  }, [quotationId]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const v = q?.vendor;
  const igst = q?.tax_type === 'IGST';
  // Quotations made with P/O Rate only carry quantity 1 – show the column only for older ones with a real quantity
  const showQty = !!q?.lines?.some((l: any) => Number(l.qty) !== 1);

  return createPortal(
    <div className="print-area fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 print:static print:bg-white dark:print:bg-slate-900 print:p-0" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="my-6 w-full max-w-4xl rounded-xl bg-white dark:bg-slate-900 shadow-xl print:my-0 print:shadow-none">
        {/* Title */}
        <div className="flex items-start justify-between border-b border-slate-200 dark:border-slate-800 px-6 py-4">
          <div>
            <div className="flex items-center gap-2 text-lg font-bold text-slate-900 dark:text-slate-100"><FileText className="h-5 w-5 text-indigo-600 dark:text-indigo-400" /> Quotation {q ? q.number : ''}</div>
            {q && <div className="text-xs text-slate-500 dark:text-slate-400">{q.quote_ref ? `Vendor ref: ${q.quote_ref} · ` : 'Rates agreed with the vendor · '}Date {dateFmt(q.date)}{q.valid_until ? ` · Valid until ${dateFmt(q.valid_until)}` : ''}{q.delivery_days ? ` · Delivery in ${q.delivery_days} days` : ''}{q.invoice_type ? ` · Invoice type: ${invoiceTypeLabel(q.invoice_type)}` : ''}{q.invoice_type === 'CREDIT' && q.credit_days ? ` · Credit period: ${q.credit_days} days` : ''}</div>}
          </div>
          <div className="no-print flex items-center gap-2">
            <button onClick={() => window.print()} className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-sm hover:bg-slate-50 dark:hover:bg-slate-800"><Printer className="h-4 w-4" /> Print</button>
            <button onClick={onClose} className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-700" aria-label="Close"><X className="h-5 w-5" /></button>
          </div>
        </div>

        {err && <div className="mx-6 mt-4 rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-800 dark:text-red-200">{err}</div>}
        {!q && !err && <div className="px-6 py-8 text-sm text-slate-500 dark:text-slate-400">Loading…</div>}

        {q && v && (
          <div className="space-y-5 px-6 py-5">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-slate-500 dark:text-slate-400">Status:</span>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_CLS[q.status] ?? 'bg-slate-100 dark:bg-slate-800'}`}>{STATUS_LABEL[q.status] ?? q.status}</span>
              {q.approved_by && <span className="text-xs text-slate-500 dark:text-slate-400">· approved by {q.approved_by} on {dateFmt(q.approved_at)}</span>}
            </div>

            {/* A. Vendor details */}
            <section>
              <h3 className="mb-2 text-sm font-semibold text-slate-900 dark:text-slate-100">A. Vendor details</h3>
              <table className="w-full text-sm">
                <tbody className="[&_td]:border [&_td]:border-slate-200 [&_td]:px-2 [&_td]:py-1">
                  {[
                    ['Vendor name', v.name, 'Vendor code', v.code],
                    ['GSTIN', v.gstin || 'Unregistered', 'PAN', v.pan || '—'],
                    ['State code', `${v.state_code}${igst ? ' (other state)' : ' (same state)'}`, 'Registration', v.registration_type === 'MANUAL' ? 'Manual entry' : 'Official'],
                    ['Contact person', v.contact_person || '—', 'Phone', v.phone || '—'],
                    ['Email', v.email || '—', 'Vendor status', VENDOR_STATUS[v.status] ?? v.status],
                  ].map((r, i) => (
                    <tr key={i}><td className="w-32 bg-slate-50 dark:bg-slate-800/50 text-xs text-slate-500 dark:text-slate-400">{r[0]}</td><td>{r[1]}</td><td className="w-32 bg-slate-50 dark:bg-slate-800/50 text-xs text-slate-500 dark:text-slate-400">{r[2]}</td><td>{r[3]}</td></tr>
                  ))}
                  <tr><td className="bg-slate-50 dark:bg-slate-800/50 text-xs text-slate-500 dark:text-slate-400">Address</td><td colSpan={3}>{fullAddress(v) || '—'}</td></tr>
                </tbody>
              </table>
            </section>

            {/* B. Items and rates */}
            <section>
              <h3 className="mb-2 text-sm font-semibold text-slate-900 dark:text-slate-100">B. Items & quoted rates</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/50 text-left text-xs text-slate-500 dark:text-slate-400 [&_th]:border [&_th]:border-slate-200 [&_th]:px-2 [&_th]:py-1.5">
                      <th>#</th><th>Item</th><th>HSN</th>{showQty && <th className="text-right">Quantity</th>}<th className="text-right">P/O Rate</th><th className="text-right">Taxable value</th>
                      <th className="text-right">GST %</th>
                      {igst ? <th className="text-right">IGST</th> : <><th className="text-right">CGST</th><th className="text-right">SGST</th></>}
                      <th className="text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="[&_td]:border [&_td]:border-slate-200 [&_td]:px-2 [&_td]:py-1.5">
                    {q.lines.map((l: any, i: number) => (
                      <tr key={l.id}>
                        <td className="text-slate-500 dark:text-slate-400">{i + 1}</td>
                        <td><div className="font-medium">{l.product_name}</div><div className="text-xs text-slate-500 dark:text-slate-400">{l.sku}</div></td>
                        <td>{l.hsn_code}</td>
                        {showQty && <td className="text-right">{qtyFmt(l.qty)} {l.unit}</td>}
                        <td className="text-right font-semibold text-indigo-700 dark:text-indigo-300">{inr(l.unit_rate)}</td>
                        <td className="text-right">{inr(l.taxable)}</td>
                        <td className="text-right">{l.gst_rate}%</td>
                        {igst ? <td className="text-right">{inr(l.igst)}</td> : <><td className="text-right">{inr(l.cgst)}</td><td className="text-right">{inr(l.sgst)}</td></>}
                        <td className="text-right font-medium">{inr(l.line_total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Totals */}
              <div className="mt-3 flex justify-end">
                <table className="w-72 text-sm [&_td]:px-2 [&_td]:py-1">
                  <tbody>
                    <tr><td className="text-slate-500 dark:text-slate-400">Taxable value</td><td className="text-right">{inr(q.totals.taxable)}</td></tr>
                    {igst ? (
                      <tr><td className="text-slate-500 dark:text-slate-400">IGST</td><td className="text-right">{inr(q.totals.igst)}</td></tr>
                    ) : (
                      <>
                        <tr><td className="text-slate-500 dark:text-slate-400">CGST</td><td className="text-right">{inr(q.totals.cgst)}</td></tr>
                        <tr><td className="text-slate-500 dark:text-slate-400">SGST</td><td className="text-right">{inr(q.totals.sgst)}</td></tr>
                      </>
                    )}
                    <tr className="border-t border-slate-300 dark:border-slate-700 text-base font-bold"><td>Total</td><td className="text-right">{inr(q.total_amount)}</td></tr>
                  </tbody>
                </table>
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {igst ? `IGST applies – vendor state ${v.state_code} is different from our state ${q.company_state_code}.` : `CGST + SGST apply – vendor and our company are both in state ${q.company_state_code}.`}
              </p>
            </section>

            {q.notes && (
              <section>
                <h3 className="mb-1 text-sm font-semibold text-slate-900 dark:text-slate-100">Notes</h3>
                <p className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-3 py-2 text-sm">{q.notes}</p>
              </section>
            )}

            {/* C. Purchase orders made from this quotation */}
            <section>
              <h3 className="mb-2 text-sm font-semibold text-slate-900 dark:text-slate-100">C. Purchase orders from this quotation</h3>
              {q.purchase_orders.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-slate-400">No purchase order yet.</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {q.purchase_orders.map((p: any) => (
                    <li key={p.id} className="rounded border border-slate-200 dark:border-slate-800 px-3 py-1.5">
                      <strong>{p.number}</strong> · {dateFmt(p.date)} · {inr(p.total_amount)} · {p.status} · receipt {p.receipt_status}
                    </li>
                  ))}
                </ul>
              )}
            </section>

          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
