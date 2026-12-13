export async function onRequestPost(context) {
  const { request, env } = context;
  const workerUrl = new URL("https://icse-file-proxy1.bybro.workers.dev/download-token");
  const upstreamRequest = new Request(workerUrl.toString(), request);

  return env.PDF_WORKER
    ? await env.PDF_WORKER.fetch(upstreamRequest)
    : await fetch(upstreamRequest);
}