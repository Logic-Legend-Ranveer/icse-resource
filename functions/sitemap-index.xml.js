export async function onRequest({ request }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const upstream = await fetch(
    "https://icse-file-proxy1.bybro.workers.dev/sitemap.xml",
    {
      method: request.method,
      headers: {
        "User-Agent": request.headers.get("User-Agent") || "",
        "X-Forwarded-Bot": "1",
      },
    }
  );

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: {
      "Content-Type":
        upstream.headers.get("Content-Type") ||
        "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}