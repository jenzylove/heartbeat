// The hosted app's chain relay (Vercel edge function). The app speaks the
// Blockfrost API to /api/chain/...; this forwards to Demeter's preprod
// Blockfrost endpoint with the key from the DEMETER_API_KEY environment
// variable, so the key never reaches the browser. Reads, and the two posts the
// app makes (evaluate and submit), nothing else.

export const config = { runtime: "edge" };

const POSTS = ["/tx/submit", "/utils/txs/evaluate"];

export default async function handler(req) {
  const url = new URL(req.url);
  const path = "/" + (url.searchParams.get("p") ?? "").replace(/^\/+/, "");
  url.searchParams.delete("p");
  const key = process.env.DEMETER_API_KEY;
  if (!key) return new Response(JSON.stringify({ error: "relay not configured" }), { status: 503 });
  if (req.method !== "GET" && !(req.method === "POST" && POSTS.some((p) => path.startsWith(p)))) {
    return new Response(JSON.stringify({ error: "not allowed" }), { status: 405 });
  }
  const qs = url.searchParams.toString();
  const target = `https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0${path}${qs ? `?${qs}` : ""}`;
  const init = { method: req.method, headers: {} };
  const type = req.headers.get("content-type");
  if (type) init.headers["content-type"] = type;
  if (req.method === "POST") init.body = await req.arrayBuffer();
  const r = await fetch(target, init);
  return new Response(r.body, {
    status: r.status,
    headers: { "content-type": r.headers.get("content-type") ?? "application/json", "cache-control": "no-store" },
  });
}
