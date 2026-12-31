#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';

const input = process.argv[2];
const maxPages = Math.min(Math.max(Number(process.argv[3] || 20), 1), 50);
const apiKey = process.env.FIRECRAWL_API_KEY;
if (!input) throw new Error('Usage: node scanner.mjs https://example.com [maxPages]');
if (!apiKey) throw new Error('Missing FIRECRAWL_API_KEY');
const start = new URL(input);
if (!['http:', 'https:'].includes(start.protocol)) throw new Error('Only http(s) URLs are supported');

const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
async function api(endpoint, body) {
  const res = await fetch(`https://api.firecrawl.dev/v2/${endpoint}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const raw = await res.text();
  let data; try { data = JSON.parse(raw); } catch { data = { raw }; }
  if (!res.ok) throw new Error(`${endpoint} HTTP ${res.status}: ${JSON.stringify(data).slice(0, 400)}`);
  return data;
}
function flatten(node, out = []) {
  if (Array.isArray(node)) node.forEach(x => flatten(x, out));
  else if (node && typeof node === 'object') {
    const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
    if (types.some(t => ['Product', 'IndividualProduct', 'ProductGroup'].includes(t))) out.push(node);
    for (const [k, v] of Object.entries(node)) if (k !== '@context' && v && typeof v === 'object') flatten(v, out);
  }
  return out;
}
const first = v => Array.isArray(v) ? v[0] : v;
const clean = v => v == null ? '' : typeof v === 'object' ? (v.name || v['@id'] || '') : String(v).replace(/\s+/g, ' ').trim();
function extract(html, markdown, pageUrl) {
  const rows = [];
  const scripts = [...String(html || '').matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const m of scripts) {
    try {
      for (const p of flatten(JSON.parse(m[1].trim()))) {
        const offer = first(p.offers) || {};
        rows.push({
          name: clean(p.name), brand: clean(p.brand), sku: clean(p.sku),
          gtin: clean(p.gtin13 || p.gtin || p.gtin8 || p.gtin14),
          size: clean(p.size || p.weight || p.netWeight),
          price: clean(offer.price ?? offer.lowPrice), currency: clean(offer.priceCurrency),
          availability: clean(offer.availability), url: clean(p.url) || pageUrl,
          source_page: pageUrl, extraction: 'schema.org'
        });
      }
    } catch {}
  }
  if (!rows.length) {
    const lines = String(markdown || '').split('\n').map(x => x.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean);
    const priceRe = /(?:^|\s)(\d{1,6}[.,]\d{2,3})\s*(BHD|BD)\b|\b(BHD|BD)\s*(\d{1,6}[.,]\d{2,3})/i;
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(priceRe);
      if (!match) continue;
      let name = '', productUrl = pageUrl;
      for (let j = Math.max(0, i - 3); j <= Math.min(lines.length - 1, i + 1); j++) {
        const link = lines[j].match(/\[([^\]]{3,160})\]\((https?:\/\/[^)\s]+)\)/i);
        if (link) { name = link[1].trim(); productUrl = link[2]; break; }
      }
      if (!name) for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
        const candidate = lines[j].replace(/^#{1,6}\s*/, '').trim();
        if (candidate && !/^(?:0|offers?|filter|sort by|all products?)$/i.test(candidate) && !priceRe.test(candidate)) { name = candidate; break; }
      }
      if (!name || name.length < 3) continue;
      const amount = match[1] || match[4];
      const key = name + '|' + amount;
      if (rows.some(r => r.name + '|' + r.price === key)) continue;
      rows.push({ name, brand: '', sku: '', gtin: '', size: '', price: amount, currency: 'BHD', availability: '', url: productUrl, source_page: pageUrl, extraction: 'bhd-listing-text' });
    }
  }
  return rows;
}

console.log(`Mapping ${start.origin} (limit ${maxPages})...`);
const mapped = await api('map', { url: start.href, limit: maxPages, includeSubdomains: false });
const discovered = (mapped.links || []).map(x => typeof x === 'string' ? x : x.url).filter(x => {
  try { const u = new URL(x, start); return u.origin === start.origin && ['http:', 'https:'].includes(u.protocol); } catch { return false; }
});
const links = [...new Set([start.href, ...discovered])].slice(0, maxPages);
const all = [];
for (let i = 0; i < links.length; i++) {
  try {
    const result = await api('scrape', { url: links[i], formats: ['markdown', 'html'], onlyMainContent: false });
    const d = result.data || result;
    all.push(...extract(d.html || '', d.markdown || '', links[i]));
    console.log(`[${i + 1}/${links.length}] extracted rows so far: ${all.length}`);
  } catch (e) { console.error(`Skipped ${links[i]}: ${e.message}`); }
}
const unique = new Map();
for (const r of all) {
  const key = [r.url, r.name, r.price, r.currency].join('|');
  if (!unique.has(key)) unique.set(key, r);
}
const rows = [...unique.values()];
// Verify a sample of listing prices against their individual product pages.
const verified = [];
const candidates = rows.slice(0, 20);
for (let i = 0; i < candidates.length; i++) {
  const row = candidates[i];
  const link = String(row.name || '').match(/\]\((https?:\/\/[^)]+)\)/i);
  const productUrl = link?.[1] || row.url;
  let check = { ...row, name: String(row.name || '').replace(/^\[([^\]]+)\]\(https?:\/\/[^)]+\)$/, '$1'), product_url: productUrl, verification: 'not_verified', detail_price: '', detail_currency: '' };
  if (productUrl && productUrl !== row.source_page) {
    try {
      const detail = await api('scrape', { url: productUrl, formats: ['html'], onlyMainContent: false });
      const html = detail.data?.html || detail.html || '';
      const blocks = [...String(html).matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
      let found = null;
      for (const block of blocks) {
        try {
          for (const p of flatten(JSON.parse(block[1].trim()))) {
            const offer = first(p.offers) || {};
            const price = clean(offer.price ?? offer.lowPrice);
            const currency = clean(offer.priceCurrency).toUpperCase();
            if (price && currency === 'BHD') {
              found = { name: clean(p.name), price, currency, availability: clean(offer.availability) };
              break;
            }
          }
        } catch {}
        if (found) break;
      }
      if (!found) {
        const text = String(html).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
        const pricePatterns = [
          /(?:itemprop=["']price["'][^>]*content=["'])([\d.,]+)["']/i,
          /(?:content=["'])([\d.,]+)["'][^>]*itemprop=["']price["']/i,
          /(?:data-price|data-product-price|data-final-price)=["']([\d.,]+)["']/i,
          /(?:product:price:amount|og:price:amount)["']?\s+content=["']([\d.,]+)["']/i
        ];
        let amount = '';
        for (const re of pricePatterns) { const m = String(html).match(re); if (m) { amount = m[1]; break; } }
        const currencyMatch = String(html).match(/(?:priceCurrency|itemprop=["']priceCurrency["'][^>]*content)=["']?(BHD|BD|د\.?ب\.?)/i) || text.match(/\b(BHD|BD)\b|د\.?ب\.?/i);
        if (amount && currencyMatch) found = { name: check.name, price: amount, currency: 'BHD', availability: '' };
      }
      if (found) {
        check.detail_price = found.price;
        check.detail_currency = found.currency;
        check.verification = Number(String(found.price).replace(',', '.')) === Number(String(row.price).replace(',', '.')) ? 'verified_match' : 'price_mismatch';
        check.detail_name = found.name;
        check.availability = found.availability;
      } else {
        check.verification = 'no_machine_readable_BHD_price';
      }
    } catch (e) {
      check.verification = 'detail_fetch_failed';
      check.verification_error = e.message;
      console.error('[detail fetch failed] ' + productUrl + ' :: ' + String(e.message).slice(0, 240));
    }
  }
  verified.push(check);
  console.log('[verify ' + (i + 1) + '/' + candidates.length + '] ' + check.verification);
}
const vcols = ['name','price','currency','product_url','detail_price','detail_currency','verification','availability','detail_name','source_page','extraction'];
const vcsv = [vcols.join(','), ...verified.map(r => vcols.map(k => '"' + String(r[k] ?? '').replace(/"/g, '""') + '"').join(','))].join('\n');
await fs.mkdir('output', { recursive: true });
await fs.writeFile('output/products-verification.csv', vcsv, 'utf8');

const cols = ['name','brand','sku','gtin','size','price','currency','availability','url','source_page','extraction'];
const csv = [cols.join(','), ...rows.map(r => cols.map(c => '"' + String(r[c] ?? '').replace(/"/g, '""') + '"').join(','))].join('\n');
await fs.mkdir('output', { recursive: true });
await fs.writeFile('output/products.csv', csv, 'utf8');
await fs.writeFile('output/products.json', JSON.stringify({ scanned_at: new Date().toISOString(), start_url: start.href, pages_scanned: links.length, products_found: rows.length, products: rows }, null, 2));
console.log(`Completed: ${rows.length} product rows from ${links.length} pages.`);
