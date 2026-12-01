"""
One-Time Full Gap Backfill from Live Bluetti CRM REST API -> Supabase
=====================================================================
Uses ONLY real data returned by Bluetti CRM APIs (zero synthetic data):
  1. Staff Roster: all 2,588 CRM accounts (crm_code = no, branch = dot, is_active = enable == 1)
  2. Sales: all missing orders from Nov 14 -> today (bridges gap to exact CRM total)
  3. After-Sales: all 395 After-Sales Management records + /afterSalesManage/detail SNs/SKUs
  4. Transfers: all missing transfers from Nov 14 -> today + ALL their serial numbers & accessories
"""

import asyncio
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
import httpx
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env.local")

SB_URL = os.environ["NEXT_PUBLIC_SUPABASE_URL"].rstrip("/")
SB_KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
CRM_BASE = "https://gwpry.bluettipower.com/api/blugohire"

SB_HEADERS = {
    "apikey": SB_KEY,
    "User-Agent": "psmi-backfill/1.0",
    "Content-Type": "application/json",
}

CUTOFF_DATE = "2026-09-29"
BACKFILL_START = "2026-11-12 00:00:00"


def norm_name(s: str | None) -> str:
    return " ".join(str(s or "").strip().lower().split())


def is_hq(name: str | None) -> bool:
    n = norm_name(name)
    return n in ("central warehouse", "lagos hq", "hq", "main warehouse") or "central warehouse" in n


def parse_iso(raw: str | None) -> str:
    if not raw:
        return datetime.now(timezone.utc).isoformat()
    s = str(raw).strip()
    if "T" not in s and len(s) >= 19:
        s = s[:10] + "T" + s[11:19] + "Z"
    return s


def map_as_status(status) -> str:
    if status == 2:
        return "Approved"
    if status == 1:
        return "Pending Audit"
    if status in (3, 4):
        return "Rejected / Closed"
    return str(status) if status is not None else ""


def map_as_state(state) -> str:
    if state == 2:
        return "Completed"
    if state == 1:
        return "In Progress"
    if state == 0:
        return "Not Started"
    return str(state) if state is not None else ""


async def get_crm_token(client: httpx.AsyncClient) -> str:
    r = await client.get(
        f"{SB_URL}/rest/v1/shs_config?key=eq.crm_bearer_token&select=value",
        headers=SB_HEADERS,
    )
    r.raise_for_status()
    return r.json()[0]["value"].strip()


async def sb_upsert(client: httpx.AsyncClient, table: str, rows: list[dict], on_conflict: str):
    if not rows:
        return
    headers = {**SB_HEADERS, "Prefer": "resolution=merge-duplicates,return=minimal"}
    for i in range(0, len(rows), 200):
        chunk = rows[i : i + 200]
        r = await client.post(
            f"{SB_URL}/rest/v1/{table}?on_conflict={on_conflict}",
            headers=headers,
            json=chunk,
            timeout=30,
        )
        if r.status_code >= 400:
            print(f"  [WARN] upsert {table} chunk {i}: {r.status_code} {r.text[:250]}")


async def sb_insert(client: httpx.AsyncClient, table: str, rows: list[dict]):
    if not rows:
        return
    headers = {**SB_HEADERS, "Prefer": "return=minimal"}
    for i in range(0, len(rows), 300):
        chunk = rows[i : i + 300]
        r = await client.post(
            f"{SB_URL}/rest/v1/{table}",
            headers=headers,
            json=chunk,
            timeout=30,
        )
        if r.status_code >= 400:
            print(f"  [WARN] insert {table} chunk {i}: {r.status_code} {r.text[:250]}")


async def backfill_staff(client: httpx.AsyncClient, crm_headers: dict) -> dict[str, str]:
    print("\n=== 1. STAFF ROSTER (CRM /userCustomer/page) ===")
    # Check if crm_code column exists in shs_staff_roster
    test_col = await client.get(
        f"{SB_URL}/rest/v1/shs_staff_roster?select=id,crm_code&limit=1",
        headers=SB_HEADERS,
    )
    has_crm_code = test_col.status_code == 200
    print(f"  shs_staff_roster.crm_code column present: {has_crm_code}")

    # Load all existing roster rows
    existing = []
    for offset in range(0, 10000, 1000):
        cols = "id,staff_name,branch,role,crm_role,crm_uid,telephone,role_locked,role_review_status,is_active"
        if has_crm_code:
            cols += ",crm_code"
        r = await client.get(
            f"{SB_URL}/rest/v1/shs_staff_roster?select={cols}",
            headers={**SB_HEADERS, "Range": f"{offset}-{offset+999}"},
        )
        batch = r.json()
        if not batch:
            break
        existing.extend(batch)
        if len(batch) < 1000:
            break

    by_code = {str(x.get("crm_code") or "").strip(): x for x in existing if x.get("crm_code")}
    by_uid = {str(x.get("crm_uid") or "").strip(): x for x in existing if x.get("crm_uid")}
    by_nb: dict[tuple[str, str], dict] = {}
    for x in existing:
        k = (norm_name(x.get("staff_name")), norm_name(x.get("branch")))
        if k not in by_nb or x.get("is_active") is not False:
            by_nb[k] = x

    # Fetch all CRM staff pages
    p1 = (
        await client.post(
            f"{CRM_BASE}/userCustomer/page",
            headers=crm_headers,
            json={"customerNatureList": [10, 11], "pageNo": 1, "pageSize": 500},
            timeout=25,
        )
    ).json()
    total_pages = int((p1.get("data") or {}).get("totalPages") or 1)
    crm_rows = list((p1.get("data") or {}).get("content") or [])
    for p in range(2, total_pages + 1):
        rp = (
            await client.post(
                f"{CRM_BASE}/userCustomer/page",
                headers=crm_headers,
                json={"customerNatureList": [10, 11], "pageNo": p, "pageSize": 500},
                timeout=25,
            )
        ).json()
        crm_rows.extend((rp.get("data") or {}).get("content") or [])

    print(f"  Fetched {len(crm_rows)} staff from CRM")
    now_iso = datetime.now(timezone.utc).isoformat()
    to_update = []
    to_insert = []
    staff_branch_map: dict[str, str] = {}

    for r in crm_rows:
        name = str(r.get("name") or "").strip()
        if not name:
            continue
        uid = str(r.get("uid") or r.get("id") or "").strip()
        code = str(r.get("no") or "").strip()
        branch = str(r.get("dot") or "").strip() or "Other"
        natures = r.get("customerNature") or []
        has_scr = 10 in natures
        has_dsa = 11 in natures
        crm_role = "SCR,DSA" if (has_scr and has_dsa) else ("SCR" if has_scr else "DSA")
        is_active = r.get("enable") == 1 or (
            r.get("enable") != 0 and str(r.get("enableName") or "").lower() != "abnormal"
        )
        phone = str(r.get("telephone") or "").strip() or None

        nk = norm_name(name)
        if branch != "Other" and (is_active or nk not in staff_branch_map):
            staff_branch_map[nk] = branch

        ex = by_code.get(code) or by_uid.get(uid)
        if not ex:
            cand = by_nb.get((nk, norm_name(branch)))
            if cand and (not cand.get("crm_code") or cand.get("crm_code") == code):
                ex = cand

        if ex:
            payload = {
                "id": ex["id"],
                "staff_name": ex["staff_name"],
                "branch": branch if branch != "Other" else ex["branch"],
                "role": ex["role"],
                "crm_role": crm_role,
                "role_locked": bool(ex.get("role_locked")),
                "role_review_status": "OK" if not is_active else (ex.get("role_review_status") or "OK"),
                "crm_uid": uid or ex.get("crm_uid"),
                "telephone": phone or ex.get("telephone"),
                "is_active": is_active,
                "updated_at": now_iso,
            }
            if has_crm_code:
                payload["crm_code"] = code or ex.get("crm_code")
            to_update.append(payload)
        else:
            payload = {
                "staff_name": name,
                "branch": branch,
                "role": "DSA" if crm_role == "DSA" else "TSE",
                "crm_role": crm_role,
                "role_locked": False,
                "role_review_status": "OK" if (crm_role == "DSA" or not is_active) else "NEEDS_REVIEW",
                "crm_uid": uid or None,
                "telephone": phone,
                "is_active": is_active,
                "updated_at": now_iso,
            }
            if has_crm_code:
                payload["crm_code"] = code or None
            to_insert.append(payload)

    # Dedupe to_update by id
    dedup_upd = list({x["id"]: x for x in to_update}.values())
    await sb_upsert(client, "shs_staff_roster", dedup_upd, "id")
    if to_insert:
        await sb_insert(client, "shs_staff_roster", to_insert)
    print(f"  Updated: {len(dedup_upd)}, Inserted: {len(to_insert)}")
    return staff_branch_map


async def backfill_sales(client: httpx.AsyncClient, crm_headers: dict):
    print("\n=== 2. SALES BACKFILL (CRM /order/page, Nov 12 -> today) ===")
    all_sales = []
    for p in range(1, 30):
        rp = (
            await client.post(
                f"{CRM_BASE}/order/page",
                headers=crm_headers,
                json={
                    "orderNo": "",
                    "sn": "",
                    "contractNo": "",
                    "startTime": BACKFILL_START,
                    "endTime": "",
                    "orderStatus": "",
                    "commissionUid": "",
                    "serviceId": "",
                    "payGoNo": "",
                    "flag": "",
                    "deviceModel": "",
                    "dotId": "",
                    "firstPaymentStartTime": "",
                    "firstPaymentEndTime": "",
                    "paymentEndTime": "",
                    "minDay": "",
                    "maxDay": "",
                    "pageNo": p,
                    "pageSize": 100,
                },
                timeout=25,
            )
        ).json()
        d = rp.get("data") or {}
        content = d.get("content") or []
        if not content:
            break
        all_sales.extend(content)
        if p >= int(d.get("totalPages") or 1):
            break

    print(f"  Fetched {len(all_sales)} sales orders since {BACKFILL_START}")
    rows = []
    seen = set()
    for r in all_sales:
        ono = str(r.get("orderNo") or "").strip()
        if not ono or ono in seen:
            continue
        seen.add(ono)
        gbo = r.get("goGoodsBO") or {}
        dlist = gbo.get("goGoodsDetailBOList") or []
        detail_str = (
            ",".join(
                f"{str(x.get('goodsDetailSku') or '').strip()}*{int(x.get('goodsDetailQuantity') or 1)}"
                for x in dlist
                if x.get("goodsDetailSku")
            )
            if dlist
            else str(r.get("goodsDetail") or "").strip()
        )
        rows.append(
            {
                "order_no": ono,
                "order_date": parse_iso(r.get("orderDate") or r.get("creTime")),
                "customer_name": str(r.get("name") or "").strip() or None,
                "dsa_name": str(r.get("serviceName") or r.get("commissionName") or "Direct / Branch Sale").strip(),
                "branch": str(r.get("dotName") or "").strip() or "Other",
                "sn": str(r.get("sn") or "").strip() or None,
                "product_name": str(gbo.get("goodsName") or r.get("product") or "").strip() or None,
                "product_detail": detail_str or None,
                "order_status": str(r.get("orderStatusText") or "").strip() or None,
                "amount_paid": float(r.get("amountPaid") or 0),
            }
        )
    await sb_upsert(client, "shs_sales", rows, "order_no")
    print(f"  Upserted {len(rows)} sales orders into shs_sales")


async def backfill_aftersales(
    client: httpx.AsyncClient, crm_headers: dict, staff_branch_map: dict[str, str]
):
    print("\n=== 3. AFTER-SALES BACKFILL (ALL 395 records + /afterSalesManage/detail) ===")
    all_as = []
    for p in range(1, 15):
        rp = (
            await client.post(
                f"{CRM_BASE}/afterSalesManage/page",
                headers=crm_headers,
                json={"pageNo": p, "pageSize": 100},
                timeout=25,
            )
        ).json()
        d = rp.get("data") or {}
        content = d.get("content") or []
        if not content:
            break
        all_as.extend(content)
        if p >= int(d.get("totalPages") or 1):
            break

    print(f"  Fetched {len(all_as)} after-sales headers from CRM. Fetching details (10 concurrent)...")
    sem = asyncio.Semaphore(10)

    async def fetch_det(as_id: str):
        async with sem:
            try:
                res = await client.get(
                    f"{CRM_BASE}/afterSalesManage/detail?id={as_id}",
                    headers=crm_headers,
                    timeout=20,
                )
                return as_id, (res.json().get("data") or {})
            except Exception:
                return as_id, {}

    det_pairs = await asyncio.gather(*(fetch_det(str(r.get("id") or "")) for r in all_as if r.get("id")))
    det_map = dict(det_pairs)

    now_iso = datetime.now(timezone.utc).isoformat()
    rows = []
    seen = set()
    for r in all_as:
        as_no = str(r.get("afterSalesNo") or r.get("id") or "").strip()
        if not as_no or as_no in seen:
            continue
        seen.add(as_no)
        det = det_map.get(str(r.get("id") or ""), {})
        gdet = det.get("goodsDetail") or []
        primary = next((g for g in gdet if g.get("goodsDetailType") == 1), gdet[0] if gdet else {})
        dsa = str(r.get("commissionName") or r.get("serviceName") or "").strip()
        branch = str(r.get("dotName") or "").strip() or staff_branch_map.get(norm_name(dsa)) or "Other"
        rows.append(
            {
                "aftersales_order_no": as_no,
                "sales_order_no": str(r.get("orderNo") or "").strip() or None,
                "application_date": parse_iso(r.get("creTime")),
                "branch": branch,
                "customer_name": str(r.get("customerName") or "").strip() or None,
                "dsa_name": dsa or None,
                "business_manager": str(r.get("creByName") or "").strip() or None,
                "product_name": str(r.get("goodsName") or "").strip() or None,
                "device_sku": str(primary.get("goodsDetailSku") or "").strip() or None,
                "old_serial_number": str(det.get("oldSn") or "").strip() or None,
                "new_serial_number": str(det.get("newSn") or "").strip() or None,
                "work_order_type": str(r.get("afterSalesTypeText") or "").strip() or "Replacement device approval",
                "audit_status": map_as_status(r.get("status")),
                "replacement_status": map_as_state(r.get("state")),
                "updated_at": now_iso,
            }
        )
    await sb_upsert(client, "shs_aftersales_records", rows, "aftersales_order_no")
    print(f"  Upserted {len(rows)} after-sales records into shs_aftersales_records")


async def backfill_transfers(
    client: httpx.AsyncClient, crm_headers: dict, staff_branch_map: dict[str, str]
):
    print("\n=== 4. TRANSFERS & DETAILS BACKFILL (Nov 12 -> today) ===")
    all_tr = []
    for p in range(1, 50):
        rp = (
            await client.post(
                f"{CRM_BASE}/repertory/allot/page",
                headers=crm_headers,
                json={
                    "allotNo": "",
                    "allotStartTime": BACKFILL_START,
                    "allotEndTime": "",
                    "allotType": "",
                    "repertoryIOType": "",
                    "warehousesId": "",
                    "allotStatus": "",
                    "sku": "",
                    "payGoNo": "",
                    "sn": "",
                    "pageNo": p,
                    "pageSize": 100,
                },
                timeout=25,
            )
        ).json()
        d = rp.get("data") or {}
        content = d.get("content") or []
        if not content:
            break
        all_tr.extend(content)
        if p >= int(d.get("totalPages") or 1):
            break

    print(f"  Fetched {len(all_tr)} transfer headers since {BACKFILL_START}")

    # Check which allot_nos already exist in shs_transfers and shs_transfer_items
    allot_nos = list({str(r.get("allotNo") or "").strip() for r in all_tr if r.get("allotNo")})
    existing_status: dict[str, str] = {}
    has_items: set[str] = set()
    for i in range(0, len(allot_nos), 150):
        chunk = allot_nos[i : i + 150]
        in_clause = ",".join(chunk)
        r1 = await client.get(
            f"{SB_URL}/rest/v1/shs_transfers?allot_no=in.({in_clause})&select=allot_no,psmi_sync_status",
            headers=SB_HEADERS,
        )
        for row in r1.json():
            existing_status[row["allot_no"]] = row.get("psmi_sync_status") or "PENDING"
        r2 = await client.get(
            f"{SB_URL}/rest/v1/shs_transfer_items?allot_no=in.({in_clause})&select=allot_no",
            headers=SB_HEADERS,
        )
        for row in r2.json():
            has_items.add(row["allot_no"])

    # Upsert all transfer headers
    tr_rows = []
    seen = set()
    for r in all_tr:
        ano = str(r.get("allotNo") or "").strip()
        if not ano or ano in seen:
            continue
        seen.add(ano)
        sender = str(r.get("fromName") or "").strip()
        receiver = str(r.get("toName") or "").strip()
        s_hq = is_hq(sender)
        r_hq = is_hq(receiver)
        fb = "HQ" if s_hq else (staff_branch_map.get(norm_name(sender)) or "Other")
        tb = "HQ" if r_hq else (staff_branch_map.get(norm_name(receiver)) or "Other")
        atime = str(r.get("allotTime") or r.get("creTime") or "").strip()
        is_post_hq = s_hq and not r_hq and atime >= CUTOFF_DATE
        sync_st = existing_status.get(ano) or ("PENDING" if is_post_hq else "SKIPPED")
        tr_rows.append(
            {
                "allot_no": ano,
                "allot_time": parse_iso(atime),
                "allot_status": str(r.get("allotStatusMessage") or "").strip(),
                "sender": sender or "Unknown",
                "receiver": receiver or "Unknown",
                "from_branch": fb,
                "to_branch": tb,
                "is_from_hq": s_hq,
                "is_cross_branch": (not s_hq and not r_hq and fb != tb),
                "psmi_sync_status": sync_st,
            }
        )

    await sb_upsert(client, "shs_transfers", tr_rows, "allot_no")
    print(f"  Upserted {len(tr_rows)} transfer headers into shs_transfers")

    # Fetch missing transfer details (12 concurrent)
    missing_details = [a for a in allot_nos if a not in has_items]
    print(f"  Fetching serial numbers & parts for {len(missing_details)} orders missing items (12 concurrent)...")

    sem = asyncio.Semaphore(12)
    t0 = time.time()
    all_items: list[dict] = []
    done_count = 0

    async def fetch_tr_detail(ano: str):
        nonlocal done_count
        async with sem:
            try:
                res = await client.get(
                    f"{CRM_BASE}/repertory/allot/detail?allotNo={ano}",
                    headers=crm_headers,
                    timeout=20,
                )
                d = (res.json().get("data") or {})
                st_msg = str(d.get("allotStatusMessage") or "").strip()
                items = []
                for eq in d.get("equipmentList") or []:
                    sn = str(eq.get("sn") or "").strip()
                    if not sn:
                        continue
                    items.append(
                        {
                            "allot_no": ano,
                            "is_serialized": True,
                            "serial_number": sn,
                            "paygo_no": str(eq.get("payGoNo") or eq.get("paygo_no") or "").strip() or None,
                            "sku": str(eq.get("sku") or "").strip(),
                            "quantity": int(eq.get("receivedQuantity") or eq.get("actualQuantity") or 1),
                            "status": str(eq.get("receivedStatusMessage") or st_msg).strip(),
                        }
                    )
                for pt in d.get("partsList") or []:
                    sku = str(pt.get("sku") or "").strip()
                    qty = int(pt.get("receivedQuantity") or pt.get("actualQuantity") or pt.get("applyForQuantity") or 0)
                    if sku and qty > 0:
                        items.append(
                            {
                                "allot_no": ano,
                                "is_serialized": False,
                                "serial_number": None,
                                "paygo_no": None,
                                "sku": sku,
                                "quantity": qty,
                                "status": st_msg,
                            }
                        )
                done_count += 1
                if done_count % 250 == 0:
                    print(f"    ... {done_count}/{len(missing_details)} details fetched ({time.time()-t0:.1f}s)")
                return items
            except Exception:
                return []

    # Process in waves of 300 so we flush to Supabase steadily
    total_items_inserted = 0
    for i in range(0, len(missing_details), 300):
        wave = missing_details[i : i + 300]
        wave_results = await asyncio.gather(*(fetch_tr_detail(a) for a in wave))
        wave_items = [it for sub in wave_results for it in sub]
        if wave_items:
            await sb_insert(client, "shs_transfer_items", wave_items)
            total_items_inserted += len(wave_items)

    print(
        f"  Completed transfer details: {done_count} orders fetched, {total_items_inserted} line items inserted in {time.time()-t0:.1f}s"
    )


async def main():
    async with httpx.AsyncClient() as client:
        token = await get_crm_token(client)
        crm_headers = {
            "authorization": token,
            "x-app-key": "17C10D66B85BCB6F56D587FAA5B",
            "x-os": "web",
            "accept": "application/json, text/plain, */*",
            "content-type": "application/json",
            "referer": "https://mgt.bluettipower.com/",
        }
        staff_branch_map = await backfill_staff(client, crm_headers)
        await backfill_sales(client, crm_headers)
        await backfill_aftersales(client, crm_headers, staff_branch_map)
        await backfill_transfers(client, crm_headers, staff_branch_map)

        # Print final exact counts
        print("\n=== FINAL EXACT SUPABASE COUNTS ===")
        for label, q in [
            ("shs_transfers", "shs_transfers?select=allot_no"),
            ("shs_transfer_items", "shs_transfer_items?select=id"),
            ("shs_sales", "shs_sales?select=order_no"),
            ("shs_aftersales_records", "shs_aftersales_records?select=aftersales_order_no"),
            ("shs_staff_roster (total)", "shs_staff_roster?select=id"),
            ("shs_staff_roster (active)", "shs_staff_roster?select=id&is_active=eq.true"),
        ]:
            res = await client.head(
                f"{SB_URL}/rest/v1/{q}",
                headers={**SB_HEADERS, "Prefer": "count=exact"},
            )
            print(f"  {label}: {res.headers.get('content-range')}")


if __name__ == "__main__":
    asyncio.run(main())
