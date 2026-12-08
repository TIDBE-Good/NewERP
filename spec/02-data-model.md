# Appendix A — Data Model

Companion to `01-master-prompt.md`. Where this file is more specific, it wins. Names are suggestions; keep the relationships, types and constraints.

## A.1 Global conventions

| Concern | Rule |
|---|---|
| Primary keys | `id UUID` (v7 preferred for index locality) |
| Tenancy | `company_id UUID NOT NULL` on every business table; every query filters by it; composite FKs include it where practical. Optional Postgres RLS policy `company_id = current_setting('app.company_id')::uuid` as defence in depth. |
| Branch scope | `branch_id` on documents and stock tables |
| Timestamps | `timestamptz`, stored UTC, displayed Asia/Kolkata |
| Audit columns | `created_at, created_by, updated_at, updated_by` |
| Money | `NUMERIC(18,2)` |
| Rates, unit price, unit cost | `NUMERIC(18,4)` |
| Tax % | `NUMERIC(7,4)` |
| Quantity | `NUMERIC(18,6)` in **base unit**; also keep `entered_qty`, `entered_unit_id`, `conversion_factor` on lines |
| Enums | Postgres enums or check constraints; mirrored in `packages/shared` |
| Status | `status` + `posted_at`, `posted_by`, `cancelled_at`, `cancel_reason`, `reversal_of_id` on all documents |
| Deletes | Masters: `is_active` flag. Transactions: never deleted; posted rows protected by trigger. |
| JSON | `JSONB` only for settings, template config, audit diffs, AI tool traces — never for business amounts |

Document status enum: `DRAFT, PENDING_APPROVAL, APPROVED, REJECTED, POSTED, PARTIALLY_FULFILLED, FULFILLED, CANCELLED, CLOSED`.

## A.2 Organisation & access

```
companies(id, legal_name, trade_name, pan, gstin, gst_reg_type[REGULAR|COMPOSITION|UNREGISTERED|SEZ],
          cin, state_code CHAR(2), country, fy_start_month SMALLINT DEFAULT 4,
          base_currency CHAR(3) DEFAULT 'INR', logo_file_id, settings JSONB)
company_addresses(id, company_id, kind[REGISTERED|BILLING|SHIPPING], line1, line2, city, state_code, pin, country)
company_bank_accounts(id, company_id, bank_name, account_name, account_no_masked, ifsc, upi_id, qr_file_id, ledger_account_id)
branches(id, company_id, code, name, gstin NULL, state_code, address JSONB, is_active)
warehouses(id, company_id, branch_id, code, name, is_active)
locations(id, company_id, warehouse_id, code, kind[SELLABLE|QUARANTINE|DAMAGED|SCRAP|WIP|IN_TRANSIT|RECEIVING],
          parent_id NULL, is_active)          -- rack/bin hierarchy
fiscal_years(id, company_id, start_date, end_date, status[OPEN|CLOSED])
fiscal_periods(id, company_id, fiscal_year_id, start_date, end_date, status[OPEN|LOCKED])

users(id, email CITEXT UNIQUE, password_hash, mfa_secret_enc NULL, mfa_enforced, status[ACTIVE|LOCKED|DISABLED],
      failed_logins, last_login_at)
sessions(id, user_id, company_id, created_at, expires_at, ip, user_agent, revoked_at)
employees(id, company_id, user_id NULL, code, name, phone, email, department, designation, manager_id, joined_on, status)
roles(id, company_id NULL, name, is_template, description)
role_permissions(role_id, permission_key)                         -- 'sales.invoice.approve'
user_roles(id, user_id, company_id, role_id)
user_scopes(id, user_id, company_id, branch_id NULL, warehouse_id NULL)   -- NULL = all
approval_limits(id, company_id, role_id, doc_type, max_amount)
```

Permission keys live in one registry in `packages/shared/permissions.ts` (module → resources → actions incl. `view, create, edit, delete, post, approve, cancel, export, cost_view`). Seed role templates from that registry.

## A.3 Master data

```
units(id, company_id, code, name, decimals SMALLINT)              -- PCS, BOX, KG, G, LTR, MTR
product_categories(id, company_id, parent_id, name)
products(id, company_id, sku UNIQUE(company_id,sku), name, type[RAW|SEMI|FINISHED|CONSUMABLE|PACKAGING|SPARE|SERVICE],
         category_id, brand, description, base_unit_id, purchase_unit_id, sales_unit_id, mfg_unit_id,
         hsn_id, track_batch, track_serial, track_expiry, shelf_life_days, whole_units_only,
         mrp, purchase_price, wholesale_price, retail_price, selling_price, min_selling_price, min_margin_pct, max_discount_pct,
         reorder_level, min_stock, max_stock, valuation_method[WAC|FIFO], default_location_id,
         status[ACTIVE|INACTIVE|BLOCKED], tax_verification_status)
product_barcodes(id, product_id, barcode UNIQUE(company_id,barcode), unit_id, is_primary)
product_images(id, product_id, file_id, sort)
unit_conversions(id, company_id, product_id, unit_id, factor_to_base NUMERIC(18,6) CHECK(factor_to_base>0),
                 valid_from, valid_to, UNIQUE(product_id, unit_id, valid_from))

hsn_codes(id, company_id, code, kind[HSN|SAC], description)
tax_rates(id, company_id, hsn_id NULL, product_id NULL, gst_rate, cess_rate, cess_per_unit,
          effective_from, effective_to NULL,
          verification_status[UNVERIFIED|VERIFIED|DISPUTED], verified_by, verified_at, source_note)
   -- resolution order: product-specific → HSN → none (error)

parties(id, company_id, kind[SUPPLIER|CUSTOMER|BOTH], code, name, legal_name, party_type
        [MANUFACTURER|DISTRIBUTOR|WHOLESALER|RETAILER|IMPORTER|INDIVIDUAL|BUSINESS],
        gstin, gstin_status[NONE|FORMAT_VALID|VERIFIED], pan, state_code, gst_treatment
        [REGISTERED|UNREGISTERED|COMPOSITION|SEZ|OVERSEAS|CONSUMER],
        credit_days, credit_limit, opening_balance, opening_balance_type[DR|CR],
        price_list_id, salesperson_id, rating, reliability_score, is_preferred, notes, is_active,
        ledger_account_id)
party_addresses(id, party_id, kind[BILLING|SHIPPING], line1, line2, city, state_code, pin, country, is_default)
party_contacts(id, party_id, name, phone, alt_phone, email, designation)
party_bank_accounts(id, party_id, bank_name, account_no_masked, ifsc, upi_id)

supplier_products(id, company_id, supplier_id, product_id, supplier_sku, last_rate, moq, moq_unit_id,
                  lead_time_days, discount_pct, payment_terms, is_preferred)
price_lists(id, company_id, name, kind[SALES|PURCHASE], branch_id NULL, valid_from, valid_to)
price_list_items(id, price_list_id, product_id, unit_id, price, min_qty)
price_history(id, company_id, product_id, party_id NULL, kind[PURCHASE|SELLING|MRP|COST|MIN_SELLING],
              old_value, new_value, effective_from, source_type, source_id, changed_by)
```

## A.4 Procurement

All documents follow `header + lines`; lines carry `entered_qty, entered_unit_id, conversion_factor, qty_base`.

```
purchase_requisitions(id, company_id, branch_id, number, date, requested_by, status, reason)
purchase_requisition_lines(id, requisition_id, product_id, qty_base, needed_by, suggested_supplier_id)

rfqs(id, company_id, branch_id, number, date, status, requisition_id NULL, due_date)
rfq_suppliers(id, rfq_id, supplier_id, sent_at, channel[EMAIL|WHATSAPP|PRINT])
rfq_lines(id, rfq_id, product_id, qty_base, ...)

supplier_quotations(id, company_id, rfq_id NULL, supplier_id, number, quote_ref, date, valid_until,
                    freight, other_charges, payment_terms, delivery_days, status, file_id)
supplier_quotation_lines(id, quotation_id, product_id, rfq_line_id, qty, unit_id, rate, discount_pct,
                         gst_rate, landed_cost_per_base_unit)  -- computed and stored at save

purchase_orders(id, company_id, branch_id, warehouse_id, number, date, supplier_id, quotation_id NULL,
                place_of_supply, expected_date, payment_terms, status, subtotal, tax_total, total)
purchase_order_lines(id, po_id, product_id, qty_base, received_qty_base, billed_qty_base, rate, discount_pct,
                     tax_rate_id, taxable_value, tax_amount, line_total)

grns(id, company_id, branch_id, warehouse_id, number, date, supplier_id, po_id NULL, supplier_dc_no,
     vehicle_no, status[EXPECTED|PARTIAL|RECEIVED|UNDER_INSPECTION|ACCEPTED|REJECTED], posted_at)
grn_lines(id, grn_id, po_line_id NULL, product_id, ordered_qty_base, received_qty_base, accepted_qty_base,
          rejected_qty_base, damaged_qty_base, short_qty_base, excess_qty_base, batch_no, mfg_date, expiry_date,
          location_id, qc_status[PENDING|PASSED|FAILED|NA], unit_cost_provisional)
grn_line_serials(id, grn_line_id, serial_no)

purchase_invoices(id, company_id, branch_id, number, supplier_id, supplier_invoice_no, supplier_invoice_date,
                  place_of_supply, reverse_charge BOOL, po_id NULL, due_date, subtotal, discount_total,
                  freight, other_charges, round_off, tax_total, total, paid_amount, outstanding,
                  status, posted_at, file_id,
                  UNIQUE(company_id, supplier_id, supplier_invoice_no, fiscal_year_id) DEFERRABLE)
purchase_invoice_lines(id, invoice_id, grn_line_id NULL, po_line_id NULL, product_id, qty_base, rate,
                       discount_pct, taxable_value, landed_charge_share, tax_rate_id, line_total)
purchase_invoice_charges(id, invoice_id, kind[FREIGHT|LOADING|INSURANCE|OTHER], amount, tax_rate_id NULL,
                         apportion_by[VALUE|QTY|WEIGHT|NONE], capitalise BOOL)

purchase_returns(id, company_id, branch_id, number, date, supplier_id, purchase_invoice_id, reason, status)
purchase_return_lines(id, return_id, invoice_line_id, product_id, batch_id, qty_base, rate, taxable_value, from_location_id)
debit_notes(id, company_id, number, date, party_id, purchase_return_id NULL, original_invoice_type, original_invoice_id,
            reason, taxable_value, tax_total, total, status)
```

## A.5 Inventory

```
batches(id, company_id, product_id, batch_no, mfg_date, expiry_date, supplier_id NULL, grn_line_id NULL,
        production_receipt_id NULL, UNIQUE(company_id, product_id, batch_no))
serial_numbers(id, company_id, product_id, serial_no, batch_id NULL, status[IN_STOCK|RESERVED|SOLD|RETURNED|SCRAPPED],
               current_location_id, UNIQUE(company_id, product_id, serial_no))

stock_movements(                                  -- APPEND-ONLY. Trigger rejects UPDATE/DELETE.
  id, company_id, branch_id, warehouse_id, location_id, product_id, batch_id NULL, serial_id NULL,
  movement_type[GRN|PURCHASE_RETURN|SALE|SALES_RETURN|TRANSFER_OUT|TRANSFER_IN|ADJUSTMENT_IN|ADJUSTMENT_OUT|
                MATERIAL_ISSUE|PRODUCTION_RECEIPT|SCRAP|WASTAGE|OPENING|LOCATION_MOVE|REVERSAL],
  qty_in, qty_out, entered_qty, entered_unit_id, conversion_factor,
  unit_cost, value_in, value_out,
  balance_qty_after, balance_value_after,        -- per product+warehouse (for ledger display)
  source_type, source_id, source_line_id, reversal_of_id NULL,
  posted_at, posted_by,
  CHECK (qty_in >= 0 AND qty_out >= 0 AND (qty_in = 0) <> (qty_out = 0)))
  INDEX (company_id, product_id, warehouse_id, posted_at)
  INDEX (source_type, source_id)

stock_balances(company_id, product_id, warehouse_id, location_id, batch_id NULL,
               qty, reserved_qty, value,  CHECK(reserved_qty <= qty OR <negative-allowed setting>),
               PRIMARY KEY (company_id, product_id, warehouse_id, location_id, coalesce(batch_id)))
product_cost(company_id, product_id, warehouse_id NULL, avg_cost, last_cost, updated_at)  -- WAC state
fifo_layers(id, company_id, product_id, warehouse_id, batch_id NULL, source_movement_id, qty_remaining, unit_cost)

stock_reservations(id, company_id, product_id, warehouse_id, batch_id NULL, qty_base, source_type, source_id,
                   expires_at, status[ACTIVE|CONSUMED|RELEASED|EXPIRED])
stock_transfers(id, company_id, number, from_warehouse_id, to_warehouse_id, status[DRAFT|DISPATCHED|IN_TRANSIT|RECEIVED|CANCELLED],
                dispatched_at, received_at, is_taxable_supply)
stock_transfer_lines(id, transfer_id, product_id, batch_id, qty_sent_base, qty_received_base, qty_damaged_base)
stock_adjustments(id, company_id, number, warehouse_id, reason[COUNT_DIFF|DAMAGE|EXPIRY|THEFT|FOUND|OPENING|OTHER],
                  status, approval_request_id)
stock_adjustment_lines(id, adjustment_id, product_id, location_id, batch_id, qty_change_base, unit_cost, note)
stock_counts(id, company_id, number, warehouse_id, kind[FULL|CYCLE], scheduled_for, status, freeze_at)
stock_count_lines(id, count_id, product_id, location_id, batch_id, system_qty, counted_qty, variance, counted_by)
```

## A.6 Manufacturing

```
boms(id, company_id, product_id, version INT, is_active, output_qty_base, standard_time_minutes, notes,
     approved_by, approved_at, UNIQUE(company_id, product_id, version))
     -- partial unique index: one is_active=true per product
bom_inputs(id, bom_id, product_id, qty_base, unit_id, expected_wastage_pct, is_optional, substitute_group)
bom_outputs(id, bom_id, product_id, qty_base, kind[BY_PRODUCT|SCRAP], cost_share_pct)
bom_costs(id, bom_id, kind[LABOUR|MACHINE|OVERHEAD|PACKAGING|OTHER], basis[PER_BATCH|PER_UNIT|PER_HOUR], amount, account_id)
bom_qc_params(id, bom_id, name, min_value, max_value, unit, is_mandatory)

production_orders(id, company_id, branch_id, number, product_id, bom_id, bom_version, planned_qty_base,
                  produced_qty_base, rejected_qty_base, source_warehouse_id, wip_location_id, target_location_id,
                  planned_start, planned_end, status[DRAFT|APPROVED|RESERVED|IN_PROGRESS|QC|COMPLETED|CLOSED|CANCELLED])
production_order_materials(id, order_id, product_id, required_qty_base, reserved_qty_base, issued_qty_base,
                           consumed_qty_base, returned_qty_base, wastage_qty_base)
material_issues(id, company_id, number, order_id, date, status, posted_at)
material_issue_lines(id, issue_id, product_id, batch_id, from_location_id, qty_base, unit_cost)
production_costs(id, order_id, kind, amount, account_id, note)
quality_inspections(id, company_id, source_type[GRN|PRODUCTION|SALES_RETURN], source_id, inspected_by, result[PASS|FAIL|PARTIAL],
                    passed_qty_base, failed_qty_base, notes)
quality_inspection_results(id, inspection_id, param_id, value, passed)
production_receipts(id, company_id, number, order_id, date, product_id, batch_id, qty_base, location_id,
                    material_cost, labour_cost, machine_cost, overhead_cost, total_cost, unit_cost, status, posted_at)
batch_genealogy(id, company_id, parent_batch_id, child_batch_id, qty_base, production_order_id)
```

## A.7 Sales

```
sales_quotations(id, company_id, branch_id, number, date, customer_id, valid_until, status, totals...)
sales_quotation_lines(id, quotation_id, product_id, qty_base, unit_id, rate, discount_pct, tax_rate_id, ...)
sales_orders(id, company_id, branch_id, warehouse_id, number, date, customer_id, quotation_id NULL,
             place_of_supply, salesperson_id, status, totals...)
sales_order_lines(id, order_id, product_id, qty_base, delivered_qty_base, invoiced_qty_base, rate, ...)
delivery_challans(id, company_id, number, date, customer_id, sales_order_id NULL, kind[SUPPLY|JOB_WORK|APPROVAL|TRANSFER],
                  vehicle_no, status, posted_at)
delivery_challan_lines(id, challan_id, so_line_id, product_id, batch_id, qty_base, location_id)

sales_invoices(id, company_id, branch_id, warehouse_id, series_id, number, date, kind[TAX_INVOICE|BILL_OF_SUPPLY|RETAIL],
               customer_id, customer_snapshot JSONB,      -- name, GSTIN, addresses frozen at posting
               place_of_supply, supply_type[B2B|B2C_SMALL|B2C_LARGE|EXPORT|SEZ_WITH_PAY|SEZ_WITHOUT_PAY|DEEMED_EXPORT],
               reverse_charge, price_mode[TAX_INCLUSIVE|TAX_EXCLUSIVE], sales_order_id NULL, challan_id NULL,
               salesperson_id, subtotal, discount_total, charges_total, taxable_total, cgst_total, sgst_total,
               igst_total, cess_total, round_off, total, amount_in_words, paid_amount, outstanding, due_date,
               status, posted_at, cancel_reason, template_id, idempotency_key UNIQUE)
sales_invoice_lines(id, invoice_id, so_line_id NULL, challan_line_id NULL, product_id, description, hsn_code,
                    batch_id NULL, qty_base, entered_qty, entered_unit_id, conversion_factor, rate, discount_pct,
                    discount_amount, taxable_value, tax_rate_id, gst_rate, cgst, sgst, igst, cess, line_total,
                    unit_cost_at_sale, margin_amount, margin_pct, approval_request_id NULL)
sales_invoice_charges(id, invoice_id, kind, amount, tax_rate_id NULL)

sales_returns(id, company_id, branch_id, number, date, customer_id, sales_invoice_id, reason, status)
sales_return_lines(id, return_id, invoice_line_id, product_id, batch_id, qty_base,
                   condition[GOOD|DAMAGED|QUARANTINE|SCRAP], to_location_id, rate, taxable_value, tax...)
credit_notes(id, company_id, number, date, party_id, sales_return_id NULL, original_invoice_id, reason
             [RETURN|PRICE_REDUCTION|DISCOUNT|DEFICIENCY|OTHER], taxable_value, cgst, sgst, igst, cess, total, status)
```

## A.8 Payments & accounting

```
payments(id, company_id, branch_id, number, date, direction[IN|OUT], party_id NULL, kind[RECEIPT|PAYMENT|REFUND|ADVANCE],
         total_amount, allocated_amount, unallocated_amount, status[DRAFT|POSTED|REVERSED], idempotency_key UNIQUE, notes)
payment_splits(id, payment_id, mode[CASH|UPI|CARD_DEBIT|CARD_CREDIT|NEFT|RTGS|IMPS|BANK_TRANSFER|CHEQUE|CASH_DEPOSIT|ADJUSTMENT],
               account_id, amount, reference, upi_ref, cheque_no, cheque_date, cheque_status[PENDING|CLEARED|BOUNCED] NULL,
               bank_name)
payment_allocations(id, company_id, payment_id, document_type[SALES_INVOICE|PURCHASE_INVOICE|DEBIT_NOTE|CREDIT_NOTE|OPENING],
                    document_id, amount, allocated_at, reversed_at NULL)

account_groups(id, company_id, parent_id, name, nature[ASSET|LIABILITY|INCOME|EXPENSE|EQUITY])
accounts(id, company_id, code, name, group_id, kind[GENERAL|CASH|BANK|RECEIVABLE|PAYABLE|TAX|INVENTORY|WIP|COGS|...],
         is_system, is_active, party_id NULL)
journal_entries(id, company_id, branch_id, number, date, voucher_type[JOURNAL|SALES|PURCHASE|RECEIPT|PAYMENT|CONTRA|
                CREDIT_NOTE|DEBIT_NOTE|STOCK|MANUFACTURING|REVERSAL|OPENING],
                source_type, source_id, narration, posted_at, posted_by, reversal_of_id NULL,
                UNIQUE(company_id, source_type, source_id, voucher_type) WHERE reversal_of_id IS NULL)  -- no double post
journal_lines(id, entry_id, company_id, account_id, party_id NULL, debit NUMERIC(18,2) DEFAULT 0, credit DEFAULT 0,
              branch_id, cost_center NULL, line_narration,
              CHECK (debit >= 0 AND credit >= 0 AND (debit = 0) <> (credit = 0)))
   -- constraint trigger at commit: SUM(debit) = SUM(credit) per entry
posting_rules(id, company_id, event, line_role, account_id, condition JSONB)  -- configurable account mapping
bank_statements(id, company_id, account_id, imported_at, file_id)
bank_statement_lines(id, statement_id, date, description, debit, credit, reference, matched_journal_line_id NULL)
expenses(id, company_id, number, date, account_id, party_id NULL, amount, tax_rate_id NULL, payment_id NULL, file_id)
```

## A.9 GST records

```
document_tax_lines(id, company_id, doc_type, doc_id, doc_line_id, doc_date, party_id, party_gstin, place_of_supply,
                   supply_type, hsn_code, uqc, qty, taxable_value, gst_rate, cgst, sgst, igst, cess,
                   direction[OUTWARD|INWARD], is_reverse_charge, itc_eligibility[ELIGIBLE|INELIGIBLE|BLOCKED] NULL,
                   period CHAR(7))        -- 'YYYY-MM'; populated at posting, never edited
gst_period_summaries(company_id, gstin, period, ... materialised for reports)
```

## A.10 Platform

```
number_series(id, company_id, branch_id NULL, doc_type, fiscal_year_id, prefix, suffix, padding, next_value,
              reset_policy[FY|NEVER], UNIQUE(company_id, branch_id, doc_type, fiscal_year_id))
document_templates(id, company_id, doc_type, name, config JSONB, is_default)
approval_rules(id, company_id, doc_type, condition JSONB, min_amount, levels JSONB [{level, role_id, any_of}],
               allow_self_approval BOOL, is_active)
approval_requests(id, company_id, rule_id, doc_type, doc_id, reason_code, requested_by, status, current_level, payload JSONB)
approval_steps(id, request_id, level, approver_id, action[APPROVED|REJECTED], comment, acted_at)
checkpoint_results(id, company_id, doc_type, doc_id, run_at, results JSONB)   -- [{code,status,message,data}]
notifications(id, company_id, user_id, type, priority[LOW|NORMAL|HIGH|CRITICAL], title, body, link, read_at, created_at)
files(id, company_id, storage_key, original_name, mime, size, sha256, uploaded_by, scan_status)
document_links(id, file_id, entity_type, entity_id)
audit_logs(id BIGSERIAL, company_id, at, user_id, role_names, ip, user_agent, module, action, entity_type, entity_id,
           old_values JSONB, new_values JSONB, reason, approval_request_id, source[UI|API|AI|SYSTEM|IMPORT],
           related_entity JSONB, prev_hash, hash)          -- append-only; REVOKE UPDATE, DELETE
ai_activity_logs(id, company_id, user_id, module, context JSONB, prompt, tool_calls JSONB, records_accessed JSONB,
                 response, draft_entity_type NULL, draft_entity_id NULL, confirmed_at NULL, model, latency_ms, cost_estimate)
external_facts(id, company_id, kind[SUPPLIER|PRICE|PRODUCT|HSN_INFO], payload JSONB, source_url, source_name,
               retrieved_at, confidence, verification_status, verified_by)
idempotency_keys(key, company_id, user_id, endpoint, response_hash, created_at)
daily_summaries(company_id, branch_id, date, sales, purchases, receipts, payments, gross_profit, ...)  -- dashboard cache
```

## A.11 Immutability & integrity mechanisms

1. `BEFORE UPDATE OR DELETE` triggers on `stock_movements`, `journal_entries`, `journal_lines`, `document_tax_lines`, `audit_logs` raise an exception.
2. Document headers: trigger blocks changes to financial columns once `status = 'POSTED'` (only `paid_amount`, `outstanding`, `status` transitions to CANCELLED are allowed, and only via the posting service role).
3. Deferred constraint trigger on `journal_lines` validates balanced entries at commit.
4. Nightly reconciliation job: recompute `stock_balances` and party outstanding from source tables; any mismatch creates a CRITICAL notification and a reconciliation report row (never auto-fix).
5. Audit hash chain: `hash = sha256(prev_hash || canonical_json(row))`; a verify command/report walks the chain.
