export async function onRequestGet({ request }) {
  return fetch("https://icse-file-proxy1.bybro.workers.dev/sitemap.xml", {
    headers: {
      "User-Agent": request.headers.get("User-Agent") || "",
    },
  });
}