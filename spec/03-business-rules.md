# Appendix B — Business Rules

Companion to `01-master-prompt.md`. These rules define how documents turn into stock, tax and accounting effects. Implement them in `apps/api/src/core/` as pure, unit-tested services; modules call them, never re-implement them.

## B.1 The posting pipeline

Every postable document goes through one service: `PostingService.post(docType, docId, userId, idempotencyKey)`.

```
1. Load document + lines (FOR UPDATE)
2. Permission check  (doc_type.post, scope)
3. Run checkpoints    → if any FAILED: abort; if REQUIRES_APPROVAL and no approved request: create request, abort with 202
4. Resolve period     → reject if fiscal period LOCKED
5. Assign number      (lock number_series row, increment)
6. Compute tax        (TaxEngine)        → document_tax_lines
7. Compute cost       (CostingEngine)    → unit_cost per outgoing line
8. Stock effects      (StockService)     → stock_movements + stock_balances (+ fifo_layers / product_cost)
9. Ledger effects     (JournalBuilder)   → journal_entries + journal_lines from posting_rules
10. Party balances    → outstanding / allocations
11. Status → POSTED, snapshot customer/supplier details, audit log, notifications (after commit, via outbox)
COMMIT (all or nothing)
```

Cancellation/reversal uses the same pipeline with `reversal_of_id` set: it creates opposite stock movements at the **original** cost and opposite journal lines, then marks the original `CANCELLED`. It never edits the original rows.

Side effects outside the DB (emails, WhatsApp links, AI summaries) go through an **outbox table** processed after commit, so a failed email can never roll back or duplicate a posting.

## B.2 Default posting rules (account mapping)

Accounts below are system accounts seeded in the chart of accounts; mapping is editable in `posting_rules`. "Party" means the supplier's or customer's sub-ledger (control account + `party_id`).

| Event | Debit | Credit |
|---|---|---|
| GRN accepted (before bill) | Inventory – RM/FG/Consumables (by product type) at PO rate | GRNI (Goods Received Not Invoiced) |
| Purchase invoice (against GRN) | GRNI (GRN value); Inventory (price variance + capitalised landed charges); Input CGST/SGST/IGST/Cess | Supplier (party) – total |
| Purchase invoice (no GRN, service/expense) | Expense account; Input GST | Supplier |
| Non-capitalised charges | Freight Inward / other expense | Supplier |
| Ineligible ITC | Add tax to inventory/expense cost instead of Input GST | — |
| Reverse charge purchase | Expense/Inventory; Input GST (RCM) | Supplier; Output GST RCM Payable |
| Purchase return + debit note | Supplier | Inventory (at original cost); Input GST reversal; Purchase price difference if any |
| Supplier payment | Supplier | Cash / Bank / UPI clearing (per split) |
| Advance to supplier | Supplier Advances | Cash/Bank |
| Sales invoice | Customer (party) – total | Sales (by product type / branch); Output CGST/SGST/IGST/Cess; Freight Outward income (if charged); Round-off |
| COGS on sale | Cost of Goods Sold | Inventory – FG/Trading at unit cost |
| Customer receipt (split) | Cash / Bank / UPI clearing / Card clearing / Cheques in Hand (per split) | Customer |
| Cheque cleared | Bank | Cheques in Hand |
| Cheque bounced | Customer | Cheques in Hand (+ reverse allocations, raise alert) |
| Sales return + credit note | Sales Returns; Output GST reversal | Customer (or Refund Payable) |
| Stock back from return | Inventory (GOOD) / Damaged Stock (DAMAGED) / Quarantine Stock / Scrap Stock at original cost | COGS |
| Material issue | WIP | Inventory – RM |
| Material return to store | Inventory – RM | WIP |
| Labour/machine/overhead absorption | WIP | Labour Absorbed / Overhead Absorbed |
| Production receipt | Inventory – FG (good output × unit cost) | WIP |
| By-product / scrap output | Scrap/By-product Inventory (at configured value) | WIP |
| Abnormal wastage (above tolerance) | Abnormal Production Loss | WIP |
| Stock adjustment – loss | Stock Adjustment Loss (or Damaged/Theft loss) | Inventory |
| Stock adjustment – gain | Inventory | Stock Adjustment Gain |
| Transfer dispatch / receive (same GSTIN) | Stock in Transit / Inventory (dest) | Inventory (source) / Stock in Transit |
| Opening balances | Party / Inventory / Accounts | Opening Balance Equity |
| Round-off | Round-off account (Dr or Cr) | — |

Rules:
- One journal entry per document event; `UNIQUE(source_type, source_id, voucher_type)` prevents duplicates.
- Every journal line carries `branch_id` so branch-wise P&L works.
- Journal entry date = document posting date; cost and tax dates = document date.

## B.3 Tax engine (GST)

Inputs per line: company/branch state & GSTIN, party GST treatment & state, place of supply, document date, product → tax rate resolution, price mode, quantity, rate, discounts, charges.

1. **Rate resolution:** `tax_rates` row for (product, else product's HSN) with `effective_from <= doc_date < effective_to`. None found → checkpoint FAILED "No tax rate configured for HSN X on date D". Found but `UNVERIFIED` → FAILED or WARNING per setting `tax.unverifiedPolicy` (default FAILED for posting, WARNING for drafts).
2. **Supply type:** `intra` if place-of-supply state == supplying branch state, else `inter`. Exports/SEZ → `inter` (IGST or zero-rated per LUT flag). Unregistered supplier with RCM-notified item → RCM flag (configurable list, not hard-coded).
3. **Line arithmetic (exclusive mode):**
   `gross = qty × rate` → `line_disc = gross × disc% (or flat)` → `taxable = gross − line_disc − bill_disc_share` (bill discount apportioned by value, remainder paisa to the largest line).
   `tax = round(taxable × gst_rate / 100, 2)`; intra: `cgst = round(tax/2, 2)`, `sgst = tax − cgst`; inter: `igst = tax`. Cess: ad-valorem `round(taxable × cess%/100, 2)` + specific `qty × cess_per_unit`.
4. **Inclusive mode:** `taxable = round(gross_after_disc / (1 + gst_rate/100), 2)`, `tax = gross_after_disc − taxable`, then split as above. Ensures printed total equals the shelf price.
5. **Charges** (freight, packing): taxable at the rate configured on the charge; if setting `charges.followMainSupply` is on, at the highest line rate (document this as a configurable assumption; do not hard-code a legal position).
6. **Round-off:** invoice total rounded to nearest rupee by default (`rounding.mode = NEAREST|UP|DOWN|NONE`); difference posted to Round-off account and printed.
7. **Amount in words:** Indian system (Lakh, Crore), "Rupees … and … Paise Only".
8. **Document-level outputs:** HSN summary (HSN, UQC, qty, taxable, each tax) on the invoice when configured; `document_tax_lines` written at posting with period `YYYY-MM`.
9. **GSTIN:** regex `^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`, state code within the valid list, mod-36 checksum on the 15th character. PAN embedded in GSTIN (chars 3–12) must match party PAN if both given.
10. **Credit/debit notes** reference the original invoice number and date and reverse tax at the original rates.
11. **Nothing in the code base contains a literal GST percentage** outside test fixtures. A lint rule or unit test greps for this.

## B.4 Costing engine

**Moving weighted average (default)**, per product per warehouse (setting: per company instead):
- On receipt: `new_avg = (old_qty × old_avg + in_qty × in_cost) / (old_qty + in_qty)`; if old_qty ≤ 0, `new_avg = in_cost`.
- Issues/sales take `unit_cost = current avg` at posting time, stored on the movement and line (`unit_cost_at_sale`).
- Returns from customers come back at the original line's `unit_cost_at_sale`; purchase returns go out at the original receipt cost.
- Landed cost: capitalised charges apportioned to lines (by value default) and added to `in_cost`. If the bill arrives after stock was partly consumed, the variance is split: remaining-stock share → inventory (revalues avg), consumed share → COGS/WIP "Purchase price variance".

**FIFO (if enabled):** each receipt creates a `fifo_layer`; issues consume oldest layers first (or the specific batch when batch-tracked), unit cost = weighted cost of layers consumed.

**Manufacturing cost:**
```
material_cost  = Σ issued value − Σ value returned to store
conversion     = labour + machine + overhead (actual entered, or BOM standard if setting = STANDARD)
byproduct_val  = Σ by-product qty × configured value
normal_waste   = within BOM expected_wastage_pct → absorbed (no separate entry)
abnormal_waste = (actual wastage − allowed) × avg material cost → Abnormal Production Loss
fg_total_cost  = material_cost + conversion − byproduct_val − abnormal_waste
fg_unit_cost   = round(fg_total_cost / good_output_qty, 4)
```
Rounding residue from `fg_unit_cost` goes to the last receipt so that WIP for a closed order nets to exactly 0.00.

**Worked example (test fixture):** issue 10 kg RM @ ₹200 = ₹2,000; labour ₹375; overhead ₹125; good output 25; consumption 9.5 kg + wastage 0.5 kg (5%, within tolerance) → FG unit cost ₹100.0000; WIP balance 0.00.

## B.5 Pricing & margin protection

Price resolution order for a sales line: customer-specific price → customer's price list → branch price list → product selling price (by sale type: retail/wholesale). MRP is a hard ceiling for inclusive retail price (setting).

Checks per line (results feed the checkpoint panel):
| Check | Condition | Default policy |
|---|---|---|
| Below minimum selling price | `net_rate < min_selling_price` | REQUIRES_APPROVAL |
| Below cost | `net_rate (ex-tax) < unit_cost` | REQUIRES_APPROVAL (option: BLOCK) |
| Below minimum margin | `(net − cost)/net < min_margin_pct` | REQUIRES_APPROVAL |
| Discount above max | `disc% > max_discount_pct` (product, else role limit) | REQUIRES_APPROVAL |
| Above MRP | `inclusive_rate > mrp` | FAILED |

Users without `finance.cost.view` see only "Needs approval: price rule" — never the cost. Every price/MRP/min-price change writes `price_history` and an audit row.

## B.6 Checkpoints

A checkpoint is `{ code, module, severity: PASSED|WARNING|FAILED|REQUIRES_APPROVAL, message, data }`. Checkpoints are registered per document type, run on every save of a draft (for live feedback) and again inside the posting transaction (authoritative). Results are stored in `checkpoint_results` and shown in a footer panel with plain-language messages and a "fix" link.

| Module | Checkpoints |
|---|---|
| Purchase | supplier active; supplier GSTIN format/state; product active; HSN present; tax rate found & verified; tax type matches place of supply; qty > 0; unit has conversion; rate > 0 and within ±X% of last rate (WARNING); discount within limit; duplicate supplier invoice no. in FY; PO exists/open (if required); qty billed ≤ qty received + tolerance; rate vs PO within tolerance; amount > approval threshold |
| Inventory | product/warehouse/location active; batch required & valid; serials count = qty; serials not already in stock/sold; conversion valid & whole-unit rule; available (qty − reserved) ≥ requested; negative-stock policy; expired batch; adjustment requires approval; transfer source ≠ destination; transfer received ≤ sent |
| Manufacturing | BOM exists & active; BOM version matches order; inputs available or reserved; issue ≤ required + tolerance; consumption + wastage + return = issued; wastage within tolerance (else WARNING + abnormal loss); output > 0; QC passed for mandatory params; FG HSN/tax verified independently; cost computed & WIP nets to 0 at close |
| Sales | customer active; credit limit (outstanding + this + open orders); overdue invoices > N days; product active & sellable type; stock available; price/margin/discount rules (B.5); tax rate verified; place of supply set; totals recompute equal stored totals; duplicate idempotency key; B2B requires valid GSTIN |
| Returns | original invoice posted; within return window; qty ≤ invoiced − returned; batch/serial belongs to original; condition chosen; credit note value ≤ original line value |
| Finance | mode valid; account active and of right kind; reference present for UPI/bank/cheque; amount > 0; allocation ≤ outstanding; duplicate payment (party + amount + reference within N days); cash account would go negative (WARNING/FAILED per setting); journal balanced; period open |

## B.7 Approval engine defaults (all editable)

| Rule | Default |
|---|---|
| Purchase order total > ₹1,00,000 | Purchase Manager; > ₹5,00,000 adds Owner |
| New supplier | Purchase Manager verifies before first PO |
| Stock adjustment (any) | Inventory Manager; value > ₹25,000 adds Owner |
| Below-margin / below-min-price sale | Sales Manager |
| Discount > product/role limit | Sales Manager |
| Credit limit override | Sales Manager + Accountant |
| Payment out > ₹50,000 | Accountant → Owner |
| Production completion | QC approval by Manufacturing Manager |
| Cancellation of any posted financial document | Accountant (+ Owner if > ₹1,00,000) |
| Period reopen | Owner |

Self-approval disabled by default. Approval requests expire after a configurable time. Approving re-runs checkpoints; if data changed since request, the approval is void.

## B.8 Alerts

Generated by posting hooks (immediate) or scheduled jobs (hourly/daily):
low stock, out of stock, reorder required, PO overdue, supplier delivery overdue, customer payment overdue, supplier payment due (next 7 days), credit limit exceeded attempt, negative stock attempt, inventory mismatch (reconciliation), batch expiring (30/15/7 days), manufacturing delay (past planned end), QC failure, below-margin sale (approved or attempted), excess discount, pending approval, suspicious activity (failed logins, exports out of hours, bulk deletions attempted), duplicate invoice attempt, unusual transaction (rule-based in v1, AI-scored in Phase 8).

Each alert: type, priority, target users by role/scope, link to the record, dedup key (don't spam the same alert), read/unread, optional email.

## B.9 Numbering

- Series per (company, branch?, doc type, FY), format e.g. `INV/BLR/26-27/000123`.
- Drafts show "Draft"; the number is taken only inside the posting transaction from a locked series row, so numbers are gap-free and sequential per series.
- Cancelled documents keep their number (marked CANCELLED); numbers are never reused.
- Changing a series format mid-year applies only to future documents.

## B.10 AI guardrails (Phase 8)

- AI uses an allow-list of tool functions; each declares the permission it needs and runs with the caller's session. No free-form SQL or direct DB access.
- Write intents return a **draft** + checkpoint results; posting requires a human click on Confirm by a user with the post permission.
- Every response that states a number links to the records or report it came from.
- External information (market prices, supplier discovery) only from a configured provider; stored in `external_facts` with source URL, retrieval date, confidence and `UNVERIFIED` status; shown with a visible "Unverified external data" badge. If unavailable: "No reliable market data found" — never an estimate presented as fact.
- PII and cost data are excluded from AI context for users lacking the permission.
- All calls logged in `ai_activity_logs`; admins can disable AI per role or entirely.
- OCR/voice extraction always shows field-level confidence and the source image/transcript next to the editable fields.
