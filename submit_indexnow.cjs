const fs = require('fs');

const HOST = 'icse-resource.pages.dev';
const BASE_URL = `https://${HOST}`;
const OLD_MANIFEST_PATH = '/tmp/old_files.json';
const NEW_MANIFEST_PATH = 'public/files.json';
const BATCH_SIZE = 10000;

function extractFileMap(nodes, map = new Map()) {
  if (!Array.isArray(nodes)) return map;
  for (const node of nodes) {
    if (node.type === 'folder' && node.children) {
      extractFileMap(node.children, map);
    } else if (node.type === 'file' && node.fileId) {
      map.set(node.fileId, {
        name: node.name || '',
        size: node.size || 0,
      });
    }
  }
  return map;
}

async function main() {
  const apiKey = (process.env.INDEXNOW_KEY || '').trim();
  if (!apiKey) {
    console.log('ℹ️ INDEXNOW_KEY secret not set. Skipping IndexNow submission.');
    return;
  }

  if (!fs.existsSync(NEW_MANIFEST_PATH)) {
    throw new Error(`Missing ${NEW_MANIFEST_PATH}`);
  }

  const oldNodes = fs.existsSync(OLD_MANIFEST_PATH)
    ? JSON.parse(fs.readFileSync(OLD_MANIFEST_PATH, 'utf8'))
    : [];
  const newNodes = JSON.parse(fs.readFileSync(NEW_MANIFEST_PATH, 'utf8'));

  const oldMap = extractFileMap(oldNodes);
  const newMap = extractFileMap(newNodes);

  const changedIds = new Set();

  // 1. Detect newly added or updated files
  for (const [fileId, meta] of newMap.entries()) {
    const prev = oldMap.get(fileId);
    if (!prev || prev.name !== meta.name || prev.size !== meta.size) {
      changedIds.add(fileId);
    }
  }

  // 2. Detect deleted files so Bing removes stale URLs
  for (const fileId of oldMap.keys()) {
    if (!newMap.has(fileId)) {
      changedIds.add(fileId);
    }
  }

  if (changedIds.size === 0) {
    console.log('✅ No new, updated, or deleted files detected. Skipping IndexNow ping.');
    return;
  }

  const urlList = [
    `${BASE_URL}/`,
    ...Array.from(changedIds).map((id) => `${BASE_URL}/?file=${id}`),
  ];

  console.log(`🚀 Submitting ${urlList.length} URL(s) to IndexNow...`);

  for (let i = 0; i < urlList.length; i += BATCH_SIZE) {
    const batch = urlList.slice(i, i + BATCH_SIZE);
    const res = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        host: HOST,
        key: apiKey,
        keyLocation: `${BASE_URL}/${apiKey}.txt`,
        urlList: batch,
      }),
    });

    const responseText = await res.text();
    if (res.status !== 200 && res.status !== 202) {
      throw new Error(`IndexNow failed (${res.status}): ${responseText}`);
    }

    console.log(`✅ Batch ${Math.floor(i / BATCH_SIZE) + 1} accepted (HTTP ${res.status}).`);
  }
}

main().catch((err) => {
  console.error('❌ IndexNow submission error:', err);
  process.exit(1);
});