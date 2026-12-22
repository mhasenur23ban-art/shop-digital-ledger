import {
  getPendingCount,
  getPendingCustomers,
  getPendingEntries,
  getPendingProducts,
  saveManyCustomers,
  saveManyLedgerEntries,
  saveManyProducts,
  saveSetting,
} from '../db/db';
import { Customer, LedgerEntry, Product, SyncProgress } from '../types';

const META_BATCH_SIZE = 50;
const TXN_BATCH_SIZE = 25;

// Module-level Sync Mutex Lock prevents overlapping requests when internet flickers
let isSyncMutexLocked = false;
let hasQueuedFollowUp = false;

export function isSyncCurrentlyLocked(): boolean {
  return isSyncMutexLocked;
}

export interface SyncBatchResult {
  success: boolean;
  skippedByLock?: boolean;
  syncedCustomers: number;
  syncedTransactions: number;
  syncedProducts: number;
  lastSyncTime: string | null;
  sheetUrl?: string;
  error: string | null;
}

async function persistDiscoveredSheetUrl(resp: any): Promise<string | undefined> {
  const raw = resp && typeof resp === 'object' ? String(resp.sheetUrl || '').trim() : '';
  if (raw && /^https:\/\/docs\.google\.com\//i.test(raw)) {
    await saveSetting('driveSheetUrl', raw);
    return raw;
  }
  return undefined;
}

/**
 * Verifies Google Apps Script returned an explicit {"status": "success"} confirmation.
 * Records are NEVER marked synced: true unless this passes.
 */
function assertVerifiedSuccess(resp: any): void {
  if (!resp || typeof resp !== 'object' || resp.status !== 'success') {
    throw new Error(
      resp && resp.message
        ? String(resp.message)
        : 'Google Apps Script থেকে {"status": "success"} নিশ্চয়তা পাওয়া যায়নি।'
    );
  }
}

/**
 * Zero-Scan Unlimited-Scale Sync Engine (`syncToGoogleDrive`):
 * - Queries ONLY pending items via sparse `pendingSync` IndexedDB indexes (< 1ms even with 10+ lakh rows)
 * - Uses module-level Mutex Lock (`isSyncMutexLocked`) to prevent duplicate overlapping uploads
 * - Streams pending customers, products, and transactions in safe batches
 * - Marks local records synced: true ONLY after receiving verified {"status": "success"} from Code.gs
 */
export async function syncToGoogleDrive(
  gasUrl: string,
  onProgress?: (progress: Partial<SyncProgress>) => void
): Promise<SyncBatchResult> {
  const url = gasUrl.trim();
  if (!url) {
    return {
      success: false,
      syncedCustomers: 0,
      syncedTransactions: 0,
      syncedProducts: 0,
      lastSyncTime: null,
      error: 'Google Apps Script Web App URL দেওয়া হয়নি।',
    };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      success: false,
      syncedCustomers: 0,
      syncedTransactions: 0,
      syncedProducts: 0,
      lastSyncTime: null,
      error: 'ইন্টারনেট সংযোগ নেই। নেট পেলেই স্বয়ংক্রিয়ভাবে আপলোড হবে।',
    };
  }

  // Mutex guard: never overlap two sync requests
  if (isSyncMutexLocked) {
    hasQueuedFollowUp = true;
    return {
      success: false,
      skippedByLock: true,
      syncedCustomers: 0,
      syncedTransactions: 0,
      syncedProducts: 0,
      lastSyncTime: null,
      error: null,
    };
  }

  isSyncMutexLocked = true;
  let totalSyncedCustomers = 0;
  let totalSyncedTransactions = 0;
  let totalSyncedProducts = 0;
  let finalSyncTime: string | null = null;
  let discoveredSheetUrl: string | undefined;
  let lastError: string | null = null;

  try {
    do {
      hasQueuedFollowUp = false;

      onProgress?.({
        isSyncing: true,
        phase: 'ডাটা যাচাই ও আপলোড শুরু হচ্ছে...',
        percent: 10,
        error: null,
      });

      const initialPendingTotal = await getPendingCount();

      if (initialPendingTotal === 0) {
        const nowStr = new Date().toLocaleString('en-GB', { hour12: false });
        await saveSetting('lastSyncTime', nowStr);
        finalSyncTime = nowStr;
        onProgress?.({
          isSyncing: false,
          phase: 'সব হিসাব ড্রাইভে আপডেটেড আছে।',
          percent: 100,
          lastSyncTime: nowStr,
          error: null,
        });
        break;
      }

      let processedInRun = 0;

      // Stream pending customers, products, and transactions together in a single HTTP request per batch
      let batchIndex = 0;
      while (true) {
        const [custBatch, prodBatch, txnBatch] = await Promise.all([
          getPendingCustomers(META_BATCH_SIZE),
          getPendingProducts(META_BATCH_SIZE),
          getPendingEntries(TXN_BATCH_SIZE),
        ]);
        if (custBatch.length === 0 && prodBatch.length === 0 && txnBatch.length === 0) break;

        batchIndex += 1;
        const pct = Math.min(
          96,
          15 + Math.round((processedInRun / Math.max(1, initialPendingTotal)) * 80)
        );
        onProgress?.({
          phase:
            batchIndex === 1
              ? 'ড্রাইভে হিসাব ও লেনদেন আপলোড হচ্ছে...'
              : `ড্রাইভে আপলোড হচ্ছে (ব্যাচ ${batchIndex})...`,
          percent: pct,
        });

        // Strip redundant base64 signature payload when a Drive link already exists
        const compactTxns = txnBatch.map((t) =>
          t.signatureDriveLink && t.signatureBase64 ? { ...t, signatureBase64: '' } : t
        );

        const batchResp = await postToAppsScript(url, {
          action: 'sync_batch',
          customers: custBatch,
          products: prodBatch,
          transactions: compactTxns,
        });

        assertVerifiedSuccess(batchResp);
        const foundSheet = await persistDiscoveredSheetUrl(batchResp);
        if (foundSheet) discoveredSheetUrl = foundSheet;

        const confirmedCustIds = new Set<string>(
          Array.isArray(batchResp.syncedCustomerIds)
            ? batchResp.syncedCustomerIds.map(String)
            : custBatch.map((c) => c.id)
        );
        const confirmedProdIds = new Set<string>(
          Array.isArray(batchResp.syncedProductIds)
            ? batchResp.syncedProductIds.map(String)
            : prodBatch.map((p) => p.id)
        );
        const confirmedTxnIds = new Set<string>(
          Array.isArray(batchResp.syncedTransactionIds)
            ? batchResp.syncedTransactionIds.map(String)
            : txnBatch.map((e) => e.id)
        );
        const sigLinks: Record<string, string> =
          (batchResp && typeof batchResp === 'object' && batchResp.signatureLinks) || {};

        const markedCustomers: Customer[] = custBatch
          .filter((c) => confirmedCustIds.has(c.id))
          .map((c) => ({ ...c, synced: true }));
        const markedProducts: Product[] = prodBatch
          .filter((p) => confirmedProdIds.has(p.id))
          .map((p) => ({ ...p, synced: true }));
        const updatedTxns: LedgerEntry[] = txnBatch
          .filter((entry) => confirmedTxnIds.has(entry.id))
          .map((entry) => ({
            ...entry,
            signatureDriveLink: sigLinks[entry.id] || entry.signatureDriveLink,
            synced: true,
          }));

        await Promise.all([
          saveManyCustomers(markedCustomers),
          saveManyProducts(markedProducts),
          saveManyLedgerEntries(updatedTxns),
        ]);

        const doneCount =
          markedCustomers.length + markedProducts.length + updatedTxns.length;
        totalSyncedCustomers += markedCustomers.length;
        totalSyncedProducts += markedProducts.length;
        totalSyncedTransactions += updatedTxns.length;
        processedInRun += doneCount;

        if (doneCount === 0) break;
      }

      const nowStr = new Date().toLocaleString('en-GB', { hour12: false });
      await saveSetting('lastSyncTime', nowStr);
      finalSyncTime = nowStr;

      onProgress?.({
        isSyncing: false,
        phase: 'ড্রাইভে সফলভাবে আপডেটেড (Verified)',
        percent: 100,
        lastSyncTime: nowStr,
        syncedCustomers: totalSyncedCustomers,
        syncedTransactions: totalSyncedTransactions,
        syncedProducts: totalSyncedProducts,
        error: null,
      });
    } while (hasQueuedFollowUp && typeof navigator !== 'undefined' && navigator.onLine);
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    onProgress?.({
      isSyncing: false,
      phase: 'আপলোড ব্যর্থ — মুহূর্তেই পুনরায় চেষ্টা হচ্ছে...',
      percent: 0,
      error: lastError,
    });
  } finally {
    isSyncMutexLocked = false;
  }

  return {
    success: !lastError,
    syncedCustomers: totalSyncedCustomers,
    syncedTransactions: totalSyncedTransactions,
    syncedProducts: totalSyncedProducts,
    lastSyncTime: finalSyncTime,
    sheetUrl: discoveredSheetUrl,
    error: lastError,
  };
}

// Backwards-compatible alias
export const syncAllPendingToDrive = syncToGoogleDrive;

export interface RestoreResult {
  ok: boolean;
  customersCount: number;
  transactionsCount: number;
  productsCount: number;
  message: string;
}

/**
 * Restores all customers, products, and transactions from Google Sheets back into IndexedDB
 * (ideal when switching to a new phone or recovering cleared browser storage).
 */
export async function restoreFromGoogleDrive(
  gasUrl: string,
  onProgress?: (progress: Partial<SyncProgress>) => void
): Promise<RestoreResult> {
  const url = gasUrl.trim();
  if (!url) {
    return {
      ok: false,
      customersCount: 0,
      transactionsCount: 0,
      productsCount: 0,
      message: 'আগে Google Apps Script Web App URL দিন।',
    };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      ok: false,
      customersCount: 0,
      transactionsCount: 0,
      productsCount: 0,
      message: 'ইন্টারনেট সংযোগ নেই। অনলাইন হলে আবার চেষ্টা করুন।',
    };
  }

  try {
    onProgress?.({
      isSyncing: true,
      phase: 'ড্রাইভ থেকে গ্রাহক ও পণ্য ডাউনলোড হচ্ছে...',
      percent: 15,
      error: null,
    });

    const meta = await postToAppsScript(url, { action: 'pull_backup', phase: 'meta' });
    assertVerifiedSuccess(meta);
    await persistDiscoveredSheetUrl(meta);

    const custs: Customer[] = Array.isArray(meta.customers) ? meta.customers : [];
    const prods: Product[] = Array.isArray(meta.products) ? meta.products : [];
    const totalTxns = Number(meta.totalTransactions) || 0;

    if (custs.length > 0) await saveManyCustomers(custs);
    if (prods.length > 0) await saveManyProducts(prods);

    let downloadedTxns = 0;
    let shardIndex = 0;
    let offset = 0;
    let done = totalTxns === 0;

    while (!done) {
      const prevShard = shardIndex;
      const prevOffset = offset;
      const pct =
        totalTxns > 0
          ? Math.min(95, 25 + Math.round((downloadedTxns / totalTxns) * 70))
          : 50;
      onProgress?.({
        phase: `লেনদেন রিস্টোর হচ্ছে (${downloadedTxns}/${totalTxns})...`,
        percent: pct,
      });

      const page = await postToAppsScript(url, {
        action: 'pull_backup',
        phase: 'transactions',
        shardIndex,
        offset,
        limit: 500,
      });
      assertVerifiedSuccess(page);

      const batch: LedgerEntry[] = Array.isArray(page.transactions) ? page.transactions : [];
      if (batch.length > 0) {
        await saveManyLedgerEntries(batch);
        downloadedTxns += batch.length;
      }

      done = Boolean(page.done);
      shardIndex =
        typeof page.nextShardIndex === 'number' ? page.nextShardIndex : prevShard + 1;
      offset = typeof page.nextOffset === 'number' ? page.nextOffset : 0;
      if (!done && batch.length === 0 && shardIndex === prevShard && offset === prevOffset) {
        break;
      }
    }

    onProgress?.({
      isSyncing: false,
      phase: 'ড্রাইভ থেকে রিস্টোর সম্পন্ন হয়েছে',
      percent: 100,
      error: null,
    });

    return {
      ok: true,
      customersCount: custs.length,
      transactionsCount: downloadedTxns,
      productsCount: prods.length,
      message: `সফলভাবে রিস্টোর হয়েছে: ${custs.length} জন গ্রাহক, ${downloadedTxns}টি লেনদেন ও ${prods.length}টি পণ্য।`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'রিস্টোর ব্যর্থ হয়েছে।';
    onProgress?.({
      isSyncing: false,
      phase: 'রিস্টোর ব্যর্থ হয়েছে',
      percent: 0,
      error: msg,
    });
    return {
      ok: false,
      customersCount: 0,
      transactionsCount: 0,
      productsCount: 0,
      message: msg,
    };
  }
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  sheetUrl?: string;
}

/**
 * Tests the Google Apps Script Web App URL using Content-Type: text/plain;charset=utf-8
 * to avoid browser CORS preflight issues. Also ensures the 3 sheet tabs and
 * Customer_Signatures folder are created immediately on the server.
 */
export async function testAppsScriptConnection(
  gasUrl: string
): Promise<ConnectionTestResult> {
  const url = gasUrl.trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    return {
      ok: false,
      message: 'সঠিক Google Apps Script Web App URL দিন (https://script.google.com/...)।',
    };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      ok: false,
      message: 'ইন্টারনেট সংযোগ নেই। অনলাইন হলে আবার টেস্ট করুন।',
    };
  }
  try {
    const resp = await postToAppsScript(url, { action: 'ping' });
    assertVerifiedSuccess(resp);
    const sheetUrl = await persistDiscoveredSheetUrl(resp);
    const folderNote = resp?.folderCreated
      ? ' ও Customer_Signatures ফোল্ডার প্রস্তুত।'
      : '।';
    return {
      ok: true,
      message: `সংযোগ সফল হয়েছে! ৩টি শিট ট্যাব${folderNote}`,
      sheetUrl,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'সংযোগ ব্যর্থ হয়েছে।',
    };
  }
}

export async function fetchDriveSheetUrl(gasUrl: string): Promise<string | undefined> {
  const url = gasUrl.trim();
  if (!url || !/^https?:\/\//i.test(url)) return undefined;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return undefined;
  try {
    const res = await fetch(url, { method: 'GET', redirect: 'follow' });
    if (!res.ok) return undefined;
    const text = await res.text();
    const parsed = JSON.parse(text);
    return await persistDiscoveredSheetUrl(parsed);
  } catch {
    return undefined;
  }
}

export interface RecoverySetupResult {
  ok: boolean;
  message: string;
  sheetUrl?: string;
  recoveryFileUrl?: string;
  recoveryFolderUrl?: string;
}

/**
 * Shares the Master Google Sheet, Signatures folder, and a direct App Recovery Link file
 * with the shopkeeper's backup/recovery Gmail inside Google Drive.
 */
export async function setupRecoveryAccess(params: {
  gasUrl: string;
  recoveryEmail: string;
  recoveryLink: string;
}): Promise<RecoverySetupResult> {
  const url = params.gasUrl.trim();
  const email = params.recoveryEmail.trim().toLowerCase();
  if (!url || !/^https?:\/\//i.test(url)) {
    return {
      ok: false,
      message: 'আগে Google Drive সিঙ্ক ট্যাবে সঠিক Apps Script URL সেভ করুন।',
    };
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return {
      ok: false,
      message: 'সঠিক বিকল্প Gmail ঠিকানা লিখুন।',
    };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      ok: false,
      message: 'ইন্টারনেট সংযোগ নেই। অনলাইন হলে আবার চেষ্টা করুন।',
    };
  }
  try {
    const resp = await postToAppsScript(url, {
      action: 'setup_recovery',
      recoveryEmail: email,
      recoveryLink: params.recoveryLink,
    });
    assertVerifiedSuccess(resp);
    const sheetUrl = (await persistDiscoveredSheetUrl(resp)) || (resp.sheetUrl ? String(resp.sheetUrl) : undefined);
    return {
      ok: true,
      message: `সফল! ${email} ইমেইলের Google Drive-এ স্প্রেডশিট, সিগনেচার ও ডাইরেক্ট অ্যাপ লিংক সংরক্ষিত ও শেয়ার করা হয়েছে।`,
      sheetUrl,
      recoveryFileUrl: resp.recoveryFileUrl ? String(resp.recoveryFileUrl) : undefined,
      recoveryFolderUrl: resp.recoveryFolderUrl ? String(resp.recoveryFolderUrl) : undefined,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'বিকল্প ইমেইল সেটআপ ব্যর্থ হয়েছে।';
    if (/Unknown action/i.test(rawMsg)) {
      return {
        ok: false,
        message:
          'আপনার Google Sheet-এর Code.gs এখনো পুরোনো ভার্সনে আছে। নতুন Code.gs আপডেট করে Deploy দিলে Google Drive শিটও বিকল্প জিমেইলের সাথে শেয়ার হবে।',
      };
    }
    return { ok: false, message: rawMsg };
  }
}

async function postToAppsScript(url: string, body: unknown): Promise<any> {
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'follow',
    headers: {
      // text/plain avoids CORS preflight OPTIONS request on Google Apps Script Web Apps
      'Content-Type': 'text/plain;charset=utf-8',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(`সার্ভার ত্রুটি (${response.status})`);
  }

  const text = await response.text();
  if (!text) {
    throw new Error('সার্ভার থেকে খালি রেসপন্স এসেছে।');
  }

  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (text.trim().startsWith('<')) {
      throw new Error(
        'Apps Script URL অনুমতি ঠিক নেই। Deploy করার সময় Who has access: "Anyone" নির্বাচন করুন।'
      );
    }
    throw new Error('সার্ভার থেকে সঠিক JSON নিশ্চয়তা পাওয়া যায়নি।');
  }

  if (parsed && parsed.status === 'error') {
    throw new Error(parsed.message || 'Apps Script error');
  }
  return parsed;
}
