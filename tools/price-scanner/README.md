# Price Scanner

Standalone website product discovery prototype. It uses Firecrawl v2 Map and Scrape APIs, discovers same-domain public URLs, extracts Schema.org Product/Offer JSON-LD where available, and exports CSV + JSON.

## Run from GitHub on a phone

1. Add a GitHub Actions repository secret named `FIRECRAWL_API_KEY`.
2. Open Actions → **Price Scanner** → **Run workflow**.
3. Enter a public website URL and a page limit (1–50 recommended).
4. Download the generated `price-scanner-results` artifact from the completed run.

## Limits

- Requires a Firecrawl API key and consumes Firecrawl credits.
- Extraction is best-effort; not every site exposes machine-readable product prices.
- Does not bypass login, CAPTCHA, paywalls, bot protections, or access restrictions.
- Scans only same-origin URLs and caps the scan at 200 pages.
- JSON-LD offer prices are preferred. Text fallback is marked for manual review and is not verified pricing.
- Check each site's terms and obtain permission for commercial collection and redistribution where required.
- Online prices may differ from in-store prices; preserve the source URL and channel context.
