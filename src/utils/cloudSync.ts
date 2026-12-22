import {
  collection,
  doc,
  DocumentData,
  documentId,
  DocumentSnapshot,
  getDoc,
  getDocs,
  limit,
  orderBy,
  Query,
  query,
  QuerySnapshot,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  Customer,
  LedgerEntry,
  Product,
  ShopAccountProfile,
} from '../types';
import {
  getCloudPendingCount,
  getCloudPendingCustomers,
  getCloudPendingDeletes,
  getCloudPendingEntries,
  getCloudPendingProducts,
  getCustomersByIds,
  getEntriesByIds,
  getProductsByIds,
  getSetting,
  removeCustomersAndEntriesLocal,
  removeProductsByIdsLocal,
  saveCloudPendingDeletes,
  saveManyCustomers,
  saveManyLedgerEntries,
  saveManyProducts,
  saveSetting,
  updateNextCustomerSeqFromIds,
} from '../db/db';

const PULL_PAGE_SIZE = 500;
const DELTA_PAGE_SIZE = 250;
const PUSH_CONCURRENCY = 25;

let isCloudSyncMutexLocked = false;
let hasQueuedCloudFollowUp = false;

export function isCloudSyncCurrentlyLocked(): boolean {
  return isCloudSyncMutexLocked;
}

function sanitizeId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned || 'ID_0';
}

function clampStr(raw: unknown, maxLen: number, fallback = ''): string {
  const s = raw === undefined || raw === null ? fallback : String(raw);
  return s.slice(0, maxLen);
}

function finiteNum(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function boundedSignature(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : '';
  return s.length <= 200000 ? s : '';
}

function isErrorCode(err: unknown, code: string): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    String((err as { code?: unknown }).code) === code
  );
}

async function runInChunks<T>(
  items: T[],
  chunkSize: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  for (let i = 0; i < items.length; i += chunkSize) {
    const slice = items.slice(i, i + chunkSize);
    await Promise.all(slice.map(worker));
  }
}

export interface WorkspaceResolution {
  shop: ShopAccountProfile;
  isNewWorkspace: boolean;
  role: 'owner' | 'recovery';
}

function mapDocToShopProfile(data: Record<string, any>, fallbackId: string): ShopAccountProfile {
  return {
    shopId: String(data.shopId || fallbackId),
    ownerUid: String(data.ownerUid || ''),
    ownerEmail: String(data.ownerEmail || '').toLowerCase(),
    recoveryEmail: String(data.recoveryEmail || '').toLowerCase(),
    shopName: String(data.shopName || 'দোকানের হিসাব খাতা'),
    gasUrl: String(data.gasUrl || ''),
  };
}

/**
 * Resolves the shop workspace for the signed-in Google user:
 * 1) Checks if this email is configured as a backup/recovery Gmail on an existing shop.
 * 2) Otherwise checks the user's own primary workspace (/shops/{uid} or ownerEmail match).
 * 3) Otherwise creates a brand-new isolated shop workspace (/shops/{uid}).
 */
export async function resolveOrCreateShopWorkspace(
  user: User,
  localHint?: { gasUrl?: string; recoveryEmail?: string }
): Promise<WorkspaceResolution> {
  const emailLower = (user.email || '').trim().toLowerCase();
  if (!emailLower) {
    throw new Error('আপনার Google অ্যাকাউন্টে ইমেইল ঠিকানা পাওয়া যায়নি।');
  }
  const safeUid = sanitizeId(user.uid);

  // 1. Check if this Google account is linked as an alternate recovery Gmail for a shop
  try {
    const recQ = query(
      collection(db, 'shops'),
      where('recoveryEmail', '==', emailLower),
      limit(1)
    );
    const recSnap = await getDocs(recQ);
    if (!recSnap.empty) {
      const docSnap = recSnap.docs[0];
      const shop = mapDocToShopProfile(docSnap.data(), docSnap.id);
      const isPrimaryAlso = shop.ownerUid === safeUid || shop.ownerEmail === emailLower;
      return {
        shop,
        isNewWorkspace: false,
        role: isPrimaryAlso ? 'owner' : 'recovery',
      };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'shops');
  }

  // 2. Check primary workspaces owned by this email (preferring any promoted workspace if multiple exist)
  try {
    const ownerQ = query(
      collection(db, 'shops'),
      where('ownerEmail', '==', emailLower),
      limit(5)
    );
    const ownerSnap = await getDocs(ownerQ);
    if (!ownerSnap.empty) {
      const promotedDoc = ownerSnap.docs.find((d) => d.id !== safeUid);
      const docSnap = promotedDoc || ownerSnap.docs[0];
      return {
        shop: mapDocToShopProfile(docSnap.data(), docSnap.id),
        isNewWorkspace: false,
        role: 'owner',
      };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'shops');
  }

  // 3. Fallback direct doc check at /shops/{uid}
  const ownPath = `shops/${safeUid}`;
  const ownRef = doc(db, 'shops', safeUid);
  try {
    const ownSnap = await getDoc(ownRef);
    if (ownSnap.exists()) {
      return {
        shop: mapDocToShopProfile(ownSnap.data(), ownSnap.id),
        isNewWorkspace: false,
        role: 'owner',
      };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, ownPath);
  }

  // 4. First-time user: create isolated workspace /shops/{uid}
  const newProfile: ShopAccountProfile = {
    shopId: safeUid,
    ownerUid: safeUid,
    ownerEmail: clampStr(emailLower, 254),
    recoveryEmail: clampStr((localHint?.recoveryEmail || '').trim().toLowerCase(), 254),
    shopName: clampStr((user.displayName || 'দোকানের হিসাব খাতা').trim(), 120, 'দোকানের হিসাব খাতা'),
    gasUrl: clampStr((localHint?.gasUrl || '').trim(), 500),
  };

  try {
    await setDoc(ownRef, {
      ...newProfile,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, ownPath);
  }

  return {
    shop: newProfile,
    isNewWorkspace: true,
    role: 'owner',
  };
}

export async function updateShopWorkspaceMetadata(
  shopId: string,
  role: 'owner' | 'recovery',
  patch: { recoveryEmail?: string; shopName?: string; gasUrl?: string }
): Promise<void> {
  const safeShopId = sanitizeId(shopId);
  const shopPath = `shops/${safeShopId}`;
  const updateBody: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };

  if (patch.gasUrl !== undefined) {
    updateBody.gasUrl = clampStr(patch.gasUrl.trim(), 500);
  }
  if (patch.shopName !== undefined) {
    updateBody.shopName = clampStr(patch.shopName.trim(), 120, 'দোকানের হিসাব খাতা');
  }
  if (patch.recoveryEmail !== undefined && role === 'owner') {
    updateBody.recoveryEmail = clampStr(patch.recoveryEmail.trim().toLowerCase(), 254);
  }

  try {
    await updateDoc(doc(db, 'shops', safeShopId), updateBody);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, shopPath);
  }
}

/**
 * Promotes the currently signed-in verified recovery Gmail member to become the
 * permanent Primary Owner of the shop workspace, revoking the old lost Gmail's
 * access and clearing recoveryEmail so a new alternate Gmail can be configured.
 */
export async function promoteRecoveryToPrimaryOwner(
  shopId: string,
  user: User
): Promise<ShopAccountProfile> {
  const safeShopId = sanitizeId(shopId);
  const safeUid = sanitizeId(user.uid);
  const emailLower = clampStr((user.email || '').trim().toLowerCase(), 254);
  if (!emailLower) {
    throw new Error('বর্তমান অ্যাকাউন্টের ইমেইল পাওয়া যায়নি।');
  }
  const shopPath = `shops/${safeShopId}`;
  const shopRef = doc(db, 'shops', safeShopId);

  try {
    await updateDoc(shopRef, {
      ownerUid: safeUid,
      ownerEmail: emailLower,
      recoveryEmail: '',
      updatedAt: serverTimestamp(),
    });
    const freshSnap = await getDoc(shopRef);
    if (freshSnap.exists()) {
      return mapDocToShopProfile(freshSnap.data(), freshSnap.id);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, shopPath);
  }

  return {
    shopId: safeShopId,
    ownerUid: safeUid,
    ownerEmail: emailLower,
    recoveryEmail: '',
    shopName: clampStr((user.displayName || 'দোকানের হিসাব খাতা').trim(), 120, 'দোকানের হিসাব খাতা'),
    gasUrl: '',
  };
}

async function writeWithImmutabilityGuard(
  docPathSegments: [string, string, string, string],
  cloudExists: boolean | undefined,
  createPayload: Record<string, unknown>,
  updatePayload: Record<string, unknown>
): Promise<void> {
  const ref = doc(db, ...docPathSegments);
  const fullPath = docPathSegments.join('/');

  if (cloudExists) {
    try {
      await updateDoc(ref, {
        ...updatePayload,
        updatedAt: serverTimestamp(),
      });
      return;
    } catch (err) {
      if (isErrorCode(err, 'not-found')) {
        try {
          await setDoc(ref, {
            ...createPayload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          return;
        } catch (setErr) {
          handleFirestoreError(setErr, OperationType.WRITE, fullPath);
        }
      }
      handleFirestoreError(err, OperationType.UPDATE, fullPath);
    }
  } else {
    try {
      await setDoc(ref, {
        ...createPayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return;
    } catch (err) {
      // Handle rare case where doc already existed on server (e.g. from another phone)
      if (isErrorCode(err, 'permission-denied')) {
        try {
          await updateDoc(ref, {
            ...updatePayload,
            updatedAt: serverTimestamp(),
          });
          return;
        } catch (updErr) {
          handleFirestoreError(updErr, OperationType.WRITE, fullPath);
        }
      }
      handleFirestoreError(err, OperationType.CREATE, fullPath);
    }
  }
}

function buildCustomerPayloads(c: Customer) {
  const safeId = sanitizeId(c.id);
  const nowStr = new Date().toISOString();
  const mutable = {
    name: clampStr(c.name?.trim(), 160, 'নামহীন গ্রাহক'),
    phone: clampStr(c.phone, 40),
    addressNote: clampStr(c.addressNote, 300),
    currentBalance: finiteNum(c.currentBalance),
    updatedAtStr: clampStr(c.updatedAt, 64, nowStr),
    updatedAtMs: finiteNum(c.updatedAtMs || Date.now()),
    deleted: Boolean(c.deleted),
  };
  const create = {
    id: safeId,
    ...mutable,
    createdAtStr: clampStr(c.createdAt, 64, nowStr),
  };
  return { safeId, create, mutable };
}

function buildProductPayloads(p: Product) {
  const safeId = sanitizeId(p.id);
  const nowStr = new Date().toISOString();
  const mutable = {
    name: clampStr(p.name?.trim(), 160, 'পণ্য'),
    defaultPrice: finiteNum(p.defaultPrice),
    updatedAtStr: clampStr(p.updatedAt, 64, nowStr),
    updatedAtMs: finiteNum(p.updatedAtMs || Date.now()),
    deleted: Boolean(p.deleted),
  };
  const create = {
    id: safeId,
    ...mutable,
  };
  return { safeId, create, mutable };
}

function buildTransactionPayloads(e: LedgerEntry) {
  const safeId = sanitizeId(e.id);
  const safeCustId = sanitizeId(e.customerId);
  const nowStr = new Date().toISOString();
  const mutable = {
    customerName: clampStr(e.customerName, 160),
    dateTime: clampStr(e.dateTime, 64),
    createdAtMs: finiteNum(e.createdAtMs || Date.now()),
    productDetails: clampStr(e.productDetails, 4000),
    previousBalance: finiteNum(e.previousBalance),
    expenseAmount: finiteNum(e.expenseAmount),
    expenseTime: clampStr(e.expenseTime, 32),
    depositAmount: finiteNum(e.depositAmount),
    depositTime: clampStr(e.depositTime, 32),
    totalBalance: finiteNum(e.totalBalance),
    totalTime: clampStr(e.totalTime, 32),
    comment: clampStr(e.comment, 1000),
    signatureBase64: boundedSignature(e.signatureBase64),
    signatureDriveLink: clampStr(e.signatureDriveLink, 500),
    updatedAtStr: clampStr(e.updatedAt, 64, nowStr),
    updatedAtMs: finiteNum(e.updatedAtMs || Date.now()),
    deleted: Boolean(e.deleted),
  };
  const create = {
    id: safeId,
    customerId: safeCustId,
    ...mutable,
  };
  return { safeId, create, mutable };
}

export interface CloudSyncPushResult {
  success: boolean;
  skippedByLock?: boolean;
  pushedCount: number;
  error?: string;
}

/**
 * Uploads all locally queued changes (customers, products, transactions, and deletions)
 * into the shopkeeper's isolated Cloud Firestore workspace using sparse `cloudPendingSync` indexes.
 */
export async function syncLocalPendingToFirestore(
  shopId: string,
  onStatus?: (text: string) => void
): Promise<CloudSyncPushResult> {
  if (!shopId) {
    return { success: false, pushedCount: 0, error: 'Shop ID missing' };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { success: false, pushedCount: 0, error: 'অফলাইন' };
  }

  if (isCloudSyncMutexLocked) {
    hasQueuedCloudFollowUp = true;
    return { success: true, skippedByLock: true, pushedCount: 0 };
  }

  isCloudSyncMutexLocked = true;
  const safeShopId = sanitizeId(shopId);
  let totalPushed = 0;

  try {
    do {
      hasQueuedCloudFollowUp = false;

      const pushPendingCustomers = async (): Promise<number> => {
        let count = 0;
        while (true) {
          const batch = await getCloudPendingCustomers(80);
          if (batch.length === 0) break;
          onStatus?.(`ক্লাউডে গ্রাহক সংরক্ষণ হচ্ছে (${batch.length})...`);
          await runInChunks(batch, PUSH_CONCURRENCY, async (c) => {
            const { safeId, create, mutable } = buildCustomerPayloads(c);
            await writeWithImmutabilityGuard(
              ['shops', safeShopId, 'customers', safeId],
              c.cloudExists,
              create,
              mutable
            );
          });
          await saveManyCustomers(
            batch.map((c) => ({ ...c, cloudSynced: true, cloudExists: true }))
          );
          count += batch.length;
        }
        return count;
      };

      const pushPendingProducts = async (): Promise<number> => {
        let count = 0;
        while (true) {
          const batch = await getCloudPendingProducts(120);
          if (batch.length === 0) break;
          onStatus?.(`ক্লাউডে পণ্য সংরক্ষণ হচ্ছে (${batch.length})...`);
          await runInChunks(batch, PUSH_CONCURRENCY, async (p) => {
            const { safeId, create, mutable } = buildProductPayloads(p);
            await writeWithImmutabilityGuard(
              ['shops', safeShopId, 'products', safeId],
              p.cloudExists,
              create,
              mutable
            );
          });
          await saveManyProducts(
            batch.map((p) => ({ ...p, cloudSynced: true, cloudExists: true }))
          );
          count += batch.length;
        }
        return count;
      };

      const pushPendingTransactions = async (): Promise<number> => {
        let count = 0;
        while (true) {
          const batch = await getCloudPendingEntries(50);
          if (batch.length === 0) break;
          onStatus?.(`ক্লাউডে লেনদেন সংরক্ষণ হচ্ছে (${batch.length})...`);
          await runInChunks(batch, PUSH_CONCURRENCY, async (e) => {
            const { safeId, create, mutable } = buildTransactionPayloads(e);
            await writeWithImmutabilityGuard(
              ['shops', safeShopId, 'transactions', safeId],
              e.cloudExists,
              create,
              mutable
            );
          });
          await saveManyLedgerEntries(
            batch.map((e) => ({ ...e, cloudSynced: true, cloudExists: true }))
          );
          count += batch.length;
        }
        return count;
      };

      const pushPendingDeleteTombstones = async (): Promise<number> => {
        const pendingDeletes = await getCloudPendingDeletes();
        if (pendingDeletes.length === 0) return 0;
        const nowStr = new Date().toISOString();
        await runInChunks(pendingDeletes, PUSH_CONCURRENCY, async (item) => {
          const colName =
            item.type === 'customer'
              ? 'customers'
              : item.type === 'product'
              ? 'products'
              : 'transactions';
          const safeId = sanitizeId(item.id);
          const ref = doc(db, 'shops', safeShopId, colName, safeId);
          const path = `shops/${safeShopId}/${colName}/${safeId}`;
          try {
            await updateDoc(ref, {
              deleted: true,
              updatedAtMs: item.deletedAtMs || Date.now(),
              updatedAtStr: nowStr,
              updatedAt: serverTimestamp(),
            });
          } catch (err) {
            if (!isErrorCode(err, 'not-found')) {
              handleFirestoreError(err, OperationType.UPDATE, path);
            }
          }
        });
        await saveCloudPendingDeletes([]);
        return pendingDeletes.length;
      };

      const [custPushed, prodPushed, txnPushed, delPushed] = await Promise.all([
        pushPendingCustomers(),
        pushPendingProducts(),
        pushPendingTransactions(),
        pushPendingDeleteTombstones(),
      ]);
      totalPushed += custPushed + prodPushed + txnPushed + delPushed;
    } while (
      hasQueuedCloudFollowUp &&
      typeof navigator !== 'undefined' &&
      navigator.onLine &&
      (await getCloudPendingCount()) > 0
    );

    return { success: true, pushedCount: totalPushed };
  } finally {
    isCloudSyncMutexLocked = false;
  }
}

export interface CloudPullResult {
  customersRestored: number;
  transactionsRestored: number;
  productsRestored: number;
}

function docToCustomer(data: Record<string, any>, docId: string): Customer {
  const updatedAtStr = String(data.updatedAtStr || new Date().toISOString());
  return {
    id: String(data.id || docId),
    name: String(data.name || ''),
    phone: String(data.phone || ''),
    addressNote: String(data.addressNote || ''),
    currentBalance: finiteNum(data.currentBalance),
    createdAt: String(data.createdAtStr || updatedAtStr),
    updatedAt: updatedAtStr,
    updatedAtMs: finiteNum(data.updatedAtMs),
    deleted: Boolean(data.deleted),
    synced: true,
    cloudSynced: true,
    cloudExists: true,
  };
}

function docToProduct(data: Record<string, any>, docId: string): Product {
  const updatedAtStr = String(data.updatedAtStr || new Date().toISOString());
  return {
    id: String(data.id || docId),
    name: String(data.name || ''),
    defaultPrice: finiteNum(data.defaultPrice),
    updatedAt: updatedAtStr,
    updatedAtMs: finiteNum(data.updatedAtMs),
    deleted: Boolean(data.deleted),
    synced: true,
    cloudSynced: true,
    cloudExists: true,
  };
}

function docToTransaction(data: Record<string, any>, docId: string): LedgerEntry {
  const updatedAtStr = String(data.updatedAtStr || new Date().toISOString());
  return {
    id: String(data.id || docId),
    customerId: String(data.customerId || ''),
    customerName: String(data.customerName || ''),
    dateTime: String(data.dateTime || ''),
    createdAtMs: finiteNum(data.createdAtMs),
    productDetails: String(data.productDetails || ''),
    previousBalance: finiteNum(data.previousBalance),
    expenseAmount: finiteNum(data.expenseAmount),
    expenseTime: String(data.expenseTime || ''),
    depositAmount: finiteNum(data.depositAmount),
    depositTime: String(data.depositTime || ''),
    totalBalance: finiteNum(data.totalBalance),
    totalTime: String(data.totalTime || ''),
    comment: String(data.comment || ''),
    signatureBase64: String(data.signatureBase64 || ''),
    signatureDriveLink: data.signatureDriveLink ? String(data.signatureDriveLink) : undefined,
    updatedAt: updatedAtStr,
    updatedAtMs: finiteNum(data.updatedAtMs),
    deleted: Boolean(data.deleted),
    synced: true,
    cloudSynced: true,
    cloudExists: true,
  };
}

async function applyPulledCustomers(docs: Array<{ id: string; data: Record<string, any> }>) {
  if (docs.length === 0) return 0;
  const ids = docs.map((d) => String(d.data.id || d.id));
  const existingMap = await getCustomersByIds(ids);

  const toSave: Customer[] = [];
  const toDeleteIds: string[] = [];

  for (const { id: docId, data } of docs) {
    const incoming = docToCustomer(data, docId);
    const local = existingMap.get(incoming.id);
    // Preserve newer local offline changes
    if (
      local &&
      local.cloudPendingSync === 1 &&
      (local.updatedAtMs || 0) > (incoming.updatedAtMs || 0)
    ) {
      continue;
    }
    if (incoming.deleted) {
      toDeleteIds.push(incoming.id);
    } else {
      if (local) incoming.synced = local.synced;
      toSave.push(incoming);
    }
  }

  if (toSave.length > 0) {
    await saveManyCustomers(toSave);
    await updateNextCustomerSeqFromIds(toSave.map((c) => c.id));
  }
  if (toDeleteIds.length > 0) {
    await removeCustomersAndEntriesLocal(toDeleteIds);
  }
  return toSave.length;
}

async function applyPulledProducts(docs: Array<{ id: string; data: Record<string, any> }>) {
  if (docs.length === 0) return 0;
  const ids = docs.map((d) => String(d.data.id || d.id));
  const existingMap = await getProductsByIds(ids);

  const toSave: Product[] = [];
  const toDeleteIds: string[] = [];

  for (const { id: docId, data } of docs) {
    const incoming = docToProduct(data, docId);
    const local = existingMap.get(incoming.id);
    if (
      local &&
      local.cloudPendingSync === 1 &&
      (local.updatedAtMs || 0) > (incoming.updatedAtMs || 0)
    ) {
      continue;
    }
    if (incoming.deleted) {
      toDeleteIds.push(incoming.id);
    } else {
      if (local) incoming.synced = local.synced;
      toSave.push(incoming);
    }
  }

  if (toSave.length > 0) {
    await saveManyProducts(toSave);
  }
  if (toDeleteIds.length > 0) {
    await removeProductsByIdsLocal(toDeleteIds);
  }
  return toSave.length;
}

async function applyPulledTransactions(
  docs: Array<{ id: string; data: Record<string, any> }>
) {
  if (docs.length === 0) return 0;
  const ids = docs.map((d) => String(d.data.id || d.id));
  const existingMap = await getEntriesByIds(ids);

  const toSave: LedgerEntry[] = [];
  for (const { id: docId, data } of docs) {
    const incoming = docToTransaction(data, docId);
    const local = existingMap.get(incoming.id);
    if (
      local &&
      local.cloudPendingSync === 1 &&
      (local.updatedAtMs || 0) > (incoming.updatedAtMs || 0)
    ) {
      continue;
    }
    if (incoming.deleted && !local) {
      continue;
    }
    if (local) incoming.synced = local.synced;
    toSave.push(incoming);
  }

  if (toSave.length > 0) {
    await saveManyLedgerEntries(toSave);
  }
  return toSave.length;
}

async function paginateFullCollection(
  shopId: string,
  subcollection: 'customers' | 'products' | 'transactions',
  onPage: (docs: Array<{ id: string; data: Record<string, any> }>) => Promise<number>,
  onCountUpdate?: (totalSoFar: number) => void
): Promise<number> {
  const safeShopId = sanitizeId(shopId);
  const path = `shops/${safeShopId}/${subcollection}`;
  const colRef = collection(db, 'shops', safeShopId, subcollection);
  let lastSnap: DocumentSnapshot<DocumentData> | null = null;
  let total = 0;

  while (true) {
    const q: Query<DocumentData> = lastSnap
      ? query(colRef, orderBy(documentId()), startAfter(lastSnap), limit(PULL_PAGE_SIZE))
      : query(colRef, orderBy(documentId()), limit(PULL_PAGE_SIZE));

    let snap: QuerySnapshot<DocumentData>;
    try {
      snap = await getDocs(q);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }

    if (snap.empty) break;

    const batch = snap.docs.map((d) => ({
      id: d.id,
      data: d.data() as Record<string, any>,
    }));
    const saved = await onPage(batch);
    total += saved;
    onCountUpdate?.(total);

    if (snap.docs.length < PULL_PAGE_SIZE) break;
    lastSnap = snap.docs[snap.docs.length - 1];
  }

  return total;
}

/**
 * Restores complete historical customers, products, and transactions from Firestore
 * onto a new device (or after signing in months/years later), using bounded paginated reads.
 */
export async function pullFullShopHistoryFromFirestore(
  shopId: string,
  onProgress?: (text: string) => void
): Promise<CloudPullResult> {
  const pullStartedAt = Date.now();

  onProgress?.('ক্লাউড থেকে গ্রাহকদের তালিকা নামানো হচ্ছে...');
  const customersRestored = await paginateFullCollection(
    shopId,
    'customers',
    applyPulledCustomers,
    (n) => onProgress?.(`গ্রাহক ফিরে এসেছে (${n} জন)...`)
  );

  onProgress?.('ক্লাউড থেকে পণ্যের তালিকা নামানো হচ্ছে...');
  const productsRestored = await paginateFullCollection(
    shopId,
    'products',
    applyPulledProducts
  );

  onProgress?.('পুরোনো সব লেনদেনের ইতিহাস ফিরে আসছে...');
  const transactionsRestored = await paginateFullCollection(
    shopId,
    'transactions',
    applyPulledTransactions,
    (n) => onProgress?.(`লেনদেন ফিরে এসেছে (${n}টি)...`)
  );

  await saveSetting('lastCloudPullAtMs', pullStartedAt);

  return {
    customersRestored,
    transactionsRestored,
    productsRestored,
  };
}

async function paginateDeltaCollection(
  shopId: string,
  subcollection: 'customers' | 'products' | 'transactions',
  sinceMs: number,
  onPage: (docs: Array<{ id: string; data: Record<string, any> }>) => Promise<number>
): Promise<number> {
  const safeShopId = sanitizeId(shopId);
  const path = `shops/${safeShopId}/${subcollection}`;
  const colRef = collection(db, 'shops', safeShopId, subcollection);
  let lastSnap: DocumentSnapshot<DocumentData> | null = null;
  let total = 0;

  while (true) {
    const q: Query<DocumentData> = lastSnap
      ? query(
          colRef,
          where('updatedAtMs', '>', sinceMs),
          orderBy('updatedAtMs', 'asc'),
          startAfter(lastSnap),
          limit(DELTA_PAGE_SIZE)
        )
      : query(
          colRef,
          where('updatedAtMs', '>', sinceMs),
          orderBy('updatedAtMs', 'asc'),
          limit(DELTA_PAGE_SIZE)
        );

    let snap: QuerySnapshot<DocumentData>;
    try {
      snap = await getDocs(q);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }

    if (snap.empty) break;

    const batch = snap.docs.map((d) => ({
      id: d.id,
      data: d.data() as Record<string, any>,
    }));
    total += await onPage(batch);

    if (snap.docs.length < DELTA_PAGE_SIZE) break;
    lastSnap = snap.docs[snap.docs.length - 1];
  }

  return total;
}

/**
 * Fetches only changes since the last cloud pull on returning sessions.
 */
export async function pullDeltaShopHistoryFromFirestore(
  shopId: string
): Promise<CloudPullResult> {
  const lastPullMs = await getSetting<number>('lastCloudPullAtMs', 0);
  if (!lastPullMs) {
    return pullFullShopHistoryFromFirestore(shopId);
  }

  const pullStartedAt = Date.now();
  const safeSinceMs = Math.max(0, lastPullMs - 60000);

  const [customersRestored, productsRestored, transactionsRestored] = await Promise.all([
    paginateDeltaCollection(shopId, 'customers', safeSinceMs, applyPulledCustomers),
    paginateDeltaCollection(shopId, 'products', safeSinceMs, applyPulledProducts),
    paginateDeltaCollection(shopId, 'transactions', safeSinceMs, applyPulledTransactions),
  ]);

  await saveSetting('lastCloudPullAtMs', pullStartedAt);

  return {
    customersRestored,
    transactionsRestored,
    productsRestored,
  };
}
