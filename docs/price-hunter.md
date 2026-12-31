# VYRO PRICE HUNTER

A conservative, source-by-source product-price collection engine.

## What is implemented

- Source registry with an explicit enable switch.
- Commercial-use approval gate: a source is skipped unless `approvedForCommercialUse` is exactly `true`.
- HTTPS and host allowlist checks, including redirect validation.
- Reads each host's `robots.txt`; disallowed paths are skipped.
- Minimum 15-second delay between requests to the same host.
- Stops a source on HTTP 401, 403, or 429; no proxy rotation or access-control bypass.
- Discovers product URLs from configured sitemap XML and explicit seed URLs.
- Extracts Schema.org Product/Offer JSON-LD for BHD prices.
- Optional Playwright mode for JavaScript-rendered public pages (enabled per source with browser.enabled: true); the workflow installs Chromium.
- Captures brand, GTIN/barcode, SKU/MPN and pack-size hints.
- Matches only explicit GTIN, SKU or normalized-name mappings; no speculative fuzzy auto-matching.
- Ingests only products explicitly marked InStock/LimitedAvailability; unknown stock is held out.
- Keeps source URL, page URL, SKU, GTIN, brand, size, availability and observation timestamp.
- Writes JSON and CSV reports.
- Sends only rows with configured VYRO store/product UUID mappings to the existing Supabase Edge Function, in batches of 100.

## Configure a source

Edit `config/price-hunter.sources.json`:

```json
{
  "sources": [
    {
      "id": "example_store_public_catalog",
      "enabled": true,
      "approvedForCommercialUse": true,
      "baseUrl": "https://shop.example.com/",
      "allowedHosts": ["shop.example.com"],
      "storeId": "REPLACE_WITH_STORE_UUID",
      "currency": "BHD",
      "sitemapUrls": ["https://shop.example.com/sitemap.xml"],
      "seedUrls": [],
      "productUrlPatterns": ["/product/"],
      "maxPages": 100,
      "minDelayMs": 15000,
      "productMap": {
        "gtin:6281000000000": "REPLACE_WITH_VYRO_PRODUCT_UUID",
        "sku:STORE-SKU-001": "REPLACE_WITH_VYRO_PRODUCT_UUID",
        "name:exact normalized product name": "REPLACE_WITH_VYRO_PRODUCT_UUID"
      }
    }
  ]
}
```

Do not set `approvedForCommercialUse` to true until the exact source terms, data fields, storage, and commercial reuse have been reviewed and documented. A public page or permissive robots.txt alone is not a commercial license. The crawler intentionally does not automate login, solve CAPTCHA, access private app endpoints, bypass blocks, or interact with carts.

## Run locally

Requires Node.js 20+:

```bash
node scripts/vyro-price-hunter.mjs
```

Optional Supabase environment variables:

- `VYRO_INGEST_URL`: existing `vyro-ingest-prices` Edge Function URL.
- `VYRO_INGEST_SECRET`: matching secret configured in Supabase.

Outputs:

- `price-hunter-output/report.json`
- `price-hunter-output/prices.csv`

Only product rows with valid mapped `storeId` and `productMap` UUIDs are submitted to Supabase. Unmatched products remain in the report for product-catalog matching.

## Current activation status

The repository starts with an empty source registry. No retailer has been activated because source-specific commercial reuse permission and product mappings have not been verified. This is intentional: the engine is installed, but it will not claim to collect live prices until a source is configured and tested.

## Limitations of this first version

This version extracts JSON-LD Product/Offer data from public HTML and sitemap-discovered pages. It does not yet run a browser engine for JavaScript-only catalog pages. Browser automation should be added as a separate adapter only for sources whose terms and access rules permit it.


## Product matching rules

The productMap keys are checked in this order:

1. gtin:<barcode> — strongest identity.
2. sku:<retailer SKU or MPN> — source-specific identity.
3. name:<normalized exact name> — exact normalized name only.

The matcher deliberately does not guess a product based on a similar name. Different pack sizes and variants must have separate VYRO product IDs. If stock is absent or unclear, the product is reported but not sent to the live price table.

## Third-party data providers

A provider API is not automatically licensed for redistribution just because it supplies the data. For example, ReefAPI's current Terms of Service prohibit building a competing bulk-redistribution product from its service data. VYRO must not use that feed for customer-facing price comparison unless ReefAPI grants a written exception/license. See https://reefapi.com/terms.
