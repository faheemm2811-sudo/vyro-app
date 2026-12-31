#!/usr/bin/env node
/**
 * VYRO PRICE HUNTER
 * Conservative public-page collector for explicitly approved sources.
 * No login, CAPTCHA solving, proxy rotation, cart actions, or access-control bypass.
 *
 * Configure sources in config/price-hunter.sources.json.
 */
import { mkdir, writeFile } from "node:fs/promises";

const CONFIG_PATH = "config/price-hunter.sources.json";
const REPORT_DIR = "price-hunter-output";
const USER_AGENT = "VYRO-PriceHunter/1.0 (+https://github.com/faheemm2811-sudo/vyro-app)";
const MIN_DELAY_MS = 15_000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const now = () => new Date().toISOString();

function hostOf(url) { return new URL(url).host; }
function allowedHost(url, hosts) {
  const host = hostOf(url).toLowerCase();
  return hosts.some(item => host === item.toLowerCase() || host.endsWith("." + item.toLowerCase()));
}
function matchesAny(url, patterns = []) {
  return patterns.length === 0 || patterns.some(pattern => {
    try { return new RegExp(pattern, "i").test(url); } catch { return false; }
  });
}
function parseRobots(text, agent = "VYRO-PriceHunter") {
  const groups = [];
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split("#")[0].trim();
    if (!line || !line.includes(":")) continue;
    const i = line.indexOf(":");
    const key = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    if (key === "user-agent") {
      if (!current || current.rules.length) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
    } else if (current && (key === "allow" || key === "disallow") && value) {
      current.rules.push({ type: key, path: value });
    }
  }
  const matching = groups.filter(g => g.agents.includes(agent.toLowerCase()));
  const wildcard = groups.filter(g => g.agents.includes("*"));
  const selected = matching.length ? matching : wildcard;
  return path => {
    const rules = selected.flatMap(g => g.rules)
      .filter(r => path.startsWith(r.path))
      .sort((a, b) => b.path.length - a.path.length);
    return !rules.length || rules[0].type === "allow";
  };
}
const robotsCache = new Map();
const hostLastRequest = new Map();

async function getRobots(origin) {
  if (robotsCache.has(origin)) return robotsCache.get(origin);
  const url = new URL("/robots.txt", origin).href;
  let result;
  try {
    const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
    if (response.status === 404) result = { ok: true, canFetch: () => true, note: "robots.txt not found" };
    else if (!response.ok) result = { ok: false, note: "robots.txt unavailable: HTTP " + response.status };
    else result = { ok: true, canFetch: parseRobots(await response.text()), note: "robots.txt checked" };
  } catch (error) {
    result = { ok: false, note: "robots.txt fetch failed: " + error.message };
  }
  robotsCache.set(origin, result);
  return result;
}
async function politeWait(host, configuredDelay) {
  const delay = Math.max(MIN_DELAY_MS, Number(configuredDelay) || MIN_DELAY_MS);
  const previous = hostLastRequest.get(host) || 0;
  const remaining = delay - (Date.now() - previous);
  if (remaining > 0) await sleep(remaining);
  hostLastRequest.set(host, Date.now());
}
async function fetchPage(url, source) {
  const host = hostOf(url);
  await politeWait(host, source.minDelayMs);
  if (source.browser?.enabled === true) {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ userAgent: USER_AGENT });
      const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      const status = response?.status() ?? 0;
      if ([401, 403, 429].includes(status)) {
        const error = new Error("Source denied or rate-limited browser request: HTTP " + status);
        error.stopSource = true;
        throw error;
      }
      if (!response || !response.ok()) throw new Error("Browser navigation failed: HTTP " + status);
      await page.waitForTimeout(Math.min(Math.max(Number(source.browser.waitAfterLoadMs) || 1500, 500), 5000));
      const finalUrl = page.url();
      if (!allowedHost(finalUrl, source.allowedHosts)) throw new Error("Browser redirected outside allowedHosts");
      return { html: await page.content(), finalUrl };
    } finally {
      await browser.close();
    }
  }
  const response = await fetch(url, {
    redirect: "follow",
    headers: { "User-Agent": USER_AGENT, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5" },
    signal: AbortSignal.timeout(25_000)
  });
  if ([401, 403, 429].includes(response.status)) {
    const error = new Error("Source denied or rate-limited requests: HTTP " + response.status);
    error.stopSource = true;
    throw error;
  }
  if (!response.ok) throw new Error("HTTP " + response.status);
  const finalUrl = response.url || url;
  if (!allowedHost(finalUrl, source.allowedHosts)) throw new Error("Redirected outside allowedHosts");
  return { html: await response.text(), finalUrl };
}
function flattenJsonLd(value, out = []) {
  if (Array.isArray(value)) value.forEach(v => flattenJsonLd(v, out));
  else if (value && typeof value === "object") {
    out.push(value);
    if (value["@graph"]) flattenJsonLd(value["@graph"], out);
    for (const [key, child] of Object.entries(value)) {
      if (key !== "@graph" && child && typeof child === "object") flattenJsonLd(child, out);
    }
  }
  return out;
}
function cleanText(value) { return String(value ?? "").replace(/\s+/g, " ").trim(); }
function normalizedName(value) {
  return cleanText(value).toLowerCase().normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
function mappedProductId(node, source) {
  const map = source.productMap || {};
  const gtin = cleanText(node.gtin13 || node.gtin12 || node.gtin8 || node.gtin14 || node.gtin || "");
  const sku = cleanText(node.sku || node.mpn || "");
  const name = cleanText(node.name || "");
  if (gtin && map["gtin:" + gtin]) return map["gtin:" + gtin];
  if (sku && map["sku:" + sku]) return map["sku:" + sku];
  if (name && map["name:" + normalizedName(name)]) return map["name:" + normalizedName(name)];
  return null;
}
function extractProducts(html, pageUrl, source) {
  const products = [];
  const scripts = html.match(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi) || [];
  for (const script of scripts) {
    const raw = script.replace(/^<script\b[^>]*>/i, "").replace(/<\/script>$/i, "").trim();
    try {
      const parsed = JSON.parse(raw);
      for (const node of flattenJsonLd(parsed)) {
        const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
        if (!types.some(type => String(type).toLowerCase() === "product")) continue;
        const offers = Array.isArray(node.offers) ? node.offers : [node.offers || {}];
        for (const offer of offers) {
          const price = Number(String(offer.price ?? offer.lowPrice ?? "").replace(",", "."));
          const currency = cleanText(offer.priceCurrency || source.currency || "");
          if (!Number.isFinite(price) || price <= 0 || currency !== "BHD") continue;
          const availability = cleanText(offer.availability || "");
          const isAvailable = /InStock|LimitedAvailability/i.test(availability) &&
            !/OutOfStock|SoldOut|Discontinued/i.test(availability);
          const productUrl = node.url ? new URL(node.url, pageUrl).href : pageUrl;
          if (new URL(productUrl).protocol !== "https:" || !allowedHost(productUrl, source.allowedHosts)) continue;
          const brand = typeof node.brand === "string" ? node.brand : cleanText(node.brand?.name || "");
          const gtin = cleanText(node.gtin13 || node.gtin12 || node.gtin8 || node.gtin14 || node.gtin || "");
          const sku = cleanText(node.sku || node.mpn || "");
          const size = cleanText(node.size || node.weight || "");
          products.push({
            store_id: source.storeId,
            product_id: mappedProductId(node, source),
            name: cleanText(node.name),
            brand,
            sku,
            gtin,
            size,
            price_bhd: price,
            original_price_bhd: null,
            currency,
            availability: availability || "unknown",
            is_available: isAvailable,
            product_url: productUrl,
            source_name: source.id,
            observed_at: now(),
            page_url: pageUrl
          });
        }
      }
    } catch { /* malformed JSON-LD is ignored; no page script execution */ }
  }
  return products;
}
async function sitemapUrls(url, source) {
  const { html, finalUrl } = await fetchPage(url, source);
  const locs = [...html.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/gi)].map(m => m[1].trim());
  return { urls: locs, finalUrl };
}
async function discoverUrls(source) {
  const candidates = [...(source.seedUrls || [])];
  for (const sitemap of source.sitemapUrls || []) {
    if (!allowedHost(sitemap, source.allowedHosts)) continue;
    const robots = await getRobots(new URL(sitemap).origin);
    if (!robots.ok || !robots.canFetch(new URL(sitemap).pathname)) continue;
    try {
      const result = await sitemapUrls(sitemap, source);
      candidates.push(...result.urls);
    } catch (error) {
      source.errors.push({ url: sitemap, error: error.message });
      if (error.stopSource) throw error;
    }
  }
  return [...new Set(candidates)]
    .filter(url => {
      try {
        return allowedHost(url, source.allowedHosts) &&
          matchesAny(url, source.productUrlPatterns || []);
      } catch { return false; }
    })
    .slice(0, Math.min(Number(source.maxPages) || 100, 500));
}
async function ingest(items) {
  if (!items.length) return { submitted: 0, note: "No rows had a configured VYRO product UUID." };
  if (!process.env.VYRO_INGEST_URL || !process.env.VYRO_INGEST_SECRET) {
    return { submitted: 0, note: "Ingestion credentials are not configured; results remain in report files." };
  }
  const mapped = items.filter(item => item.product_id && item.store_id && item.is_available);
  let saved = 0;
  for (let i = 0; i < mapped.length; i += 100) {
    const batch = mapped.slice(i, i + 100).map(({ store_id, product_id, price_bhd, original_price_bhd, product_url, source_name }) => ({
      store_id, product_id, price_bhd, original_price_bhd, product_url, source_name
    }));
    const response = await fetch(process.env.VYRO_INGEST_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-vyro-secret": process.env.VYRO_INGEST_SECRET },
      body: JSON.stringify({ items: batch })
    });
    const body = await response.text();
    if (!response.ok) throw new Error("Supabase ingestion failed: HTTP " + response.status + " " + body);
    const result = JSON.parse(body);
    if (result.error || Number(result.failed || 0) > 0) throw new Error("Supabase rejected rows: " + body);
    saved += Number(result.saved || 0);
  }
  return { submitted: mapped.length, saved };
}

const config = JSON.parse(await (await import("node:fs/promises")).readFile(CONFIG_PATH, "utf8"));
const report = { started_at: now(), sources: [], products: [], status: "completed" };
await mkdir(REPORT_DIR, { recursive: true });
for (const source of config.sources || []) {
  const summary = { id: source.id, status: "skipped", pages_checked: 0, products_found: 0, errors: [] };
  source.errors = summary.errors;
  report.sources.push(summary);
  if (!source.enabled) { summary.reason = "Source disabled"; continue; }
  if (source.approvedForCommercialUse !== true) {
    summary.reason = "Commercial-use approval is not recorded; collection skipped";
    continue;
  }
  if (!source.id || !source.baseUrl || !Array.isArray(source.allowedHosts) || !source.allowedHosts.length) {
    summary.reason = "Source configuration incomplete";
    continue;
  }
  try {
    const base = new URL(source.baseUrl);
    if (base.protocol !== "https:" || !allowedHost(source.baseUrl, source.allowedHosts)) {
      throw new Error("baseUrl must be HTTPS and belong to allowedHosts");
    }
    const robots = await getRobots(base.origin);
    if (!robots.ok) throw new Error(robots.note);
    const urls = await discoverUrls(source);
    for (const url of urls) {
      const parsed = new URL(url);
      const rules = await getRobots(parsed.origin);
      if (!rules.ok || !rules.canFetch(parsed.pathname + parsed.search)) {
        summary.errors.push({ url, error: rules.note || "Disallowed by robots.txt" });
        continue;
      }
      try {
        const page = await fetchPage(url, source);
        summary.pages_checked++;
        const found = extractProducts(page.html, page.finalUrl, source);
        summary.products_found += found.length;
        report.products.push(...found);
      } catch (error) {
        summary.errors.push({ url, error: error.message });
        if (error.stopSource) { summary.status = "stopped"; summary.reason = error.message; break; }
      }
    }
    if (summary.status !== "stopped") summary.status = "completed";
  } catch (error) {
    summary.status = "failed";
    summary.reason = error.message;
  }
}
const unique = new Map();
for (const item of report.products) {
  const key = [item.source_name, item.product_url, item.price_bhd].join("|");
  unique.set(key, item);
}
report.products = [...unique.values()];
report.finished_at = now();
report.total_products_found = report.products.length;
report.sources_summary = report.sources.map(({ id, status, pages_checked, products_found, reason, errors }) => ({ id, status, pages_checked, products_found, reason, errors }));
report.ingestion = await ingest(report.products);
await writeFile(REPORT_DIR + "/report.json", JSON.stringify(report, null, 2));
const columns = ["store_id","product_id","name","brand","sku","gtin","size","price_bhd","original_price_bhd","currency","availability","is_available","product_url","source_name","observed_at","page_url"];
const csvCell = value => '"' + String(value ?? "").replace(/"/g, '""') + '"';
const csv = [columns.join(","), ...report.products.map(row => columns.map(key => csvCell(row[key])).join(","))].join("\n");
await writeFile(REPORT_DIR + "/prices.csv", csv);
console.log(JSON.stringify({
  status: report.status,
  sources: report.sources_summary,
  products_found: report.total_products_found,
  ingestion: report.ingestion,
  report_files: [REPORT_DIR + "/report.json", REPORT_DIR + "/prices.csv"]
}, null, 2));
