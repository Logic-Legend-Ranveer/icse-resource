/**
 * Cloudflare Pages Function: /api/pdf
 * Proxies PDF Range (206) streams through icse-resource.pages.dev so clients
 * never connect directly to *.workers.dev.
 */
export async function onRequest(context) {
  const { request, env } = context;
  const incomingUrl = new URL(request.url);
  const origin = request.headers.get("Origin");

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": origin || "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Range",
        "Access-Control-Expose-Headers":
          "Accept-Ranges, Content-Range, Content-Length, Content-Type, X-Chunk-Cache, X-Upstream-Source",
      },
    });
  }

  // Build internal Worker URL (/api/pdf -> /pdf) preserving ?id=... query params
  const workerUrl = new URL("https://icse-file-proxy1.bybro.workers.dev/pdf");
  workerUrl.search = incomingUrl.search;

  const forwardHeaders = new Headers();
  const rangeHeader = request.headers.get("Range");
  if (rangeHeader) {
    forwardHeaders.set("Range", rangeHeader);
  }
  forwardHeaders.set("Accept-Encoding", "identity");
  if (origin) {
    forwardHeaders.set("Origin", origin);
  }

  const upstreamRequest = new Request(workerUrl.toString(), {
    method: request.method,
    headers: forwardHeaders,
  });

  // Use zero-latency Service Binding if configured, otherwise fallback to fetch
  const upstreamResponse = env.PDF_WORKER
    ? await env.PDF_WORKER.fetch(upstreamRequest)
    : await fetch(upstreamRequest);

  const headers = new Headers(upstreamResponse.headers);
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
  }
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Encoding", "identity");
  headers.set("Cache-Control", "public, max-age=3600, no-transform");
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