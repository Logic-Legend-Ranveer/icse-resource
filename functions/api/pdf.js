/**
 * Cloudflare Pages Function: /api/pdf
 * Proxies PDF Range (206) streams through icse-resource.pages.dev so clients
 * never connect directly to *.workers.dev.
 */
export async function onRequest(context) {
  const { request, env } = context;
  const incomingUrl = new URL(request.url);

  // Build internal Worker URL (/api/pdf -> /pdf) preserving ?id=... query params
  const workerUrl = new URL("https://icse-file-proxy1.bybro.workers.dev/pdf");
  workerUrl.search = incomingUrl.search;

  // Forward method (GET/HEAD/OPTIONS), Range header, and Origin header
  const upstreamRequest = new Request(workerUrl.toString(), request);

  // Use zero-latency Service Binding if configured, otherwise fallback to fetch
  const upstreamResponse = env.PDF_WORKER
    ? await env.PDF_WORKER.fetch(upstreamRequest)
    : await fetch(upstreamRequest);

  // Clone headers and ensure same-origin / CORS & Range headers remain intact
  const headers = new Headers(upstreamResponse.headers);
  const origin = request.headers.get("Origin");
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
  }
  headers.set(
    "Access-Control-Expose-Headers",
    "Accept-Ranges, Content-Range, Content-Length, Content-Type, X-Chunk-Cache, X-Upstream-Source"
  );

  return new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers,
  });
}