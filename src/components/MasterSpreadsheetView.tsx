import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CloudUpload,
  FilterX,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import { Customer, LedgerEntry } from '../types';
import {
  getAllEntries,
  getCustomerById,
  getEntriesForCustomerIds,
  getLatestEntriesGlobal,
  getTransactionCount,
  saveManyCustomers,
  saveManyLedgerEntries,
  searchCustomersIndexed,
} from '../db/db';
import { formatAmount, formatTimeOnly, normalizeDigits, prefixMatchText } from '../utils/format';

const PAGE_BATCH_SIZE = 100;
const FULL_LOAD_TXN_LIMIT = 15000;

interface MasterSpreadsheetViewProps {
  customers: Customer[];
  totalCustomerCount?: number;
  isOnline: boolean;
  gasUrl: string;
  isSyncing: boolean;
  onDataChanged: () => Promise<void>;
  onTriggerSync: (overrideUrl?: string) => Promise<void>;
}

interface RowPatch {
  productDetails?: string;
  expenseAmount?: string;
  depositAmount?: string;
  comment?: string;
  deleted?: boolean;
}

interface ComputedRow {
  entry: LedgerEntry;
  phone: string;
  productDetails: string;
  previousBalance: number;
  expenseAmount: number;
  depositAmount: number;
  totalBalance: number;
  comment: string;
  deleted: boolean;
  isRowDirty: boolean;
  isBalanceDirty: boolean;
  isPhoneDirty: boolean;
}

/** Converts HTML date input "YYYY-MM-DD" to ledger date prefix "DD/MM/YYYY" */
function isoDateToDdMmYyyy(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return '';
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export const MasterSpreadsheetView: React.FC<MasterSpreadsheetViewProps> = ({
  customers,
  totalCustomerCount,
  isOnline,
  gasUrl,
  isSyncing,
  onDataChanged,
  onTriggerSync,
}) => {
  const [rawEntries, setRawEntries] = useState<LedgerEntry[]>([]);
  const [fetchedCustomers, setFetchedCustomers] = useState<Customer[]>([]);
  const [totalDbTxns, setTotalDbTxns] = useState(0);
  const [isWindowedMode, setIsWindowedMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [visibleRowLimit, setVisibleRowLimit] = useState(PAGE_BATCH_SIZE);

  // Filters
  const [nameFilter, setNameFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [showZeroTxnCustomers, setShowZeroTxnCustomers] = useState(true);

  // Draft cell edits (kept cleanly in memory until "পরিবর্তন সেভ ও ড্রাইভে আপডেট করুন")
  const [rowPatches, setRowPatches] = useState<Record<string, RowPatch>>({});
  const [phonePatches, setPhonePatches] = useState<Record<string, string>>({});

  // Confirm delete state & feedback
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const isMassiveCustomerDb = (totalCustomerCount ?? customers.length) > customers.length;

  const loadAllEntries = useCallback(async (forceFull = false) => {
    setLoading(true);
    try {
      const txnCount = await getTransactionCount();
      setTotalDbTxns(txnCount);

      if (!forceFull && txnCount > FULL_LOAD_TXN_LIMIT) {
        setIsWindowedMode(true);
        const latest = await getLatestEntriesGlobal(2000);
        setRawEntries(latest);
        if (customers.length === 0) {
          const uniqIds = Array.from(new Set(latest.map((e) => e.customerId)));
          const custObjs = await Promise.all(uniqIds.slice(0, 300).map((id) => getCustomerById(id)));
          setFetchedCustomers(custObjs.filter((c): c is Customer => c !== null));
        }
      } else {
        setIsWindowedMode(false);
        const list = await getAllEntries(false);
        setRawEntries(list);
        if (customers.length === 0) {
          const uniqIds = Array.from(new Set(list.map((e) => e.customerId)));
          const custObjs = await Promise.all(uniqIds.slice(0, 500).map((id) => getCustomerById(id)));
          setFetchedCustomers(custObjs.filter((c): c is Customer => c !== null));
        }
      }
    } finally {
      setLoading(false);
    }
  }, [customers.length]);

  useEffect(() => {
    void loadAllEntries(false);
  }, [loadAllEntries]);

  // Reset pagination when filters change; in massive DB mode, also fetch matched customer chains
  useEffect(() => {
    setVisibleRowLimit(PAGE_BATCH_SIZE);
    if (!isWindowedMode && !isMassiveCustomerDb) return;
    const q = nameFilter.trim();
    if (q.length < 2) return;

    let cancelled = false;
    void searchCustomersIndexed(q, 30).then(async (res) => {
      if (cancelled || res.matches.length === 0) return;
      const entries = await getEntriesForCustomerIds(res.matches.map((c) => c.id));
      if (!cancelled) {
        setFetchedCustomers(res.matches);
        setRawEntries(entries);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [nameFilter, dateFilter, isWindowedMode, isMassiveCustomerDb]);

  const activeCustomers = customers.length > 0 ? customers : fetchedCustomers;

  const customerMap = useMemo(() => {
    const map = new Map<string, Customer>();
    for (const c of activeCustomers) map.set(c.id, c);
    return map;
  }, [activeCustomers]);

  // Compute full recalculated ledger chains across ALL customers & ALL rows
  // (Never computed on the filtered slice, preventing math errors when filtered!)
  const { computedRows, zeroTxnCustomers, changedCustomerIds, dirtyCount, computedBalances } =
    useMemo(() => {
      const entriesByCust = new Map<string, LedgerEntry[]>();
      for (const e of rawEntries) {
        const list = entriesByCust.get(e.customerId) || [];
        list.push(e);
        entriesByCust.set(e.customerId, list);
      }

      const rows: ComputedRow[] = [];
      const zeroCusts: Customer[] = [];
      const dirtyCustSet = new Set<string>();
      const balances = new Map<string, number>();

      // Order customers cleanly
      for (const cust of activeCustomers) {
        const custEntries = (entriesByCust.get(cust.id) || []).slice().sort((a, b) => {
          return (a.createdAtMs || 0) - (b.createdAtMs || 0);
        });

        const effectivePhone =
          phonePatches[cust.id] !== undefined ? phonePatches[cust.id] : cust.phone;
        const isPhoneDirty =
          phonePatches[cust.id] !== undefined && phonePatches[cust.id] !== cust.phone;
        if (isPhoneDirty) dirtyCustSet.add(cust.id);

        if (custEntries.length === 0) {
          zeroCusts.push(cust);
          balances.set(cust.id, 0);
          continue;
        }

        let runningBalance = 0;

        for (const entry of custEntries) {
          const patch = rowPatches[entry.id] || {};
          const deleted = !!patch.deleted;

          const productDetails =
            patch.productDetails !== undefined ? patch.productDetails : entry.productDetails;
          const expenseAmount =
            patch.expenseAmount !== undefined
              ? Number(patch.expenseAmount) || 0
              : Number(entry.expenseAmount) || 0;
          const depositAmount =
            patch.depositAmount !== undefined
              ? Number(patch.depositAmount) || 0
              : Number(entry.depositAmount) || 0;
          const comment = patch.comment !== undefined ? patch.comment : entry.comment;

          const prev = runningBalance;
          const total = deleted ? prev : prev + expenseAmount - depositAmount;
          if (!deleted) {
            runningBalance = total;
          }

          const isRowDirty =
            deleted ||
            productDetails !== entry.productDetails ||
            expenseAmount !== (Number(entry.expenseAmount) || 0) ||
            depositAmount !== (Number(entry.depositAmount) || 0) ||
            comment !== entry.comment;

          const isBalanceDirty =
            !deleted && (prev !== entry.previousBalance || total !== entry.totalBalance);

          if (isRowDirty || isBalanceDirty) {
            dirtyCustSet.add(cust.id);
          }

          rows.push({
            entry,
            phone: effectivePhone,
            productDetails,
            previousBalance: prev,
            expenseAmount,
            depositAmount,
            totalBalance: total,
            comment,
            deleted,
            isRowDirty,
            isBalanceDirty,
            isPhoneDirty,
          });
        }

        balances.set(cust.id, runningBalance);
      }

      // Count direct edits (patched rows + patched phones)
      const count =
        Object.keys(rowPatches).length +
        Object.entries(phonePatches).filter(([id, val]) => {
          const c = customerMap.get(id);
          return c && c.phone !== val;
        }).length;

      return {
        computedRows: rows,
        zeroTxnCustomers: zeroCusts,
        changedCustomerIds: dirtyCustSet,
        dirtyCount: count,
        computedBalances: balances,
      };
    }, [activeCustomers, rawEntries, rowPatches, phonePatches, customerMap]);

  // Apply name & date filters on top of already-recalculated rows
  const filteredRows = useMemo(() => {
    const q = nameFilter.trim();
    const targetDate = dateFilter ? isoDateToDdMmYyyy(dateFilter) : '';

    return computedRows.filter((r) => {
      if (r.deleted) return false;
      const matchesName =
        !q ||
        prefixMatchText(r.entry.customerName, q) ||
        r.phone.includes(q) ||
        r.entry.customerName.toLowerCase().includes(q.toLowerCase()) ||
        r.productDetails.toLowerCase().includes(q.toLowerCase());

      const matchesDate = !targetDate || (r.entry.dateTime || '').startsWith(targetDate);
      return matchesName && matchesDate;
    });
  }, [computedRows, nameFilter, dateFilter]);

  const filteredZeroCustomers = useMemo(() => {
    if (!showZeroTxnCustomers || dateFilter) return [];
    const q = nameFilter.trim();
    return zeroTxnCustomers.filter((c) => {
      const phoneVal = phonePatches[c.id] !== undefined ? phonePatches[c.id] : c.phone;
      if (!q) return true;
      return (
        prefixMatchText(c.name, q) ||
        c.name.toLowerCase().includes(q.toLowerCase()) ||
        phoneVal.includes(q)
      );
    });
  }, [showZeroTxnCustomers, dateFilter, zeroTxnCustomers, nameFilter, phonePatches]);

  // Summary metrics for visible filtered rows
  const totals = useMemo(() => {
    let expense = 0;
    let deposit = 0;
    const custLatest = new Map<string, number>();

    for (const r of filteredRows) {
      expense += r.expenseAmount;
      deposit += r.depositAmount;
      custLatest.set(r.entry.customerId, r.totalBalance);
    }

    let due = 0;
    custLatest.forEach((bal) => {
      due += bal;
    });

    return { expense, deposit, due };
  }, [filteredRows]);

  // Cell edit helpers
  const updateRowField = (
    entryId: string,
    field: 'productDetails' | 'expenseAmount' | 'depositAmount' | 'comment',
    value: string
  ) => {
    setStatusMsg(null);
    setRowPatches((prev) => ({
      ...prev,
      [entryId]: {
        ...prev[entryId],
        [field]: value,
      },
    }));
  };

  const updateCustomerPhone = (customerId: string, value: string) => {
    setStatusMsg(null);
    setPhonePatches((prev) => ({
      ...prev,
      [customerId]: normalizeDigits(value),
    }));
  };

  const markRowDeleted = (entryId: string) => {
    setStatusMsg(null);
    setConfirmDeleteId(null);
    setRowPatches((prev) => ({
      ...prev,
      [entryId]: {
        ...prev[entryId],
        deleted: true,
      },
    }));
  };

  const handleDiscardChanges = () => {
    setRowPatches({});
    setPhonePatches({});
    setConfirmDeleteId(null);
    setStatusMsg(null);
  };

  // Save all changes + recalculated running balances to IndexedDB & sync to Google Drive
  const handleSaveAndSync = async () => {
    if (dirtyCount === 0 && changedCustomerIds.size === 0) {
      setStatusMsg({ type: 'ok', text: 'কোনো নতুন পরিবর্তন নেই।' });
      return;
    }

    setSaving(true);
    setStatusMsg(null);

    try {
      const nowIso = new Date().toISOString();
      const nowTime = formatTimeOnly(new Date());

      const entriesToSave: LedgerEntry[] = [];
      for (const r of computedRows) {
        if (!r.isRowDirty && !r.isBalanceDirty) continue;

        const orig = r.entry;
        entriesToSave.push({
          ...orig,
          productDetails: r.productDetails.trim(),
          previousBalance: r.previousBalance,
          expenseAmount: r.expenseAmount,
          expenseTime: r.expenseAmount !== orig.expenseAmount ? nowTime : orig.expenseTime,
          depositAmount: r.depositAmount,
          depositTime: r.depositAmount !== orig.depositAmount ? nowTime : orig.depositTime,
          totalBalance: r.totalBalance,
          totalTime: nowTime,
          comment: r.comment.trim(),
          deleted: r.deleted ? true : undefined,
          updatedAt: nowIso,
          updatedAtMs: Date.now(),
          synced: false,
          cloudSynced: false,
        });
      }

      const customersToSave: Customer[] = [];
      changedCustomerIds.forEach((custId) => {
        const origCust = customerMap.get(custId);
        if (!origCust) return;
        const newPhone =
          phonePatches[custId] !== undefined ? phonePatches[custId].trim() : origCust.phone;
        const newBal = computedBalances.get(custId) ?? origCust.currentBalance;
        if (newPhone !== origCust.phone || newBal !== origCust.currentBalance) {
          customersToSave.push({
            ...origCust,
            phone: newPhone,
            currentBalance: newBal,
            updatedAt: nowIso,
            updatedAtMs: Date.now(),
            synced: false,
            cloudSynced: false,
          });
        }
      });

      await Promise.all([
        saveManyLedgerEntries(entriesToSave),
        saveManyCustomers(customersToSave),
      ]);

      setRowPatches({});
      setPhonePatches({});
      setConfirmDeleteId(null);

      await loadAllEntries();
      await onDataChanged();

      if (gasUrl.trim() && isOnline) {
        await onTriggerSync(gasUrl.trim());
        setStatusMsg({
          type: 'ok',
          text: `${entriesToSave.length}টি সারি ও ${customersToSave.length}জন গ্রাহকের হিসাব সেভ এবং Google Drive-এ আপডেট হয়েছে।`,
        });
      } else if (!gasUrl.trim()) {
        setStatusMsg({
          type: 'ok',
          text: `${entriesToSave.length}টি সারি IndexedDB-তে সেভ হয়েছে। (ড্রাইভে আপডেটের জন্য Google Drive সিঙ্ক ট্যাবে URL দিন)`,
        });
      } else {
        setStatusMsg({
          type: 'ok',
          text: `${entriesToSave.length}টি সারি লোকাল খাতায় সেভ হয়েছে। ইন্টারনেট সংযোগ পেলে সিঙ্ক হবে।`,
        });
      }
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'পরিবর্তন সেভ করা যায়নি।',
      });
    } finally {
      setSaving(false);
    }
  };

  const hasFilters = nameFilter.trim() !== '' || dateFilter !== '';
  const hasUnsaved = dirtyCount > 0 || changedCustomerIds.size > 0;

  return (
    <div className="space-y-4">
      {/* Top Toolbar: Filters + Save & Sync Action */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              মাস্টার হিসাব চার্ট (Master Spreadsheet View)
            </h2>
            <p className="text-xs text-slate-500">
              যেকোনো ঘরে সরাসরি ক্লিক করে এডিট করুন — পরবর্তী সারির পূর্বের বাকি ও মোট হিসাব
              স্বয়ংক্রিয়ভাবে আপডেট হবে।
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasUnsaved && (
              <button
                type="button"
                onClick={handleDiscardChanges}
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>বাতিল</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleSaveAndSync}
              disabled={saving || isSyncing || !hasUnsaved}
              className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-slate-800 disabled:opacity-45 cursor-pointer"
            >
              {saving || isSyncing ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CloudUpload className="h-3.5 w-3.5" />
              )}
              <span>
                {saving
                  ? 'সেভ হচ্ছে...'
                  : 'পরিবর্তন সেভ ও ড্রাইভে আপডেট করুন'}
                {hasUnsaved ? ` (${dirtyCount})` : ''}
              </span>
            </button>
          </div>
        </div>

        {/* Name & Date Filters */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 pt-1">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              lang="bn"
              value={nameFilter}
              onChange={(e) => setNameFilter(e.target.value)}
              placeholder="গ্রাহকের নাম, ফোন বা পণ্যের বিবরণ দিয়ে ফিল্টার..."
              className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2 text-xs sm:text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <input
            type="date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            aria-label="তারিখ ফিল্টার"
            className="rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
          />

          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 select-none cursor-pointer shrink-0 px-1">
            <input
              type="checkbox"
              checked={showZeroTxnCustomers}
              onChange={(e) => setShowZeroTxnCustomers(e.target.checked)}
              className="h-3.5 w-3.5 accent-slate-900"
            />
            <span>লেনদেনহীন গ্রাহক</span>
          </label>

          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setNameFilter('');
                setDateFilter('');
              }}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 hover:bg-slate-100 cursor-pointer shrink-0"
            >
              <FilterX className="h-3.5 w-3.5" />
              <span>ফিল্টার মুছুন</span>
            </button>
          )}
        </div>

        {/* Summary Strip */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-slate-100 pt-2.5 text-xs text-slate-600">
          <span>
            দেখানো সারি: <strong className="tabular-nums text-slate-900">{filteredRows.length}</strong>
          </span>
          <span>
            মোট খরচ:{' '}
            <strong className="tabular-nums text-rose-700">{formatAmount(totals.expense)} ৳</strong>
          </span>
          <span>
            মোট জমা:{' '}
            <strong className="tabular-nums text-emerald-700">
              {formatAmount(totals.deposit)} ৳
            </strong>
          </span>
          <span>
            মোট বাকি:{' '}
            <strong className="tabular-nums text-slate-900">{formatAmount(totals.due)} ৳</strong>
          </span>
          {hasUnsaved && (
            <span className="font-medium text-amber-700">
              অসংরক্ষিত পরিবর্তন: {dirtyCount}টি
            </span>
          )}
        </div>

        {isWindowedMode && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
            <span>
              মোট {formatAmount(totalDbTxns)}টি লেনদেন থেকে দ্রুত খোলার জন্য সর্বশেষ ২০০০টি দেখানো হচ্ছে — নাম লিখে সার্চ করলে সেই গ্রাহকের সব হিসাব আসবে।
            </span>
            <button
              type="button"
              onClick={() => void loadAllEntries(true)}
              className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100 cursor-pointer"
            >
              সব লোড করুন
            </button>
          </div>
        )}

        {statusMsg && (
          <div
            className={`flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium ${
              statusMsg.type === 'ok'
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-rose-50 text-rose-700'
            }`}
          >
            {statusMsg.type === 'ok' && <Check className="h-3.5 w-3.5 shrink-0" />}
            <span>{statusMsg.text}</span>
          </div>
        )}
      </div>

      {/* Excel / Google Sheets-style Scrollable Grid Table */}
      <div className="ledger-scroll overflow-auto max-h-[68vh] rounded-xl border border-slate-400 bg-white shadow-xs">
        <table className="w-full min-w-[1140px] border-collapse text-xs">
          <thead className="sticky top-0 z-20 bg-slate-100 text-slate-800">
            <tr>
              <th className="w-10 border border-slate-400 px-2 py-2.5 text-center font-semibold">
                #
              </th>
              <th className="w-36 border border-slate-400 px-2.5 py-2.5 text-left font-semibold">
                গ্রাহকের নাম
              </th>
              <th className="w-32 border border-slate-400 px-2 py-2.5 text-left font-semibold">
                ফোন নম্বর
              </th>
              <th className="w-32 border border-slate-400 px-2 py-2.5 text-left font-semibold">
                তারিখ ও সময়
              </th>
              <th className="w-48 border border-slate-400 px-2 py-2.5 text-left font-semibold">
                পণ্যের বিবরণ
              </th>
              <th className="w-24 border border-slate-400 px-2 py-2.5 text-right font-semibold">
                পূর্বের বাকি
              </th>
              <th className="w-24 border border-slate-400 px-2 py-2.5 text-right font-semibold">
                খরচ (৳)
              </th>
              <th className="w-24 border border-slate-400 px-2 py-2.5 text-right font-semibold">
                জমা (৳)
              </th>
              <th className="w-24 border border-slate-400 px-2 py-2.5 text-right font-semibold">
                মোট বাকি
              </th>
              <th className="w-40 border border-slate-400 px-2 py-2.5 text-left font-semibold">
                মন্তব্য
              </th>
              <th className="w-20 border border-slate-400 px-2 py-2.5 text-center font-semibold">
                মুছুন
              </th>
            </tr>
          </thead>

          <tbody>
            {loading ? (
              <tr>
                <td
                  colSpan={11}
                  className="border border-slate-300 py-10 text-center text-slate-400"
                >
                  লোড হচ্ছে...
                </td>
              </tr>
            ) : filteredRows.length === 0 && filteredZeroCustomers.length === 0 ? (
              <tr>
                <td
                  colSpan={11}
                  className="border border-slate-300 py-10 text-center text-slate-400"
                >
                  কোনো হিসাব বা গ্রাহক পাওয়া যায়নি।
                </td>
              </tr>
            ) : (
              <>
                {filteredRows.slice(0, visibleRowLimit).map((row, idx) => {
                  const patch = rowPatches[row.entry.id];
                  const expVal =
                    patch?.expenseAmount !== undefined
                      ? patch.expenseAmount
                      : String(row.entry.expenseAmount || 0);
                  const depVal =
                    patch?.depositAmount !== undefined
                      ? patch.depositAmount
                      : String(row.entry.depositAmount || 0);

                  const rowBg =
                    row.isRowDirty || row.isPhoneDirty
                      ? 'bg-amber-50/70'
                      : row.isBalanceDirty
                        ? 'bg-sky-50/60'
                        : 'bg-white hover:bg-slate-50/70';

                  return (
                    <tr key={row.entry.id} className={rowBg}>
                      <td className="border border-slate-300 bg-slate-50/80 px-1.5 py-1.5 text-center font-mono text-[10px] text-slate-500 tabular-nums">
                        {idx + 1}
                      </td>

                      {/* Customer Name (read-only link identifier) */}
                      <td className="border border-slate-300 px-2 py-1.5 font-medium text-slate-900">
                        <div className="truncate max-w-[140px]" title={row.entry.customerName}>
                          {row.entry.customerName}
                        </div>
                      </td>

                      {/* Editable Phone (syncs across customer profile) */}
                      <td className="border border-slate-300 p-0">
                        <input
                          type="tel"
                          lang="en"
                          dir="ltr"
                          inputMode="tel"
                          pattern="[0-9+]*"
                          value={row.phone}
                          onChange={(e) => updateCustomerPhone(row.entry.customerId, e.target.value)}
                          placeholder="ফোন..."
                          className="w-full bg-transparent px-2 py-2 text-xs text-slate-800 tabular-nums focus:bg-white focus:outline-2 focus:outline-slate-900 focus:outline-offset-[-2px]"
                        />
                      </td>

                      {/* Uneditable timestamp */}
                      <td className="border border-slate-300 px-2 py-1.5 font-mono text-[10px] text-slate-500 tabular-nums whitespace-nowrap">
                        {row.entry.dateTime}
                      </td>

                      {/* Editable Product Details */}
                      <td className="border border-slate-300 p-0">
                        <input
                          type="text"
                          lang="bn"
                          value={row.productDetails}
                          onChange={(e) =>
                            updateRowField(row.entry.id, 'productDetails', e.target.value)
                          }
                          placeholder="পণ্যের বিবরণ..."
                          className="w-full bg-transparent px-2 py-2 text-xs text-slate-900 focus:bg-white focus:outline-2 focus:outline-slate-900 focus:outline-offset-[-2px]"
                        />
                      </td>

                      {/* Auto-recalculated Previous Balance (read-only) */}
                      <td
                        className={`border border-slate-300 px-2 py-1.5 text-right font-medium tabular-nums ${
                          row.isBalanceDirty ? 'text-sky-800 font-semibold' : 'text-slate-600'
                        }`}
                      >
                        {formatAmount(row.previousBalance)}
                      </td>

                      {/* Editable Expense */}
                      <td className="border border-slate-300 p-0">
                        <input
                          type="number"
                          lang="en"
                          dir="ltr"
                          inputMode="decimal"
                          min="0"
                          step="any"
                          value={expVal}
                          onChange={(e) =>
                            updateRowField(row.entry.id, 'expenseAmount', e.target.value)
                          }
                          className="w-full bg-transparent px-2 py-2 text-right text-xs font-medium text-rose-700 tabular-nums focus:bg-white focus:outline-2 focus:outline-slate-900 focus:outline-offset-[-2px]"
                        />
                      </td>

                      {/* Editable Deposit */}
                      <td className="border border-slate-300 p-0">
                        <input
                          type="number"
                          lang="en"
                          dir="ltr"
                          inputMode="decimal"
                          min="0"
                          step="any"
                          value={depVal}
                          onChange={(e) =>
                            updateRowField(row.entry.id, 'depositAmount', e.target.value)
                          }
                          className="w-full bg-transparent px-2 py-2 text-right text-xs font-medium text-emerald-700 tabular-nums focus:bg-white focus:outline-2 focus:outline-slate-900 focus:outline-offset-[-2px]"
                        />
                      </td>

                      {/* Auto-recalculated Total Balance (read-only) */}
                      <td
                        className={`border border-slate-300 px-2 py-1.5 text-right font-semibold tabular-nums ${
                          row.isBalanceDirty
                            ? 'text-sky-900'
                            : row.totalBalance > 0
                              ? 'text-rose-700'
                              : row.totalBalance < 0
                                ? 'text-emerald-700'
                                : 'text-slate-800'
                        }`}
                      >
                        {formatAmount(row.totalBalance)}
                      </td>

                      {/* Editable Comment */}
                      <td className="border border-slate-300 p-0">
                        <input
                          type="text"
                          lang="bn"
                          value={row.comment}
                          onChange={(e) => updateRowField(row.entry.id, 'comment', e.target.value)}
                          placeholder="মন্তব্য..."
                          className="w-full bg-transparent px-2 py-2 text-xs text-slate-800 focus:bg-white focus:outline-2 focus:outline-slate-900 focus:outline-offset-[-2px]"
                        />
                      </td>

                      {/* Delete row action */}
                      <td className="border border-slate-300 px-1.5 py-1 text-center">
                        {confirmDeleteId === row.entry.id ? (
                          <div className="flex items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => markRowDeleted(row.entry.id)}
                              className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-rose-700 cursor-pointer"
                            >
                              হ্যাঁ
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] text-slate-600 cursor-pointer"
                            >
                              না
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(row.entry.id)}
                            className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                            aria-label="সারি মুছুন"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}

                {/* Customers with no transactions yet */}
                {filteredZeroCustomers
                  .slice(0, Math.max(0, visibleRowLimit - Math.min(filteredRows.length, visibleRowLimit)))
                  .map((cust, zIdx) => {
                  const phoneVal =
                    phonePatches[cust.id] !== undefined ? phonePatches[cust.id] : cust.phone;
                  const dirty =
                    phonePatches[cust.id] !== undefined && phonePatches[cust.id] !== cust.phone;
                  return (
                    <tr
                      key={`zero-${cust.id}`}
                      className={dirty ? 'bg-amber-50/70' : 'bg-slate-50/40'}
                    >
                      <td className="border border-slate-300 bg-slate-50/80 px-1.5 py-1.5 text-center font-mono text-[10px] text-slate-400 tabular-nums">
                        {filteredRows.length + zIdx + 1}
                      </td>
                      <td className="border border-slate-300 px-2 py-1.5 font-medium text-slate-700">
                        {cust.name}
                      </td>
                      <td className="border border-slate-300 p-0">
                        <input
                          type="tel"
                          lang="en"
                          dir="ltr"
                          inputMode="tel"
                          pattern="[0-9+]*"
                          value={phoneVal}
                          onChange={(e) => updateCustomerPhone(cust.id, e.target.value)}
                          placeholder="ফোন..."
                          className="w-full bg-transparent px-2 py-2 text-xs text-slate-800 tabular-nums focus:bg-white focus:outline-2 focus:outline-slate-900 focus:outline-offset-[-2px]"
                        />
                      </td>
                      <td
                        colSpan={8}
                        className="border border-slate-300 px-3 py-1.5 text-[11px] italic text-slate-400"
                      >
                        এখনো কোনো লেনদেন হয়নি
                      </td>
                    </tr>
                  );
                })}
              </>
            )}
          </tbody>
        </table>
      </div>

      {filteredRows.length + filteredZeroCustomers.length > visibleRowLimit && (
        <div className="flex items-center justify-center">
          <button
            type="button"
            onClick={() => setVisibleRowLimit((n) => n + PAGE_BATCH_SIZE)}
            className="rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-xs font-medium text-slate-700 shadow-xs hover:bg-slate-50 cursor-pointer"
          >
            আরও {Math.min(PAGE_BATCH_SIZE, filteredRows.length + filteredZeroCustomers.length - visibleRowLimit)}টি সারি দেখুন (বাকি {filteredRows.length + filteredZeroCustomers.length - visibleRowLimit}টি)
          </button>
        </div>
      )}
    </div>
  );
};
