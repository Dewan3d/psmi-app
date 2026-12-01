"""
One-Time Seed: FISR/cache/transfers_detail_cache.json -> Supabase shs_transfer_items
=====================================================================================
Uploads all missing historical transfer line items (serialized SNs + accessories/parts)
into Supabase `shs_transfer_items` without duplicating any already-synced `allot_no`.
"""

import asyncio
import json
import os
import time
from pathlib import Path
import httpx
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
WORKSPACE = ROOT.parent
load_dotenv(ROOT / ".env.local")

SB_URL = os.environ["NEXT_PUBLIC_SUPABASE_URL"].rstrip("/")
SB_KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
CACHE_PATH = WORKSPACE / "FISR" / "cache" / "transfers_detail_cache.json"

SB_HEADERS = {
    "apikey": SB_KEY,
    "User-Agent": "psmi-seed-items/1.0",
    "Content-Type": "application/json",
}


async def load_existing_set(client: httpx.AsyncClient, table: str, col: str) -> set[str]:
    found: set[str] = set()
    for off in range(0, 200000, 1000):
        r = await client.get(
            f"{SB_URL}/rest/v1/{table}?select={col}",
            headers={**SB_HEADERS, "Range": f"{off}-{off+999}"},
            timeout=30,
        )
        batch = r.json()
        if not batch or not isinstance(batch, list):
            break
        for row in batch:
            v = str(row.get(col) or "").strip()
            if v:
                found.add(v)
        if len(batch) < 1000:
            break
    return found


async def main():
    t0 = time.time()
    print(f"Loading {CACHE_PATH} ...")
    with open(CACHE_PATH, "r", encoding="utf-8") as f:
        cache = json.load(f)
    print(f"Loaded {len(cache):,} cached orders in {time.time()-t0:.1f}s")

    async with httpx.AsyncClient() as client:
        print("Loading existing shs_transfers & shs_transfer_items allot_nos from Supabase...")
        valid_transfers, already_seeded = await asyncio.gather(
            load_existing_set(client, "shs_transfers", "allot_no"),
            load_existing_set(client, "shs_transfer_items", "allot_no"),
        )
        print(
            f"Supabase shs_transfers: {len(valid_transfers):,} | "
            f"already have items: {len(already_seeded):,}"
        )

        rows_to_insert: list[dict] = []
        orders_included = 0
        for allot_no, order in cache.items():
            ano = str(order.get("allot_no") or allot_no).strip()
            if not ano or ano in already_seeded or ano not in valid_transfers:
                continue
            st = str(order.get("allot_status") or "").strip()
            if st in ("Reject Inventory Entry", "Draft"):
                continue

            added_any = False
            for eq in order.get("paygo_products") or []:
                sn = str(eq.get("sn") or "").strip()
                if not sn:
                    continue
                rows_to_insert.append(
                    {
                        "allot_no": ano,
                        "is_serialized": True,
                        "serial_number": sn,
                        "paygo_no": str(eq.get("paygo_no") or eq.get("payGoNo") or "").strip() or None,
                        "sku": str(eq.get("sku") or "").strip(),
                        "quantity": int(eq.get("quantity") or 1),
                        "status": str(eq.get("status") or st).strip(),
                    }
                )
                added_any = True

            for pt in order.get("parts_products") or []:
                sku = str(pt.get("sku") or "").strip()
                qty = int(pt.get("quantity") or 0)
                if sku and qty > 0:
                    rows_to_insert.append(
                        {
                            "allot_no": ano,
                            "is_serialized": False,
                            "serial_number": None,
                            "paygo_no": None,
                            "sku": sku,
                            "quantity": qty,
                            "status": st,
                        }
                    )
                    added_any = True

            if added_any:
                orders_included += 1

        print(
            f"Prepared {len(rows_to_insert):,} missing line items across "
            f"{orders_included:,} historical orders. Inserting in 500-row batches (6 concurrent)..."
        )

        sem = asyncio.Semaphore(6)
        ins_headers = {**SB_HEADERS, "Prefer": "return=minimal"}
        inserted = 0
        failed_chunks = 0
        chunks = [rows_to_insert[i : i + 500] for i in range(0, len(rows_to_insert), 500)]
        t_ins = time.time()

        async def push_chunk(idx: int, chunk: list[dict]):
            nonlocal inserted, failed_chunks
            async with sem:
                for attempt in range(3):
                    try:
                        r = await client.post(
                            f"{SB_URL}/rest/v1/shs_transfer_items",
                            headers=ins_headers,
                            json=chunk,
                            timeout=45,
                        )
                        if r.status_code < 400:
                            inserted += len(chunk)
                            if (idx + 1) % 30 == 0 or (idx + 1) == len(chunks):
                                print(
                                    f"  ... chunk {idx+1}/{len(chunks)} "
                                    f"({inserted:,} rows inserted, {time.time()-t_ins:.1f}s)"
                                )
                            return
                        else:
                            if attempt == 2:
                                failed_chunks += 1
                                print(f"  [WARN] chunk {idx} HTTP {r.status_code}: {r.text[:200]}")
                    except Exception as e:
                        if attempt == 2:
                            failed_chunks += 1
                            print(f"  [WARN] chunk {idx} err: {e}")
                    await asyncio.sleep(1.5)

        await asyncio.gather(*(push_chunk(i, c) for i, c in enumerate(chunks)))

        chk = await client.head(
            f"{SB_URL}/rest/v1/shs_transfer_items?select=id",
            headers={**SB_HEADERS, "Prefer": "count=exact"},
        )
        print(
            f"\nDONE in {time.time()-t0:.1f}s! Inserted: {inserted:,}, "
            f"Failed chunks: {failed_chunks}, "
            f"Final shs_transfer_items count: {chk.headers.get('content-range')}"
        )


if __name__ == "__main__":
    asyncio.run(main())
