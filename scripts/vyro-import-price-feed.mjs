#!/usr/bin/env node
/**
 * VYRO price-feed importer.
 *
 * Expected CSV headers:
 * store_id,product_id,price_bhd,source_name,product_url,original_price_bhd
 *
 * The feed must come from a retailer-authorized export/API or another source
 * VYRO is permitted to use. This script does not scrape retailer websites.
 */
import { readFile } from "node:fs/promises";

const requiredEnv = ["VYRO_FEED_URL", "VYRO_INGEST_URL", "VYRO_INGEST_SECRET"];
for (const key of requiredEnv) {
  if (!process.env[key]) throw new Error(`Missing required environment variable: ${key}`);
}

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], next = text[i + 1];
    if (quoted) {
      if (c === '"' && next === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field.trim()); field = ""; }
    else if (c === "\n") { row.push(field.trim()); rows.push(row); row = []; field = ""; }
    else if (c !== "\r") field += c;
  }
  if (field.length || row.length) { row.push(field.trim()); rows.push(row); }
  if (!rows.length) return [];
  const headers = rows.shift().map(h => h.replace(/^\uFEFF/, "").trim());
  return rows.filter(r => r.some(v => v !== "")).map(r =>
    Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""]))
  );
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sourceUrl = process.env.VYRO_FEED_URL;
const response = await fetch(sourceUrl, { headers: { "User-Agent": "VYRO-PriceFeed/1.0" } });
if (!response.ok) throw new Error(`Feed download failed: HTTP ${response.status}`);
const csv = await response.text();
const records = parseCsv(csv);
if (!records.length) throw new Error("The authorized feed is empty.");

const items = [];
const rejected = [];
for (const [index, r] of records.entries()) {
  const price = Number(String(r.price_bhd ?? "").replace(",", "."));
  const item = {
    store_id: String(r.store_id ?? "").trim(),
    product_id: String(r.product_id ?? "").trim(),
    price_bhd: price,
    source_name: String(r.source_name ?? "").trim(),
    product_url: String(r.product_url ?? "").trim() || null,
  };
  const original = String(r.original_price_bhd ?? "").trim();
  if (original) item.original_price_bhd = Number(original.replace(",", "."));
  if (!uuid.test(item.store_id) || !uuid.test(item.product_id) ||
      !Number.isFinite(price) || price <= 0 || !item.source_name) {
    rejected.push(index + 2);
    continue;
  }
  if (item.product_url && !/^https:\/\//i.test(item.product_url)) {
    rejected.push(index + 2);
    continue;
  }
  if (item.original_price_bhd !== undefined &&
      (!Number.isFinite(item.original_price_bhd) || item.original_price_bhd < price)) {
    rejected.push(index + 2);
    continue;
  }
  items.push(item);
}
if (!items.length) throw new Error("No valid rows. Check UUIDs, prices and source_name.");

let saved = 0;
for (let offset = 0; offset < items.length; offset += 100) {
  const batch = items.slice(offset, offset + 100);
  const result = await fetch(process.env.VYRO_INGEST_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-vyro-secret": process.env.VYRO_INGEST_SECRET,
    },
    body: JSON.stringify({ items: batch }),
  });
  const body = await result.text();
  if (!result.ok) throw new Error(`Ingestion failed (HTTP ${result.status}): ${body}`);
  let data;
  try { data = JSON.parse(body); } catch { throw new Error("Ingestion returned non-JSON response."); }
  if (data.error) throw new Error(`Ingestion rejected batch: ${data.error}`);
  saved += Number(data.saved ?? data.inserted ?? batch.length);
}
console.log(JSON.stringify({
  feed_rows: records.length,
  valid_rows: items.length,
  rejected_rows: rejected.length,
  rejected_line_numbers: rejected,
  submitted_rows: saved,
  completed_at: new Date().toISOString(),
}, null, 2));
