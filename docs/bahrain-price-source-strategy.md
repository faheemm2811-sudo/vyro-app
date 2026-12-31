# Bahrain source strategy for VYRO

Research checked on 31 December 2026.

## 1. Alosra Online: candidate, not activated

- Public storefront: https://www.alosraonline.com/
- Public product pages expose BHD prices and promotions in page content.
- Published terms say website prices can differ from physical-store prices and that offers can change.
- No explicit permission for VYRO's commercial collection and republication was verified.
- Registry entry is intentionally disabled. If activated after legal review, label every result as an online price, not a branch/in-store price.

## 2. ReefAPI LuLu connector: do not use for VYRO redistribution without a written exception

ReefAPI documents live Bahrain LuLu search/category/product endpoints and free starter credits. However, its Terms of Service prohibit using the service to build a competing bulk-redistribution product. VYRO is a grocery price-comparison product, so the API must not be wired into production unless ReefAPI gives VYRO a written exception/license that clearly covers commercial price comparison and onward display.

References:
- API documentation: https://reefapi.com/luluhypermarket-api
- Pricing: https://reefapi.com/pricing
- Terms: https://reefapi.com/terms

## 3. Bahrain Ministry of Industry and Commerce

The Ministry's Consumption service includes a daily Prices Form for hypermarket users and requires eKey login. This is not evidence of a public API. The Ministry's Consumer Research email is consumerresearch@moic.gov.bh. Ask whether a developer data-sharing endpoint or public dataset is available.

- https://service.moic.gov.bh/consumption

News reports from July 2026 describe a government price-comparison initiative for 30 basic goods with daily retailer updates. The publicly reachable service/API endpoint was not verified in this research. Treat it as a data-partnership lead, not as an accessible feed.

## 4. Bahrain Open Data

The open-data portal publishes a dataset of 392 supermarket and hypermarket locations. It helps normalize the store directory, but it contains locations, not product prices.

- https://www.data.gov.bh/explore/dataset/geographical-locations-of-supermarket-hypermarkets/

## 5. Engine implementation status

- Price Hunter supports ordinary HTML fetch and optional Playwright/Chromium rendering for public pages.
- It checks robots.txt, limits same-host request frequency, and stops on 401/403/429.
- It does not log in, bypass CAPTCHAs, defeat bot controls, or call private app endpoints.
- A source is skipped unless enabled and approvedForCommercialUse is exactly true.
- No live retailer source is enabled yet. This avoids publishing prices without confirmed reuse rights.
- Online and in-store prices must be stored as different price channels before Smart Basket comparison.
