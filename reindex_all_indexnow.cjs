const fs = require("fs");

const HOST = "icse-resource.pages.dev";
const BASE_URL = `https://${HOST}`;
const MANIFEST_PATH = "public/files.json";
const BATCH_SIZE = 10000;

function collectFileIds(nodes, ids = new Set()) {
  if (!Array.isArray(nodes)) return ids;
  for (const node of nodes) {
    if (Array.isArray(node.children)) {
      collectFileIds(node.children, ids);
    }
    if (node.type === "file") {
      const id = node.fileId || node.id;
      if (id) ids.add(String(id).trim());
    }
  }
  return ids;
}

async function main() {
  const apiKey = (process.argv[2] || process.env.INDEXNOW_KEY || "").trim();
  if (!apiKey) {
    console.error("❌ Missing key. Run: node reindex_all_indexnow.cjs YOUR_INDEXNOW_KEY");
    process.exit(1);
  }

  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error(`❌ Could not find ${MANIFEST_PATH}. Run this from your project root.`);
    process.exit(1);
  }

  // 1. Verify the key file is live on Cloudflare Pages before submitting
  const keyLocation = `${BASE_URL}/${apiKey}.txt`;
  const keyCheck = await fetch(keyLocation);
  const keyText = keyCheck.ok ? (await keyCheck.text()).trim() : "";
  if (!keyCheck.ok || keyText !== apiKey) {
    console.error(`❌ Key verification file check failed at ${keyLocation} (HTTP ${keyCheck.status}).`);
    console.error("   Make sure public/<YOUR_KEY>.txt is pushed and deployed first.");
    process.exit(1);
  }

  // 2. Collect homepage + all ~5,312 ?file= URLs from public/files.json
  const rawTree = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const fileIds = collectFileIds(rawTree);
  const urlList = [
    `${BASE_URL}/`,
    ...Array.from(fileIds).map((id) => `${BASE_URL}/?file=${encodeURIComponent(id)}`),
  ];

  console.log(`📦 Collected ${urlList.length} URLs. Submitting to IndexNow...`);

  // 3. Submit in batches of up to 10,000 URLs
  for (let i = 0; i < urlList.length; i += BATCH_SIZE) {
    const batch = urlList.slice(i, i + BATCH_SIZE);
    const res = await fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        host: HOST,
        key: apiKey,
        keyLocation,
        urlList: batch,
      }),
    });

    const body = await res.text();
    if (res.status !== 200 && res.status !== 202) {
      throw new Error(`IndexNow rejected batch (HTTP ${res.status}): ${body}`);
    }

    console.log(`✅ Batch ${Math.floor(i / BATCH_SIZE) + 1} (${batch.length} URLs) accepted with HTTP ${res.status}.`);
  }
}

main().catch((err) => {
  console.error("❌ Bulk IndexNow error:", err.message || err);
  process.exit(1);
});