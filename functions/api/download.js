export async function onRequestGet(context) {
  const { request, env } = context;
  const incomingUrl = new URL(request.url);
  const workerUrl = new URL("https://icse-file-proxy1.bybro.workers.dev/download");
  workerUrl.search = incomingUrl.search;

  const upstreamRequest = new Request(workerUrl.toString(), request);
  return env.PDF_WORKER
    ? await env.PDF_WORKER.fetch(upstreamRequest)
    : await fetch(upstreamRequest);
}