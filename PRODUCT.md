# Product — Power Station Management Inventory (PSMI)

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Branch SCRs (Stock Control Representatives):** Operate on mobile phones in branch stores and receiving desks, often handling physical boxes one-handed. Responsible for Ground Zero physical shelf verification, dispatching mixed multi-SKU/multi-accessory shipments, receiving incoming transfers, and submitting stock claims.
- **Warehouse Managers & HQ Staff:** Operate in dimly lit warehouse floors and desks, managing inbound onboardings, outbound dispatches, waybill verification, and FIFO stock rotation.
- **Company Administrators:** Operate primarily on desktop dashboards for branch-wide stock audits, CRM sync reconciliation, Ground Zero approval/locking, staff access control, and repossessed stock oversight.

## Product Purpose

PSMI is an internal operational inventory and stock-control platform for Bluetti Solar Home System (SHS) and Power Station distribution across HQ warehouses and regional branches. Success means zero duplicate checkouts, zero silent inventory drift between physical branch shelves and Bluetti CRM records, and fast, error-free mobile barcode scanning for mixed shipments.

## Positioning

Unlike generic warehouse scanners, PSMI reconciles physical box serial numbers directly against Bluetti CRM transfer, sales, and after-sales records — automatically rejecting PayGo codes, detecting non-serialized accessory SKUs for inline quantity entry, holding repossessed units separately from active sellable stock, and enforcing strict branch-level role isolation (`SCR` vs HQ/Admin).

## Operating Context

- **Real-world shipments:** Branches routinely dispatch and receive **mixed shipments** containing multiple serialized power stations across different SKUs alongside multiple non-serialized accessories (bulbs, cables, adapters), sometimes without original cartons on customer returns or repossessions.
- **Mobile-first field work:** SCRs scan 15–18 character Bluetti serial barcodes and accessory SKU barcodes using smartphone rear cameras over HTTPS, needing large tap targets, high contrast, immediate audio/visual scan confirmation, and zero horizontal overflow.
- **Reconciliation workflow:** Ground Zero physical baseline counts are imported from branch summary spreadsheets (`BRANCH SUMARRY 2`), verified per-SKU by SCRs via Verify Mode, and locked globally by Admins.

## Capabilities and Constraints

- **Strict Role & Branch Isolation:** `SCR` users are restricted by middleware, server-side `requireAccess()`, and restrictive RLS policies to their assigned branch's stock records, Verify Mode, Branch Scan (`/scan`), and branch-scoped notifications.
- **Serialized vs. Non-Serialized Products:** Every product in `products` carries `is_serialized`. Serialized units are tracked individually by serial number; non-serialized accessories are tracked by SKU + quantity (supporting both barcode-triggered quantity prompts and manual multi-select entry).
- **CRM & After-Sales Rules:** Pending down-payment sales (`amount_paid <= 0`) never deduct stock; Replacement approvals deduct `newSn`; Return & Refund checks for re-opened orders before returning stock; Repossessions/Recoveries move to isolated `REPOSSESSED` status.
- **No Fabricated Data:** All inventory counts, CRM records, and staff rosters come strictly from live Supabase / Bluetti CRM sync data.

## Brand Commitments

- **Name:** PSMI (Power Station Management Inventory).
- **Voice & Tone:** Scientific, minimal, objective, and trustworthy — plain operational language with clear status certainty and no visual clutter.

## Product Principles

1. **Data integrity first:** Every stock movement, claim, and verification leaves an auditable trail and prevents double-inbound or silent drift.
2. **One clear job per screen:** Mobile flows break complex branch tasks into calm, breadcrumb-guided steps with explicit confirmation before advancing.
3. **Built for real mixed shipments:** Scanning and receiving treat multi-unit, multi-SKU, multi-accessory dispatches as the default, never a single-item edge case.
4. **Earned familiarity over decoration:** Standard operational patterns, restrained color used strictly for state and primary actions, and crisp directional transitions (`150–250ms`).
