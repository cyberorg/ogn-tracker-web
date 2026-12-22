// Persistent IGC store (IndexedDB): imported IGC files survive reloads,
// reconnects and app restarts. localStorage is the house pattern for small
// state, but an IGC is up to 10 MB - far past its string quota - so the raw
// file texts live here instead and replay.js re-parses them on restore
// (parsing is deterministic, so a restored track is identical to the import).
// Every access is lazy and failure-tolerant: private mode / disabled storage
// degrades to memory-only (null DB, no-op writes, empty reads).
const IGC_DB_NAME = 'ogn-igc-v1';
const IGC_DB_STORE = 'files';
export const IGC_STORE_MAX_FILES = 12;
export const IGC_STORE_MAX_BYTES = 40 * 1024 * 1024;

let igcDbPromise = null;
function igcDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!igcDbPromise) {
    igcDbPromise = new Promise(resolve => {
      try {
        const req = indexedDB.open(IGC_DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IGC_DB_STORE)) db.createObjectStore(IGC_DB_STORE, { keyPath: 'id' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }
  return igcDbPromise;
}

// Which stored records to drop: keep the newest within both caps. Pure, so the
// eviction policy is unit-tested without a browser.
export function igcStorePrunePlan(records, maxFiles = IGC_STORE_MAX_FILES, maxBytes = IGC_STORE_MAX_BYTES) {
  const sorted = (records || []).filter(Boolean).sort((a, b) => (b.savedAtMs || 0) - (a.savedAtMs || 0));
  const drop = [];
  let total = 0;
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    total += String(r.text || '').length; // IGC is ASCII: chars ~ bytes
    // The newest record always survives: a just-imported file must never be
    // evicted by its own save (one record may exceed the cap; the rest prune).
    if (i > 0 && (i >= maxFiles || total > maxBytes)) drop.push(r.id);
  }
  return drop;
}

export async function igcStoreList() {
  const db = await igcDb();
  if (!db) return [];
  return new Promise(resolve => {
    try {
      const req = db.transaction(IGC_DB_STORE, 'readonly').objectStore(IGC_DB_STORE).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    } catch (_) {
      resolve([]);
    }
  });
}

export async function igcStoreDelete(id) {
  if (!id) return;
  const db = await igcDb();
  if (!db) return;
  try { db.transaction(IGC_DB_STORE, 'readwrite').objectStore(IGC_DB_STORE).delete(id); } catch (_) {}
}

async function igcStoreDeleteWhere(pred) {
  const list = await igcStoreList();
  for (const r of list) if (pred(r)) await igcStoreDelete(r.id);
}

// Store one imported file: replaces an earlier copy of the same file, then
// prunes to the caps (oldest first).
export async function igcStorePut(record) {
  if (!record || !record.id || typeof record.text !== 'string') return;
  const db = await igcDb();
  if (!db) return;
  try {
    if (record.filename) await igcStoreDeleteWhere(r => r.filename === record.filename && r.id !== record.id);
    const list = await igcStoreList();
    for (const id of igcStorePrunePlan([...list.filter(r => r.id !== record.id), record])) await igcStoreDelete(id);
    db.transaction(IGC_DB_STORE, 'readwrite').objectStore(IGC_DB_STORE).put(record);
  } catch (_) {}
}

// The user removed the IGC chip: forget the file (by id, plus any stale copy
// under an older id that carries the same filename).
export async function igcStoreForget(id, filename) {
  await igcStoreDelete(id);
  if (filename) await igcStoreDeleteWhere(r => r.filename === filename);
}

// Test hook: drop the cached connection so a fresh environment re-opens.
export function igcStoreResetForTests() {
  igcDbPromise = null;
}
