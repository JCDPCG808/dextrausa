// Same-origin price route for the /calculator page: https://dextrausa.com/api/prices
//
// Prices come from the live PCI product feed (Cin7 "PCI Site" price tier). That feed sends no
// CORS header, so the browser cannot call it from dextrausa.com; this route fetches it
// server-side and caches the answer for 5 minutes. Read-only: nothing here writes to the PCI
// site, its repo or its Supabase.
//
// Success: 200 {"source":"pci-feed","asOf":"<feed generated_at>","prices":{"<SKU>":<number>,...}}
// Failure (feed down, slow, or a SKU missing / not a positive number): 502 {"error":"..."}.
// The calculator then uses its build-time price snapshot and shows "Prices as of <date>,
// confirm by written quote". It never falls back to the old hard-coded prices.
//
// Only /api/prices is routed here (_routes.json).

const FEED_URL = "https://paradisecityindustrial.com/api/products";
const SKUS = ["PCI-DXC3-SET", "PCI-DXC4-SET", "PCI-DXS3-19", "PCI-DXS4-19"];
const CACHE_SECONDS = 300;

const json = (body, status, cacheControl) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": cacheControl,
    },
  });

export async function onRequestGet({ request, env, waitUntil }) {
  // PRICE_FEED_URL is only set for local tests (wrangler --var); production uses the real feed.
  const feedUrl = (env && env.PRICE_FEED_URL) || FEED_URL;
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/prices", request.url).toString(), { method: "GET" });

  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  try {
    const res = await fetch(feedUrl, {
      headers: { accept: "application/json", "user-agent": "dextrausa-price-route/1.0" },
      signal: AbortSignal.timeout(5000),
      cf: { cacheTtl: 0 },
    });
    if (!res.ok) throw new Error("feed HTTP " + res.status);
    const feed = await res.json();
    const rows = Array.isArray(feed && feed.products) ? feed.products : [];
    const prices = {};
    for (const sku of SKUS) {
      const row = rows.find((p) => p && p.sku === sku);
      const price = Number(row && row.unitPrice);
      if (!Number.isFinite(price) || price <= 0) throw new Error("no valid price for " + sku);
      prices[sku.replace(/^PCI-/, "")] = price;
    }
    const ok = json(
      { source: "price-feed", asOf: feed.generated_at || null, prices },
      200,
      `public, max-age=${CACHE_SECONDS}`
    );
    waitUntil(cache.put(cacheKey, ok.clone()));
    return ok;
  } catch (err) {
    // Never cache a failure.
    return json({ error: "price feed unavailable" }, 502, "no-store");
  }
}
