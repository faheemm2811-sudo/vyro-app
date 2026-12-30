import { createClient } from "npm:@supabase/supabase-js@2";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function errorMessage(error: unknown): string {
  if (error && typeof error === "object") {
    const details = error as {
      message?: unknown;
      code?: unknown;
      details?: unknown;
      hint?: unknown;
    };
    const parts = [details.message, details.code, details.details, details.hint]
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0);
    if (parts.length > 0) return parts.join(" | ");
  }
  if (typeof error === "string") return error;
  return JSON.stringify(error) ?? String(error);
}

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return json({ success: false, error: "Method not allowed" }, 405);
  }

  const secret = Deno.env.get("VYRO_INGEST_SECRET");
  if (!secret || req.headers.get("x-vyro-secret") !== secret) {
    return json({ success: false, error: "Unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return json({
      success: false,
      error: "Server configuration is incomplete: Supabase credentials are missing.",
    }, 500);
  }

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return json({ success: false, error: "Request body must be valid JSON." }, 400);
  }

  if (!payload || typeof payload !== "object" || !("items" in payload)) {
    return json({ success: false, error: 'Request body must contain an "items" array.' }, 400);
  }

  const items = (payload as { items: unknown }).items;
  if (!Array.isArray(items) || items.length === 0 || items.length > 500) {
    return json({
      success: false,
      error: '"items" must be a non-empty array containing no more than 500 records.',
    }, 400);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let saved = 0;
  let historySaved = 0;
  const errors: Array<{ index: number; stage: string; error: string }> = [];

  for (let index = 0; index < items.length; index++) {
    const item = items[index] as Record<string, unknown> | null;

    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push({ index, stage: "validation", error: "Each item must be a JSON object." });
      continue;
    }

    const storeId = typeof item.store_id === "string" ? item.store_id.trim() : "";
    const productId = typeof item.product_id === "string" ? item.product_id.trim() : "";
    const sourceName = typeof item.source_name === "string" ? item.source_name.trim() : "";
    const price = item.price_bhd;
    const originalPrice = item.original_price_bhd;
    const productUrl = item.product_url;
    const isAvailable = item.is_available;

    if (!UUID_RE.test(storeId)) {
      errors.push({ index, stage: "validation", error: "store_id must be a valid UUID." });
      continue;
    }
    if (!UUID_RE.test(productId)) {
      errors.push({ index, stage: "validation", error: "product_id must be a valid UUID." });
      continue;
    }
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
      errors.push({ index, stage: "validation", error: "price_bhd must be a finite number greater than zero." });
      continue;
    }
    if (!sourceName) {
      errors.push({ index, stage: "validation", error: "source_name is required and cannot be empty." });
      continue;
    }
    if (originalPrice !== undefined && originalPrice !== null &&
      (typeof originalPrice !== "number" || !Number.isFinite(originalPrice) || originalPrice <= 0)) {
      errors.push({ index, stage: "validation", error: "original_price_bhd must be null or a number greater than zero." });
      continue;
    }
    if (productUrl !== undefined && productUrl !== null && typeof productUrl !== "string") {
      errors.push({ index, stage: "validation", error: "product_url must be a string or null." });
      continue;
    }
    if (isAvailable !== undefined && typeof isAvailable !== "boolean") {
      errors.push({ index, stage: "validation", error: "is_available must be a boolean." });
      continue;
    }

    const collectedAt = new Date().toISOString();
    const record = {
      store_id: storeId,
      product_id: productId,
      price_bhd: price,
      original_price_bhd: originalPrice ?? null,
      product_url: productUrl ?? null,
      source_name: sourceName,
      collected_at: collectedAt,
      is_verified: false,
      is_available: isAvailable ?? true,
    };

    try {
      const { data: old, error: lookupError } = await supabase
        .from("prices")
        .select("id")
        .eq("store_id", storeId)
        .eq("product_id", productId)
        .maybeSingle();

      if (lookupError) throw lookupError;

      const writeResult = old
        ? await supabase.from("prices").update(record).eq("id", old.id)
        : await supabase.from("prices").insert(record);

      if (writeResult.error) throw writeResult.error;
      saved++;
    } catch (error) {
      const message = errorMessage(error);
      errors.push({ index, stage: "prices", error: message });
      continue;
    }

    try {
      const { error: historyError } = await supabase
        .from("price_history")
        .insert({
          store_id: storeId,
          product_id: productId,
          price_bhd: price,
          source_name: sourceName,
          recorded_at: collectedAt,
        });

      if (historyError) throw historyError;
      historySaved++;
    } catch (error) {
      const message = errorMessage(error);
      errors.push({ index, stage: "price_history", error: message });
    }
  }

  const failed = items.length - saved;
  return json({
    success: errors.length === 0,
    received: items.length,
    saved,
    history_saved: historySaved,
    failed,
    errors,
  }, errors.length > 0 ? 207 : 200);
});
