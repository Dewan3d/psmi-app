"""
Self-Healing Bluetti CRM Token Refresher
Logs into https://mgt.bluettipower.com/#/login headlessly via Playwright,
captures the fresh `authorization` Bearer token, and pushes it to:
  1. POST ${PSMI_APP_URL}/api/shs/token (with CRON_SECRET), OR
  2. Directly to Supabase `shs_config` when `--direct-supabase` is passed.

Required env vars:
  CRM_EMAIL, CRM_PASSWORD
  + (PSMI_APP_URL, CRON_SECRET) OR (--direct-supabase with NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
"""

import argparse
import asyncio
import os
import sys
import httpx
from playwright.async_api import async_playwright


async def capture_crm_token(email: str, password: str) -> str:
    captured_token = ""

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, args=["--no-sandbox"])
        context = await browser.new_context(
            viewport={"width": 1440, "height": 900},
            user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        )
        page = await context.new_page()

        async def on_req(req):
            nonlocal captured_token
            if captured_token:
                return
            auth_val = req.headers.get("authorization", "").strip()
            if auth_val and "gwpry.bluettipower.com/api/" in req.url:
                captured_token = auth_val

        page.on("request", on_req)

        await page.goto("https://mgt.bluettipower.com/#/login", wait_until="networkidle", timeout=45000)
        await asyncio.sleep(1.0)

        email_el = await page.wait_for_selector("input[placeholder*='email'], input.account, input[type='text']", timeout=25000)
        await email_el.click()
        await email_el.fill(email)
        await asyncio.sleep(0.3)

        pwd_el = await page.wait_for_selector("input[placeholder*='password'], input.accountpwd, input[type='password']", timeout=15000)
        await pwd_el.click()
        await pwd_el.fill(password)
        await asyncio.sleep(0.3)

        btn = await page.wait_for_selector("button:has-text('Login'), input[value='Login'], button.login-button, button[type='submit']", timeout=15000)
        await btn.click()

        for i in range(25):
            if captured_token:
                break
            val = await page.evaluate("""() => {
                return sessionStorage.getItem('accessToken')
                    || localStorage.getItem('accessToken')
                    || sessionStorage.getItem('token')
                    || localStorage.getItem('token')
                    || '';
            }""")
            if val and len(val) > 15:
                captured_token = val.strip()
                break
            if i == 10:
                try:
                    await btn.click()
                except Exception:
                    pass
            await asyncio.sleep(1.0)

        # Trigger a blugohire page if needed to capture header
        if not captured_token:
            await page.goto(
                "https://mgt.bluettipower.com/#/go-hire-sale/blugohire/siteRoute/repertoryRoute/allot",
                wait_until="networkidle",
                timeout=30000,
            )
            await asyncio.sleep(2.0)

        await browser.close()

    if not captured_token:
        raise RuntimeError("Failed to capture Bluetti CRM authorization token after login.")
    return captured_token


def push_to_api(token: str, app_url: str, cron_secret: str):
    endpoint = f"{app_url.rstrip('/')}/api/shs/token"
    res = httpx.post(
        endpoint,
        headers={
            "Authorization": f"Bearer {cron_secret}",
            "Content-Type": "application/json",
        },
        json={"token": token},
        timeout=20.0,
    )
    res.raise_for_status()
    print(f"Token refreshed via {endpoint}: {res.json()}")


def push_to_supabase_direct(token: str, supabase_url: str, service_key: str):
    endpoint = f"{supabase_url.rstrip('/')}/rest/v1/shs_config?on_conflict=key"
    headers = {
        "apikey": service_key,
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates",
        "User-Agent": "PSMI-CLI/1.0",
    }
    if not service_key.startswith("sb_secret_"):
        headers["Authorization"] = f"Bearer {service_key}"
    res = httpx.post(
        endpoint,
        headers=headers,
        json={"key": "crm_bearer_token", "value": token},
        timeout=20.0,
    )
    res.raise_for_status()
    print("Token saved directly to Supabase shs_config (crm_bearer_token).")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--direct-supabase", action="store_true")
    args = parser.parse_args()

    # Load .env.local if present for local runs
    env_local = os.path.join(os.path.dirname(__file__), "..", ".env.local")
    if os.path.exists(env_local):
        try:
            from dotenv import load_dotenv
            load_dotenv(env_local)
        except ImportError:
            pass

    email = os.environ.get("CRM_EMAIL", "").strip()
    password = os.environ.get("CRM_PASSWORD", "").strip()
    if not email or not password:
        print("ERROR: CRM_EMAIL and CRM_PASSWORD env vars are required.", file=sys.stderr)
        sys.exit(1)

    token = asyncio.run(capture_crm_token(email, password))
    print(f"Captured fresh Bluetti CRM token (length={len(token)}).")

    if args.direct_supabase:
        sb_url = os.environ.get("NEXT_PUBLIC_SUPABASE_URL", "").strip()
        sb_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
        if not sb_url or not sb_key:
            print("ERROR: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.", file=sys.stderr)
            sys.exit(1)
        push_to_supabase_direct(token, sb_url, sb_key)
    else:
        app_url = os.environ.get("PSMI_APP_URL", "").strip()
        cron_secret = os.environ.get("CRON_SECRET", "").strip()
        if not app_url or not cron_secret:
            print("ERROR: PSMI_APP_URL and CRON_SECRET env vars are required.", file=sys.stderr)
            sys.exit(1)
        push_to_api(token, app_url, cron_secret)


if __name__ == "__main__":
    main()
