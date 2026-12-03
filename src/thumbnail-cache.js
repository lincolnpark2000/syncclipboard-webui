const maxAge = 30 * 86_400_000;
const maxEntries = 512;
const maxEntryBytes = 128 * 1024;
const storeName = 'previews';
let opening;

function openDatabase() {
  if (opening) return opening;
  opening = new Promise((resolve) => {
    let blocked = false;
    const request = globalThis.indexedDB?.open('syncclipboard-thumbnails', 1);
    if (!request) return resolve(null);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(storeName, { keyPath: ['scope', 'key'] });
      store.createIndex('scope', 'scope');
      store.createIndex('savedAt', 'savedAt');
    };
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) return database.close();
      database.onversionchange = () => { database.close(); opening = undefined; };
      database.onclose = () => { opening = undefined; };
      resolve(database);
    };
    request.onerror = () => resolve(null);
    request.onblocked = () => { blocked = true; resolve(null); };
  }).catch(() => null);
  return opening;
}

function trim(store, now) {
  const count = store.count();
  count.onsuccess = () => {
    let excess = count.result - maxEntries;
    const oldest = store.index('savedAt').openKeyCursor();
    oldest.onsuccess = () => {
      const cursor = oldest.result;
      if (!cursor || (excess <= 0 && cursor.key > now - maxAge)) return;
      store.delete(cursor.primaryKey);
      excess--;
      cursor.continue();
    };
  };
}

export function createThumbnailCache(scope) {
  let cleared = false;
  return {
    async get(key) {
      try {
        const database = await openDatabase();
        if (!database || cleared) return null;
        const preview = await new Promise((resolve) => {
          const request = database.transaction(storeName).objectStore(storeName).get([scope, key]);
          request.onsuccess = () => {
            const entry = request.result;
            resolve(entry?.savedAt > Date.now() - maxAge ? entry.preview : null);
          };
          request.onerror = () => resolve(null);
        });
        return cleared ? null : preview;
      } catch {
        return null;
      }
    },
    async put(key, preview) {
      if ((preview.image?.size ?? 0) + (preview.text?.length ?? 0) * 2 > maxEntryBytes) return;
      try {
        const database = await openDatabase();
        if (!database || cleared) return;
        const now = Date.now();
        const store = database.transaction(storeName, 'readwrite').objectStore(storeName);
        store.put({ scope, key, preview, savedAt: now });
        trim(store, now);
      } catch {
        // Browser storage is optional. The in-memory preview is already available.
      }
    },
    async clear() {
      cleared = true;
      try {
        const database = await openDatabase();
        if (!database) return;
        const store = database.transaction(storeName, 'readwrite').objectStore(storeName);
        const request = store.index('scope').openKeyCursor(IDBKeyRange.only(scope));
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          store.delete(cursor.primaryKey);
          cursor.continue();
        };
      } catch {
        // A different login receives a different scope even if storage is unavailable.
      }
    },
  };
}
