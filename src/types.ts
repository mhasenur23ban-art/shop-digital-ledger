export interface Customer {
  id: string; // e.g. "CUST-1001"
  name: string;
  phone: string;
  addressNote: string;
  currentBalance: number;
  createdAt: string;
  updatedAt: string;
  updatedAtMs?: number;
  deleted?: boolean;
  /** Google Apps Script (Sheet) sync flag */
  synced: boolean;
  /** Sparse IndexedDB index key: 1 when Google Drive GAS unsynced */
  pendingSync?: 1;
  /** Firebase Cloud Firestore sync flags (independent of GAS sync) */
  cloudSynced?: boolean;
  cloudExists?: boolean;
  cloudPendingSync?: 1;
  /** IndexedDB prefix-search helper fields */
  nameLower?: string;
  nameWords?: string[];
  phoneDigits?: string;
}

export interface LedgerEntry {
  id: string; // e.g. "TXN-1734700000000-abc1"
  customerId: string;
  customerName: string;
  dateTime: string; // "DD/MM/YYYY hh:mm:ss"
  createdAtMs: number; // for strict chronological ordering
  productDetails: string; // Col 1 details
  previousBalance: number; // Col 2
  expenseAmount: number; // Col 3
  expenseTime: string; // "hh:mm:ss"
  depositAmount: number; // Col 4
  depositTime: string; // "hh:mm:ss"
  totalBalance: number; // Col 5
  totalTime: string; // "hh:mm:ss"
  comment: string; // Col 6
  signatureBase64: string; // Col 7 compressed PNG data URL
  signatureDriveLink?: string;
  updatedAt: string;
  updatedAtMs?: number;
  /** Google Apps Script (Sheet) sync flag */
  synced: boolean;
  deleted?: boolean; // soft-delete flag for cloud sync propagation
  /** Sparse IndexedDB index key: 1 when Google Drive GAS unsynced */
  pendingSync?: 1;
  /** Firebase Cloud Firestore sync flags */
  cloudSynced?: boolean;
  cloudExists?: boolean;
  cloudPendingSync?: 1;
}

export interface Product {
  id: string;
  name: string;
  defaultPrice: number;
  updatedAt: string;
  updatedAtMs?: number;
  deleted?: boolean;
  /** Google Apps Script (Sheet) sync flag */
  synced: boolean;
  /** Sparse IndexedDB index key: 1 when Google Drive GAS unsynced */
  pendingSync?: 1;
  /** Firebase Cloud Firestore sync flags */
  cloudSynced?: boolean;
  cloudExists?: boolean;
  cloudPendingSync?: 1;
  nameLower?: string;
}

export interface ShopAccountProfile {
  shopId: string;
  ownerUid: string;
  ownerEmail: string;
  recoveryEmail: string;
  shopName: string;
  gasUrl: string;
}

export interface CloudDeleteTombstone {
  type: 'customer' | 'transaction' | 'product';
  id: string;
  deletedAtMs: number;
}

export interface SyncProgress {
  isSyncing: boolean;
  phase: string;
  percent: number;
  lastSyncTime: string | null;
  syncedCustomers: number;
  syncedTransactions: number;
  syncedProducts: number;
  error: string | null;
}

export interface AppSettings {
  gasUrl: string;
  autoSync: boolean;
  ownerPin: string;
  lastSyncTime: string | null;
  recoveryEmail?: string;
  driveSheetUrl?: string;
}

export type AppScreen = 'search' | 'ledger' | 'admin';
