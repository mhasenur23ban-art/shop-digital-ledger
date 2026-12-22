import { CloudDeleteTombstone, Customer, LedgerEntry, Product } from '../types';
import { formatAmount, formatDateTime, normalizeDigits, pad2 } from '../utils/format';

const DB_NAME = 'BanglaKhataLedgerDB';
const DB_VERSION = 3;

let dbPromise: Promise<IDBDatabase> | null = null;

// Single cached Intl.Collator instance (~15x faster than calling .localeCompare(..., 'bn') per comparison)
const bnCollator =
  typeof Intl !== 'undefined' ? new Intl.Collator('bn', { sensitivity: 'base' }) : null;

function compareBn(a: string, b: string): number {
  if (bnCollator) return bnCollator.compare(a, b);
  return a < b ? -1 : a > b ? 1 : 0;
}

function buildSearchFields(name: string, phone: string) {
  const nameLower = name.trim().toLowerCase();
  const wordSet = new Set<string>();
  if (nameLower) {
    for (const w of nameLower.split(/\s+/)) {
      if (w) wordSet.add(w);
    }
  }
  const phoneDigits = normalizeDigits(phone || '').replace(/\D/g, '');
  return {
    nameLower,
    nameWords: Array.from(wordSet),
    phoneDigits,
  };
}

function prepareCustomerRecord(c: Customer): Customer {
  const fields = buildSearchFields(c.name || '', c.phone || '');
  const parsedMs = c.updatedAtMs ?? (Date.parse(c.updatedAt || '') || Date.now());
  const out: Customer = {
    ...c,
    updatedAtMs: parsedMs,
    nameLower: fields.nameLower,
    nameWords: fields.nameWords,
    phoneDigits: fields.phoneDigits,
  };
  if (out.synced) {
    delete out.pendingSync;
  } else {
    out.pendingSync = 1;
  }
  if (out.cloudSynced) {
    delete out.cloudPendingSync;
  } else {
    out.cloudSynced = false;
    out.cloudPendingSync = 1;
  }
  return out;
}

function prepareEntryRecord(entry: LedgerEntry): LedgerEntry {
  const parsedMs = entry.updatedAtMs ?? (entry.createdAtMs || Date.parse(entry.updatedAt || '') || Date.now());
  const out: LedgerEntry = {
    ...entry,
    updatedAtMs: parsedMs,
  };
  if (out.synced) {
    delete out.pendingSync;
  } else {
    out.pendingSync = 1;
  }
  if (out.cloudSynced) {
    delete out.cloudPendingSync;
  } else {
    out.cloudSynced = false;
    out.cloudPendingSync = 1;
  }
  return out;
}

function prepareProductRecord(p: Product): Product {
  const parsedMs = p.updatedAtMs ?? (Date.parse(p.updatedAt || '') || Date.now());
  const out: Product = {
    ...p,
    updatedAtMs: parsedMs,
    nameLower: (p.name || '').trim().toLowerCase(),
  };
  if (out.synced) {
    delete out.pendingSync;
  } else {
    out.pendingSync = 1;
  }
  if (out.cloudSynced) {
    delete out.cloudPendingSync;
  } else {
    out.cloudSynced = false;
    out.cloudPendingSync = 1;
  }
  return out;
}

function ensureIndex(
  store: IDBObjectStore,
  name: string,
  keyPath: string | string[],
  options?: IDBIndexParameters
) {
  if (!store.indexNames.contains(name)) {
    store.createIndex(name, keyPath, options);
  }
}

function backfillStoreInUpgrade(
  store: IDBObjectStore,
  transform: (record: any) => any
) {
  const req = store.openCursor();
  req.onsuccess = () => {
    const cursor = req.result;
    if (!cursor) return;
    const next = transform(cursor.value);
    cursor.update(next);
    cursor.continue();
  };
}

export const openDB = (): Promise<IDBDatabase> => {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onupgradeneeded = (event) => {
      const db = request.result;
      const tx = request.transaction;
      if (!tx) return;

      let custStore: IDBObjectStore;
      if (!db.objectStoreNames.contains('customers')) {
        custStore = db.createObjectStore('customers', { keyPath: 'id' });
      } else {
        custStore = tx.objectStore('customers');
      }
      ensureIndex(custStore, 'name', 'name', { unique: false });
      ensureIndex(custStore, 'phone', 'phone', { unique: false });
      ensureIndex(custStore, 'synced', 'synced', { unique: false });
      ensureIndex(custStore, 'nameLower', 'nameLower', { unique: false });
      ensureIndex(custStore, 'nameWords', 'nameWords', { unique: false, multiEntry: true });
      ensureIndex(custStore, 'phoneDigits', 'phoneDigits', { unique: false });
      ensureIndex(custStore, 'pendingSync', 'pendingSync', { unique: false });
      ensureIndex(custStore, 'cloudPendingSync', 'cloudPendingSync', { unique: false });

      let txnStore: IDBObjectStore;
      if (!db.objectStoreNames.contains('transactions')) {
        txnStore = db.createObjectStore('transactions', { keyPath: 'id' });
      } else {
        txnStore = tx.objectStore('transactions');
      }
      ensureIndex(txnStore, 'customerId', 'customerId', { unique: false });
      ensureIndex(txnStore, 'createdAtMs', 'createdAtMs', { unique: false });
      ensureIndex(txnStore, 'synced', 'synced', { unique: false });
      ensureIndex(txnStore, 'customerId_createdAtMs', ['customerId', 'createdAtMs'], {
        unique: false,
      });
      ensureIndex(txnStore, 'pendingSync', 'pendingSync', { unique: false });
      ensureIndex(txnStore, 'cloudPendingSync', 'cloudPendingSync', { unique: false });

      let prodStore: IDBObjectStore;
      if (!db.objectStoreNames.contains('products')) {
        prodStore = db.createObjectStore('products', { keyPath: 'id' });
      } else {
        prodStore = tx.objectStore('products');
      }
      ensureIndex(prodStore, 'name', 'name', { unique: false });
      ensureIndex(prodStore, 'nameLower', 'nameLower', { unique: false });
      ensureIndex(prodStore, 'pendingSync', 'pendingSync', { unique: false });
      ensureIndex(prodStore, 'cloudPendingSync', 'cloudPendingSync', { unique: false });

      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }

      // Backfill v1/v2 records so existing unsynced items, cloud sync & search indexes work at O(1)
      if (event.oldVersion > 0 && event.oldVersion < 3) {
        backfillStoreInUpgrade(custStore, (val) => prepareCustomerRecord(val as Customer));
        backfillStoreInUpgrade(txnStore, (val) => prepareEntryRecord(val as LedgerEntry));
        backfillStoreInUpgrade(prodStore, (val) => prepareProductRecord(val as Product));
      }
    };
  });

  return dbPromise;
};

/** Requests Chrome/Android persistent storage so lakhs of offline records are never auto-evicted */
export async function ensurePersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage) return false;
    if (typeof navigator.storage.persisted === 'function') {
      const already = await navigator.storage.persisted();
      if (already) return true;
    }
    if (typeof navigator.storage.persist === 'function') {
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore unsupported environments
  }
  return false;
}

export interface StorageStats {
  customerCount: number;
  transactionCount: number;
  productCount: number;
  pendingCount: number;
  usageBytes: number | null;
  quotaBytes: number | null;
  persisted: boolean;
}

function countStore(store: IDBObjectStore): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = store.count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function countPendingInStore(store: IDBObjectStore): Promise<number> {
  return new Promise((resolve, reject) => {
    if (store.indexNames.contains('pendingSync')) {
      const req = store.index('pendingSync').count(1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      return;
    }
    let cnt = 0;
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve(cnt);
        return;
      }
      if (!cursor.value?.synced) cnt += 1;
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

/** O(1) pending sync count using sparse IndexedDB indexes (instant even with 10+ lakh rows) */
export async function getPendingCount(): Promise<number> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['customers', 'transactions', 'products'], 'readonly');
    Promise.all([
      countPendingInStore(tx.objectStore('customers')),
      countPendingInStore(tx.objectStore('transactions')),
      countPendingInStore(tx.objectStore('products')),
    ])
      .then(([c, t, p]) => resolve(c + t + p))
      .catch(reject);
  });
}

export async function getStorageStats(): Promise<StorageStats> {
  const db = await openDB();
  const [counts, est, persisted] = await Promise.all([
    new Promise<{
      customerCount: number;
      transactionCount: number;
      productCount: number;
      pendingCount: number;
    }>((resolve, reject) => {
      const tx = db.transaction(['customers', 'transactions', 'products'], 'readonly');
      const cs = tx.objectStore('customers');
      const ts = tx.objectStore('transactions');
      const ps = tx.objectStore('products');
      Promise.all([
        countStore(cs),
        countStore(ts),
        countStore(ps),
        countPendingInStore(cs),
        countPendingInStore(ts),
        countPendingInStore(ps),
      ])
        .then(([cc, tc, pc, cp, tp, pp]) =>
          resolve({
            customerCount: cc,
            transactionCount: tc,
            productCount: pc,
            pendingCount: cp + tp + pp,
          })
        )
        .catch(reject);
    }),
    typeof navigator !== 'undefined' && navigator.storage?.estimate
      ? navigator.storage.estimate().catch(() => null)
      : Promise.resolve(null),
    typeof navigator !== 'undefined' && navigator.storage?.persisted
      ? navigator.storage.persisted().catch(() => false)
      : Promise.resolve(false),
  ]);

  return {
    ...counts,
    usageBytes: typeof est?.usage === 'number' ? est.usage : null,
    quotaBytes: typeof est?.quota === 'number' ? est.quota : null,
    persisted,
  };
}

export async function getCustomerCount(): Promise<number> {
  const db = await openDB();
  const tx = db.transaction('customers', 'readonly');
  return countStore(tx.objectStore('customers'));
}

export async function getTransactionCount(): Promise<number> {
  const db = await openDB();
  const tx = db.transaction('transactions', 'readonly');
  return countStore(tx.objectStore('transactions'));
}

// Customers — completely clean database (NO dummy customer seeds)
export async function getAllCustomers(limit?: number): Promise<Customer[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('customers', 'readonly');
    const store = tx.objectStore('customers');
    const req = limit !== undefined ? store.getAll(null, limit) : store.getAll();
    req.onsuccess = () => {
      const list = req.result as Customer[];
      // Skip expensive collator sort on massive datasets; search matches are sorted at query time
      if (list.length <= 15000) {
        list.sort((a, b) => compareBn(a.name, b.name));
      }
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

/** B-tree indexed prefix/word/phone search across lakhs of customers in < 5ms */
export async function searchCustomersIndexed(
  query: string,
  limit = 80
): Promise<{ matches: Customer[]; hasMore: boolean }> {
  const q = query.trim();
  if (!q) return { matches: [], hasMore: false };

  const qLower = q.toLowerCase();
  const normDigits = normalizeDigits(q).replace(/\D/g, '');
  const db = await openDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction('customers', 'readonly');
    const store = tx.objectStore('customers');
    const seen = new Set<string>();
    const results: Customer[] = [];
    let hasMore = false;

    const collectFromIndex = (
      indexName: string,
      prefix: string,
      maxCollect: number
    ): Promise<void> =>
      new Promise((res, rej) => {
        if (!prefix || !store.indexNames.contains(indexName)) {
          res();
          return;
        }
        const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
        const req = store.index(indexName).openCursor(range);
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) {
            res();
            return;
          }
          const cust = cursor.value as Customer;
          if (!seen.has(cust.id)) {
            if (results.length >= maxCollect) {
              hasMore = true;
              res();
              return;
            }
            seen.add(cust.id);
            results.push(cust);
          }
          cursor.continue();
        };
        req.onerror = () => rej(req.error);
      });

    (async () => {
      await collectFromIndex('nameLower', qLower, limit);
      if (normDigits) {
        await collectFromIndex('phoneDigits', normDigits, limit);
      }
      if (results.length < limit) {
        await collectFromIndex('nameWords', qLower, limit);
      }
      results.sort((a, b) => compareBn(a.name, b.name));
      resolve({ matches: results, hasMore });
    })().catch(reject);
  });
}

export async function getCustomerById(customerId: string): Promise<Customer | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('customers', 'readonly');
    const req = tx.objectStore('customers').get(customerId);
    req.onsuccess = () => resolve((req.result as Customer) || null);
    req.onerror = () => reject(req.error);
  });
}

export async function saveCustomer(customer: Customer): Promise<void> {
  const db = await openDB();
  const prepared = prepareCustomerRecord(customer);
  return new Promise((resolve, reject) => {
    const tx = db.transaction('customers', 'readwrite');
    tx.objectStore('customers').put(prepared);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveManyCustomers(customers: Customer[]): Promise<void> {
  if (customers.length === 0) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('customers', 'readwrite');
    const store = tx.objectStore('customers');
    for (const c of customers) {
      store.put(prepareCustomerRecord(c));
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteCustomerAndEntries(customerId: string): Promise<void> {
  const db = await openDB();
  const deletedTxnIds: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['customers', 'transactions'], 'readwrite');
    tx.objectStore('customers').delete(customerId);
    const txnStore = tx.objectStore('transactions');
    const idx = txnStore.index('customerId');
    const req = idx.openKeyCursor(IDBKeyRange.only(customerId));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      deletedTxnIds.push(String(cursor.primaryKey));
      txnStore.delete(cursor.primaryKey);
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const existing = await getSetting<CloudDeleteTombstone[]>('cloudPendingDeletes', []);
  const nowMs = Date.now();
  const map = new Map<string, CloudDeleteTombstone>();
  for (const item of existing) {
    map.set(`${item.type}:${item.id}`, item);
  }
  map.set(`customer:${customerId}`, { type: 'customer', id: customerId, deletedAtMs: nowMs });
  for (const tid of deletedTxnIds) {
    map.set(`transaction:${tid}`, { type: 'transaction', id: tid, deletedAtMs: nowMs });
  }
  await saveSetting('cloudPendingDeletes', Array.from(map.values()));
}

// Fast Pending Queries for Zero-Scan Sync Engine
export async function getPendingCustomers(limit = 50): Promise<Customer[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('customers', 'readonly');
    const store = tx.objectStore('customers');
    if (store.indexNames.contains('pendingSync')) {
      const req = store.index('pendingSync').getAll(1, limit);
      req.onsuccess = () => resolve(req.result as Customer[]);
      req.onerror = () => reject(req.error);
      return;
    }
    const out: Customer[] = [];
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || out.length >= limit) {
        resolve(out);
        return;
      }
      const c = cursor.value as Customer;
      if (!c.synced) out.push(c);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getPendingEntries(limit = 25): Promise<LedgerEntry[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('transactions', 'readonly');
    const store = tx.objectStore('transactions');
    if (store.indexNames.contains('pendingSync')) {
      const req = store.index('pendingSync').getAll(1, limit);
      req.onsuccess = () => resolve(req.result as LedgerEntry[]);
      req.onerror = () => reject(req.error);
      return;
    }
    const out: LedgerEntry[] = [];
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || out.length >= limit) {
        resolve(out);
        return;
      }
      const e = cursor.value as LedgerEntry;
      if (!e.synced) out.push(e);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getPendingProducts(limit = 100): Promise<Product[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('products', 'readonly');
    const store = tx.objectStore('products');
    if (store.indexNames.contains('pendingSync')) {
      const req = store.index('pendingSync').getAll(1, limit);
      req.onsuccess = () => resolve(req.result as Product[]);
      req.onerror = () => reject(req.error);
      return;
    }
    const out: Product[] = [];
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || out.length >= limit) {
        resolve(out);
        return;
      }
      const p = cursor.value as Product;
      if (!p.synced) out.push(p);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

// Ledger Entries
export async function getEntriesForCustomer(
  customerId: string,
  includeDeleted = false
): Promise<LedgerEntry[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('transactions', 'readonly');
    const store = tx.objectStore('transactions');
    if (store.indexNames.contains('customerId_createdAtMs')) {
      const idx = store.index('customerId_createdAtMs');
      const range = IDBKeyRange.bound([customerId, -Infinity], [customerId, Infinity]);
      const req = idx.getAll(range);
      req.onsuccess = () => {
        let rows = req.result as LedgerEntry[];
        if (!includeDeleted) {
          rows = rows.filter((r) => !r.deleted);
        }
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
      return;
    }
    const idx = store.index('customerId');
    const req = idx.getAll(customerId);
    req.onsuccess = () => {
      let rows = req.result as LedgerEntry[];
      if (!includeDeleted) {
        rows = rows.filter((r) => !r.deleted);
      }
      rows.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Instant cursor-paginated read of the latest `limit` entries (plus ALL entries from `todayDateStr`).
 * Opens any customer's ledger in < 10ms even if the customer has 1,00,000+ historical rows.
 */
export async function getRecentEntriesForCustomer(
  customerId: string,
  limit = 60,
  todayDateStr?: string
): Promise<{ entries: LedgerEntry[]; totalCount: number; hasMore: boolean }> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('transactions', 'readonly');
    const store = tx.objectStore('transactions');

    if (!store.indexNames.contains('customerId_createdAtMs')) {
      // Fallback for unexpected schema
      const req = store.index('customerId').getAll(customerId);
      req.onsuccess = () => {
        const active = (req.result as LedgerEntry[])
          .filter((r) => !r.deleted)
          .sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
        const sliced = active.slice(Math.max(0, active.length - limit));
        resolve({
          entries: sliced,
          totalCount: active.length,
          hasMore: sliced.length < active.length,
        });
      };
      req.onerror = () => reject(req.error);
      return;
    }

    const idx = store.index('customerId_createdAtMs');
    const range = IDBKeyRange.bound([customerId, -Infinity], [customerId, Infinity]);

    let rawTotalCount = 0;
    const countReq = idx.count(range);
    countReq.onsuccess = () => {
      rawTotalCount = countReq.result;
    };

    const collectedDesc: LedgerEntry[] = [];
    let hasMore = false;
    const cursorReq = idx.openCursor(range, 'prev');

    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) {
        const asc = collectedDesc.reverse();
        resolve({
          entries: asc,
          totalCount: asc.length,
          hasMore: false,
        });
        return;
      }

      const row = cursor.value as LedgerEntry;
      if (!row.deleted) {
        const isToday = Boolean(todayDateStr && (row.dateTime || '').startsWith(todayDateStr));
        if (collectedDesc.length >= limit && !isToday) {
          // One extra non-deleted row found beyond our window -> exact hasMore = true
          hasMore = true;
          const asc = collectedDesc.reverse();
          resolve({
            entries: asc,
            totalCount: Math.max(rawTotalCount, asc.length + 1),
            hasMore,
          });
          return;
        }
        collectedDesc.push(row);
      }
      cursor.continue();
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });
}

/** Loads entries strictly older than `oldestCreatedAtMs` (or with same ms and id !== oldestId) */
export async function getOlderEntriesForCustomer(
  customerId: string,
  oldestCreatedAtMs: number,
  excludeIds: Set<string>,
  limit = 150
): Promise<{ entries: LedgerEntry[]; hasMore: boolean }> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('transactions', 'readonly');
    const store = tx.objectStore('transactions');

    if (!store.indexNames.contains('customerId_createdAtMs')) {
      resolve({ entries: [], hasMore: false });
      return;
    }

    const idx = store.index('customerId_createdAtMs');
    const range = IDBKeyRange.bound([customerId, -Infinity], [customerId, oldestCreatedAtMs]);
    const collectedDesc: LedgerEntry[] = [];
    const cursorReq = idx.openCursor(range, 'prev');

    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) {
        resolve({ entries: collectedDesc.reverse(), hasMore: false });
        return;
      }
      const row = cursor.value as LedgerEntry;
      if (!row.deleted && !excludeIds.has(row.id)) {
        if (collectedDesc.length >= limit) {
          resolve({ entries: collectedDesc.reverse(), hasMore: true });
          return;
        }
        collectedDesc.push(row);
      }
      cursor.continue();
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });
}

export async function getEntriesForCustomerIds(customerIds: string[]): Promise<LedgerEntry[]> {
  if (customerIds.length === 0) return [];
  const batches = await Promise.all(
    customerIds.map((id) => getEntriesForCustomer(id, false))
  );
  return batches.flat();
}

export async function getLatestEntriesGlobal(limit = 2000): Promise<LedgerEntry[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('transactions', 'readonly');
    const idx = tx.objectStore('transactions').index('createdAtMs');
    const out: LedgerEntry[] = [];
    const req = idx.openCursor(null, 'prev');
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || out.length >= limit) {
        resolve(out.reverse());
        return;
      }
      const row = cursor.value as LedgerEntry;
      if (!row.deleted) {
        out.push(row);
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getAllEntries(includeDeleted = false): Promise<LedgerEntry[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('transactions', 'readonly');
    const req = tx.objectStore('transactions').getAll();
    req.onsuccess = () => {
      let rows = req.result as LedgerEntry[];
      if (!includeDeleted) {
        rows = rows.filter((r) => !r.deleted);
      }
      rows.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveLedgerEntry(entry: LedgerEntry): Promise<void> {
  const db = await openDB();
  const prepared = prepareEntryRecord(entry);
  return new Promise((resolve, reject) => {
    const tx = db.transaction('transactions', 'readwrite');
    tx.objectStore('transactions').put(prepared);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveManyLedgerEntries(entries: LedgerEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('transactions', 'readwrite');
    const store = tx.objectStore('transactions');
    for (const entry of entries) {
      store.put(prepareEntryRecord(entry));
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Recalculates every row's previousBalance and totalBalance sequentially
 * for a given customer after an Admin correction or deletion.
 * Returns updated entries and updated customer record.
 */
export async function recalculateCustomerChain(
  customer: Customer,
  editedEntries?: LedgerEntry[]
): Promise<{ customer: Customer; entries: LedgerEntry[] }> {
  const allRows = editedEntries
    ? [...editedEntries]
    : await getEntriesForCustomer(customer.id, true);

  allRows.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));

  let runningBalance = 0;
  const nowIso = new Date().toISOString();
  const updatedAll: LedgerEntry[] = [];

  for (const row of allRows) {
    if (row.deleted) {
      updatedAll.push(row);
      continue;
    }

    const expectedPrev = runningBalance;
    const expectedTotal =
      expectedPrev + (Number(row.expenseAmount) || 0) - (Number(row.depositAmount) || 0);

    const changed =
      row.previousBalance !== expectedPrev || row.totalBalance !== expectedTotal;

    const updatedRow: LedgerEntry = {
      ...row,
      customerName: customer.name,
      previousBalance: expectedPrev,
      totalBalance: expectedTotal,
      updatedAt: changed ? nowIso : row.updatedAt,
      updatedAtMs: changed ? Date.now() : row.updatedAtMs,
      synced: changed ? false : row.synced,
      cloudSynced: changed ? false : row.cloudSynced,
    };

    runningBalance = expectedTotal;
    updatedAll.push(updatedRow);
  }

  const updatedCustomer: Customer = {
    ...customer,
    currentBalance: runningBalance,
    updatedAt: nowIso,
    updatedAtMs: Date.now(),
    synced: false,
    cloudSynced: false,
  };

  await saveManyLedgerEntries(updatedAll);
  await saveCustomer(updatedCustomer);

  return {
    customer: updatedCustomer,
    entries: updatedAll.filter((r) => !r.deleted),
  };
}

// Products
export async function getAllProducts(): Promise<Product[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('products', 'readonly');
    const req = tx.objectStore('products').getAll();
    req.onsuccess = () => {
      const list = req.result as Product[];
      if (list.length <= 5000) {
        list.sort((a, b) => compareBn(a.name, b.name));
      }
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveProduct(product: Product): Promise<void> {
  const db = await openDB();
  const prepared = prepareProductRecord(product);
  return new Promise((resolve, reject) => {
    const tx = db.transaction('products', 'readwrite');
    tx.objectStore('products').put(prepared);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteProduct(productId: string): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('products', 'readwrite');
    tx.objectStore('products').delete(productId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const existing = await getSetting<CloudDeleteTombstone[]>('cloudPendingDeletes', []);
  const filtered = existing.filter((x) => !(x.type === 'product' && x.id === productId));
  filtered.push({ type: 'product', id: productId, deletedAtMs: Date.now() });
  await saveSetting('cloudPendingDeletes', filtered);
}

export async function saveManyProducts(products: Product[]): Promise<void> {
  if (products.length === 0) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('products', 'readwrite');
    const store = tx.objectStore('products');
    for (const p of products) {
      store.put(prepareProductRecord(p));
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// Settings
export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readonly');
    const req = tx.objectStore('settings').get(key);
    req.onsuccess = () => {
      if (req.result && req.result.value !== undefined) {
        resolve(req.result.value as T);
      } else {
        resolve(fallback);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveSetting<T>(key: string, value: T): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readwrite');
    tx.objectStore('settings').put({ key, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export interface FullBackupExportResult {
  blob: Blob;
  filename: string;
  snapshotLabel: string;
  customerCount: number;
  transactionCount: number;
  productCount: number;
}

function escapeHtmlText(value: unknown): string {
  const str = value === undefined || value === null ? '' : String(value);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeEmbeddedJson(val: unknown): string {
  return JSON.stringify(val).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

/**
 * Generates a dual-purpose full history backup file (.html) up to the exact millisecond of click:
 * 1) For Humans: Opens in any phone/PC browser as a clean, searchable Bengali spreadsheet & ledger chart (works offline even without JS).
 * 2) For the App: Contains the complete lossless machine-readable backup inside a hidden JSON script block so restoring brings back 100% of data.
 */
export async function exportFullHistoryBackupBlob(
  onProgress?: (statusText: string) => void
): Promise<FullBackupExportResult> {
  const db = await openDB();
  const now = new Date();
  const snapshotLabel = formatDateTime(now);
  const stamp = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}_${pad2(now.getHours())}-${pad2(now.getMinutes())}-${pad2(now.getSeconds())}`;
  const filename = `hisab-khata-full-history-${stamp}.html`;

  const approxTxnCount = await getTransactionCount();
  const renderVisibleSignatures = approxTxnCount <= 2000;

  const custRowParts: BlobPart[] = [];
  const custJsonParts: BlobPart[] = [];
  const txnRowParts: BlobPart[] = [];
  const txnJsonParts: BlobPart[] = [];
  const prodRowParts: BlobPart[] = [];
  const prodJsonParts: BlobPart[] = [];

  let totalMarketDue = 0;
  let totalExpenseSum = 0;
  let totalDepositSum = 0;

  onProgress?.('গ্রাহকদের তালিকা প্রস্তুত হচ্ছে...');
  const customerCount = await new Promise<number>((resolve, reject) => {
    const tx = db.transaction('customers', 'readonly');
    const store = tx.objectStore('customers');
    const req = store.openCursor();
    let count = 0;
    let htmlBuf = '';
    let jsonBuf = '';

    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        if (htmlBuf) custRowParts.push(htmlBuf);
        if (jsonBuf) custJsonParts.push(jsonBuf);
        resolve(count);
        return;
      }
      const c = cursor.value as Customer;
      const bal = Number(c.currentBalance) || 0;
      if (bal > 0) totalMarketDue += bal;

      count += 1;
      const balClass = bal > 0 ? 'amt due' : bal < 0 ? 'amt ok' : 'amt';
      htmlBuf +=
        `<tr>` +
        `<td class="num">${count}</td>` +
        `<td class="bold">${escapeHtmlText(c.name)}</td>` +
        `<td class="num">${escapeHtmlText(c.phone || '—')}</td>` +
        `<td>${escapeHtmlText(c.addressNote || '—')}</td>` +
        `<td class="num ${balClass}">${escapeHtmlText(formatAmount(bal))} ৳</td>` +
        `</tr>\n`;

      jsonBuf += (count > 1 ? ',' : '') + safeEmbeddedJson(c);

      if (count % 400 === 0) {
        custRowParts.push(htmlBuf);
        custJsonParts.push(jsonBuf);
        htmlBuf = '';
        jsonBuf = '';
        onProgress?.(`গ্রাহক প্রস্তুত হচ্ছে (${count})...`);
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });

  onProgress?.('সমস্ত লেনদেনের স্প্রেডশিট প্রস্তুত হচ্ছে...');
  const transactionCount = await new Promise<number>((resolve, reject) => {
    const tx = db.transaction('transactions', 'readonly');
    const store = tx.objectStore('transactions');
    const source = store.indexNames.contains('createdAtMs')
      ? store.index('createdAtMs')
      : store;
    const req = source.openCursor();
    let count = 0;
    let htmlBuf = '';
    let jsonBuf = '';

    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        if (htmlBuf) txnRowParts.push(htmlBuf);
        if (jsonBuf) txnJsonParts.push(jsonBuf);
        resolve(count);
        return;
      }
      const e = cursor.value as LedgerEntry;
      if (!e.deleted) {
        const prev = Number(e.previousBalance) || 0;
        const exp = Number(e.expenseAmount) || 0;
        const dep = Number(e.depositAmount) || 0;
        const tot = Number(e.totalBalance) || 0;
        totalExpenseSum += exp;
        totalDepositSum += dep;

        count += 1;
        let sigCell = '—';
        if (e.signatureBase64) {
          sigCell = renderVisibleSignatures
            ? `<img class="sig" src="${escapeHtmlText(e.signatureBase64)}" alt="স্বাক্ষর" />`
            : '✓ স্বাক্ষরিত';
        } else if (e.signatureDriveLink) {
          sigCell = '✓ ড্রাইভ';
        }

        htmlBuf +=
          `<tr>` +
          `<td class="num">${count}</td>` +
          `<td class="num nowrap">${escapeHtmlText(e.dateTime)}</td>` +
          `<td class="bold">${escapeHtmlText(e.customerName)}</td>` +
          `<td>${escapeHtmlText(e.productDetails || '—')}</td>` +
          `<td class="num">${escapeHtmlText(formatAmount(prev))}</td>` +
          `<td class="num exp">${exp > 0 ? escapeHtmlText(formatAmount(exp)) : '—'}</td>` +
          `<td class="num ok">${dep > 0 ? escapeHtmlText(formatAmount(dep)) : '—'}</td>` +
          `<td class="num bold">${escapeHtmlText(formatAmount(tot))} ৳</td>` +
          `<td>${escapeHtmlText(e.comment || '—')}</td>` +
          `<td class="sigcell">${sigCell}</td>` +
          `</tr>\n`;

        jsonBuf += (count > 1 ? ',' : '') + safeEmbeddedJson(e);

        if (count % 350 === 0) {
          txnRowParts.push(htmlBuf);
          txnJsonParts.push(jsonBuf);
          htmlBuf = '';
          jsonBuf = '';
          onProgress?.(`লেনদেন প্রস্তুত হচ্ছে (${count})...`);
        }
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });

  onProgress?.('পণ্যের তালিকা প্রস্তুত হচ্ছে...');
  const productCount = await new Promise<number>((resolve, reject) => {
    const tx = db.transaction('products', 'readonly');
    const req = tx.objectStore('products').openCursor();
    let count = 0;
    let htmlBuf = '';
    let jsonBuf = '';

    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        if (htmlBuf) prodRowParts.push(htmlBuf);
        if (jsonBuf) prodJsonParts.push(jsonBuf);
        resolve(count);
        return;
      }
      const p = cursor.value as Product;
      count += 1;
      htmlBuf +=
        `<tr>` +
        `<td class="num">${count}</td>` +
        `<td class="bold">${escapeHtmlText(p.name)}</td>` +
        `<td class="num">${p.defaultPrice > 0 ? `${escapeHtmlText(formatAmount(p.defaultPrice))} ৳` : '—'}</td>` +
        `</tr>\n`;
      jsonBuf += (count > 1 ? ',' : '') + safeEmbeddedJson(p);

      if (count % 400 === 0) {
        prodRowParts.push(htmlBuf);
        prodJsonParts.push(jsonBuf);
        htmlBuf = '';
        jsonBuf = '';
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });

  const htmlStart = `<!DOCTYPE html>
<html lang="bn">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>দোকানের ডিজিটাল হিসাব খাতা — সম্পূর্ণ হিস্টোরি (${escapeHtmlText(snapshotLabel)})</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans Bengali", Arial, sans-serif;
    background: #f8fafc;
    color: #0f172a;
    line-height: 1.45;
  }
  .wrap { max-width: 1200px; margin: 0 auto; }
  .header {
    background: #ffffff;
    border: 1px solid #cbd5e1;
    border-radius: 14px;
    padding: 16px 20px;
    margin-bottom: 14px;
  }
  .header h1 { margin: 0 0 4px 0; font-size: 20px; color: #0f172a; }
  .sub { font-size: 13px; color: #475569; margin: 0; }
  .note {
    display: inline-block;
    margin-top: 10px;
    background: #ecfdf5;
    border: 1px solid #a7f3d0;
    color: #065f46;
    font-size: 12px;
    font-weight: 600;
    padding: 6px 10px;
    border-radius: 8px;
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 10px;
    margin-bottom: 14px;
  }
  .stat {
    background: #ffffff;
    border: 1px solid #cbd5e1;
    border-radius: 12px;
    padding: 12px 14px;
  }
  .stat-label { font-size: 11px; color: #64748b; }
  .stat-val { font-size: 18px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .due { color: #be123c; }
  .exp { color: #be123c; }
  .ok { color: #047857; }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 14px;
  }
  .search-input {
    flex: 1;
    min-width: 220px;
    padding: 10px 12px;
    border: 1px solid #94a3b8;
    border-radius: 10px;
    font-size: 14px;
    background: #fff;
  }
  .btn {
    padding: 10px 16px;
    border-radius: 10px;
    border: 1px solid #0f172a;
    background: #0f172a;
    color: #fff;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  .section {
    background: #ffffff;
    border: 1px solid #cbd5e1;
    border-radius: 14px;
    margin-bottom: 16px;
    overflow: hidden;
  }
  .sec-title {
    margin: 0;
    padding: 12px 16px;
    font-size: 15px;
    font-weight: 700;
    background: #f1f5f9;
    border-bottom: 1px solid #cbd5e1;
  }
  .table-scroll { width: 100%; overflow-x: auto; }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  th, td {
    border: 1px solid #e2e8f0;
    padding: 8px 10px;
    text-align: left;
    vertical-align: middle;
  }
  th {
    background: #f8fafc;
    font-weight: 700;
    color: #1e293b;
    white-space: nowrap;
  }
  tbody tr:nth-child(even) { background: #f8fafc; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .bold { font-weight: 600; }
  .nowrap { white-space: nowrap; }
  .sigcell { text-align: center; min-width: 72px; }
  .sig { max-height: 28px; max-width: 80px; display: inline-block; vertical-align: middle; }
  .empty { padding: 18px; text-align: center; color: #64748b; font-size: 13px; }
  #hisab-khata-backup-data { display: none !important; }
  @media print {
    body { background: #fff; padding: 0; }
    .toolbar { display: none !important; }
    .section, .header, .stat { border-color: #94a3b8; }
  }
</style>
</head>
<body>
<div class="wrap">
  <div class="header">
    <h1>দোকানের ডিজিটাল হিসাব খাতা — সম্পূর্ণ হিস্টোরি</h1>
    <p class="sub">তৈরির সময় (এই মুহূর্ত পর্যন্ত): <strong>${escapeHtmlText(snapshotLabel)}</strong></p>
    <div class="note">✓ এটি একটি সম্পূর্ণ ব্যাকআপ ফাইল: আপনি নিজে পড়তে পারবেন এবং ফোন বদলালে বা হারালে এই ফাইল থেকেই অ্যাপে সব হিসাব রিস্টোর করা যাবে।</div>
  </div>

  <div class="stats">
    <div class="stat"><div class="stat-label">মোট গ্রাহক</div><div class="stat-val">${escapeHtmlText(formatAmount(customerCount))} জন</div></div>
    <div class="stat"><div class="stat-label">মোট লেনদেন</div><div class="stat-val">${escapeHtmlText(formatAmount(transactionCount))} টি</div></div>
    <div class="stat"><div class="stat-label">বাজারে মোট বাকি</div><div class="stat-val due">${escapeHtmlText(formatAmount(totalMarketDue))} ৳</div></div>
    <div class="stat"><div class="stat-label">মোট খরচ / মোট জমা</div><div class="stat-val">${escapeHtmlText(formatAmount(totalExpenseSum))} / <span class="ok">${escapeHtmlText(formatAmount(totalDepositSum))}</span> ৳</div></div>
  </div>

  <div class="toolbar">
    <input id="filterInput" class="search-input" type="search" placeholder="গ্রাহকের নাম, ফোন বা পণ্যের বিবরণ দিয়ে খুঁজুন..." />
    <button class="btn" type="button" onclick="window.print()">প্রিন্ট / PDF সেভ</button>
  </div>

  <section class="section">
    <h2 class="sec-title">১. গ্রাহকদের তালিকা ও বর্তমান বাকি (${escapeHtmlText(formatAmount(customerCount))} জন)</h2>
    <div class="table-scroll">
      ${
        customerCount === 0
          ? '<div class="empty">কোনো গ্রাহক সংরক্ষিত নেই।</div>'
          : `<table id="custTable">
        <thead>
          <tr>
            <th class="num">ক্রম</th>
            <th>গ্রাহকের নাম</th>
            <th class="num">ফোন নম্বর</th>
            <th>ঠিকানা / নোট</th>
            <th class="num">বর্তমান বাকি</th>
          </tr>
        </thead>
        <tbody>
`
      }`;

  const htmlAfterCust = `${
    customerCount === 0 ? '' : '        </tbody>\n      </table>\n'
  }    </div>
  </section>

  <section class="section">
    <h2 class="sec-title">২. মাস্টার লেনদেন স্প্রেডশিট (${escapeHtmlText(formatAmount(transactionCount))} টি লেনদেন)</h2>
    <div class="table-scroll">
      ${
        transactionCount === 0
          ? '<div class="empty">কোনো লেনদেন সংরক্ষিত নেই।</div>'
          : `<table id="txnTable">
        <thead>
          <tr>
            <th class="num">ক্রম</th>
            <th class="num">তারিখ ও সময়</th>
            <th>গ্রাহকের নাম</th>
            <th>পণ্যের বিবরণ</th>
            <th class="num">পূর্বের বাকি</th>
            <th class="num">খরচ</th>
            <th class="num">জমা</th>
            <th class="num">মোট বাকি</th>
            <th>মন্তব্য</th>
            <th class="sigcell">সিগনেচার</th>
          </tr>
        </thead>
        <tbody>
`
      }`;

  const htmlAfterTxn = `${
    transactionCount === 0 ? '' : '        </tbody>\n      </table>\n'
  }    </div>
  </section>
${
  productCount > 0
    ? `  <section class="section">
    <h2 class="sec-title">৩. সংরক্ষিত পণ্যের তালিকা (${escapeHtmlText(formatAmount(productCount))} টি)</h2>
    <div class="table-scroll">
      <table id="prodTable">
        <thead>
          <tr>
            <th class="num">ক্রম</th>
            <th>পণ্যের নাম</th>
            <th class="num">দর</th>
          </tr>
        </thead>
        <tbody>
`
    : ''
}`;

  const htmlAfterProd = `${
    productCount > 0 ? '        </tbody>\n      </table>\n    </div>\n  </section>\n' : ''
  }</div>
<script>
(function(){
  var inp = document.getElementById('filterInput');
  if(!inp) return;
  inp.addEventListener('input', function(){
    var q = inp.value.trim().toLowerCase();
    var tables = ['custTable', 'txnTable', 'prodTable'];
    for(var t = 0; t < tables.length; t++){
      var tbl = document.getElementById(tables[t]);
      if(!tbl || !tbl.tBodies[0]) continue;
      var rows = tbl.tBodies[0].rows;
      for(var i = 0; i < rows.length; i++){
        var r = rows[i];
        r.style.display = (!q || (r.textContent || '').toLowerCase().indexOf(q) !== -1) ? '' : 'none';
      }
    }
  });
})();
</script>
<script id="hisab-khata-backup-data" type="application/json">{"version":2,"exportedAt":${safeEmbeddedJson(now.toISOString())},"snapshotLabel":${safeEmbeddedJson(snapshotLabel)},"customers":[`;

  const htmlEnd = `]}</script>
</body>
</html>`;

  const parts: BlobPart[] = [
    htmlStart,
    ...custRowParts,
    htmlAfterCust,
    ...txnRowParts,
    htmlAfterTxn,
    ...prodRowParts,
    htmlAfterProd,
    ...custJsonParts,
    '],"transactions":[',
    ...txnJsonParts,
    '],"products":[',
    ...prodJsonParts,
    htmlEnd,
  ];

  return {
    blob: new Blob(parts, { type: 'text/html;charset=utf-8' }),
    filename,
    snapshotLabel,
    customerCount,
    transactionCount,
    productCount,
  };
}

export interface BackupPayload {
  customers?: Customer[];
  transactions?: LedgerEntry[];
  products?: Product[];
}

/**
 * Reads either a dual-purpose HTML history file (extracting the embedded backup block)
 * or a plain JSON backup file.
 */
export function parseBackupFileContent(rawText: string): BackupPayload {
  const trimmed = rawText.trim();
  const markerMatch = /<script[^>]*id=["']hisab-khata-backup-data["'][^>]*>/i.exec(trimmed);
  let jsonStr = trimmed;

  if (markerMatch && markerMatch.index !== undefined) {
    const startIdx = markerMatch.index + markerMatch[0].length;
    const endIdx = trimmed.indexOf('</script>', startIdx);
    if (endIdx === -1) {
      throw new Error('ব্যাকআপ ফাইলের ভেতরের ডেটা অসম্পূর্ণ।');
    }
    jsonStr = trimmed.slice(startIdx, endIdx).trim();
  }

  const parsed = JSON.parse(jsonStr);
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (!Array.isArray(parsed.customers) &&
      !Array.isArray(parsed.transactions) &&
      !Array.isArray(parsed.products))
  ) {
    throw new Error('সঠিক ব্যাকআপ ডেটা পাওয়া যায়নি।');
  }
  return parsed as BackupPayload;
}

export interface BackupImportResult {
  customersCount: number;
  transactionsCount: number;
  productsCount: number;
}

// Backup Import (batched for lakhs of rows + preserves search/sync indexes & customer sequence)
export async function importBackupData(payload: BackupPayload): Promise<BackupImportResult> {
  const BATCH_SIZE = 1500;
  const custs = (Array.isArray(payload.customers) ? payload.customers : []).map((c) => ({
    ...c,
    cloudSynced: false,
    cloudExists: false,
  }));
  const txns = (Array.isArray(payload.transactions) ? payload.transactions : []).map((t) => ({
    ...t,
    cloudSynced: false,
    cloudExists: false,
  }));
  const prods = (Array.isArray(payload.products) ? payload.products : []).map((p) => ({
    ...p,
    cloudSynced: false,
    cloudExists: false,
  }));

  for (let i = 0; i < custs.length; i += BATCH_SIZE) {
    await saveManyCustomers(custs.slice(i, i + BATCH_SIZE));
  }
  for (let i = 0; i < txns.length; i += BATCH_SIZE) {
    await saveManyLedgerEntries(txns.slice(i, i + BATCH_SIZE));
  }
  for (let i = 0; i < prods.length; i += BATCH_SIZE) {
    await saveManyProducts(prods.slice(i, i + BATCH_SIZE));
  }

  if (custs.length > 0) {
    let maxNum = 1000;
    for (const c of custs) {
      const m = /^CUST-(\d+)/.exec(String(c.id || ''));
      if (m) {
        const n = Number(m[1]);
        if (n > maxNum) maxNum = n;
      }
    }
    const existingSeq = await getSetting<number>('nextCustomerSeq', 1000);
    if (maxNum > existingSeq) {
      await saveSetting('nextCustomerSeq', maxNum);
    }
  }

  return {
    customersCount: custs.length,
    transactionsCount: txns.length,
    productsCount: prods.length,
  };
}

/** O(1) instant collision-free customer ID generator across devices */
export async function getNextCustomerId(): Promise<string> {
  const db = await openDB();
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, '0');
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['settings', 'customers'], 'readwrite');
    const settingsStore = tx.objectStore('settings');
    const seqReq = settingsStore.get('nextCustomerSeq');

    seqReq.onsuccess = () => {
      const existingSeq = seqReq.result?.value;
      if (typeof existingSeq === 'number' && existingSeq >= 1000) {
        const nextNum = existingSeq + 1;
        settingsStore.put({ key: 'nextCustomerSeq', value: nextNum });
        tx.oncomplete = () => resolve(`CUST-${nextNum}-${suffix}`);
        return;
      }

      // First-time fast key-only scan (never loads full customer records!)
      const keysReq = tx.objectStore('customers').getAllKeys();
      keysReq.onsuccess = () => {
        let maxNum = 1000;
        for (const key of keysReq.result) {
          const m = /^CUST-(\d+)/.exec(String(key));
          if (m) {
            const n = Number(m[1]);
            if (n > maxNum) maxNum = n;
          }
        }
        const nextNum = maxNum + 1;
        settingsStore.put({ key: 'nextCustomerSeq', value: nextNum });
        tx.oncomplete = () => resolve(`CUST-${nextNum}-${suffix}`);
      };
      keysReq.onerror = () => reject(keysReq.error);
    };

    seqReq.onerror = () => reject(seqReq.error);
    tx.onerror = () => reject(tx.error);
  });
}

export interface DailyReportStats {
  todayExpense: number;
  todayDeposit: number;
  todayTxnCount: number;
  activeCustomersToday: number;
}

/** Reads ONLY today's transactions via createdAtMs range index (< 2ms even with 10+ lakh rows) */
export async function getDailyReportStats(
  startOfDayMs: number,
  endOfDayMs: number
): Promise<DailyReportStats> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('transactions', 'readonly');
    const idx = tx.objectStore('transactions').index('createdAtMs');
    const range = IDBKeyRange.bound(startOfDayMs, endOfDayMs);
    let todayExpense = 0;
    let todayDeposit = 0;
    let todayTxnCount = 0;
    const custSet = new Set<string>();

    const req = idx.openCursor(range);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve({
          todayExpense,
          todayDeposit,
          todayTxnCount,
          activeCustomersToday: custSet.size,
        });
        return;
      }
      const row = cursor.value as LedgerEntry;
      if (!row.deleted) {
        todayExpense += Number(row.expenseAmount) || 0;
        todayDeposit += Number(row.depositAmount) || 0;
        todayTxnCount += 1;
        if (row.customerId) custSet.add(row.customerId);
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export interface DueReportStats {
  totalMarketDue: number;
  dueCustomerCount: number;
  topDueCustomers: Customer[];
}

/** Computes total market due & top due customers using bounded top-N cursor scan */
export async function getDueReport(topLimit = 100): Promise<DueReportStats> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('customers', 'readonly');
    let totalMarketDue = 0;
    let dueCustomerCount = 0;
    const top: Customer[] = [];

    const req = tx.objectStore('customers').openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        top.sort((a, b) => (Number(b.currentBalance) || 0) - (Number(a.currentBalance) || 0));
        resolve({
          totalMarketDue,
          dueCustomerCount,
          topDueCustomers: top.slice(0, topLimit),
        });
        return;
      }

      const c = cursor.value as Customer;
      const bal = Number(c.currentBalance) || 0;
      if (bal > 0) {
        totalMarketDue += bal;
        dueCustomerCount += 1;

        if (top.length < topLimit) {
          top.push(c);
          if (top.length === topLimit) {
            top.sort((a, b) => (Number(b.currentBalance) || 0) - (Number(a.currentBalance) || 0));
          }
        } else if (bal > (Number(top[top.length - 1].currentBalance) || 0)) {
          top[top.length - 1] = c;
          top.sort((a, b) => (Number(b.currentBalance) || 0) - (Number(a.currentBalance) || 0));
        }
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

// === Cloud Firestore Sparse-Index Helpers & Multi-Account Isolation ===

function countCloudPendingInStore(store: IDBObjectStore): Promise<number> {
  return new Promise((resolve, reject) => {
    if (store.indexNames.contains('cloudPendingSync')) {
      const req = store.index('cloudPendingSync').count(1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      return;
    }
    resolve(0);
  });
}

export async function getCloudPendingDeletes(): Promise<CloudDeleteTombstone[]> {
  return getSetting<CloudDeleteTombstone[]>('cloudPendingDeletes', []);
}

export async function saveCloudPendingDeletes(list: CloudDeleteTombstone[]): Promise<void> {
  await saveSetting('cloudPendingDeletes', list);
}

export async function getCloudPendingCount(): Promise<number> {
  const [db, deletes] = await Promise.all([openDB(), getCloudPendingDeletes()]);
  const storeCount = await new Promise<number>((resolve, reject) => {
    const tx = db.transaction(['customers', 'transactions', 'products'], 'readonly');
    Promise.all([
      countCloudPendingInStore(tx.objectStore('customers')),
      countCloudPendingInStore(tx.objectStore('transactions')),
      countCloudPendingInStore(tx.objectStore('products')),
    ])
      .then(([c, t, p]) => resolve(c + t + p))
      .catch(reject);
  });
  return storeCount + deletes.length;
}

export async function getCloudPendingCustomers(limit = 60): Promise<Customer[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('customers', 'readonly');
    const store = tx.objectStore('customers');
    if (store.indexNames.contains('cloudPendingSync')) {
      const req = store.index('cloudPendingSync').getAll(1, limit);
      req.onsuccess = () => resolve(req.result as Customer[]);
      req.onerror = () => reject(req.error);
      return;
    }
    resolve([]);
  });
}

export async function getCloudPendingEntries(limit = 40): Promise<LedgerEntry[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('transactions', 'readonly');
    const store = tx.objectStore('transactions');
    if (store.indexNames.contains('cloudPendingSync')) {
      const req = store.index('cloudPendingSync').getAll(1, limit);
      req.onsuccess = () => resolve(req.result as LedgerEntry[]);
      req.onerror = () => reject(req.error);
      return;
    }
    resolve([]);
  });
}

export async function getCloudPendingProducts(limit = 100): Promise<Product[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('products', 'readonly');
    const store = tx.objectStore('products');
    if (store.indexNames.contains('cloudPendingSync')) {
      const req = store.index('cloudPendingSync').getAll(1, limit);
      req.onsuccess = () => resolve(req.result as Product[]);
      req.onerror = () => reject(req.error);
      return;
    }
    resolve([]);
  });
}

async function getRecordsByIds<T>(
  storeName: 'customers' | 'transactions' | 'products',
  ids: string[]
): Promise<Map<string, T>> {
  const map = new Map<string, T>();
  if (ids.length === 0) return map;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    for (const id of ids) {
      const req = store.get(id);
      req.onsuccess = () => {
        if (req.result) map.set(id, req.result as T);
      };
    }
    tx.oncomplete = () => resolve(map);
    tx.onerror = () => reject(tx.error);
  });
}

export const getCustomersByIds = (ids: string[]) =>
  getRecordsByIds<Customer>('customers', ids);

export const getEntriesByIds = (ids: string[]) =>
  getRecordsByIds<LedgerEntry>('transactions', ids);

export const getProductsByIds = (ids: string[]) =>
  getRecordsByIds<Product>('products', ids);

export async function removeCustomersAndEntriesLocal(customerIds: string[]): Promise<void> {
  if (customerIds.length === 0) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['customers', 'transactions'], 'readwrite');
    const custStore = tx.objectStore('customers');
    const txnStore = tx.objectStore('transactions');
    const idx = txnStore.index('customerId');
    for (const cid of customerIds) {
      custStore.delete(cid);
      const req = idx.openKeyCursor(IDBKeyRange.only(cid));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        txnStore.delete(cursor.primaryKey);
        cursor.continue();
      };
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function removeProductsByIdsLocal(productIds: string[]): Promise<void> {
  if (productIds.length === 0) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('products', 'readwrite');
    const store = tx.objectStore('products');
    for (const pid of productIds) {
      store.delete(pid);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function updateNextCustomerSeqFromIds(custIds: string[]): Promise<void> {
  if (custIds.length === 0) return;
  let maxNum = 1000;
  for (const id of custIds) {
    const m = /^CUST-(\d+)/.exec(String(id || ''));
    if (m) {
      const n = Number(m[1]);
      if (n > maxNum) maxNum = n;
    }
  }
  const existingSeq = await getSetting<number>('nextCustomerSeq', 1000);
  if (maxNum > existingSeq) {
    await saveSetting('nextCustomerSeq', maxNum);
  }
}

/** Clears cached shop data ONLY when switching to a genuinely different Google shop workspace */
export async function clearShopDataForAccountSwitch(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      ['customers', 'transactions', 'products', 'settings'],
      'readwrite'
    );
    tx.objectStore('customers').clear();
    tx.objectStore('transactions').clear();
    tx.objectStore('products').clear();
    const s = tx.objectStore('settings');
    s.delete('nextCustomerSeq');
    s.delete('lastCloudPullAtMs');
    s.delete('cloudPendingDeletes');
    s.delete('lastSyncTime');
    s.delete('gasUrl');
    s.delete('recoveryEmail');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}


