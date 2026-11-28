import { SEARCH_STATES, SITE_STATES } from "./search-engine.mjs";

const DATABASE_NAME = "sherlockfree";
const DATABASE_VERSION = 1;
const SEARCH_STORE = "searches";
const MAX_SAVED_SEARCHES = 8;

function isValidSearchRecord(record) {
  return Boolean(
    record &&
    typeof record.id === "string" &&
    typeof record.username === "string" &&
    /^[A-Za-z0-9._-]{1,100}$/.test(record.username) &&
    [SEARCH_STATES.COMPLETED, SEARCH_STATES.CANCELLED].includes(record.state) &&
    Number.isFinite(record.startedAt) &&
    Number.isFinite(record.finishedAt) &&
    Array.isArray(record.results) &&
    record.results.every((result) =>
      result &&
      typeof result.siteName === "string" &&
      typeof result.category === "string" &&
      typeof result.domain === "string" &&
      typeof result.username === "string" &&
      Object.values(SITE_STATES).includes(result.status) &&
      typeof result.detectionMethod === "string"
    )
  );
}

export function createSearchRecord(snapshot) {
  if (
    !snapshot ||
    typeof snapshot.id !== "string" ||
    typeof snapshot.username !== "string" ||
    ![SEARCH_STATES.COMPLETED, SEARCH_STATES.CANCELLED].includes(snapshot.state) ||
    !Number.isFinite(snapshot.startedAt) ||
    !Number.isFinite(snapshot.finishedAt) ||
    !Array.isArray(snapshot.results)
  ) {
    throw new Error("Only completed or cancelled search snapshots can be saved.");
  }

  const record = {
    id: snapshot.id,
    username: snapshot.username,
    state: snapshot.state,
    startedAt: snapshot.startedAt,
    finishedAt: snapshot.finishedAt,
    durationMs: Math.max(0, snapshot.finishedAt - snapshot.startedAt),
    results: snapshot.results.map((result) => {
      if (!result?.site || typeof result.site.name !== "string") {
        throw new Error("A search result is missing its website identity.");
      }
      return {
        siteName: result.site.name,
        category: typeof result.site.category === "string" ? result.site.category : "",
        domain: typeof result.site.domain === "string" ? result.site.domain : "",
        username: typeof result.username === "string" ? result.username : snapshot.username,
        verifiedUsername: typeof result.verifiedUsername === "string" ? result.verifiedUsername : "",
        status: result.status,
        profileUrl: typeof result.profileUrl === "string" ? result.profileUrl : "",
        detectionMethod: typeof result.detectionMethod === "string" ? result.detectionMethod : "unknown",
        evidence: typeof result.evidence === "string" ? result.evidence : "",
        detail: typeof result.detail === "string" ? result.detail : "",
        attempts: Number.isInteger(result.attempts) ? result.attempts : 0,
        startedAt: Number.isFinite(result.startedAt) ? result.startedAt : null,
        finishedAt: Number.isFinite(result.finishedAt) ? result.finishedAt : null,
      };
    }),
  };

  if (!isValidSearchRecord(record)) throw new Error("Search snapshot contains invalid result data.");
  return record;
}

function openHistoryDatabase(indexedDBImpl) {
  if (!indexedDBImpl || typeof indexedDBImpl.open !== "function") {
    return Promise.reject(new Error("IndexedDB is unavailable; search history cannot be stored."));
  }

  return new Promise((resolve, reject) => {
    const request = indexedDBImpl.open(DATABASE_NAME, DATABASE_VERSION);
    let settled = false;
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(SEARCH_STORE)) {
        database.createObjectStore(SEARCH_STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => {
      if (settled) {
        request.result.close();
        return;
      }
      settled = true;
      resolve(request.result);
    };
    request.onerror = () => {
      if (settled) return;
      settled = true;
      reject(new Error(`Could not open search history: ${request.error?.message || "IndexedDB error"}.`));
    };
    request.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new Error("Search history database upgrade is blocked by another open tab."));
    };
  });
}

function withSearchStore(indexedDBImpl, mode, operation) {
  return openHistoryDatabase(indexedDBImpl).then((database) => new Promise((resolve, reject) => {
    let settled = false;
    let value;
    const finish = (callback, result) => {
      if (settled) return;
      settled = true;
      database.close();
      callback(result);
    };
    let transaction;
    try {
      transaction = database.transaction(SEARCH_STORE, mode);
      transaction.oncomplete = () => finish(resolve, value);
      transaction.onerror = () => finish(reject, new Error(
        `Search history transaction failed: ${transaction.error?.message || "IndexedDB error"}.`,
      ));
      transaction.onabort = () => finish(reject, new Error(
        `Search history transaction was aborted: ${transaction.error?.message || "IndexedDB error"}.`,
      ));
      operation(transaction.objectStore(SEARCH_STORE), (nextValue) => { value = nextValue; });
    } catch (error) {
      try {
        transaction?.abort();
      } catch {
        finish(reject, error);
        return;
      }
      finish(reject, error instanceof Error ? error : new Error("Search history transaction failed."));
    }
  }));
}

export async function readSearchHistory(indexedDBImpl = globalThis.indexedDB) {
  const records = await withSearchStore(indexedDBImpl, "readonly", (store, setValue) => {
    const request = store.getAll();
    request.onsuccess = () => setValue(request.result);
  });
  return records
    .filter(isValidSearchRecord)
    .sort((left, right) => right.startedAt - left.startedAt)
    .slice(0, MAX_SAVED_SEARCHES);
}

export async function saveSearchRecord(snapshot, indexedDBImpl = globalThis.indexedDB) {
  const record = createSearchRecord(snapshot);
  await withSearchStore(indexedDBImpl, "readwrite", (store) => {
    const request = store.getAll();
    request.onsuccess = () => {
      const records = [
        ...request.result.filter((item) => item?.id !== record.id),
        record,
      ].sort((left, right) => right.startedAt - left.startedAt);
      store.put(record);
      for (const oldRecord of records.slice(MAX_SAVED_SEARCHES)) {
        store.delete(oldRecord.id);
      }
    };
  });
  return record;
}

export async function clearSearchHistory(indexedDBImpl = globalThis.indexedDB) {
  await withSearchStore(indexedDBImpl, "readwrite", (store) => {
    store.clear();
  });
}
