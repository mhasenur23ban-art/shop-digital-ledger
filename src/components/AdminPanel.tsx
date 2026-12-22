import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BarChart3,
  Check,
  CloudDownload,
  CloudUpload,
  Code2,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  MessageSquare,
  Package,
  PenTool,
  Phone,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Table2,
  Trash2,
  Upload,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  AppSettings,
  Customer,
  LedgerEntry,
  Product,
  ShopAccountProfile,
  SyncProgress,
} from '../types';
import {
  APPS_SCRIPT_CODE,
  DEPLOYMENT_STEPS_BN,
  UPDATE_STEPS_BN,
} from '../utils/appsScriptCode';
import {
  createProductId,
  csvEscape,
  downloadBlob,
  downloadFile,
  formatAmount,
  formatTimeOnly,
  normalizeDigits,
  prefixMatchText,
} from '../utils/format';
import {
  DailyReportStats,
  deleteCustomerAndEntries,
  deleteProduct,
  DueReportStats,
  ensurePersistentStorage,
  exportFullHistoryBackupBlob,
  getAllCustomers,
  getAllEntries,
  getDailyReportStats,
  getDueReport,
  getEntriesForCustomer,
  getStorageStats,
  importBackupData,
  parseBackupFileContent,
  recalculateCustomerChain,
  saveCustomer,
  saveProduct,
  searchCustomersIndexed,
  StorageStats,
} from '../db/db';
import { SignaturePadModal } from './SignaturePadModal';
import { MasterSpreadsheetView } from './MasterSpreadsheetView';
import { ADMIN_PIN_STORAGE_KEY, PinModal } from './PinModal';
import { AppCloseButton } from './AppCloseButton';
import {
  fetchDriveSheetUrl,
  restoreFromGoogleDrive,
  setupRecoveryAccess,
  testAppsScriptConnection,
} from '../utils/syncEngine';

interface AdminPanelProps {
  customers: Customer[];
  totalCustomerCount?: number;
  products: Product[];
  pendingCount: number;
  settings: AppSettings;
  syncProgress: SyncProgress;
  isOnline: boolean;
  cloudAccount?: ShopAccountProfile | null;
  cloudRole?: 'owner' | 'recovery';
  signedInEmail?: string | null;
  cloudPendingCount?: number;
  cloudSyncing?: boolean;
  onPullFullCloudHistory?: () => Promise<{ ok: boolean; message: string }>;
  onPromoteRecoveryToPrimary?: () => Promise<void>;
  onSignOutCloudAccount?: () => Promise<void>;
  onBack: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onTriggerSync: (overrideUrl?: string) => Promise<void>;
  onDataChanged: () => Promise<void>;
  onCloseApp?: () => void;
}

type AdminTab = 'master' | 'report' | 'sync' | 'edit' | 'manage';

export const AdminPanel: React.FC<AdminPanelProps> = ({
  customers,
  totalCustomerCount,
  products,
  pendingCount,
  settings,
  syncProgress,
  isOnline,
  cloudAccount,
  cloudRole = 'owner',
  signedInEmail,
  cloudPendingCount = 0,
  cloudSyncing = false,
  onPullFullCloudHistory,
  onPromoteRecoveryToPrimary,
  onSignOutCloudAccount,
  onBack,
  onUpdateSettings,
  onTriggerSync,
  onDataChanged,
  onCloseApp,
}) => {
  const [activeTab, setActiveTab] = useState<AdminTab>('master');
  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);
  const [persistingReq, setPersistingReq] = useState(false);

  // --- Section Locks (same Admin PIN protects Google Drive Sync, Code.gs card, Account/Recovery Gmail & Backup/Restore from accidental taps) ---
  const [syncUnlocked, setSyncUnlocked] = useState(false);
  const [codeUnlocked, setCodeUnlocked] = useState(false);
  const [accountUnlocked, setAccountUnlocked] = useState(false);
  const [backupUnlocked, setBackupUnlocked] = useState(false);
  const [unlockTarget, setUnlockTarget] = useState<'sync' | 'code' | 'account' | 'backup' | null>(null);
  const [pullingCloudHistory, setPullingCloudHistory] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const accountSectionRef = useRef<HTMLElement | null>(null);
  const recoveryInputRef = useRef<HTMLInputElement | null>(null);

  const resolvedStoredPin = useMemo(() => {
    if (settings.ownerPin && /^\d{4}$/.test(settings.ownerPin)) {
      return settings.ownerPin;
    }
    try {
      const local = localStorage.getItem(ADMIN_PIN_STORAGE_KEY);
      return local && /^\d{4}$/.test(local) ? local : null;
    } catch {
      return null;
    }
  }, [settings.ownerPin]);

  const handleSelectTab = (tab: AdminTab) => {
    if (tab !== 'sync') {
      setSyncUnlocked(false);
      setCodeUnlocked(false);
    }
    if (tab !== 'manage') {
      setBackupUnlocked(false);
      setAccountUnlocked(false);
    }
    setActiveTab(tab);
  };

  const handleJumpToRecoveryEmail = () => {
    setBackupUnlocked(false);
    setActiveTab('manage');
    window.setTimeout(() => {
      accountSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (accountUnlocked) {
        recoveryInputRef.current?.focus();
      } else {
        setUnlockTarget('account');
      }
    }, 80);
  };

  // --- Tab Report: Daily Cashbox & Due List ---
  const [dailyReport, setDailyReport] = useState<DailyReportStats | null>(null);
  const [dueReport, setDueReport] = useState<DueReportStats | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);

  // --- Tab 1: Google Drive Sync ---
  const [gasUrlInput, setGasUrlInput] = useState(settings.gasUrl);
  const [testingUrl, setTestingUrl] = useState(false);
  const [restoringFromDrive, setRestoringFromDrive] = useState(false);
  const [restoreProgressText, setRestoreProgressText] = useState('');
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  // --- Tab 2: Edit / Correction Mode ---
  const [editCustSearch, setEditCustSearch] = useState('');
  const [editIndexedCusts, setEditIndexedCusts] = useState<Customer[]>([]);
  const [selectedCust, setSelectedCust] = useState<Customer | null>(null);
  const [selectedEntries, setSelectedEntries] = useState<LedgerEntry[]>([]);
  const [editEntryLimit, setEditEntryLimit] = useState(60);
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    productDetails: string;
    expenseAmount: string;
    depositAmount: string;
    comment: string;
    signatureBase64: string;
  } | null>(null);
  const [editSigOpen, setEditSigOpen] = useState(false);
  const [editStatusMsg, setEditStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );
  const [confirmDeleteRowId, setConfirmDeleteRowId] = useState<string | null>(null);

  // --- Tab 3: Products, Customers, PIN & Backup ---
  const [prodName, setProdName] = useState('');
  const [prodPrice, setProdPrice] = useState('');
  const [showAllProducts, setShowAllProducts] = useState(false);
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null);
  const [custDraft, setCustDraft] = useState<{
    name: string;
    phone: string;
    addressNote: string;
  }>({ name: '', phone: '', addressNote: '' });
  const [confirmDeleteCustId, setConfirmDeleteCustId] = useState<string | null>(null);
  const [manageCustSearch, setManageCustSearch] = useState('');
  const [manageIndexedCusts, setManageIndexedCusts] = useState<Customer[]>([]);

  // PIN change state
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [pinMsg, setPinMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Backup export/import state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [downloadingFullBackup, setDownloadingFullBackup] = useState(false);
  const [restoringBackupFile, setRestoringBackupFile] = useState(false);
  const [backupProgressText, setBackupProgressText] = useState('');
  const [backupMsg, setBackupMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Backup/Recovery Gmail access state
  const [recoveryEmailInput, setRecoveryEmailInput] = useState(
    cloudAccount?.recoveryEmail || settings.recoveryEmail || ''
  );
  const [settingUpRecovery, setSettingUpRecovery] = useState(false);
  const [removingRecovery, setRemovingRecovery] = useState(false);
  const [confirmPromotePrimary, setConfirmPromotePrimary] = useState(false);
  const [promotingPrimary, setPromotingPrimary] = useState(false);
  const [recoveryStatus, setRecoveryStatus] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  React.useEffect(() => {
    const syncedEmail = cloudAccount?.recoveryEmail ?? settings.recoveryEmail ?? '';
    setRecoveryEmailInput(syncedEmail);
  }, [cloudAccount?.recoveryEmail, settings.recoveryEmail]);

  React.useEffect(() => {
    if (!syncUnlocked || !isOnline || !settings.gasUrl.trim() || settings.driveSheetUrl) return;
    let cancelled = false;
    void fetchDriveSheetUrl(settings.gasUrl).then((sheetUrl) => {
      if (!cancelled && sheetUrl) {
        void onUpdateSettings({ driveSheetUrl: sheetUrl });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [syncUnlocked, isOnline, settings.gasUrl, settings.driveSheetUrl, onUpdateSettings]);

  const effectiveCustomerCount = totalCustomerCount ?? customers.length;
  const useDbCustSearch = effectiveCustomerCount > customers.length;

  React.useEffect(() => {
    void getStorageStats().then(setStorageStats);
  }, [customers.length, products.length, pendingCount, activeTab]);

  React.useEffect(() => {
    if (activeTab !== 'report') return;
    let cancelled = false;
    setLoadingReport(true);
    const now = new Date();
    const startMs = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      0,
      0,
      0,
      0
    ).getTime();
    const endMs = startMs + 24 * 60 * 60 * 1000 - 1;
    Promise.all([getDailyReportStats(startMs, endMs), getDueReport(100)])
      .then(([daily, due]) => {
        if (!cancelled) {
          setDailyReport(daily);
          setDueReport(due);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingReport(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, pendingCount]);

  // DB-indexed search for Edit & Manage tabs when customers > 25,000
  React.useEffect(() => {
    if (!useDbCustSearch) return;
    let cancelled = false;
    const q = editCustSearch.trim();
    const promise = q ? searchCustomersIndexed(q, 40).then((r) => r.matches) : getAllCustomers(40);
    void promise.then((list) => {
      if (!cancelled) setEditIndexedCusts(list);
    });
    return () => {
      cancelled = true;
    };
  }, [useDbCustSearch, editCustSearch]);

  React.useEffect(() => {
    if (!useDbCustSearch) return;
    let cancelled = false;
    const q = manageCustSearch.trim();
    const promise = q ? searchCustomersIndexed(q, 60).then((r) => r.matches) : getAllCustomers(60);
    void promise.then((list) => {
      if (!cancelled) setManageIndexedCusts(list);
    });
    return () => {
      cancelled = true;
    };
  }, [useDbCustSearch, manageCustSearch]);

  // Filter customers for Edit tab
  const filteredEditCustomers = useMemo(() => {
    if (useDbCustSearch) return editIndexedCusts;
    const q = editCustSearch.trim();
    if (!q) return customers.slice(0, 40);
    return customers
      .filter((c) => prefixMatchText(c.name, q) || c.phone.includes(q))
      .slice(0, 40);
  }, [useDbCustSearch, editIndexedCusts, customers, editCustSearch]);

  const filteredManageCustomers = useMemo(() => {
    if (useDbCustSearch) return manageIndexedCusts;
    const q = manageCustSearch.trim();
    if (!q) return customers.slice(0, 60);
    return customers
      .filter((c) => prefixMatchText(c.name, q) || c.phone.includes(q))
      .slice(0, 60);
  }, [useDbCustSearch, manageIndexedCusts, customers, manageCustSearch]);

  // --- Sync Handlers ---
  const handleSaveAndTestUrl = async () => {
    const cleaned = gasUrlInput.trim();
    setTestResult(null);
    await onUpdateSettings({ gasUrl: cleaned });

    if (!cleaned) {
      setTestResult({
        ok: false,
        text: 'অনুগ্রহ করে Google Apps Script Web App URL পেস্ট করুন।',
      });
      return;
    }

    setTestingUrl(true);
    try {
      const res = await testAppsScriptConnection(cleaned);
      if (res.sheetUrl) {
        await onUpdateSettings({ driveSheetUrl: res.sheetUrl });
      }
      setTestResult({ ok: res.ok, text: res.message });
    } finally {
      setTestingUrl(false);
    }
  };

  const handleUploadSync = async () => {
    const cleaned = gasUrlInput.trim();
    if (cleaned !== settings.gasUrl) {
      await onUpdateSettings({ gasUrl: cleaned });
    }
    await onTriggerSync(cleaned);
  };

  const handleRestoreFromDrive = async () => {
    const cleaned = gasUrlInput.trim();
    if (!cleaned) {
      setTestResult({
        ok: false,
        text: 'রিস্টোর করতে আগে Google Apps Script Web App URL দিন।',
      });
      return;
    }
    if (cleaned !== settings.gasUrl) {
      await onUpdateSettings({ gasUrl: cleaned });
    }
    setRestoringFromDrive(true);
    setTestResult(null);
    setRestoreProgressText('ড্রাইভ থেকে হিসাব ডাউনলোড শুরু হচ্ছে...');
    try {
      const res = await restoreFromGoogleDrive(cleaned, (p) => {
        if (p.phase) setRestoreProgressText(p.phase);
      });
      setTestResult({ ok: res.ok, text: res.message });
      if (res.ok) {
        await onDataChanged();
      }
    } finally {
      setRestoringFromDrive(false);
      setRestoreProgressText('');
    }
  };

  const handleCopyCode = async () => {
    await navigator.clipboard.writeText(APPS_SCRIPT_CODE);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2200);
  };

  // --- Edit / Correction Handlers ---
  const handlePickCustomerToEdit = async (cust: Customer) => {
    setSelectedCust(cust);
    setEditEntryLimit(60);
    const rows = await getEntriesForCustomer(cust.id, false);
    setSelectedEntries(rows);
    setEditingRowId(null);
    setEditDraft(null);
    setConfirmDeleteRowId(null);
    setEditStatusMsg(null);
  };

  const startEditRow = (row: LedgerEntry) => {
    setEditingRowId(row.id);
    setEditDraft({
      productDetails: row.productDetails,
      expenseAmount: String(row.expenseAmount || 0),
      depositAmount: String(row.depositAmount || 0),
      comment: row.comment,
      signatureBase64: row.signatureBase64,
    });
    setConfirmDeleteRowId(null);
    setEditStatusMsg(null);
  };

  const handleSaveRowCorrection = async (row: LedgerEntry) => {
    if (!selectedCust || !editDraft) return;
    try {
      const allRows = await getEntriesForCustomer(selectedCust.id, true);
      const nowIso = new Date().toISOString();
      const nowTime = formatTimeOnly(new Date());

      const updatedRows = allRows.map((r) => {
        if (r.id !== row.id) return r;
        const newExp = Number(editDraft.expenseAmount) || 0;
        const newDep = Number(editDraft.depositAmount) || 0;
        return {
          ...r,
          productDetails: editDraft.productDetails.trim(),
          expenseAmount: newExp,
          expenseTime: newExp !== r.expenseAmount ? nowTime : r.expenseTime,
          depositAmount: newDep,
          depositTime: newDep !== r.depositAmount ? nowTime : r.depositTime,
          totalTime: nowTime,
          comment: editDraft.comment.trim(),
          signatureBase64: editDraft.signatureBase64,
          signatureDriveLink:
            editDraft.signatureBase64 !== r.signatureBase64 ? undefined : r.signatureDriveLink,
          updatedAt: nowIso,
          updatedAtMs: Date.now(),
          synced: false,
          cloudSynced: false,
        };
      });

      const result = await recalculateCustomerChain(selectedCust, updatedRows);
      setSelectedCust(result.customer);
      setSelectedEntries(result.entries);
      setEditingRowId(null);
      setEditDraft(null);
      await onDataChanged();
      setEditStatusMsg({ type: 'ok', text: 'পরিবর্তন সেভ হয়েছে ও হিসাব পুনর্গণনা সম্পন্ন।' });

      if (settings.gasUrl.trim() && isOnline) {
        await onTriggerSync(settings.gasUrl.trim());
      }
    } catch (err) {
      setEditStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'পরিবর্তন সেভ করা যায়নি।',
      });
    }
  };

  const handleDeleteRow = async (rowId: string) => {
    if (!selectedCust) return;
    try {
      const allRows = await getEntriesForCustomer(selectedCust.id, true);
      const nowIso = new Date().toISOString();
      const updatedRows = allRows.map((r) =>
        r.id === rowId
          ? {
              ...r,
              deleted: true,
              updatedAt: nowIso,
              updatedAtMs: Date.now(),
              synced: false,
              cloudSynced: false,
            }
          : r
      );

      const result = await recalculateCustomerChain(selectedCust, updatedRows);
      setSelectedCust(result.customer);
      setSelectedEntries(result.entries);
      setConfirmDeleteRowId(null);
      await onDataChanged();
      setEditStatusMsg({ type: 'ok', text: 'সারিটি মুছে ফেলা হয়েছে ও বাকি আপডেট হয়েছে।' });

      if (settings.gasUrl.trim() && isOnline) {
        await onTriggerSync(settings.gasUrl.trim());
      }
    } catch (err) {
      setEditStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'মুছে ফেলা যায়নি।',
      });
    }
  };

  // --- Product Handlers ---
  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = prodName.trim();
    if (!cleaned) return;
    await saveProduct({
      id: createProductId(),
      name: cleaned,
      defaultPrice: Number(prodPrice) || 0,
      updatedAt: new Date().toISOString(),
      updatedAtMs: Date.now(),
      synced: false,
      cloudSynced: false,
    });
    setProdName('');
    setProdPrice('');
    await onDataChanged();
  };

  const handleDeleteProduct = async (id: string) => {
    await deleteProduct(id);
    await onDataChanged();
  };

  // --- Customer Manager Handlers ---
  const startEditCustomer = (c: Customer) => {
    setEditingCustomerId(c.id);
    setCustDraft({ name: c.name, phone: c.phone, addressNote: c.addressNote });
    setConfirmDeleteCustId(null);
  };

  const handleSaveCustomerEdit = async (cust: Customer) => {
    if (!custDraft.name.trim()) return;
    const updated: Customer = {
      ...cust,
      name: custDraft.name.trim(),
      phone: custDraft.phone.trim(),
      addressNote: custDraft.addressNote.trim(),
      updatedAt: new Date().toISOString(),
      updatedAtMs: Date.now(),
      synced: false,
      cloudSynced: false,
    };
    await saveCustomer(updated);
    setEditingCustomerId(null);
    if (selectedCust?.id === cust.id) setSelectedCust(updated);
    await onDataChanged();
  };

  const handleDeleteCustomer = async (id: string) => {
    await deleteCustomerAndEntries(id);
    setConfirmDeleteCustId(null);
    if (selectedCust?.id === id) {
      setSelectedCust(null);
      setSelectedEntries([]);
    }
    await onDataChanged();
  };

  // --- PIN Change ---
  const handleChangePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (settings.ownerPin && currentPin !== settings.ownerPin) {
      setPinMsg({ type: 'err', text: 'বর্তমান পিন নম্বর সঠিক নয়।' });
      return;
    }
    if (newPin.length !== 4 || !/^\d{4}$/.test(newPin)) {
      setPinMsg({ type: 'err', text: '৪ সংখ্যার নতুন পিন দিন।' });
      return;
    }
    if (newPin !== confirmPin) {
      setPinMsg({ type: 'err', text: 'দুটি পিন মিলেনি।' });
      return;
    }
    await onUpdateSettings({ ownerPin: newPin });
    setCurrentPin('');
    setNewPin('');
    setConfirmPin('');
    setPinMsg({ type: 'ok', text: 'নতুন পিন সফলভাবে পরিবর্তন হয়েছে।' });
    setTimeout(() => setPinMsg(null), 2500);
  };

  // --- 1-Click Full History Download & Restore ---
  const handleDownloadFullHistory = async () => {
    setDownloadingFullBackup(true);
    setBackupMsg(null);
    setBackupProgressText('শুরু থেকে এই মুহূর্ত পর্যন্ত সব হিস্টোরি সংগ্রহ হচ্ছে...');
    try {
      const res = await exportFullHistoryBackupBlob((status) => {
        setBackupProgressText(status);
      });
      downloadBlob(res.blob, res.filename);
      setBackupMsg({
        type: 'ok',
        text: `সম্পূর্ণ হিস্টোরি ডাউনলোড হয়েছে (${res.snapshotLabel} পর্যন্ত — গ্রাহক: ${formatAmount(res.customerCount)}, লেনদেন: ${formatAmount(res.transactionCount)}, পণ্য: ${formatAmount(res.productCount)})।`,
      });
    } catch (err) {
      setBackupMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'হিস্টোরি ডাউনলোড করা যায়নি।',
      });
    } finally {
      setDownloadingFullBackup(false);
      setBackupProgressText('');
    }
  };

  const handleExportCSV = async () => {
    const entries = await getAllEntries(false);
    const header = [
      'Transaction_ID',
      'Customer_ID',
      'Customer_Name',
      'Date_Time',
      'Product_Details',
      'Previous_Balance',
      'Expense_Amount',
      'Expense_Time',
      'Deposit_Amount',
      'Deposit_Time',
      'Total_Balance',
      'Total_Time',
      'Comment',
      'Has_Signature',
    ].join(',');

    const lines = entries.map((e) =>
      [
        csvEscape(e.id),
        csvEscape(e.customerId),
        csvEscape(e.customerName),
        csvEscape(e.dateTime),
        csvEscape(e.productDetails),
        csvEscape(e.previousBalance),
        csvEscape(e.expenseAmount),
        csvEscape(e.expenseTime),
        csvEscape(e.depositAmount),
        csvEscape(e.depositTime),
        csvEscape(e.totalBalance),
        csvEscape(e.totalTime),
        csvEscape(e.comment),
        csvEscape(e.signatureBase64 ? 'YES' : 'NO'),
      ].join(',')
    );

    // UTF-8 BOM ensures Excel/Sheets displays Bengali text correctly
    const csv = '\uFEFF' + [header, ...lines].join('\r\n');
    downloadFile(
      csv,
      `hisab-khata-ledger-${new Date().toISOString().slice(0, 10)}.csv`,
      'text/csv;charset=utf-8'
    );
    setBackupMsg({ type: 'ok', text: 'CSV ব্যাকআপ ডাউনলোড হয়েছে।' });
    setTimeout(() => setBackupMsg(null), 2500);
  };

  const handleImportJSON = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setRestoringBackupFile(true);
    setBackupMsg(null);
    setBackupProgressText('ব্যাকআপ ফাইল থেকে সম্পূর্ণ হিস্টোরি রিস্টোর হচ্ছে...');
    try {
      const text = await file.text();
      const parsed = parseBackupFileContent(text);
      const counts = await importBackupData(parsed);
      await onDataChanged();
      setBackupMsg({
        type: 'ok',
        text: `সফলভাবে রিস্টোর হয়েছে: ${formatAmount(counts.customersCount)} জন গ্রাহক, ${formatAmount(counts.transactionsCount)}টি লেনদেন ও ${formatAmount(counts.productsCount)}টি পণ্য।`,
      });
    } catch {
      setBackupMsg({
        type: 'err',
        text: 'সঠিক হিসাব খাতা ব্যাকআপ ফাইল (.html বা .json) নির্বাচন করুন।',
      });
    } finally {
      setRestoringBackupFile(false);
      setBackupProgressText('');
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRestoreDriveFromBackupCard = async () => {
    const cleaned = settings.gasUrl.trim();
    if (!cleaned) {
      setBackupMsg({
        type: 'err',
        text: 'ড্রাইভ থেকে রিস্টোর করতে আগে Google Drive সিঙ্ক ট্যাবে URL দিন।',
      });
      return;
    }
    setRestoringFromDrive(true);
    setBackupMsg(null);
    setBackupProgressText('Google Drive থেকে পুরো হিস্টোরি ডাউনলোড হচ্ছে...');
    try {
      const res = await restoreFromGoogleDrive(cleaned, (p) => {
        if (p.phase) setBackupProgressText(p.phase);
      });
      setBackupMsg({ type: res.ok ? 'ok' : 'err', text: res.message });
      if (res.ok) {
        await onDataChanged();
      }
    } finally {
      setRestoringFromDrive(false);
      setBackupProgressText('');
    }
  };

  const handleSetupRecoveryAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cloudRole === 'recovery') {
      setRecoveryStatus({
        ok: false,
        text: `আপনি এখন বিকল্প জিমেইল (${signedInEmail}) দিয়ে প্রবেশ করেছেন। বিকল্প জিমেইল পরিবর্তন করতে মূল জিমেইল (${cloudAccount?.ownerEmail || ''}) দিয়ে লগইন করুন।`,
      });
      return;
    }
    if (!isOnline) {
      setRecoveryStatus({
        ok: false,
        text: 'বিকল্প Gmail যুক্ত বা পরিবর্তন করতে ইন্টারনেট সংযোগ চালু রাখুন।',
      });
      return;
    }
    const email = recoveryEmailInput.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setRecoveryStatus({ ok: false, text: 'সঠিক বিকল্প Gmail ঠিকানা লিখুন।' });
      return;
    }
    if (cloudAccount?.ownerEmail && email === cloudAccount.ownerEmail.toLowerCase()) {
      setRecoveryStatus({
        ok: false,
        text: 'মূল জিমেইলের বদলে অন্য একটি বিকল্প Gmail ঠিকানা দিন।',
      });
      return;
    }

    setSettingUpRecovery(true);
    setRecoveryStatus(null);
    try {
      await onUpdateSettings({ recoveryEmail: email });

      let driveSharedNote = '';
      if (settings.gasUrl.trim()) {
        const res = await setupRecoveryAccess({
          gasUrl: settings.gasUrl,
          recoveryEmail: email,
          recoveryLink: '',
        });
        if (res.ok) {
          driveSharedNote = ' এবং Google Drive শিটও এই ইমেইলে শেয়ার হয়েছে';
        }
      }

      setRecoveryStatus({
        ok: true,
        text: `সফল! ${email} আপনার বিকল্প Gmail হিসেবে সেভ হয়েছে${driveSharedNote}। এখন এই বিকল্প Gmail বা মূল Gmail — যেকোনোটি দিয়ে অন্য ফোনে লগইন করলেই পুরো হিসাব চলে আসবে।`,
      });
    } catch (err) {
      setRecoveryStatus({
        ok: false,
        text: err instanceof Error ? err.message : 'বিকল্প ইমেইল সংরক্ষণ করা যায়নি।',
      });
    } finally {
      setSettingUpRecovery(false);
    }
  };

  const handleRemoveRecoveryEmail = async () => {
    if (cloudRole === 'recovery') return;
    if (!isOnline) {
      setRecoveryStatus({
        ok: false,
        text: 'বিকল্প Gmail সরাতে ইন্টারনেট সংযোগ চালু রাখুন।',
      });
      return;
    }
    setRemovingRecovery(true);
    setRecoveryStatus(null);
    try {
      await onUpdateSettings({ recoveryEmail: '' });
      setRecoveryEmailInput('');
      setRecoveryStatus({
        ok: true,
        text: 'বিকল্প Gmail সংযোগ সরানো হয়েছে। প্রয়োজনে যেকোনো সময় নতুন বিকল্প Gmail যুক্ত করতে পারবেন।',
      });
    } catch (err) {
      setRecoveryStatus({
        ok: false,
        text: err instanceof Error ? err.message : 'বিকল্প ইমেইল সরানো যায়নি।',
      });
    } finally {
      setRemovingRecovery(false);
    }
  };

  const handlePromoteRecoveryToPrimaryClick = async () => {
    if (!onPromoteRecoveryToPrimary) return;
    if (!isOnline) {
      setRecoveryStatus({
        ok: false,
        text: 'মূল অ্যাকাউন্ট পরিবর্তন করতে ইন্টারনেট সংযোগ চালু রাখুন।',
      });
      return;
    }
    setPromotingPrimary(true);
    setRecoveryStatus(null);
    try {
      await onPromoteRecoveryToPrimary();
      setConfirmPromotePrimary(false);
      setRecoveryEmailInput('');
      setRecoveryStatus({
        ok: true,
        text: `সফল! এখন ${signedInEmail || 'এই Gmail'} আপনার স্থায়ী মূল অ্যাকাউন্ট হয়ে গেছে এবং আগের হারানো ইমেইলের অ্যাক্সেস বন্ধ হয়েছে। এখন নিচে একটি নতুন বিকল্প Gmail লিখে সেভ করতে পারবেন।`,
      });
      window.setTimeout(() => recoveryInputRef.current?.focus(), 120);
    } catch (err) {
      setRecoveryStatus({
        ok: false,
        text: err instanceof Error ? err.message : 'মূল অ্যাকাউন্ট পরিবর্তন করা যায়নি।',
      });
    } finally {
      setPromotingPrimary(false);
    }
  };

  const handlePullFullCloud = async () => {
    if (!onPullFullCloudHistory) return;
    setPullingCloudHistory(true);
    setBackupMsg(null);
    setBackupProgressText('ক্লাউড অ্যাকাউন্ট থেকে সব পুরোনো হিস্টোরি আনা হচ্ছে...');
    try {
      const res = await onPullFullCloudHistory();
      setBackupMsg({ type: res.ok ? 'ok' : 'err', text: res.message });
    } finally {
      setPullingCloudHistory(false);
      setBackupProgressText('');
    }
  };

  const handleConfirmSignOut = async () => {
    if (!onSignOutCloudAccount) return;
    setSigningOut(true);
    try {
      await onSignOutCloudAccount();
    } finally {
      setSigningOut(false);
      setConfirmSignOut(false);
    }
  };

  return (
    <div className="min-h-dvh w-full bg-slate-50">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>হোম</span>
            </button>
            <div>
              <h1 className="text-base font-semibold text-slate-900">
                অ্যাডমিন প্যানেল (Admin Panel)
              </h1>
              <p className="text-[11px] text-slate-500">
                গ্রাহক: {formatAmount(effectiveCustomerCount)} • লেনদেন:{' '}
                {storageStats ? formatAmount(storageStats.transactionCount) : '...'} • পণ্য:{' '}
                {formatAmount(products.length)} • অসিঙ্কড: {formatAmount(pendingCount)}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleJumpToRecoveryEmail}
              title="লগইন অ্যাকাউন্ট ও বিকল্প Gmail ব্যবস্থাপনা"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                cloudAccount?.recoveryEmail
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                  : 'border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100'
              }`}
            >
              <Mail className="h-3 w-3 shrink-0" />
              <span>
                {cloudAccount?.recoveryEmail ? 'বিকল্প Gmail যুক্ত' : 'বিকল্প Gmail সেট করুন'}
              </span>
            </button>
            <span
              className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                isOnline
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-amber-50 text-amber-700'
              }`}
            >
              {isOnline ? 'অনলাইন' : 'অফলাইন'}
            </span>
            {onCloseApp && <AppCloseButton variant="inline" onExit={onCloseApp} />}
          </div>
        </div>

        {/* Clean 5-tab Navigation */}
        <div className="mx-auto flex max-w-[96rem] gap-1 overflow-x-auto px-4">
          <button
            type="button"
            onClick={() => handleSelectTab('master')}
            className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'master'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Table2 className="h-3.5 w-3.5" />
            <span>মাস্টার হিসাব চার্ট</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectTab('report')}
            className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'report'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            <span>আজকের রিপোর্ট ও বাকি</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectTab('sync')}
            className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'sync'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <CloudUpload className="h-3.5 w-3.5" />
            <span>Google Drive সিঙ্ক</span>
            {!syncUnlocked && <Lock className="h-3 w-3 text-slate-400" />}
          </button>

          <button
            type="button"
            onClick={() => handleSelectTab('edit')}
            className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'edit'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Edit3 className="h-3.5 w-3.5" />
            <span>হিসাব সংশোধন</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectTab('manage')}
            className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'manage'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Package className="h-3.5 w-3.5" />
            <span>পণ্য, গ্রাহক ও ব্যাকআপ</span>
          </button>
        </div>
      </header>

      <main
        className={`mx-auto px-4 py-6 space-y-5 ${
          activeTab === 'master' ? 'max-w-[96rem]' : 'max-w-5xl'
        }`}
      >
        {/* === TAB 0: MASTER SPREADSHEET VIEW === */}
        {activeTab === 'master' && (
          <MasterSpreadsheetView
            customers={customers}
            totalCustomerCount={effectiveCustomerCount}
            isOnline={isOnline}
            gasUrl={settings.gasUrl}
            isSyncing={syncProgress.isSyncing}
            onDataChanged={onDataChanged}
            onTriggerSync={onTriggerSync}
          />
        )}

        {/* === TAB REPORT: DAILY CASHBOX & TOP DUE REMINDERS === */}
        {activeTab === 'report' && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="text-[11px] text-slate-500">আজকের মোট খরচ (বাকি বিক্রি)</div>
                <div className="mt-1 text-lg sm:text-xl font-bold text-rose-700 tabular-nums">
                  {dailyReport ? formatAmount(dailyReport.todayExpense) : '...'} ৳
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="text-[11px] text-slate-500">আজকের মোট নগদ আদায় (জমা)</div>
                <div className="mt-1 text-lg sm:text-xl font-bold text-emerald-700 tabular-nums">
                  {dailyReport ? formatAmount(dailyReport.todayDeposit) : '...'} ৳
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="text-[11px] text-slate-500">আজকের লেনদেন / গ্রাহক</div>
                <div className="mt-1 text-lg sm:text-xl font-bold text-slate-900 tabular-nums">
                  {dailyReport
                    ? `${formatAmount(dailyReport.todayTxnCount)}টি (${formatAmount(dailyReport.activeCustomersToday)} জন)`
                    : '...'}
                </div>
              </div>
              <div className="rounded-2xl border border-rose-200 bg-rose-50/40 p-4">
                <div className="text-[11px] text-rose-700 font-medium">
                  বাজারে মোট বাকি ({dueReport ? formatAmount(dueReport.dueCustomerCount) : '...'} জন)
                </div>
                <div className="mt-1 text-lg sm:text-xl font-bold text-rose-700 tabular-nums">
                  {dueReport ? formatAmount(dueReport.totalMarketDue) : '...'} ৳
                </div>
              </div>
            </div>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    বাকি পাওনার তালিকা (সর্বোচ্চ বাকি উপরে)
                  </h2>
                  <p className="text-xs text-slate-500">
                    এক ক্লিকেই গ্রাহককে SMS, WhatsApp বা সরাসরি কল করে বাকি তাগাদা দিন।
                  </p>
                </div>
              </div>

              {loadingReport ? (
                <p className="py-8 text-center text-xs text-slate-400">রিপোর্ট লোড হচ্ছে...</p>
              ) : !dueReport || dueReport.topDueCustomers.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-400">
                  বর্তমানে কারো কাছে কোনো বাকি নেই।
                </p>
              ) : (
                <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {dueReport.topDueCustomers.map((c, idx) => {
                    const cleanPhone = normalizeDigits(c.phone).replace(/[^\d+]/g, '');
                    const waDigits = cleanPhone.replace(/\D/g, '');
                    const waPhone =
                      waDigits.length === 11 && waDigits.startsWith('01')
                        ? `88${waDigits}`
                        : waDigits;
                    const reminderMsg = `আসসালামু আলাইকুম ${c.name}, দোকানের খাতায় আপনার বর্তমান মোট বাকি ${formatAmount(c.currentBalance)} টাকা। সুবিধামতো পরিশোধ করার অনুরোধ রইল। ধন্যবাদ।`;
                    const smsUrl = cleanPhone
                      ? `sms:${cleanPhone}?body=${encodeURIComponent(reminderMsg)}`
                      : `sms:?body=${encodeURIComponent(reminderMsg)}`;
                    const waUrl = waPhone
                      ? `https://wa.me/${waPhone}?text=${encodeURIComponent(reminderMsg)}`
                      : `https://wa.me/?text=${encodeURIComponent(reminderMsg)}`;

                    return (
                      <div
                        key={c.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                              #{idx + 1}
                            </span>
                            <span className="truncate font-semibold text-slate-900">
                              {c.name}
                            </span>
                            {c.addressNote && (
                              <span className="truncate text-[11px] text-slate-400">
                                ({c.addressNote})
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            {c.phone || 'ফোন নম্বর নেই'}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-bold text-rose-700 tabular-nums text-sm mr-1">
                            {formatAmount(c.currentBalance)} ৳
                          </span>

                          {cleanPhone && (
                            <a
                              href={`tel:${cleanPhone}`}
                              title="কল করুন"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                            >
                              <Phone className="h-3.5 w-3.5" />
                            </a>
                          )}

                          <a
                            href={smsUrl}
                            title="SMS বাকি তাগাদা"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <MessageSquare className="h-3 w-3 text-teal-700" />
                            <span>SMS</span>
                          </a>

                          <a
                            href={waUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100"
                          >
                            <span>WhatsApp</span>
                          </a>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* === TAB 1: GOOGLE DRIVE SYNC & APPS SCRIPT (PIN LOCKED) === */}
        {activeTab === 'sync' && !syncUnlocked && (
          <section className="rounded-2xl border border-slate-200 bg-white p-8 text-center space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-700">
              <Lock className="h-6 w-6" />
            </div>
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-slate-900">
                Google Drive সিঙ্ক লক করা আছে
              </h2>
              <p className="mx-auto max-w-md text-xs leading-relaxed text-slate-500">
                ভুল চাপ বা অনাকাঙ্ক্ষিত পরিবর্তন থেকে আপনার Google Sheet ও ড্রাইভ হিসাব সুরক্ষিত রাখতে অ্যাডমিন পিন দিয়ে খুলুন।
              </p>
            </div>
            <button
              type="button"
              onClick={() => setUnlockTarget('sync')}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
            >
              <KeyRound className="h-4 w-4" />
              <span>পিন দিয়ে আনলক করুন</span>
            </button>
          </section>
        )}

        {activeTab === 'sync' && syncUnlocked && (
          <div className="space-y-5">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Google Apps Script Web App URL
                  </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  এখানে Apps Script Web App URL পেস্ট করে টেস্ট ও সিঙ্ক করুন — স্বয়ংক্রিয়ভাবে{' '}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">
                    Customers_Master
                  </code>
                  ,{' '}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">
                    All_Transactions
                  </code>
                  ,{' '}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">
                    Products_Master
                  </code>{' '}
                  শিট ও{' '}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">
                    Customer_Signatures
                  </code>{' '}
                  ফোল্ডার তৈরি হবে।
                </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={settings.driveSheetUrl || 'https://docs.google.com/spreadsheets/'}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={
                      settings.driveSheetUrl
                        ? 'সরাসরি আপনার Google Sheet স্প্রেডশিট খুলুন'
                        : 'Google Sheets / Drive-এ গিয়ে স্প্রেডশিট দেখুন'
                    }
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>ড্রাইভ শিট দেখুন</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setSyncUnlocked(false);
                      setCodeUnlocked(false);
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    <Lock className="h-3 w-3" />
                    <span>আবার লক করুন</span>
                  </button>
                </div>
              </div>

              {/* URL Input right at the TOP */}
              <input
                type="url"
                value={gasUrlInput}
                onChange={(e) => {
                  setGasUrlInput(e.target.value);
                  setTestResult(null);
                }}
                placeholder="https://script.google.com/macros/s/.../exec"
                className="w-full rounded-xl border-2 border-slate-300 bg-white px-4 py-3 text-xs sm:text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              />

              {/* Prominent Save & Test + Sync Now + Cloud Restore buttons */}
              <div className="flex flex-col sm:flex-row gap-2.5">
                <button
                  type="button"
                  onClick={handleSaveAndTestUrl}
                  disabled={testingUrl || syncProgress.isSyncing || restoringFromDrive}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                >
                  {testingUrl ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <Check className="h-4 w-4 text-teal-700" />
                  )}
                  <span>
                    {testingUrl ? 'টেস্ট হচ্ছে...' : 'লিংক সেভ ও টেস্ট করুন (Save & Test)'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleUploadSync}
                  disabled={syncProgress.isSyncing || testingUrl || restoringFromDrive}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  {syncProgress.isSyncing ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <CloudUpload className="h-4 w-4" />
                  )}
                  <span>
                    {syncProgress.isSyncing ? 'সিঙ্ক হচ্ছে...' : 'এখনই সিঙ্ক করুন (Sync Now)'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleRestoreFromDrive}
                  disabled={syncProgress.isSyncing || testingUrl || restoringFromDrive}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-teal-300 bg-teal-50/70 px-4 py-3 text-sm font-medium text-teal-900 hover:bg-teal-100 disabled:opacity-50 cursor-pointer"
                >
                  {restoringFromDrive ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <CloudDownload className="h-4 w-4" />
                  )}
                  <span>
                    {restoringFromDrive ? 'রিস্টোর হচ্ছে...' : 'ড্রাইভ থেকে ফিরিয়ে আনুন'}
                  </span>
                </button>
              </div>

              {restoreProgressText && (
                <div className="rounded-xl border border-teal-200 bg-teal-50 px-3.5 py-2 text-xs font-medium text-teal-800">
                  {restoreProgressText}
                </div>
              )}

              {testResult && (
                <div
                  className={`rounded-xl px-3.5 py-2.5 text-xs font-medium ${
                    testResult.ok
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-rose-50 text-rose-700 border border-rose-200'
                  }`}
                >
                  {testResult.text}
                </div>
              )}

              {/* Real-time progress bar & status */}
              {(syncProgress.isSyncing || syncProgress.phase || syncProgress.error) && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span
                      className={
                        syncProgress.error ? 'font-medium text-rose-600' : 'text-slate-700'
                      }
                    >
                      {syncProgress.error || syncProgress.phase}
                    </span>
                    <span className="font-mono text-slate-500 tabular-nums">
                      {syncProgress.percent}%
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                    <div
                      className={`h-full transition-all duration-300 ${
                        syncProgress.error ? 'bg-rose-500' : 'bg-teal-600'
                      }`}
                      style={{ width: `${syncProgress.percent}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Sync metadata + Auto-sync toggle */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4 text-xs">
                <div className="text-slate-500">
                  অপেক্ষমাণ (Pending): <strong className="text-slate-800">{pendingCount}</strong> •
                  সর্বশেষ সিঙ্ক:{' '}
                  <strong className="text-slate-800">
                    {settings.lastSyncTime || 'এখনো হয়নি'}
                  </strong>
                </div>

                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={settings.autoSync}
                    onChange={(e) => onUpdateSettings({ autoSync: e.target.checked })}
                    className="h-4 w-4 accent-slate-900"
                  />
                  <span className="font-medium text-slate-700">
                    ইন্টারনেট থাকলে স্বয়ংক্রিয় ব্যাকগ্রাউন্ড সিঙ্ক
                  </span>
                </label>
              </div>
            </section>

            {/* Google Apps Script Code.gs Viewer (PIN LOCKED) */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Code2 className="h-4 w-4 text-slate-700" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    Google Apps Script (Code.gs) ও সেটআপ নির্দেশিকা
                  </h2>
                </div>
                {codeUnlocked ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopyCode}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                    >
                      {copiedCode ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                          <span>কপি হয়েছে</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          <span>কোড কপি করুন</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowCode((v) => !v)}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      {showCode ? 'লুকান' : 'কোড দেখুন'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCodeUnlocked(false);
                        setShowCode(false);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      <Lock className="h-3 w-3" />
                      <span>লক করুন</span>
                    </button>
                  </div>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-600">
                    <Lock className="h-3 w-3" />
                    <span>সুরক্ষিত (লক করা)</span>
                  </span>
                )}
              </div>

              {!codeUnlocked ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-5 text-center space-y-3">
                  <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700">
                    <Lock className="h-5 w-5" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-slate-900">
                      Apps Script (Code.gs) ও নির্দেশিকা লক করা আছে
                    </p>
                    <p className="text-[11px] leading-relaxed text-slate-500">
                      নতুন কোড কপি বা নির্দেশিকা দেখতে অ্যাডমিন প্যানেলের একই ৪ সংখ্যার পিন দিয়ে আনলক করুন।
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setUnlockTarget('code')}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>পিন দিয়ে আনলক করুন</span>
                  </button>
                </div>
              ) : (
                <>
                  <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 space-y-1.5">
                    <h3 className="text-xs font-semibold text-amber-950">
                      আগে থেকে URL বসানো থাকলে কীভাবে নতুন কোড আপডেট করবেন (URL না বদলিয়ে):
                    </h3>
                    <ol className="space-y-1 text-xs leading-relaxed text-amber-900">
                      {UPDATE_STEPS_BN.map((step, i) => (
                        <li key={`upd-${i}`}>{step}</li>
                      ))}
                    </ol>
                  </div>

                  <div>
                    <h3 className="mb-1 text-xs font-semibold text-slate-800">
                      প্রথমবার নতুন সেটআপ করার নিয়ম:
                    </h3>
                    <ol className="space-y-1 text-xs leading-relaxed text-slate-600">
                      {DEPLOYMENT_STEPS_BN.map((step, i) => (
                        <li key={i}>{step}</li>
                      ))}
                    </ol>
                  </div>

                  {showCode && (
                    <pre className="max-h-96 overflow-auto rounded-xl bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-slate-100">
                      {APPS_SCRIPT_CODE}
                    </pre>
                  )}
                </>
              )}
            </section>
          </div>
        )}

        {/* === TAB 2: EDIT / CORRECTION MODE === */}
        {activeTab === 'edit' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Customer selector column */}
            <aside className="lg:col-span-4 rounded-2xl border border-slate-200 bg-white p-4 space-y-3 h-fit">
              <h2 className="text-sm font-semibold text-slate-900">গ্রাহক নির্বাচন করুন</h2>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  lang="bn"
                  value={editCustSearch}
                  onChange={(e) => setEditCustSearch(e.target.value)}
                  placeholder="নাম বা ফোন..."
                  className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              {filteredEditCustomers.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-400">
                  কোনো গ্রাহক যোগ করা হয়নি।
                </p>
              ) : (
                <ul className="max-h-[420px] overflow-y-auto divide-y divide-slate-100">
                  {filteredEditCustomers.map((c) => {
                    const active = selectedCust?.id === c.id;
                    return (
                      <li key={c.id}>
                        <button
                          type="button"
                          onClick={() => handlePickCustomerToEdit(c)}
                          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2.5 text-left text-xs transition-colors cursor-pointer ${
                            active ? 'bg-slate-900 text-white' : 'hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <div className="min-w-0 pr-2">
                            <div className="truncate font-medium">{c.name}</div>
                            <div
                              className={`truncate text-[10px] ${
                                active ? 'text-slate-300' : 'text-slate-400'
                              }`}
                            >
                              {c.phone || c.id}
                            </div>
                          </div>
                          <span className="shrink-0 font-semibold tabular-nums">
                            {formatAmount(c.currentBalance)} ৳
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </aside>

            {/* Transactions edit panel */}
            <section className="lg:col-span-8 rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
              {!selectedCust ? (
                <div className="py-12 text-center text-sm text-slate-400">
                  সংশোধন করার জন্য বামপাশ থেকে একজন গ্রাহক নির্বাচন করুন।
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900">
                        {selectedCust.name} — হিসাব সংশোধন
                      </h2>
                      <p className="text-xs text-slate-500">
                        মোট সারি: {selectedEntries.length} • বর্তমান বাকি:{' '}
                        <strong className="tabular-nums text-slate-900">
                          {formatAmount(selectedCust.currentBalance)} ৳
                        </strong>
                      </p>
                    </div>
                  </div>

                  {editStatusMsg && (
                    <div
                      className={`rounded-lg px-3 py-2 text-xs font-medium ${
                        editStatusMsg.type === 'ok'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-rose-50 text-rose-700'
                      }`}
                    >
                      {editStatusMsg.text}
                    </div>
                  )}

                  {selectedEntries.length === 0 ? (
                    <p className="py-8 text-center text-xs text-slate-400">
                      এই গ্রাহকের কোনো লেনদেন নেই।
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {selectedEntries.length > editEntryLimit && (
                        <div className="flex justify-center">
                          <button
                            type="button"
                            onClick={() => setEditEntryLimit((n) => n + 100)}
                            className="rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            আগের আরও সারি দেখুন (মোট {selectedEntries.length}টির মধ্যে সর্বশেষ {editEntryLimit}টি)
                          </button>
                        </div>
                      )}
                      {selectedEntries.slice(-editEntryLimit).map((row) => {
                        const isEditing = editingRowId === row.id && editDraft !== null;
                        return (
                          <div
                            key={row.id}
                            className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 space-y-3"
                          >
                            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                              <span className="font-mono">{row.dateTime}</span>
                              <div className="flex items-center gap-2">
                                {!isEditing && (
                                  <button
                                    type="button"
                                    onClick={() => startEditRow(row)}
                                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                                  >
                                    <Edit3 className="h-3 w-3" />
                                    <span>সংশোধন</span>
                                  </button>
                                )}

                                {confirmDeleteRowId === row.id ? (
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteRow(row.id)}
                                      className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-rose-700 cursor-pointer"
                                    >
                                      মুছে ফেলুন
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteRowId(null)}
                                      className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-600 cursor-pointer"
                                    >
                                      না
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteRowId(row.id)}
                                    className="rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                                    aria-label="সারি মুছুন"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>

                            {isEditing && editDraft ? (
                              <div className="space-y-3">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                  <div className="sm:col-span-2">
                                    <label className="mb-1 block text-[11px] text-slate-600">
                                      বিবরণ
                                    </label>
                                    <input
                                      type="text"
                                      lang="bn"
                                      value={editDraft.productDetails}
                                      onChange={(e) =>
                                        setEditDraft({
                                          ...editDraft,
                                          productDetails: e.target.value,
                                        })
                                      }
                                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                                    />
                                  </div>

                                  <div>
                                    <label className="mb-1 block text-[11px] text-slate-600">
                                      খরচের পরিমাণ (৳)
                                    </label>
                                    <input
                                      type="number"
                                      lang="en"
                                      dir="ltr"
                                      inputMode="decimal"
                                      value={editDraft.expenseAmount}
                                      onChange={(e) =>
                                        setEditDraft({
                                          ...editDraft,
                                          expenseAmount: e.target.value,
                                        })
                                      }
                                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                                    />
                                  </div>

                                  <div>
                                    <label className="mb-1 block text-[11px] text-slate-600">
                                      জমার পরিমাণ (৳)
                                    </label>
                                    <input
                                      type="number"
                                      lang="en"
                                      dir="ltr"
                                      inputMode="decimal"
                                      value={editDraft.depositAmount}
                                      onChange={(e) =>
                                        setEditDraft({
                                          ...editDraft,
                                          depositAmount: e.target.value,
                                        })
                                      }
                                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                                    />
                                  </div>

                                  <div>
                                    <label className="mb-1 block text-[11px] text-slate-600">
                                      মন্তব্য
                                    </label>
                                    <input
                                      type="text"
                                      lang="bn"
                                      value={editDraft.comment}
                                      onChange={(e) =>
                                        setEditDraft({ ...editDraft, comment: e.target.value })
                                      }
                                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                                    />
                                  </div>

                                  <div>
                                    <label className="mb-1 block text-[11px] text-slate-600">
                                      সিগনেচার
                                    </label>
                                    <button
                                      type="button"
                                      onClick={() => setEditSigOpen(true)}
                                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-slate-400 bg-white px-3 py-2 text-xs text-slate-600 hover:border-slate-900 cursor-pointer"
                                    >
                                      <PenTool className="h-3.5 w-3.5" />
                                      <span>
                                        {editDraft.signatureBase64
                                          ? 'সিগনেচার পরিবর্তন'
                                          : 'সিগনেচার দিন'}
                                      </span>
                                    </button>
                                  </div>
                                </div>

                                <div className="flex items-center justify-between text-xs text-slate-600">
                                  <span>
                                    নতুন মোট (পূর্বের {formatAmount(row.previousBalance)} + খরচ -
                                    জমা):{' '}
                                    <strong className="tabular-nums text-slate-900">
                                      {formatAmount(
                                        row.previousBalance +
                                          (Number(editDraft.expenseAmount) || 0) -
                                          (Number(editDraft.depositAmount) || 0)
                                      )}{' '}
                                      ৳
                                    </strong>
                                  </span>
                                </div>

                                <div className="flex gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingRowId(null);
                                      setEditDraft(null);
                                    }}
                                    className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 cursor-pointer"
                                  >
                                    বাতিল
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleSaveRowCorrection(row)}
                                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                                  >
                                    <Check className="h-3.5 w-3.5" />
                                    <span>পরিবর্তন সেভ করুন (Save Changes)</span>
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                                <div className="col-span-2 sm:col-span-1">
                                  <span className="block text-[10px] text-slate-400">বিবরণ</span>
                                  <span className="font-medium text-slate-800">
                                    {row.productDetails || '—'}
                                  </span>
                                </div>
                                <div>
                                  <span className="block text-[10px] text-slate-400">পূর্বের</span>
                                  <span className="tabular-nums font-medium text-slate-700">
                                    {formatAmount(row.previousBalance)}
                                  </span>
                                </div>
                                <div>
                                  <span className="block text-[10px] text-slate-400">খরচ</span>
                                  <span className="tabular-nums font-medium text-rose-700">
                                    {formatAmount(row.expenseAmount)}
                                  </span>
                                </div>
                                <div>
                                  <span className="block text-[10px] text-slate-400">জমা</span>
                                  <span className="tabular-nums font-medium text-emerald-700">
                                    {formatAmount(row.depositAmount)}
                                  </span>
                                </div>
                                <div>
                                  <span className="block text-[10px] text-slate-400">মোট</span>
                                  <span className="tabular-nums font-semibold text-slate-900">
                                    {formatAmount(row.totalBalance)}
                                  </span>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </section>
          </div>
        )}

        {/* === TAB 3: ACCOUNT, PRODUCT MANAGER, CUSTOMER MANAGER, PIN & BACKUP === */}
        {activeTab === 'manage' && (
          <div className="space-y-5">
            {/* Cloud Account, Firestore Capacity & Alternate Gmail Card (PIN LOCKED) */}
            <section
              ref={accountSectionRef}
              className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <UserCheck className="h-4 w-4 text-emerald-700" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    লগইন অ্যাকাউন্ট ও বিকল্প Gmail
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      cloudRole === 'recovery'
                        ? 'bg-teal-50 text-teal-800 border border-teal-200'
                        : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    }`}
                  >
                    {cloudRole === 'recovery'
                      ? 'বিকল্প অ্যাক্সেস চালু'
                      : 'মূল মালিক (স্থায়ী লগইন চালু)'}
                  </span>
                  {accountUnlocked && (
                    <button
                      type="button"
                      onClick={() => {
                        setAccountUnlocked(false);
                        setConfirmSignOut(false);
                        setConfirmPromotePrimary(false);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      <Lock className="h-3 w-3" />
                      <span>লক করুন</span>
                    </button>
                  )}
                </div>
              </div>

              {!accountUnlocked ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-5 text-center space-y-3">
                  <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700">
                    <Lock className="h-5 w-5" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-slate-900">
                      লগইন অ্যাকাউন্ট ও বিকল্প Gmail লক করা আছে
                    </p>
                    <p className="text-[11px] leading-relaxed text-slate-500">
                      ভুল চাপে অ্যাকাউন্ট লগআউট বা বিকল্প Gmail পরিবর্তন এড়াতে অ্যাডমিন পিন দিয়ে আনলক করুন।
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setUnlockTarget('account')}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>পিন দিয়ে আনলক করুন</span>
                  </button>
                </div>
              ) : (
                <>

              {signedInEmail && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[11px] text-slate-500">বর্তমান লগইন ইমেইল</div>
                      <div className="truncate font-semibold text-slate-900">{signedInEmail}</div>
                    </div>
                    <div className="text-[11px] text-slate-600 tabular-nums">
                      ক্লাউডে অপেক্ষমাণ: <strong>{formatAmount(cloudPendingCount)}</strong>
                    </div>
                  </div>

                  <div className="border-t border-slate-200/80 pt-2 text-[11px] text-slate-600">
                    {cloudRole === 'recovery' ? (
                      <span>
                        মূল মালিকের Gmail: <strong className="text-slate-900">{cloudAccount?.ownerEmail || ''}</strong>
                      </span>
                    ) : cloudAccount?.recoveryEmail ? (
                      <span>
                        সংযুক্ত বিকল্প Gmail:{' '}
                        <strong className="text-emerald-800">{cloudAccount.recoveryEmail}</strong>
                      </span>
                    ) : (
                      <span className="text-amber-800">
                        এখনো কোনো বিকল্প Gmail যুক্ত করা হয়নি — নিচে লিখে সেভ করে নিন।
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Recovery-to-Primary Ownership Promotion Card (shown when logged in with alternate Gmail) */}
              {cloudRole === 'recovery' && onPromoteRecoveryToPrimary && (
                <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-4 space-y-2.5">
                  <div className="space-y-1">
                    <h3 className="text-xs font-semibold text-amber-950">
                      মূল অ্যাকাউন্ট হারিয়ে গেছে? এই Gmail-কে মূল অ্যাকাউন্ট করুন
                    </h3>
                    <p className="text-[11px] leading-relaxed text-amber-900">
                      আপনার আগের মূল Gmail (<strong>{cloudAccount?.ownerEmail || ''}</strong>) হারিয়ে গেলে নিচের বাটনে চাপ দিন — তাহলে বর্তমান এই Gmail (<strong>{signedInEmail}</strong>)-ই স্থায়ী মূল অ্যাকাউন্ট হয়ে যাবে, আগের হারানো ইমেইলের অ্যাক্সেস বন্ধ হবে এবং আপনি আবার নতুন আরেকটি বিকল্প Gmail সেট করতে পারবেন।
                    </p>
                  </div>

                  {confirmPromotePrimary ? (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={handlePromoteRecoveryToPrimaryClick}
                        disabled={promotingPrimary || !isOnline}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                      >
                        {promotingPrimary ? (
                          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ShieldCheck className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {promotingPrimary
                            ? 'পরিবর্তন হচ্ছে...'
                            : 'নিশ্চিত করুন — এটিকে মূল অ্যাকাউন্ট বানান'}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmPromotePrimary(false)}
                        disabled={promotingPrimary}
                        className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-700 cursor-pointer"
                      >
                        বাতিল
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmPromotePrimary(true)}
                      disabled={!isOnline}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-amber-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-amber-950 disabled:opacity-50 cursor-pointer"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      <span>এই বিকল্প Gmail-কে এখন মূল অ্যাকাউন্ট করুন</span>
                    </button>
                  )}
                </div>
              )}

              {/* Reassuring Cloud Persistence & Storage Info */}
              <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-3.5 text-xs text-slate-700 space-y-1">
                <div className="font-semibold text-teal-950">
                  ক্লাউড সুরক্ষা ও ধারণক্ষমতা (Firebase Firestore)
                </div>
                <p className="text-[11px] leading-relaxed text-slate-700">
                  আপনার হিসাব কখনো ১–২ ঘণ্টা পর মুছে যায় না — গুগল ক্লাউড ও আপনার ফোনে স্থায়ীভাবে সংরক্ষিত থাকে। ফ্রি প্ল্যানে <strong>১ জিবি (1 GB)</strong> স্থায়ী ডেটাবেজ জায়গা পাওয়া যায়, যা হাজার হাজার গ্রাহক ও লাখ লাখ লেনদেনের জন্য যথেষ্ট।
                </p>
              </div>

              {/* Alternate Recovery Gmail Form */}
              <div className="space-y-2.5 border-t border-slate-100 pt-3">
                <div className="flex items-center gap-2">
                  <Mail className="h-4 w-4 text-teal-700" />
                  <h3 className="text-xs font-semibold text-slate-900">
                    বিকল্প Gmail যুক্ত বা পরিবর্তন করুন
                  </h3>
                </div>
                <p className="text-[11px] leading-relaxed text-slate-500">
                  ফোন হারালে বা মূল Gmail-এর পাসওয়ার্ড ভুলে গেলে নিচে যুক্ত করা বিকল্প Gmail দিয়ে নতুন যেকোনো ফোনে লগইন করলেই আপনার সব পুরোনো হিসাব ও গ্রাহকের তালিকা সাথে সাথে চলে আসবে।
                </p>

                <form onSubmit={handleSetupRecoveryAccess} className="flex flex-col sm:flex-row gap-2">
                  <input
                    ref={recoveryInputRef}
                    type="email"
                    lang="en"
                    dir="ltr"
                    value={recoveryEmailInput}
                    disabled={cloudRole === 'recovery'}
                    onChange={(e) => {
                      setRecoveryEmailInput(e.target.value);
                      setRecoveryStatus(null);
                    }}
                    placeholder="বিকল্প Gmail লিখুন (যেমন: second@gmail.com)"
                    className="flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs text-slate-900 disabled:bg-slate-100 disabled:text-slate-500 focus:border-slate-900 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={settingUpRecovery || removingRecovery || cloudRole === 'recovery'}
                    className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-teal-700 px-4 py-2.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
                  >
                    {settingUpRecovery ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {settingUpRecovery
                        ? 'সংরক্ষণ হচ্ছে...'
                        : cloudAccount?.recoveryEmail
                        ? 'পরিবর্তন সেভ করুন'
                        : 'বিকল্প Gmail সেভ করুন'}
                    </span>
                  </button>
                  {cloudRole === 'owner' && cloudAccount?.recoveryEmail && (
                    <button
                      type="button"
                      onClick={handleRemoveRecoveryEmail}
                      disabled={removingRecovery || settingUpRecovery}
                      className="inline-flex shrink-0 items-center justify-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{removingRecovery ? 'সরছে...' : 'সরান'}</span>
                    </button>
                  )}
                </form>

                {recoveryStatus && (
                  <p
                    className={`rounded-xl px-3.5 py-2.5 text-xs font-medium ${
                      recoveryStatus.ok
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                    }`}
                  >
                    {recoveryStatus.text}
                  </p>
                )}
              </div>

              {/* Sync Pull & Sign Out Actions */}
              {signedInEmail && (
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                  {onPullFullCloudHistory && (
                    <button
                      type="button"
                      onClick={handlePullFullCloud}
                      disabled={pullingCloudHistory || cloudSyncing || !isOnline}
                      className="inline-flex flex-1 min-w-[200px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${pullingCloudHistory ? 'animate-spin' : ''}`}
                      />
                      <span>
                        {pullingCloudHistory
                          ? 'হিস্টোরি নামছে...'
                          : 'ক্লাউড থেকে সব হিস্টোরি আনুন'}
                      </span>
                    </button>
                  )}

                  {onSignOutCloudAccount &&
                    (confirmSignOut ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleConfirmSignOut}
                          disabled={signingOut}
                          className="rounded-xl bg-rose-600 px-3.5 py-2.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                        >
                          {signingOut ? 'লগআউট হচ্ছে...' : 'নিশ্চিত লগআউট'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmSignOut(false)}
                          className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-xs text-slate-700 cursor-pointer"
                        >
                          না
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmSignOut(true)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        <span>অ্যাকাউন্ট লগআউট</span>
                      </button>
                    ))}
                </div>
              )}
                </>
              )}
            </section>

            {/* Products Manager */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Package className="h-4 w-4 text-slate-700" />
                <h2 className="text-sm font-semibold text-slate-900">
                  নতুন পণ্য যোগ করুন (Add Product)
                </h2>
              </div>

              <form onSubmit={handleAddProduct} className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  lang="bn"
                  value={prodName}
                  onChange={(e) => setProdName(e.target.value)}
                  placeholder="নতুন পণ্যের নাম (যেমন: চিনি, চাল, সাবান)"
                  className="flex-1 rounded-xl border border-slate-300 px-3.5 py-2 text-xs sm:text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                />
                <input
                  type="number"
                  lang="en"
                  dir="ltr"
                  inputMode="decimal"
                  min="0"
                  value={prodPrice}
                  onChange={(e) => setProdPrice(e.target.value)}
                  placeholder="দর (ঐচ্ছিক)"
                  className="sm:w-32 rounded-xl border border-slate-300 px-3.5 py-2 text-xs sm:text-sm text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                />
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                  <span>পণ্য যোগ করুন</span>
                </button>
              </form>

              {products.length === 0 ? (
                <p className="text-xs text-slate-400">এখনো কোনো পণ্য যোগ করা হয়নি।</p>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap gap-2">
                    {(showAllProducts ? products : products.slice(0, 80)).map((p) => (
                      <div
                        key={p.id}
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-800"
                      >
                        <span className="font-medium">{p.name}</span>
                        {p.defaultPrice > 0 && (
                          <span className="tabular-nums text-slate-500">
                            {formatAmount(p.defaultPrice)} ৳
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteProduct(p.id)}
                          className="text-slate-400 hover:text-rose-600 cursor-pointer"
                          aria-label="পণ্য মুছুন"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                  {!showAllProducts && products.length > 80 && (
                    <button
                      type="button"
                      onClick={() => setShowAllProducts(true)}
                      className="text-xs font-medium text-teal-700 underline underline-offset-2 cursor-pointer"
                    >
                      সবগুলো পণ্য দেখুন ({products.length}টি)
                    </button>
                  )}
                </div>
              )}
            </section>

            {/* Unlimited Storage & Capacity Card */}
            {storageStats && (
              <section className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-900">
                    আনলিমিটেড হিসাব ক্ষমতা ও ফোনের স্টোরেজ
                  </h2>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      storageStats.persisted
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {storageStats.persisted ? 'স্থায়ী স্টোরেজ সুরক্ষিত' : 'স্বয়ংক্রিয় স্টোরেজ'}
                  </span>
                </div>
                <p className="text-xs text-slate-600">
                  এখানে গ্রাহক ও লেনদেনের কোনো ১০,০০০ বা ২০,০০০ সীমা নেই — ফোনের খালি জায়গা অনুযায়ী লাখ লাখ হিসাব দ্রুত খোলা ও সংরক্ষণ করা যাবে।
                </p>
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-700 tabular-nums">
                  <span>
                    মোট গ্রাহক: <strong>{formatAmount(storageStats.customerCount)}</strong>
                  </span>
                  <span>
                    মোট লেনদেন: <strong>{formatAmount(storageStats.transactionCount)}</strong>
                  </span>
                  {storageStats.usageBytes !== null && storageStats.quotaBytes !== null && (
                    <span>
                      ব্যবহৃত স্টোরেজ:{' '}
                      <strong>
                        {(storageStats.usageBytes / (1024 * 1024)).toFixed(1)} MB
                      </strong>{' '}
                      / {(storageStats.quotaBytes / (1024 * 1024 * 1024)).toFixed(1)} GB
                    </span>
                  )}
                  {!storageStats.persisted && (
                    <button
                      type="button"
                      disabled={persistingReq}
                      onClick={async () => {
                        setPersistingReq(true);
                        await ensurePersistentStorage();
                        const updated = await getStorageStats();
                        setStorageStats(updated);
                        setPersistingReq(false);
                      }}
                      className="rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-50 cursor-pointer"
                    >
                      {persistingReq ? 'চালু হচ্ছে...' : 'স্থায়ী স্টোরেজ সুরক্ষা চালু করুন'}
                    </button>
                  )}
                </div>
              </section>
            )}

            {/* Customer Manager */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-slate-700" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    গ্রাহক তালিকা ({formatAmount(effectiveCustomerCount)})
                  </h2>
                </div>
                <input
                  type="text"
                  lang="bn"
                  value={manageCustSearch}
                  onChange={(e) => setManageCustSearch(e.target.value)}
                  placeholder="গ্রাহক খুঁজুন..."
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              {filteredManageCustomers.length === 0 ? (
                <p className="text-xs text-slate-400">কোনো গ্রাহক নেই।</p>
              ) : (
                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {filteredManageCustomers.map((c) => (
                    <div key={c.id} className="p-3 text-xs">
                      {editingCustomerId === c.id ? (
                        <div className="flex flex-wrap gap-2">
                          <input
                            type="text"
                            lang="bn"
                            value={custDraft.name}
                            onChange={(e) => setCustDraft({ ...custDraft, name: e.target.value })}
                            className="flex-1 min-w-[120px] rounded-lg border border-slate-300 px-2.5 py-1.5"
                          />
                          <input
                            type="tel"
                            lang="en"
                            dir="ltr"
                            inputMode="tel"
                            pattern="[0-9+]*"
                            value={custDraft.phone}
                            onChange={(e) =>
                              setCustDraft({ ...custDraft, phone: normalizeDigits(e.target.value) })
                            }
                            className="w-32 rounded-lg border border-slate-300 px-2.5 py-1.5 tabular-nums"
                          />
                          <input
                            type="text"
                            lang="bn"
                            value={custDraft.addressNote}
                            onChange={(e) =>
                              setCustDraft({ ...custDraft, addressNote: e.target.value })
                            }
                            placeholder="ঠিকানা"
                            className="flex-1 min-w-[120px] rounded-lg border border-slate-300 px-2.5 py-1.5"
                          />
                          <button
                            type="button"
                            onClick={() => handleSaveCustomerEdit(c)}
                            className="rounded-lg bg-slate-900 px-3 py-1.5 text-white cursor-pointer"
                          >
                            সেভ
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingCustomerId(null)}
                            className="rounded-lg border border-slate-300 px-3 py-1.5 cursor-pointer"
                          >
                            বাতিল
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-medium text-slate-900">
                              {c.name}{' '}
                              <span className="font-normal text-slate-400">
                                ({formatAmount(c.currentBalance)} ৳)
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {[c.phone, c.addressNote].filter(Boolean).join(' • ') || c.id}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => startEditCustomer(c)}
                              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                              aria-label="সম্পাদনা"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                            {confirmDeleteCustId === c.id ? (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleDeleteCustomer(c.id)}
                                  className="rounded-md bg-rose-600 px-2 py-1 text-[10px] font-medium text-white cursor-pointer"
                                >
                                  মুছুন
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteCustId(null)}
                                  className="rounded-md border border-slate-300 px-2 py-1 text-[10px] cursor-pointer"
                                >
                                  না
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteCustId(c.id)}
                                className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                                aria-label="মুছে ফেলুন"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Backup Export/Import + Owner PIN */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* Backup & Restore (PIN LOCKED) */}
              <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-slate-700" />
                    <h2 className="text-sm font-semibold text-slate-900">ব্যাকআপ ও রিস্টোর</h2>
                  </div>
                  {backupUnlocked && (
                    <button
                      type="button"
                      onClick={() => setBackupUnlocked(false)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      <Lock className="h-3 w-3" />
                      <span>লক করুন</span>
                    </button>
                  )}
                </div>

                {!backupUnlocked ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-5 text-center space-y-3">
                    <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-white border border-slate-200 text-slate-700">
                      <Lock className="h-5 w-5" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-slate-900">
                        ব্যাকআপ ও রিস্টোর লক করা আছে
                      </p>
                      <p className="text-[11px] leading-relaxed text-slate-500">
                        ভুল চাপ এড়াতে অ্যাডমিন পিন দিয়ে আনলক করুন।
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setUnlockTarget('backup')}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>পিন দিয়ে আনলক করুন</span>
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <p className="text-xs text-slate-500">
                      এক ক্লিকে শুরু থেকে এই মুহূর্ত পর্যন্ত সম্পূর্ণ হিস্টোরি ডাউনলোড করুন — ফাইলটি খুললে পরিচ্ছন্ন স্প্রেডশিট ও লেনদেন চার্ট দেখাবে, আর প্রয়োজনে এই ফাইল থেকেই অ্যাপে রিস্টোর হবে।
                    </p>

                    <button
                      type="button"
                      onClick={handleDownloadFullHistory}
                      disabled={downloadingFullBackup || restoringBackupFile || restoringFromDrive}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-xs sm:text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                    >
                      {downloadingFullBackup ? (
                        <RefreshCw className="h-4 w-4 animate-spin" />
                      ) : (
                        <Download className="h-4 w-4" />
                      )}
                      <span>
                        {downloadingFullBackup
                          ? 'হিস্টোরি ডাউনলোড হচ্ছে...'
                          : 'পুরো হিস্টোরি ডাউনলোড করুন (এই মুহূর্ত পর্যন্ত)'}
                      </span>
                    </button>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={downloadingFullBackup || restoringBackupFile || restoringFromDrive}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        <span>
                          {restoringBackupFile
                            ? 'রিস্টোর হচ্ছে...'
                            : 'ডাউনলোড ফাইল থেকে রিস্টোর'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={handleRestoreDriveFromBackupCard}
                        disabled={downloadingFullBackup || restoringBackupFile || restoringFromDrive}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-teal-300 bg-teal-50/70 px-3.5 py-2.5 text-xs font-medium text-teal-900 hover:bg-teal-100 disabled:opacity-50 cursor-pointer"
                      >
                        {restoringFromDrive ? (
                          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CloudDownload className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {restoringFromDrive ? 'ড্রাইভ থেকে নামছে...' : 'ড্রাইভ থেকে রিস্টোর'}
                        </span>
                      </button>
                    </div>

                    <div className="pt-1 flex items-center justify-between border-t border-slate-100">
                      <button
                        type="button"
                        onClick={handleExportCSV}
                        className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 hover:text-slate-900 underline underline-offset-2 cursor-pointer"
                      >
                        <Download className="h-3 w-3" />
                        <span>Excel / CSV তালিকা ডাউনলোড</span>
                      </button>
                    </div>

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".html,.htm,text/html,application/json,.json"
                      onChange={handleImportJSON}
                      className="hidden"
                    />

                    {backupProgressText && (
                      <p className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-medium text-teal-800">
                        {backupProgressText}
                      </p>
                    )}

                    {backupMsg && (
                      <p
                        className={`rounded-lg px-3 py-2 text-xs font-medium ${
                          backupMsg.type === 'ok'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-rose-50 text-rose-700 border border-rose-200'
                        }`}
                      >
                        {backupMsg.text}
                      </p>
                    )}
                  </div>
                )}
              </section>

              {/* Change 4-digit Owner PIN */}
              <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-slate-700" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    পিন পরিবর্তন করুন (Change PIN)
                  </h2>
                </div>
                <form onSubmit={handleChangePin} className="space-y-2.5">
                  {settings.ownerPin && (
                    <input
                      type="password"
                      lang="en"
                      dir="ltr"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={4}
                      value={currentPin}
                      onChange={(e) => {
                        setCurrentPin(normalizeDigits(e.target.value).replace(/\D/g, '').slice(0, 4));
                        setPinMsg(null);
                      }}
                      placeholder="বর্তমান ৪ সংখ্যার পিন"
                      autoComplete="current-password"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-center text-sm tracking-[0.3em] tabular-nums focus:border-slate-900 focus:outline-none"
                    />
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="password"
                      lang="en"
                      dir="ltr"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={4}
                      value={newPin}
                      onChange={(e) => {
                        setNewPin(normalizeDigits(e.target.value).replace(/\D/g, '').slice(0, 4));
                        setPinMsg(null);
                      }}
                      placeholder="নতুন পিন"
                      autoComplete="new-password"
                      className="rounded-xl border border-slate-300 px-3 py-2 text-center text-sm tracking-[0.3em] tabular-nums focus:border-slate-900 focus:outline-none"
                    />
                    <input
                      type="password"
                      lang="en"
                      dir="ltr"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={4}
                      value={confirmPin}
                      onChange={(e) => {
                        setConfirmPin(normalizeDigits(e.target.value).replace(/\D/g, '').slice(0, 4));
                        setPinMsg(null);
                      }}
                      placeholder="পুনরায় পিন"
                      autoComplete="new-password"
                      className="rounded-xl border border-slate-300 px-3 py-2 text-center text-sm tracking-[0.3em] tabular-nums focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                  >
                    পিন পরিবর্তন করুন
                  </button>
                  {pinMsg && (
                    <p
                      className={`text-xs ${
                        pinMsg.type === 'ok' ? 'text-emerald-700' : 'text-rose-600'
                      }`}
                    >
                      {pinMsg.text}
                    </p>
                  )}
                </form>
              </section>
            </div>
          </div>
        )}
      </main>

      {/* Signature re-draw modal for Admin row correction */}
      <SignaturePadModal
        isOpen={editSigOpen}
        initialSignature={editDraft?.signatureBase64}
        customerName={selectedCust?.name}
        onClose={() => setEditSigOpen(false)}
        onSave={(png) => {
          if (editDraft) {
            setEditDraft({ ...editDraft, signatureBase64: png });
          }
        }}
      />

      {/* Same Admin PIN Lock for Google Drive Sync, Code.gs, Account/Recovery Gmail & Backup/Restore */}
      <PinModal
        isOpen={unlockTarget !== null}
        storedPin={resolvedStoredPin}
        title={
          unlockTarget === 'sync'
            ? 'Google Drive সিঙ্ক আনলক'
            : unlockTarget === 'code'
            ? 'Apps Script কোড ও নির্দেশিকা আনলক'
            : unlockTarget === 'account'
            ? 'লগইন অ্যাকাউন্ট ও বিকল্প Gmail আনলক'
            : 'ব্যাকআপ ও রিস্টোর আনলক'
        }
        subtitle="ভুল চাপ এড়াতে অ্যাডমিন প্যানেলের একই ৪ সংখ্যার পিন দিন।"
        onClose={() => setUnlockTarget(null)}
        onSetupPin={async (newPinVal) => {
          await onUpdateSettings({ ownerPin: newPinVal });
        }}
        onSuccess={() => {
          if (unlockTarget === 'sync') setSyncUnlocked(true);
          if (unlockTarget === 'code') setCodeUnlocked(true);
          if (unlockTarget === 'account') {
            setAccountUnlocked(true);
            window.setTimeout(() => recoveryInputRef.current?.focus(), 100);
          }
          if (unlockTarget === 'backup') setBackupUnlocked(true);
          setUnlockTarget(null);
        }}
      />
    </div>
  );
};
