# VYRO daily price ingestion

This repository contains a feed-first importer and a daily GitHub Actions workflow.
It deliberately does not scrape retailer sites. Use only retailer-authorized product
feeds, APIs, or exports.

## Required GitHub Actions secrets

Add these under Repository Settings -> Secrets and variables -> Actions:

- `VYRO_FEED_URL`: HTTPS URL of a retailer-authorized CSV feed in the normalized format below.
- `VYRO_INGEST_URL`: the full Supabase Edge Function URL for `vyro-ingest-prices`.
- `VYRO_INGEST_SECRET`: the same secret configured in Supabase as `VYRO_INGEST_SECRET`.

Never put the secret in the CSV, source code, screenshots, or browser app.

## CSV format

Use `price-feed-template.csv` as the header template. Each row must contain:

- `store_id`: UUID from `public.stores`.
- `product_id`: UUID from `public.products`.
- `price_bhd`: positive current price in BHD.
- `source_name`: retailer/feed identifier, e.g. `lulu_official_feed`.
- `product_url`: optional HTTPS product page.
- `original_price_bhd`: optional regular price; must be greater than or equal to current price.

The importer validates UUIDs, prices, source labels and URLs. It submits batches of up to 100 items
to the existing `vyro-ingest-prices` Edge Function using the `x-vyro-secret` header.

## Schedule and manual test

The workflow is scheduled daily at 03:00 UTC (06:00 Bahrain time). It can also be started
manually from GitHub -> Actions -> VYRO daily price import -> Run workflow.

A successful workflow run means the feed was downloaded and accepted by the Edge Function.
Verify database row counts in Supabase before treating prices as live.

## Important limitations before activation

1. No retailer feed URL or retailer authorization is currently configured in this repository.
2. Do not use sample or old prices as current prices.
3. Do not scrape a retailer where automated commercial reuse is not permitted.
4. The existing Edge Function must accept `{ items: [...] }` and return a successful JSON response.
5. Confirm the function's upsert and price-history behavior, then run a manual import before relying on the daily schedule.
6. If a retailer changes its feed format, update the feed provider/export mapping before re-enabling the workflow.

## Security

The ingestion secret was visible in a screenshot during setup. Rotate `VYRO_INGEST_SECRET`
in Supabase and update the matching GitHub Actions secret before the first import.
