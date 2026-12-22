import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, User } from 'firebase/auth';
import { RefreshCw, RotateCcw, X } from 'lucide-react';
import { auth } from './firebase';
import {
  clearShopDataForAccountSwitch,
  ensurePersistentStorage,
  getAllCustomers,
  getAllProducts,
  getCloudPendingCount,
  getCustomerCount,
  getNextCustomerId,
  getOlderEntriesForCustomer,
  getPendingCount,
  getRecentEntriesForCustomer,
  getSetting,
  saveCustomer,
  saveLedgerEntry,
  saveManyProducts,
  saveSetting,
  searchCustomersIndexed,
} from './db/db';
import {
  formatDateTime,
  normalizeDigits,
  createProductId,
  isVoiceCloseAppCommand,
} from './utils/format';
import {
  AppScreen,
  AppSettings,
  Customer,
  LedgerEntry,
  Product,
  ShopAccountProfile,
  SyncProgress,
} from './types';
import {
  isSyncCurrentlyLocked,
  restoreFromGoogleDrive,
  syncToGoogleDrive,
} from './utils/syncEngine';
import {
  isCloudSyncCurrentlyLocked,
  promoteRecoveryToPrimaryOwner,
  pullDeltaShopHistoryFromFirestore,
  pullFullShopHistoryFromFirestore,
  resolveOrCreateShopWorkspace,
  syncLocalPendingToFirestore,
  updateShopWorkspaceMetadata,
} from './utils/cloudSync';
import { useVoiceAssistant } from './hooks/useVoiceAssistant';
import { SearchScreen } from './components/SearchScreen';
import { LedgerScreen } from './components/LedgerScreen';
import { ADMIN_PIN_STORAGE_KEY, PinModal } from './components/PinModal';
import { SyncStatusBadge } from './components/SyncStatusBadge';
import { LoginScreen } from './components/LoginScreen';
import { AppCloseButton } from './components/AppCloseButton';

const AdminPanel = lazy(() =>
  import('./components/AdminPanel').then((m) => ({ default: m.AdminPanel }))
);

const IN_MEMORY_CUSTOMER_LIMIT = 25000;
const INITIAL_LEDGER_PAGE_SIZE = 60;
const LOAD_MORE_LEDGER_SIZE = 150;
const CACHED_SESSION_KEY = 'shopledger_cached_session_v1';

interface CachedSession {
  uid: string;
  email: string;
  role: 'owner' | 'recovery';
  profile: ShopAccountProfile;
}

function readCachedSession(): CachedSession | null {
  try {
    const raw = localStorage.getItem(CACHED_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedSession;
    if (parsed && parsed.profile && parsed.profile.shopId) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedSession(session: CachedSession): void {
  try {
    localStorage.setItem(CACHED_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Ignore quota errors
  }
}

function clearCachedSession(): void {
  try {
    localStorage.removeItem(CACHED_SESSION_KEY);
  } catch {
    // Ignore
  }
}

function readLocalAdminPin(): string | null {
  try {
    const val = localStorage.getItem(ADMIN_PIN_STORAGE_KEY);
    return val && /^\d{4}$/.test(val) ? val : null;
  } catch {
    return null;
  }
}

const DEFAULT_SETTINGS: AppSettings = {
  gasUrl: '',
  autoSync: true,
  ownerPin: '',
  lastSyncTime: null,
  recoveryEmail: '',
  driveSheetUrl: '',
};

export default function App() {
  // --- Persistent Google Account & Shop Workspace (0ms synchronous restore from cache) ---
  const [initialSession] = useState<CachedSession | null>(() => readCachedSession());
  const [hasActiveSession, setHasActiveSession] = useState<boolean>(() => Boolean(initialSession));
  const [authUser, setAuthUser] = useState<User | null>(() => auth.currentUser);
  const [cloudAccount, setCloudAccount] = useState<ShopAccountProfile | null>(
    () => initialSession?.profile ?? null
  );
  const [cloudRole, setCloudRole] = useState<'owner' | 'recovery'>(
    () => initialSession?.role ?? 'owner'
  );
  const [cachedEmail, setCachedEmail] = useState<string | null>(
    () => initialSession?.email ?? null
  );
  const [cloudBooting, setCloudBooting] = useState(false);
  const [cloudBootText, setCloudBootText] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [existingLocalCountForLogin, setExistingLocalCountForLogin] = useState(0);
  const [isAppClosed, setIsAppClosed] = useState<boolean>(false);

  // --- Ledger UI & Local IndexedDB State ---
  const [screen, setScreen] = useState<AppScreen>('search');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [totalCustomerCount, setTotalCustomerCount] = useState(0);
  const [products, setProducts] = useState<Product[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [cloudPendingCount, setCloudPendingCount] = useState(0);
  const [cloudSyncing, setCloudSyncing] = useState(false);

  const [voiceLive, setVoiceLive] = useState<{
    id: number;
    text: string;
    isFinal: boolean;
  } | null>(null);
  const [voiceSearchQuery, setVoiceSearchQuery] = useState<{
    id: number;
    text: string;
  } | null>(null);

  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [customerEntries, setCustomerEntries] = useState<LedgerEntry[]>([]);
  const [customerTotalEntries, setCustomerTotalEntries] = useState(0);
  const [customerHasMoreEntries, setCustomerHasMoreEntries] = useState(false);

  const [settings, setSettings] = useState<AppSettings>(() => ({
    ...DEFAULT_SETTINGS,
    ownerPin: readLocalAdminPin() || '',
  }));
  const [localPin, setLocalPin] = useState<string | null>(() => readLocalAdminPin());
  const [pinOpen, setPinOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [linkRecoveryBanner, setLinkRecoveryBanner] = useState<{
    status: 'loading' | 'success' | 'error';
    text: string;
  } | null>(null);

  const [syncProgress, setSyncProgress] = useState<SyncProgress>({
    isSyncing: false,
    phase: '',
    percent: 0,
    lastSyncTime: null,
    syncedCustomers: 0,
    syncedTransactions: 0,
    syncedProducts: 0,
    error: null,
  });

  // Refs hold freshest values so 0ms reconnect, 3s heartbeat, and 2s retry never read stale state
  const settingsRef = useRef<AppSettings>(settings);
  const pendingCountRef = useRef<number>(pendingCount);
  const cloudPendingCountRef = useRef<number>(cloudPendingCount);
  const cloudAccountRef = useRef<ShopAccountProfile | null>(cloudAccount);
  const cloudRoleRef = useRef<'owner' | 'recovery'>(cloudRole);
  const hasActiveSessionRef = useRef<boolean>(hasActiveSession);
  const manualSignOutRef = useRef<boolean>(false);
  const cloudVerifiedOnlineRef = useRef<boolean>(false);
  const lastDeltaCheckRef = useRef<number>(0);
  const retryTimerRef = useRef<number | null>(null);
  const cloudRetryTimerRef = useRef<number | null>(null);
  const cloudFailureStreakRef = useRef<number>(0);
  const gasFailureStreakRef = useRef<number>(0);
  const wasOnlineRef = useRef<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const screenRef = useRef<AppScreen>(screen);
  const customersRef = useRef<Customer[]>(customers);
  const totalCustomerCountRef = useRef<number>(totalCustomerCount);
  const productsRef = useRef<Product[]>(products);
  const lastVoiceNavRef = useRef<{ name: string; at: number }>({ name: '', at: 0 });
  const dictationSeqRef = useRef<number>(0);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    pendingCountRef.current = pendingCount;
  }, [pendingCount]);

  useEffect(() => {
    cloudPendingCountRef.current = cloudPendingCount;
  }, [cloudPendingCount]);

  useEffect(() => {
    cloudAccountRef.current = cloudAccount;
  }, [cloudAccount]);

  useEffect(() => {
    cloudRoleRef.current = cloudRole;
  }, [cloudRole]);

  useEffect(() => {
    hasActiveSessionRef.current = hasActiveSession;
  }, [hasActiveSession]);

  useEffect(() => {
    screenRef.current = screen;
  }, [screen]);

  useEffect(() => {
    customersRef.current = customers;
  }, [customers]);

  useEffect(() => {
    totalCustomerCountRef.current = totalCustomerCount;
  }, [totalCustomerCount]);

  useEffect(() => {
    productsRef.current = products;
  }, [products]);

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const clearCloudRetryTimer = useCallback(() => {
    if (cloudRetryTimerRef.current !== null) {
      window.clearTimeout(cloudRetryTimerRef.current);
      cloudRetryTimerRef.current = null;
    }
  }, []);

  const phoneticBnName = useCallback((s: string): string =>
    s
      .normalize('NFC')
      .toLowerCase()
      .replace(/[\u200c\u200d\u0981]/g, '')
      .replace(/\u09A1\u09BC|\u09A2\u09BC|\u09DC|\u09DD/g, 'র')
      .replace(/\u09AF\u09BC|\u09DF/g, 'য')
      .replace(/ী/g, 'ি')
      .replace(/ূ/g, 'ু')
      .replace(/[শষসছ]/g, 'স')
      .replace(/[জয]/g, 'জ')
      .replace(/[আঅা]/g, 'অ'),
  []);

  // Precomputed fast voice/search index for in-memory customers (including phonetic keys)
  const customerVoiceIndex = useMemo(() => {
    const exactMap = new Map<string, Customer[]>();
    const entries: Array<{
      customer: Customer;
      nameLower: string;
      words: string[];
      phoneticName: string;
      phoneticWords: string[];
      phoneDigits: string;
    }> = new Array(customers.length);

    for (let i = 0; i < customers.length; i++) {
      const c = customers[i];
      const nameLower = c.nameLower ?? c.name.trim().toLowerCase();
      const words = c.nameWords ?? (nameLower ? nameLower.split(/\s+/) : []);
      const phoneticName = phoneticBnName(nameLower);
      const phoneticWords = words.map((w) => phoneticBnName(w));
      const phoneDigits = c.phoneDigits ?? normalizeDigits(c.phone || '').replace(/\D/g, '');
      entries[i] = { customer: c, nameLower, words, phoneticName, phoneticWords, phoneDigits };

      const bucket = exactMap.get(nameLower);
      if (bucket) {
        bucket.push(c);
      } else {
        exactMap.set(nameLower, [c]);
      }
    }

    return { exactMap, entries };
  }, [customers, phoneticBnName]);

  const customerVoiceIndexRef = useRef(customerVoiceIndex);
  useEffect(() => {
    customerVoiceIndexRef.current = customerVoiceIndex;
  }, [customerVoiceIndex]);

  // Fast O(1) sparse-index pending counters
  const refreshPendingOnly = useCallback(async (): Promise<{
    gasPending: number;
    cloudPending: number;
  }> => {
    const [gasPending, cloudPending] = await Promise.all([
      getPendingCount(),
      getCloudPendingCount(),
    ]);
    setPendingCount(gasPending);
    pendingCountRef.current = gasPending;
    setCloudPendingCount(cloudPending);
    cloudPendingCountRef.current = cloudPending;
    return { gasPending, cloudPending };
  }, []);

  const refreshAll = useCallback(async (): Promise<{
    gasPending: number;
    cloudPending: number;
  }> => {
    const [
      custCount,
      prods,
      unsyncedGas,
      unsyncedCloud,
      gasUrl,
      autoSync,
      lastSyncTime,
      recoveryEmail,
      driveSheetUrl,
    ] = await Promise.all([
      getCustomerCount(),
      getAllProducts(),
      getPendingCount(),
      getCloudPendingCount(),
      getSetting<string>('gasUrl', ''),
      getSetting<boolean>('autoSync', true),
      getSetting<string | null>('lastSyncTime', null),
      getSetting<string>('recoveryEmail', ''),
      getSetting<string>('driveSheetUrl', ''),
    ]);

    const custs =
      custCount <= IN_MEMORY_CUSTOMER_LIMIT ? await getAllCustomers() : [];

    const pinFromStorage = readLocalAdminPin();
    setLocalPin(pinFromStorage);

    setTotalCustomerCount(custCount);
    totalCustomerCountRef.current = custCount;
    setCustomers(custs);
    customersRef.current = custs;
    setProducts(prods);
    productsRef.current = prods;

    setPendingCount(unsyncedGas);
    pendingCountRef.current = unsyncedGas;
    setCloudPendingCount(unsyncedCloud);
    cloudPendingCountRef.current = unsyncedCloud;

    const nextSettings: AppSettings = {
      gasUrl,
      autoSync,
      ownerPin: pinFromStorage || '',
      lastSyncTime,
      recoveryEmail,
      driveSheetUrl,
    };
    setSettings(nextSettings);
    settingsRef.current = nextSettings;
    setSyncProgress((prev) => ({ ...prev, lastSyncTime }));

    if (custs.length > 0) {
      setSelectedCustomer((prev) => {
        if (!prev) return null;
        return custs.find((c) => c.id === prev.id) || prev;
      });
    }

    return { gasPending: unsyncedGas, cloudPending: unsyncedCloud };
  }, []);

  // --- Cloud Firestore Instant Auto-Push Engine ---
  const triggerCloudPush = useCallback(async (overrideShopId?: string) => {
    clearCloudRetryTimer();
    const targetShopId = overrideShopId || cloudAccountRef.current?.shopId;
    if (!targetShopId || !auth.currentUser) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOnline(false);
      return;
    }

    setCloudSyncing(true);
    try {
      const res = await syncLocalPendingToFirestore(targetShopId);
      if (res.skippedByLock) return;
      cloudFailureStreakRef.current = 0;
      const { cloudPending } = await refreshPendingOnly();
      if (
        cloudPending > 0 &&
        typeof navigator !== 'undefined' &&
        navigator.onLine
      ) {
        cloudRetryTimerRef.current = window.setTimeout(() => {
          void triggerCloudPush(targetShopId);
        }, 250);
      }
    } catch (err) {
      console.error('Cloud push error:', err);
      cloudFailureStreakRef.current += 1;
      const { cloudPending } = await refreshPendingOnly();
      if (
        cloudPending > 0 &&
        typeof navigator !== 'undefined' &&
        navigator.onLine
      ) {
        const delayMs =
          cloudFailureStreakRef.current === 1
            ? 250
            : cloudFailureStreakRef.current === 2
            ? 600
            : 1500;
        cloudRetryTimerRef.current = window.setTimeout(() => {
          void triggerCloudPush(targetShopId);
        }, delayMs);
      }
    } finally {
      setCloudSyncing(false);
    }
  }, [clearCloudRetryTimer, refreshPendingOnly]);

  // --- Google Apps Script Drive Sync Engine ---
  const handleTriggerSync = useCallback(
    async (overrideUrl?: string) => {
      clearRetryTimer();

      const targetUrl = (
        overrideUrl !== undefined ? overrideUrl : settingsRef.current.gasUrl
      ).trim();

      if (!targetUrl) {
        setSyncProgress((prev) => ({
          ...prev,
          isSyncing: false,
          percent: 0,
          error: 'অনুগ্রহ করে আগে Google Apps Script Web App URL দিন।',
        }));
        return;
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setIsOnline(false);
        return;
      }

      const res = await syncToGoogleDrive(targetUrl, (partial) => {
        setSyncProgress((prev) => ({ ...prev, ...partial }));
      });

      if (res.skippedByLock) {
        return;
      }

      if (res.success) {
        gasFailureStreakRef.current = 0;
      } else {
        gasFailureStreakRef.current += 1;
      }

      if (res.lastSyncTime || res.sheetUrl) {
        setSettings((prev) => {
          const next = {
            ...prev,
            lastSyncTime: res.lastSyncTime ?? prev.lastSyncTime,
            driveSheetUrl: res.sheetUrl ?? prev.driveSheetUrl,
          };
          settingsRef.current = next;
          return next;
        });
      }

      const { gasPending } = await refreshPendingOnly();

      if (
        (!res.success || gasPending > 0) &&
        settingsRef.current.autoSync &&
        settingsRef.current.gasUrl.trim() &&
        typeof navigator !== 'undefined' &&
        navigator.onLine
      ) {
        const delayMs =
          res.success || gasFailureStreakRef.current <= 1
            ? 250
            : gasFailureStreakRef.current === 2
            ? 600
            : 1500;
        retryTimerRef.current = window.setTimeout(() => {
          void handleTriggerSync();
        }, delayMs);
      }
    },
    [clearRetryTimer, refreshPendingOnly]
  );

  // Instant 0ms trigger helper called right after any save/edit/reconnect
  const triggerImmediateAutoSync = useCallback(() => {
    const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
    if (!online) return;

    if (cloudAccountRef.current?.shopId) {
      if (auth.currentUser) {
        void triggerCloudPush(cloudAccountRef.current.shopId);
      } else if (typeof auth.authStateReady === 'function') {
        void auth.authStateReady().then(() => {
          if (auth.currentUser && cloudAccountRef.current?.shopId) {
            void triggerCloudPush(cloudAccountRef.current.shopId);
          }
        });
      }
    }

    const s = settingsRef.current;
    if (s.autoSync && s.gasUrl.trim()) {
      void handleTriggerSync(s.gasUrl);
    }
  }, [handleTriggerSync, triggerCloudPush]);

  // Helper that synchronizes online workspace resolution + cross-device cloud history restore
  const bootstrapOnlineWorkspace = useCallback(
    async (user: User, showFullScreenProgress: boolean) => {
      try {
        if (showFullScreenProgress) {
          setCloudBooting(true);
          setCloudBootText('আপনার হিসাব খাতা অ্যাকাউন্ট যাচাই হচ্ছে...');
        }

        const [localGasUrl, localRecEmail, prevShopId] = await Promise.all([
          getSetting<string>('gasUrl', ''),
          getSetting<string>('recoveryEmail', ''),
          getSetting<string>('activeCloudShopId', ''),
        ]);

        const resolved = await resolveOrCreateShopWorkspace(user, {
          gasUrl: localGasUrl,
          recoveryEmail: localRecEmail,
        });

        const isDifferentShop = Boolean(prevShopId && prevShopId !== resolved.shop.shopId);
        if (isDifferentShop) {
          if (showFullScreenProgress) {
            setCloudBootText('নতুন অ্যাকাউন্টের জন্য ফোনের ক্যাশ পরিষ্কার হচ্ছে...');
          }
          await clearShopDataForAccountSwitch();
        }

        let syncedShop = resolved.shop;
        if (!syncedShop.gasUrl && localGasUrl.trim()) {
          const trimmedGas = localGasUrl.trim();
          await updateShopWorkspaceMetadata(syncedShop.shopId, resolved.role, {
            gasUrl: trimmedGas,
          });
          syncedShop = { ...syncedShop, gasUrl: trimmedGas };
        } else if (syncedShop.gasUrl && syncedShop.gasUrl !== localGasUrl) {
          await saveSetting('gasUrl', syncedShop.gasUrl);
        }

        if ((syncedShop.recoveryEmail || '') !== (localRecEmail || '')) {
          await saveSetting('recoveryEmail', syncedShop.recoveryEmail || '');
        }

        await Promise.all([
          saveSetting('activeCloudShopId', syncedShop.shopId),
          saveSetting('activeCloudShopProfile', syncedShop),
        ]);

        writeCachedSession({
          uid: user.uid,
          email: (user.email || '').trim().toLowerCase(),
          role: resolved.role,
          profile: syncedShop,
        });

        cloudAccountRef.current = syncedShop;
        cloudRoleRef.current = resolved.role;
        hasActiveSessionRef.current = true;
        cloudVerifiedOnlineRef.current = true;
        lastDeltaCheckRef.current = Date.now();
        setHasActiveSession(true);
        setCloudAccount(syncedShop);
        setCloudRole(resolved.role);
        setCachedEmail((user.email || '').trim().toLowerCase() || null);

        const lastCloudPullAtMs = await getSetting<number>('lastCloudPullAtMs', 0);
        const needsFullPull = (!lastCloudPullAtMs || isDifferentShop) && !resolved.isNewWorkspace;

        if (needsFullPull) {
          if (showFullScreenProgress) {
            setCloudBootText('আপনার পুরোনো সব গ্রাহক ও লেনদেনের ইতিহাস ফিরে আসছে...');
          }
          const pullRes = await pullFullShopHistoryFromFirestore(
            resolved.shop.shopId,
            (txt) => {
              if (showFullScreenProgress) setCloudBootText(txt);
            }
          );
          await refreshAll();

          const totalRestored =
            pullRes.customersRestored +
            pullRes.transactionsRestored +
            pullRes.productsRestored;
          if (totalRestored > 0) {
            setLinkRecoveryBanner({
              status: 'success',
              text: `পুরোনো হিসাব ফিরে এসেছে: ${pullRes.customersRestored} জন গ্রাহক, ${pullRes.transactionsRestored}টি লেনদেন।`,
            });
            window.setTimeout(() => setLinkRecoveryBanner(null), 7000);
          }
        } else {
          await refreshAll();
          if (!resolved.isNewWorkspace) {
            const delta = await pullDeltaShopHistoryFromFirestore(resolved.shop.shopId);
            if (
              delta.customersRestored > 0 ||
              delta.transactionsRestored > 0 ||
              delta.productsRestored > 0
            ) {
              await refreshAll();
            }
          }
        }

        // Check URL ?restore=... link if present
        const params = new URLSearchParams(window.location.search);
        const restoreUrlParam = (params.get('restore') || '').trim();
        const recEmailParam = (params.get('rec') || '').trim();
        if (/^https:\/\/script\.google\.com\//i.test(restoreUrlParam)) {
          try {
            window.history.replaceState({}, '', window.location.pathname);
          } catch {
            // Ignore history restriction
          }
          setLinkRecoveryBanner({
            status: 'loading',
            text: 'বিকল্প রিকভারি লিংক থেকে হিসাব সমন্বয় করা হচ্ছে...',
          });
          await saveSetting('gasUrl', restoreUrlParam);
          if (recEmailParam) {
            await saveSetting('recoveryEmail', recEmailParam.toLowerCase());
          }
          await updateShopWorkspaceMetadata(resolved.shop.shopId, resolved.role, {
            gasUrl: restoreUrlParam,
            ...(resolved.role === 'owner' && recEmailParam
              ? { recoveryEmail: recEmailParam.toLowerCase() }
              : {}),
          });
          const res = await restoreFromGoogleDrive(restoreUrlParam, (p) => {
            if (p.phase) setLinkRecoveryBanner({ status: 'loading', text: p.phase });
          });
          await refreshAll();
          setLinkRecoveryBanner({
            status: res.ok ? 'success' : 'error',
            text: res.ok ? `রিকভারি সম্পন্ন! ${res.message}` : `রিকভারি ব্যর্থ: ${res.message}`,
          });
          if (res.ok) {
            window.setTimeout(() => setLinkRecoveryBanner(null), 8000);
          }
        }

        // Upload any pre-login or pending offline records immediately
        const { gasPending, cloudPending } = await refreshPendingOnly();
        if (cloudPending > 0) {
          void triggerCloudPush(resolved.shop.shopId);
        }
        if (gasPending > 0 && settingsRef.current.autoSync && settingsRef.current.gasUrl.trim()) {
          void handleTriggerSync(settingsRef.current.gasUrl);
        }
      } catch (err) {
        console.error('Workspace bootstrap failed:', err);
        const msg =
          err instanceof Error && err.message && !err.message.startsWith('{')
            ? err.message
            : 'ক্লাউড অ্যাকাউন্টের তথ্য আনতে সমস্যা হয়েছে। ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।';
        setAuthError(msg);
        setLinkRecoveryBanner({
          status: 'error',
          text: msg,
        });
      } finally {
        setCloudBooting(false);
        setCloudBootText('');
      }
    },
    [refreshAll, refreshPendingOnly, triggerCloudPush, handleTriggerSync]
  );

  // --- Instant 0ms Local Boot + Non-Blocking Background Google Auth Sync ---
  useEffect(() => {
    void ensurePersistentStorage();

    // Load local customers/products/settings right away without waiting for Firebase Auth
    void refreshAll().then(() => {
      if (!hasActiveSessionRef.current) {
        setExistingLocalCountForLogin(totalCustomerCountRef.current);
      }
    });

    // Upgrade existing signed-in users seamlessly from IndexedDB if localStorage cache wasn't set yet
    if (!hasActiveSessionRef.current) {
      void getSetting<ShopAccountProfile | null>('activeCloudShopProfile', null).then((prof) => {
        if (prof && prof.shopId) {
          writeCachedSession({
            uid: prof.ownerUid || prof.shopId,
            email: prof.ownerEmail || '',
            role: 'owner',
            profile: prof,
          });
          cloudAccountRef.current = prof;
          hasActiveSessionRef.current = true;
          setCloudAccount(prof);
          setCachedEmail(prof.ownerEmail || null);
          setHasActiveSession(true);
        }
      });
    }

    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setAuthError(null);
      cloudVerifiedOnlineRef.current = false;

      if (!user) {
        setAuthUser(null);
        // Never wipe permanent one-time login when offline or while a valid session already exists
        // unless the user explicitly clicked Sign Out inside Admin Panel.
        if (hasActiveSessionRef.current && !manualSignOutRef.current) {
          setCloudBooting(false);
          return;
        }
        manualSignOutRef.current = false;
        clearCachedSession();
        hasActiveSessionRef.current = false;
        cloudAccountRef.current = null;
        setHasActiveSession(false);
        setCloudAccount(null);
        setCachedEmail(null);
        setCloudBooting(false);
        void getCustomerCount()
          .then(setExistingLocalCountForLogin)
          .catch(() => setExistingLocalCountForLogin(0));
        return;
      }

      manualSignOutRef.current = false;
      setAuthUser(user);

      void (async () => {
        const emailLower = (user.email || '').trim().toLowerCase();
        const cachedProfile =
          cloudAccountRef.current ||
          (await getSetting<ShopAccountProfile | null>('activeCloudShopProfile', null));
        const onlineNow = typeof navigator !== 'undefined' ? navigator.onLine : true;

        const matchesCached =
          cachedProfile &&
          (cachedProfile.ownerUid === user.uid ||
            cachedProfile.ownerEmail === emailLower ||
            (cachedProfile.recoveryEmail && cachedProfile.recoveryEmail === emailLower));

        if (!onlineNow) {
          const offlineProfile: ShopAccountProfile = matchesCached
            ? cachedProfile
            : {
                shopId: user.uid,
                ownerUid: user.uid,
                ownerEmail: emailLower,
                recoveryEmail: '',
                shopName: user.displayName || 'দোকানের হিসাব খাতা',
                gasUrl: '',
              };
          const role: 'owner' | 'recovery' =
            matchesCached &&
            cachedProfile.ownerUid !== user.uid &&
            cachedProfile.ownerEmail !== emailLower
              ? 'recovery'
              : 'owner';
          writeCachedSession({
            uid: user.uid,
            email: emailLower,
            role,
            profile: offlineProfile,
          });
          cloudAccountRef.current = offlineProfile;
          cloudRoleRef.current = role;
          hasActiveSessionRef.current = true;
          setHasActiveSession(true);
          setCloudAccount(offlineProfile);
          setCloudRole(role);
          setCachedEmail(emailLower || null);
          return;
        }

        // Returning device: already on SearchScreen, silently verify & delta-sync in background
        if (matchesCached) {
          const role: 'owner' | 'recovery' =
            cachedProfile.ownerUid !== user.uid && cachedProfile.ownerEmail !== emailLower
              ? 'recovery'
              : 'owner';
          writeCachedSession({
            uid: user.uid,
            email: emailLower,
            role,
            profile: cachedProfile,
          });
          cloudAccountRef.current = cachedProfile;
          cloudRoleRef.current = role;
          hasActiveSessionRef.current = true;
          setHasActiveSession(true);
          setCloudAccount(cachedProfile);
          setCloudRole(role);
          setCachedEmail(emailLower || null);
          // Push any pending offline Cloud & Drive records at t=0ms in parallel with background verify
          if (cloudPendingCountRef.current > 0) {
            void triggerCloudPush(cachedProfile.shopId);
          }
          if (
            settingsRef.current.autoSync &&
            settingsRef.current.gasUrl.trim() &&
            pendingCountRef.current > 0
          ) {
            void handleTriggerSync(settingsRef.current.gasUrl);
          }
          void bootstrapOnlineWorkspace(user, false);
        } else {
          // Brand-new phone login: show restore progress only if this phone has no local customers yet
          hasActiveSessionRef.current = true;
          setHasActiveSession(true);
          setCachedEmail(emailLower || null);
          const localCount = await getCustomerCount().catch(() => 0);
          await bootstrapOnlineWorkspace(user, localCount === 0);
        }
      })();
    });

    return () => unsubscribe();
  }, [bootstrapOnlineWorkspace, refreshAll]);

  // --- 0ms Parallel Reconnect Dispatcher (Cloud Firestore + Google Drive Simultaneously) ---
  useEffect(() => {
    const dispatchInstantReconnectSync = () => {
      wasOnlineRef.current = true;
      setIsOnline(true);
      cloudFailureStreakRef.current = 0;
      gasFailureStreakRef.current = 0;
      clearRetryTimer();
      clearCloudRetryTimer();

      // 1. Google Drive Sync IMMEDIATELY at t=0ms (never wait for Firebase Auth/workspace check)
      const s = settingsRef.current;
      if (s.autoSync && s.gasUrl.trim() && pendingCountRef.current > 0) {
        void handleTriggerSync(s.gasUrl);
      }

      // 2. Cloud Firestore Push IMMEDIATELY at t=0ms
      const shopId = cloudAccountRef.current?.shopId;
      if (shopId) {
        if (auth.currentUser) {
          void triggerCloudPush(shopId);
        } else if (typeof auth.authStateReady === 'function') {
          void auth.authStateReady().then(() => {
            if (auth.currentUser && cloudAccountRef.current?.shopId) {
              void triggerCloudPush(cloudAccountRef.current.shopId);
            }
          });
        }
      }

      // 3. Background workspace verify + delta pull IN PARALLEL (non-blocking)
      const user = auth.currentUser;
      if (user && !cloudVerifiedOnlineRef.current) {
        void bootstrapOnlineWorkspace(user, false);
      } else if (shopId && user) {
        lastDeltaCheckRef.current = Date.now();
        void pullDeltaShopHistoryFromFirestore(shopId)
          .then((d) => {
            if (d.customersRestored > 0 || d.transactionsRestored > 0 || d.productsRestored > 0) {
              void refreshAll();
            }
          })
          .catch(() => {
            // Transient pull failures retry on next foreground/reconnect
          });
      }
    };

    const handleOffline = () => {
      wasOnlineRef.current = false;
      setIsOnline(false);
      clearRetryTimer();
      clearCloudRetryTimer();
    };

    const handleConnectionChange = () => {
      const onlineNow = typeof navigator !== 'undefined' ? navigator.onLine : true;
      if (onlineNow) {
        dispatchInstantReconnectSync();
      } else {
        handleOffline();
      }
    };

    const handleForeground = () => {
      if (document.visibilityState === 'hidden') return;
      const onlineNow = typeof navigator !== 'undefined' ? navigator.onLine : true;
      setIsOnline(onlineNow);
      if (!onlineNow) return;

      const user = auth.currentUser;
      const activeShopId = cloudAccountRef.current?.shopId;

      if (cloudPendingCountRef.current > 0 && activeShopId && user && !isCloudSyncCurrentlyLocked()) {
        void triggerCloudPush(activeShopId);
      }
      if (
        settingsRef.current.autoSync &&
        settingsRef.current.gasUrl.trim() &&
        pendingCountRef.current > 0 &&
        !isSyncCurrentlyLocked()
      ) {
        void handleTriggerSync(settingsRef.current.gasUrl);
      }

      if (user && !cloudVerifiedOnlineRef.current) {
        void bootstrapOnlineWorkspace(user, false);
        return;
      }

      const now = Date.now();
      if (activeShopId && user && now - lastDeltaCheckRef.current >= 15000 && !isCloudSyncCurrentlyLocked()) {
        lastDeltaCheckRef.current = now;
        void pullDeltaShopHistoryFromFirestore(activeShopId)
          .then((d) => {
            if (
              d.customersRestored > 0 ||
              d.transactionsRestored > 0 ||
              d.productsRestored > 0
            ) {
              void refreshAll();
            }
          })
          .catch(() => {
            // Transient foreground pull errors retry automatically
          });
      }
    };

    window.addEventListener('online', dispatchInstantReconnectSync);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', handleForeground);
    document.addEventListener('visibilitychange', handleForeground);

    const netInfo = (
      navigator as Navigator & {
        connection?: {
          addEventListener?: (type: string, fn: () => void) => void;
          removeEventListener?: (type: string, fn: () => void) => void;
        };
      }
    ).connection;
    netInfo?.addEventListener?.('change', handleConnectionChange);

    // Battery-friendly lightweight fallback check (instant 0ms sync already runs on online/focus/visibilitychange/connection events)
    const heartbeat = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const onlineNow = typeof navigator !== 'undefined' ? navigator.onLine : true;
      const flippedOnline = !wasOnlineRef.current && onlineNow;
      wasOnlineRef.current = onlineNow;
      setIsOnline((prev) => (prev === onlineNow ? prev : onlineNow));
      if (!onlineNow) return;

      if (flippedOnline) {
        dispatchInstantReconnectSync();
        return;
      }

      if (
        cloudAccountRef.current?.shopId &&
        auth.currentUser &&
        cloudPendingCountRef.current > 0 &&
        !isCloudSyncCurrentlyLocked() &&
        cloudRetryTimerRef.current === null
      ) {
        void triggerCloudPush(cloudAccountRef.current.shopId);
      }

      if (
        settingsRef.current.autoSync &&
        settingsRef.current.gasUrl.trim() &&
        pendingCountRef.current > 0 &&
        !isSyncCurrentlyLocked() &&
        retryTimerRef.current === null
      ) {
        void handleTriggerSync(settingsRef.current.gasUrl);
      }
    }, 2500);

    return () => {
      window.removeEventListener('online', dispatchInstantReconnectSync);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleForeground);
      document.removeEventListener('visibilitychange', handleForeground);
      netInfo?.removeEventListener?.('change', handleConnectionChange);
      window.clearInterval(heartbeat);
      clearRetryTimer();
      clearCloudRetryTimer();
    };
  }, [
    bootstrapOnlineWorkspace,
    clearCloudRetryTimer,
    clearRetryTimer,
    handleTriggerSync,
    refreshAll,
    triggerCloudPush,
  ]);

  const handleUpdateSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      if (patch.ownerPin !== undefined && /^\d{4}$/.test(patch.ownerPin)) {
        localStorage.setItem(ADMIN_PIN_STORAGE_KEY, patch.ownerPin);
        setLocalPin(patch.ownerPin);
      }
      const entries = Object.entries(patch) as [keyof AppSettings, AppSettings[keyof AppSettings]][];
      await Promise.all(entries.map(([k, v]) => saveSetting(k, v)));
      setSettings((prev) => {
        const next = { ...prev, ...patch };
        settingsRef.current = next;
        return next;
      });

      // Mirror Drive URL & recovery Gmail to Firestore so they follow the shopkeeper across devices
      const activeShop = cloudAccountRef.current;
      if (
        activeShop &&
        (patch.gasUrl !== undefined || patch.recoveryEmail !== undefined) &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        const metaPatch: { gasUrl?: string; recoveryEmail?: string } = {};
        if (patch.gasUrl !== undefined) metaPatch.gasUrl = patch.gasUrl;
        if (patch.recoveryEmail !== undefined && cloudRoleRef.current === 'owner') {
          metaPatch.recoveryEmail = patch.recoveryEmail;
        }
        if (Object.keys(metaPatch).length > 0) {
          await updateShopWorkspaceMetadata(activeShop.shopId, cloudRoleRef.current, metaPatch);
          const updatedProfile = { ...activeShop, ...metaPatch };
          cloudAccountRef.current = updatedProfile;
          setCloudAccount(updatedProfile);
          await saveSetting('activeCloudShopProfile', updatedProfile);
          if (auth.currentUser) {
            writeCachedSession({
              uid: auth.currentUser.uid,
              email: (auth.currentUser.email || '').trim().toLowerCase(),
              role: cloudRoleRef.current,
              profile: updatedProfile,
            });
          }
        }
      }

      if ((patch.autoSync === true || patch.gasUrl) && pendingCountRef.current > 0) {
        triggerImmediateAutoSync();
      }
    },
    [triggerImmediateAutoSync]
  );

  const handleSetupPin = useCallback(
    async (newPin: string) => {
      await handleUpdateSettings({ ownerPin: newPin });
    },
    [handleUpdateSettings]
  );

  const handlePullFullCloudHistory = useCallback(async () => {
    const activeShop = cloudAccountRef.current;
    if (!activeShop) {
      return { ok: false, message: 'কোনো ক্লাউড অ্যাকাউন্ট সংযুক্ত নেই।' };
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return { ok: false, message: 'ইন্টারনেট সংযোগ নেই। অনলাইন হলে আবার চেষ্টা করুন।' };
    }
    const res = await pullFullShopHistoryFromFirestore(activeShop.shopId);
    await refreshAll();
    return {
      ok: true,
      message: `ক্লাউড থেকে সফলভাবে আনা হয়েছে: ${res.customersRestored} জন গ্রাহক, ${res.transactionsRestored}টি লেনদেন ও ${res.productsRestored}টি পণ্য।`,
    };
  }, [refreshAll]);

  const handlePromoteRecoveryToPrimary = useCallback(async () => {
    const activeShop = cloudAccountRef.current;
    const currentUser = auth.currentUser;
    if (!activeShop || !currentUser) {
      throw new Error('অ্যাকাউন্টের তথ্য পাওয়া যায়নি।');
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error('মূল অ্যাকাউন্ট পরিবর্তন করতে ইন্টারনেট সংযোগ চালু রাখুন।');
    }
    const updatedProfile = await promoteRecoveryToPrimaryOwner(activeShop.shopId, currentUser);
    cloudAccountRef.current = updatedProfile;
    cloudRoleRef.current = 'owner';
    setCloudAccount(updatedProfile);
    setCloudRole('owner');
    writeCachedSession({
      uid: currentUser.uid,
      email: (currentUser.email || '').trim().toLowerCase(),
      role: 'owner',
      profile: updatedProfile,
    });
    await Promise.all([
      saveSetting('activeCloudShopProfile', updatedProfile),
      saveSetting('recoveryEmail', ''),
    ]);
    setSettings((prev) => {
      const next = { ...prev, recoveryEmail: '' };
      settingsRef.current = next;
      return next;
    });
  }, []);

  const handleSignOutCloudAccount = useCallback(async () => {
    const activeShop = cloudAccountRef.current;
    if (
      activeShop &&
      cloudPendingCountRef.current > 0 &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      try {
        await syncLocalPendingToFirestore(activeShop.shopId);
      } catch {
        // Proceed with sign-out even if flush hits transient failure
      }
    }
    clearRetryTimer();
    clearCloudRetryTimer();
    manualSignOutRef.current = true;
    clearCachedSession();
    hasActiveSessionRef.current = false;
    setHasActiveSession(false);
    setCachedEmail(null);
    await saveSetting('activeCloudShopProfile', null);
    setScreen('search');
    setSelectedCustomer(null);
    setCustomerEntries([]);
    await signOut(auth);
  }, [clearCloudRetryTimer, clearRetryTimer]);

  // Opens any customer's ledger in < 10ms using reverse cursor pagination
  const handleSelectCustomer = useCallback(async (cust: Customer) => {
    setSelectedCustomer(cust);
    const todayDateStr = formatDateTime(new Date()).slice(0, 10);
    const page = await getRecentEntriesForCustomer(
      cust.id,
      INITIAL_LEDGER_PAGE_SIZE,
      todayDateStr
    );
    setCustomerEntries(page.entries);
    setCustomerTotalEntries(page.totalCount);
    setCustomerHasMoreEntries(page.hasMore);
    setScreen('ledger');
  }, []);

  const handleLoadMoreEntries = useCallback(async () => {
    if (!selectedCustomer || customerEntries.length === 0) return;
    const oldest = customerEntries[0];
    const excludeIds = new Set(customerEntries.map((e) => e.id));
    const older = await getOlderEntriesForCustomer(
      selectedCustomer.id,
      oldest.createdAtMs || 0,
      excludeIds,
      LOAD_MORE_LEDGER_SIZE
    );
    if (older.entries.length > 0) {
      setCustomerEntries((prev) => [...older.entries, ...prev]);
    }
    setCustomerHasMoreEntries(older.hasMore);
  }, [selectedCustomer, customerEntries]);

  // Clean spoken phrase for instant matching (handles prefixes AND suffixes like "রহিম খোলো" / "ওপেন রহিম")
  const cleanSpokenCustomerQuery = (spoken: string): string =>
    spoken
      .trim()
      .replace(/[।.,!?]+$/g, '')
      .replace(/^(?:open|ওপেন|অপেন|খোলো|খুলো|খুলে\s+দাও)\s+/i, '')
      .replace(/\s+(?:open|ওপেন|অপেন|খোলো|খুলো|খুলে\s+দাও|হিসাব\s*খাতা|হিসাব|খাতা|ভাইয়ের|ভাইয়ের|ভাই|সাহেব)$/i, '')
      .replace(/(?:ের|র|দের)$/i, '')
      .trim();

  // Synchronous O(1)/in-memory customer matching (< 0.1ms) for instant zero-wait voice navigation
  const matchCustomersSync = useCallback(
    (cleaned: string): { matches: Customer[]; target: string } => {
      if (cleaned.length < 2) return { matches: [], target: cleaned };
      const lowerTarget = cleaned.toLowerCase();
      const normTarget = normalizeDigits(cleaned).replace(/\D/g, '');
      const { exactMap, entries } = customerVoiceIndexRef.current;

      const exactMatches = exactMap.get(lowerTarget);
      if (exactMatches && exactMatches.length > 0) {
        return { matches: exactMatches, target: cleaned };
      }

      let bestLen = 0;
      let bestNameLower = '';
      const contained: Array<{ cust: Customer; nameLower: string }> = [];
      for (let i = 0; i < entries.length; i++) {
        const item = entries[i];
        if (item.nameLower.length >= 2 && lowerTarget.includes(item.nameLower)) {
          contained.push({ cust: item.customer, nameLower: item.nameLower });
          if (item.nameLower.length > bestLen) {
            bestLen = item.nameLower.length;
            bestNameLower = item.nameLower;
          }
        }
      }
      if (contained.length > 0) {
        const matchedList = contained
          .filter((x) => x.nameLower === bestNameLower)
          .map((x) => x.cust);
        return {
          matches: matchedList,
          target: matchedList[0].name.trim(),
        };
      }

      const prefixMatches: Customer[] = [];
      for (let i = 0; i < entries.length; i++) {
        const item = entries[i];
        if (
          item.nameLower.startsWith(lowerTarget) ||
          item.words.some((w) => w.startsWith(lowerTarget))
        ) {
          prefixMatches.push(item.customer);
        }
      }
      if (prefixMatches.length > 0) return { matches: prefixMatches, target: cleaned };

      // Precomputed phonetic Bengali STT tolerance fallback (e.g. হাছেনুর <-> হাসেনুর <-> হাসানুর)
      const phoneticTarget = phoneticBnName(cleaned);
      if (phoneticTarget.length >= 2) {
        const phoneticMatches: Customer[] = [];
        for (let i = 0; i < entries.length; i++) {
          const item = entries[i];
          if (
            item.phoneticName === phoneticTarget ||
            item.phoneticName.includes(phoneticTarget) ||
            item.phoneticWords.some((pw) => pw.startsWith(phoneticTarget))
          ) {
            phoneticMatches.push(item.customer);
          }
        }
        if (phoneticMatches.length > 0) {
          return { matches: phoneticMatches, target: phoneticMatches[0].name.trim() };
        }
      }

      if (normTarget.length >= 4) {
        const phoneMatches: Customer[] = [];
        for (let i = 0; i < entries.length; i++) {
          if (entries[i].phoneDigits.includes(normTarget)) {
            phoneMatches.push(entries[i].customer);
          }
        }
        if (phoneMatches.length > 0) return { matches: phoneMatches, target: normTarget };
      }

      return { matches: [], target: cleaned };
    },
    [phoneticBnName]
  );

  const handleVoiceMatchResult = useCallback(
    (matches: Customer[], target: string) => {
      if (screenRef.current !== 'search' || matches.length === 0) return;

      if (matches.length > 1) {
        dictationSeqRef.current += 1;
        setVoiceSearchQuery({ id: dictationSeqRef.current, text: target });
        return;
      }

      const matched = matches[0];
      const lowerName = matched.name.trim().toLowerCase();
      const now = Date.now();
      if (
        lastVoiceNavRef.current.name === lowerName &&
        now - lastVoiceNavRef.current.at < 1800
      ) {
        return;
      }
      lastVoiceNavRef.current = { name: lowerName, at: now };
      void handleSelectCustomer(matched);
    },
    [handleSelectCustomer]
  );

  const handleExitAppRef = useRef<() => void>(() => {});

  const handleVoiceLiveText = useCallback(
    (text: string, isFinal: boolean) => {
      // Global voice command: "ক্রস" / "ক্লোজ" / "অ্যাপ বন্ধ" closes/exits app instantly from ANY screen
      if (isVoiceCloseAppCommand(text)) {
        handleExitAppRef.current();
        return;
      }

      if (screenRef.current === 'search') {
        const cleaned = cleanSpokenCustomerQuery(text);
        if (cleaned.length < 2) return;

        // Fast synchronous path when customers are in memory (zero async delay)
        if (totalCustomerCountRef.current <= customersRef.current.length) {
          const { matches, target } = matchCustomersSync(cleaned);
          handleVoiceMatchResult(matches, target);
          return;
        }

        // IndexedDB B-tree fallback for lakhs-scale databases (>25,000 customers)
        const lowerTarget = cleaned.toLowerCase();
        void searchCustomersIndexed(cleaned, 10).then((res) => {
          const exact = res.matches.filter(
            (c) => (c.nameLower ?? c.name.trim().toLowerCase()) === lowerTarget
          );
          handleVoiceMatchResult(exact.length > 0 ? exact : res.matches, cleaned);
        });
        return;
      }

      if (screenRef.current === 'ledger') {
        const t = text.trim().toLowerCase();
        const justOpenedName = lastVoiceNavRef.current.name;
        const isEcho =
          Date.now() - lastVoiceNavRef.current.at < 2600 &&
          ((justOpenedName && t.includes(justOpenedName)) ||
            /(?:^|\s)(?:open|ওপেন|অপেন|খোলো|খুলো|খুলে\s+দাও)\s+/i.test(t));
        if (isEcho) {
          return;
        }
        dictationSeqRef.current += 1;
        setVoiceLive({ id: dictationSeqRef.current, text, isFinal });
      }
    },
    [matchCustomersSync, handleVoiceMatchResult]
  );

  const {
    voiceEnabled,
    isListening,
    statusNote: voiceStatusNote,
    toggleVoice,
  } = useVoiceAssistant({
    onLiveText: handleVoiceLiveText,
    paused: isAppClosed,
  });

  const handleExitApp = useCallback(() => {
    // 1. Android Cordova / Capacitor / WebView wrapper
    const navAny = typeof window !== 'undefined' ? (window.navigator as any) : null;
    if (navAny?.app?.exitApp) {
      try {
        navAny.app.exitApp();
        return;
      } catch {}
    }

    // 2. Mark app as closed (pauses mic cleanly via `paused: isAppClosed` WITHOUT turning off voiceEnabled!)
    setIsAppClosed(true);

    // 3. Try window.close() (works in installed PWA standalone mode and script-opened windows)
    try {
      window.close();
    } catch {}

    // 4. Try self-window trick
    try {
      window.open('', '_self', '');
      window.close();
    } catch {}

    // 5. Try history back
    try {
      if (window.history.length > 1) {
        window.history.back();
      }
    } catch {}
  }, []);

  useEffect(() => {
    handleExitAppRef.current = handleExitApp;
  }, [handleExitApp]);

  const handleAddCustomer = useCallback(
    async (data: { name: string; phone: string; addressNote: string }): Promise<Customer> => {
      const id = await getNextCustomerId();
      const nowIso = new Date().toISOString();
      const newCust: Customer = {
        id,
        name: data.name,
        phone: data.phone,
        addressNote: data.addressNote,
        currentBalance: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedAtMs: Date.now(),
        synced: false,
        cloudSynced: false,
      };
      await saveCustomer(newCust);

      const nextTotal = totalCustomerCountRef.current + 1;
      setTotalCustomerCount(nextTotal);
      totalCustomerCountRef.current = nextTotal;
      if (nextTotal <= IN_MEMORY_CUSTOMER_LIMIT) {
        setCustomers((prev) => [...prev, newCust]);
      } else if (customersRef.current.length > 0) {
        setCustomers([]);
      }
      pendingCountRef.current += 1;
      cloudPendingCountRef.current += 1;
      setPendingCount((p) => p + 1);
      setCloudPendingCount((p) => p + 1);
      triggerImmediateAutoSync();
      void refreshPendingOnly();
      return newCust;
    },
    [refreshPendingOnly, triggerImmediateAutoSync]
  );

  const handleSaveEntry = useCallback(
    async (entry: LedgerEntry, updatedCustomer: Customer) => {
      const nowMs = Date.now();
      const entryForSave: LedgerEntry = {
        ...entry,
        updatedAtMs: nowMs,
        cloudSynced: false,
      };
      const customerForSave: Customer = {
        ...updatedCustomer,
        updatedAtMs: nowMs,
        cloudSynced: false,
      };

      const rawText = (entry.productDetails || '').trim();
      const newProducts: Product[] = [];
      if (rawText) {
        const existingNames = new Set(
          productsRef.current.map((p) => p.name.trim().toLowerCase())
        );
        const tokens = rawText
          .split(/[,\n]/)
          .map((s) => s.replace(/\s*=\s*[\d,.\s৳]+$/g, '').trim())
          .filter(
            (s) => s.length >= 1 && s.length <= 80 && !/^মোট\s*খরচ/i.test(s)
          );

        const nowIso = new Date().toISOString();
        for (const token of tokens) {
          const key = token.toLowerCase();
          if (!existingNames.has(key)) {
            existingNames.add(key);
            newProducts.push({
              id: createProductId(),
              name: token,
              defaultPrice: 0,
              updatedAt: nowIso,
              updatedAtMs: nowMs,
              synced: false,
              cloudSynced: false,
            });
          }
        }
      }

      // Write entry, customer, and any new products in ONE parallel batch
      await Promise.all([
        saveLedgerEntry(entryForSave),
        saveCustomer(customerForSave),
        ...(newProducts.length > 0 ? [saveManyProducts(newProducts)] : []),
      ]);

      if (newProducts.length > 0) {
        setProducts((prev) => [...prev, ...newProducts]);
      }

      setCustomerEntries((prev) => [...prev, entryForSave]);
      setCustomerTotalEntries((prev) => prev + 1);
      setSelectedCustomer(customerForSave);
      if (customersRef.current.length > 0) {
        setCustomers((prev) =>
          prev.map((c) => (c.id === customerForSave.id ? customerForSave : c))
        );
      }

      const delta = 2 + newProducts.length;
      pendingCountRef.current += delta;
      cloudPendingCountRef.current += delta;
      setPendingCount((p) => p + delta);
      setCloudPendingCount((p) => p + delta);
      triggerImmediateAutoSync();
      void refreshPendingOnly();
    },
    [refreshPendingOnly, triggerImmediateAutoSync]
  );

  const handleAdminDataChanged = useCallback(async () => {
    const { gasPending, cloudPending } = await refreshAll();
    if (gasPending > 0 || cloudPending > 0) {
      triggerImmediateAutoSync();
    }
  }, [refreshAll, triggerImmediateAutoSync]);

  if (isAppClosed) {
    return (
      <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-slate-950 p-6 text-white text-center">
        <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-white/10 text-slate-300">
          <X className="h-8 w-8" />
        </div>
        <h1 className="text-lg font-semibold text-white">অ্যাপটি বন্ধ করা হয়েছে</h1>
        <p className="mt-2 text-xs text-slate-400 max-w-xs leading-relaxed">
          আপনি ফোনের হোম বাটনে চাপ দিয়ে হোম স্ক্রিনে যেতে পারেন, অথবা নিচে চাপ দিয়ে পুনরায় অ্যাপ খুলতে পারেন।
        </p>
        <button
          type="button"
          onClick={() => setIsAppClosed(false)}
          className="mt-6 inline-flex items-center gap-2 rounded-xl bg-white px-5 py-2.5 text-xs font-semibold text-slate-900 shadow hover:bg-slate-100 active:scale-95 cursor-pointer"
        >
          <RotateCcw className="h-4 w-4" />
          <span>অ্যাপ পুনরায় খুলুন</span>
        </button>
      </div>
    );
  }

  // --- One-time Google Login Screen (only shown when signed out with no cached session) ---
  if (!hasActiveSession && !authUser) {
    return (
      <LoginScreen
        existingLocalCount={existingLocalCountForLogin}
        initialError={authError}
        onCloseApp={handleExitApp}
      />
    );
  }

  // --- Initial Cloud History Restore Progress Screen (only on first-time login on an empty phone) ---
  if (cloudBooting) {
    return (
      <>
        <AppCloseButton variant="fixed" onExit={handleExitApp} />
        <div className="flex min-h-dvh w-full items-center justify-center bg-slate-50 px-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm space-y-3">
            <RefreshCw className="mx-auto h-7 w-7 animate-spin text-slate-900" />
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-slate-900">
                {authUser?.email || cachedEmail || ''}
              </h2>
              <p className="text-xs leading-relaxed text-slate-600">
                {cloudBootText || 'আপনার সব পুরোনো হিসাব ও লেনদেন ফিরিয়ে আনা হচ্ছে...'}
              </p>
            </div>
          </div>
        </div>
      </>
    );
  }

  const displayPendingCount = settings.gasUrl.trim()
    ? Math.max(pendingCount, cloudPendingCount)
    : cloudPendingCount;
  const displayIsSyncing = syncProgress.isSyncing || cloudSyncing;

  return (
    <>

      {linkRecoveryBanner && (
        <div
          className={`sticky top-0 z-50 border-b px-4 py-2.5 text-xs font-medium flex items-center justify-between gap-3 ${
            linkRecoveryBanner.status === 'loading'
              ? 'bg-teal-50 border-teal-200 text-teal-900'
              : linkRecoveryBanner.status === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span>{linkRecoveryBanner.text}</span>
          {linkRecoveryBanner.status !== 'loading' && (
            <button
              type="button"
              onClick={() => setLinkRecoveryBanner(null)}
              className="shrink-0 rounded border border-current/25 px-2 py-0.5 text-[11px] cursor-pointer"
            >
              বন্ধ করুন
            </button>
          )}
        </div>
      )}

      {screen !== 'search' && (
        <SyncStatusBadge
          hasGasUrl={settings.gasUrl.trim().length > 0}
          hasCloudAccount={Boolean(cloudAccount)}
          isOnline={isOnline}
          isSyncing={displayIsSyncing}
          pendingCount={displayPendingCount}
          lastError={syncProgress.error}
        />
      )}

      {screen === 'search' && (
        <SearchScreen
          customers={customers}
          totalCustomerCount={totalCustomerCount}
          onSelectCustomer={handleSelectCustomer}
          onAddCustomer={handleAddCustomer}
          onOpenAdmin={() => {
            setLocalPin(readLocalAdminPin());
            setPinOpen(true);
          }}
          hasGasUrl={settings.gasUrl.trim().length > 0}
          hasCloudAccount={Boolean(cloudAccount)}
          isOnline={isOnline}
          isSyncing={displayIsSyncing}
          pendingCount={displayPendingCount}
          lastError={syncProgress.error}
          voiceEnabled={voiceEnabled}
          isListening={isListening}
          voiceStatusNote={voiceStatusNote}
          voiceSearchQuery={voiceSearchQuery}
          onToggleVoice={toggleVoice}
          onCloseApp={handleExitApp}
        />
      )}

      {screen === 'ledger' && selectedCustomer && (
        <LedgerScreen
          customer={selectedCustomer}
          entries={customerEntries}
          totalEntryCount={customerTotalEntries}
          hasMoreEntries={customerHasMoreEntries}
          onLoadMoreEntries={handleLoadMoreEntries}
          products={products}
          onBack={() => {
            setScreen('search');
            setSelectedCustomer(null);
            setCustomerEntries([]);
            setCustomerTotalEntries(0);
            setCustomerHasMoreEntries(false);
          }}
          onSaveEntry={handleSaveEntry}
          onCloseApp={handleExitApp}
          voiceEnabled={voiceEnabled}
          isListening={isListening}
          onToggleVoice={toggleVoice}
          voiceLive={voiceLive}
        />
      )}

      {screen === 'admin' && (
        <Suspense fallback={null}>
          <AdminPanel
            customers={customers}
            totalCustomerCount={totalCustomerCount}
            products={products}
            pendingCount={displayPendingCount}
            settings={settings}
            syncProgress={syncProgress}
            isOnline={isOnline}
            cloudAccount={cloudAccount}
            cloudRole={cloudRole}
            signedInEmail={authUser?.email || cachedEmail || cloudAccount?.ownerEmail || null}
            cloudPendingCount={cloudPendingCount}
            cloudSyncing={cloudSyncing}
            onPullFullCloudHistory={handlePullFullCloudHistory}
            onPromoteRecoveryToPrimary={handlePromoteRecoveryToPrimary}
            onSignOutCloudAccount={handleSignOutCloudAccount}
            onBack={() => setScreen('search')}
            onUpdateSettings={handleUpdateSettings}
            onTriggerSync={handleTriggerSync}
            onDataChanged={handleAdminDataChanged}
            onCloseApp={handleExitApp}
          />
        </Suspense>
      )}

      <PinModal
        isOpen={pinOpen}
        storedPin={localPin}
        onClose={() => setPinOpen(false)}
        onSetupPin={handleSetupPin}
        onSuccess={() => {
          setPinOpen(false);
          setScreen('admin');
        }}
      />
    </>
  );
}
