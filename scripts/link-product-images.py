"""
PSMI System — Auto-Link Optimized Product Images to Supabase `products.image_url`
Reads psmi-app/.env.local and matches every product in `products` to its
optimized /products/<slug>.webp file.
"""

import os
import re
import sys
import json
import urllib.request
import urllib.parse
from pathlib import Path

APP_DIR = Path(__file__).resolve().parents[1]
ENV_PATH = APP_DIR / ".env.local"
IMG_DIR = APP_DIR / "public" / "products"


def load_env(path: Path) -> dict[str, str]:
    env: dict[str, str] = {}
    if not path.exists():
        return env
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (s or "").lower())


def tokenize(s: str) -> list[str]:
    return [t.lower() for t in re.split(r"[^a-zA-Z0-9]+", s or "") if t]


def match_slug(sku: str, model_name: str, slugs_by_len: list[str]) -> str | None:
    sku_norm = norm(sku)
    model_norm = norm(model_name)
    sku_tokens = set(tokenize(sku))
    model_tokens = set(tokenize(model_name))

    # 1. Exact normalized model_name match
    for slug in slugs_by_len:
        if model_norm == norm(slug):
            return slug

    # 2. Exact token match in model_name or SKU (longest slug first so ac70p beats ac70, b300s beats b300)
    for slug in slugs_by_len:
        s_norm = norm(slug)
        if s_norm in model_tokens or s_norm in sku_tokens:
            return slug

    # 3. Substring match on normalized model_name (longest slug first, min length 3)
    for slug in slugs_by_len:
        s_norm = norm(slug)
        if len(s_norm) >= 3 and s_norm in model_norm:
            return slug

    # 4. Substring match on normalized SKU (e.g. P-ASTAR1-..., P-AC70P-..., P-P150-...)
    for slug in slugs_by_len:
        s_norm = norm(slug)
        if len(s_norm) >= 3 and s_norm in sku_norm:
            return slug

    return None


def main():
    env = load_env(ENV_PATH)
    sb_url = env.get("NEXT_PUBLIC_SUPABASE_URL") or os.environ.get("NEXT_PUBLIC_SUPABASE_URL")
    sb_key = env.get("SUPABASE_SERVICE_ROLE_KEY") or os.environ.get("SUPABASE_SERVICE_ROLE_KEY")

    if not sb_url or not sb_key:
        print("ERROR: Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local")
        sys.exit(1)

    slugs = sorted([p.stem for p in IMG_DIR.glob("*.webp")])
    slugs_by_len = sorted(slugs, key=lambda s: len(norm(s)), reverse=True)
    print(f"Found {len(slugs)} optimized WebP images in {IMG_DIR}")

    headers = {
        "apikey": sb_key,
        "Authorization": f"Bearer {sb_key}",
        "Content-Type": "application/json",
    }

    req = urllib.request.Request(
        f"{sb_url.rstrip('/')}/rest/v1/products?select=sku,model_name,image_url&order=sku.asc",
        headers=headers,
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        products = json.loads(resp.read().decode("utf-8"))

    matched = []
    unmatched = []

    for p in products:
        sku = p.get("sku", "")
        model = p.get("model_name", "")
        slug = match_slug(sku, model, slugs_by_len)
        if slug:
            url = f"/products/{slug}.webp"
            matched.append((sku, model, url))
            patch_req = urllib.request.Request(
                f"{sb_url.rstrip('/')}/rest/v1/products?sku=eq.{urllib.parse.quote(sku, safe='')}",
                data=json.dumps({"image_url": url}).encode("utf-8"),
                headers={**headers, "Prefer": "return=minimal"},
                method="PATCH",
            )
            with urllib.request.urlopen(patch_req, timeout=15):
                pass
        else:
            unmatched.append((sku, model))

    print(f"\nMatched & updated {len(matched)} / {len(products)} products:")
    for sku, model, url in matched:
        print(f"  [OK] {sku:30s} ({model:22s}) -> {url}")

    if unmatched:
        print(f"\nUnmatched ({len(unmatched)} — keep fallback SVG):")
        for sku, model in unmatched:
            print(f"  [--] {sku:30s} ({model})")


if __name__ == "__main__":
    main()
