import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Lock, Mic, MicOff, Plus, Search, X } from 'lucide-react';
import { Customer } from '../types';
import { normalizeDigits } from '../utils/format';
import { searchCustomersIndexed } from '../db/db';
import { SyncStatusBadge } from './SyncStatusBadge';
import { PWAInstallButton } from './PWAInstallButton';
import { AppCloseButton } from './AppCloseButton';

interface SearchScreenProps {
  customers: Customer[];
  totalCustomerCount: number;
  onSelectCustomer: (customer: Customer) => void;
  onAddCustomer: (data: { name: string; phone: string; addressNote: string }) => Promise<Customer>;
  onOpenAdmin: () => void;
  // Live sync status rendered opposite the Lock icon below the fold
  hasGasUrl: boolean;
  hasCloudAccount?: boolean;
  isOnline: boolean;
  isSyncing: boolean;
  pendingCount: number;
  lastError: string | null;
  // Hands-free voice assistant controls
  voiceEnabled: boolean;
  isListening: boolean;
  voiceStatusNote: string;
  voiceSearchQuery?: { id: number; text: string } | null;
  onToggleVoice: () => void;
  onCloseApp?: () => void;
}

const MAX_RENDERED_RESULTS = 80;

interface IndexedCustomerItem {
  customer: Customer;
  nameLower: string;
  words: string[];
  phoneDigits: string;
}

/**
 * MAIN LANDING SCREEN: MINIMALIST CUSTOMER SEARCH
 * Supports instant keystroke search at both small scale and lakhs of customers (via IndexedDB B-tree).
 */
export const SearchScreen: React.FC<SearchScreenProps> = ({
  customers,
  totalCustomerCount,
  onSelectCustomer,
  onAddCustomer,
  onOpenAdmin,
  hasGasUrl,
  hasCloudAccount = true,
  isOnline,
  isSyncing,
  pendingCount,
  lastError,
  voiceEnabled,
  isListening,
  voiceStatusNote,
  voiceSearchQuery = null,
  onToggleVoice,
  onCloseApp,
}) => {
  const [query, setQuery] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [indexedMatches, setIndexedMatches] = useState<{
    matches: Customer[];
    hasMore: boolean;
  }>({ matches: [], hasMore: false });
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastVoiceQueryIdRef = useRef<number>(0);

  // Switch seamlessly to B-tree IndexedDB search when customers exceed in-memory cache
  const useDbIndexSearch = totalCustomerCount > customers.length;

  useEffect(() => {
    if (!voiceSearchQuery || voiceSearchQuery.id === lastVoiceQueryIdRef.current) return;
    lastVoiceQueryIdRef.current = voiceSearchQuery.id;
    setQuery(voiceSearchQuery.text);
  }, [voiceSearchQuery]);

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  // New customer form state
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [addressNote, setAddressNote] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  // Precompute normalized search array + duplicate map ONCE per customers change
  const { searchIndex, duplicateNames } = useMemo(() => {
    if (useDbIndexSearch) {
      return {
        searchIndex: [] as IndexedCustomerItem[],
        duplicateNames: new Map<string, number>(),
      };
    }
    const items: IndexedCustomerItem[] = new Array(customers.length);
    const counts = new Map<string, number>();

    for (let i = 0; i < customers.length; i++) {
      const c = customers[i];
      const nameLower = c.nameLower ?? c.name.trim().toLowerCase();
      const words = c.nameWords ?? (nameLower ? nameLower.split(/\s+/) : []);
      const phoneDigits = c.phoneDigits ?? normalizeDigits(c.phone || '');
      items[i] = { customer: c, nameLower, words, phoneDigits };
      counts.set(nameLower, (counts.get(nameLower) || 0) + 1);
    }

    return { searchIndex: items, duplicateNames: counts };
  }, [customers, useDbIndexSearch]);

  // IndexedDB B-tree search for massive datasets (lakhs of customers)
  useEffect(() => {
    if (!useDbIndexSearch) return;
    const q = query.trim();
    if (!q) {
      setIndexedMatches({ matches: [], hasMore: false });
      return;
    }

    let cancelled = false;
    void searchCustomersIndexed(q, MAX_RENDERED_RESULTS).then((res) => {
      if (!cancelled) {
        setIndexedMatches(res);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [query, useDbIndexSearch]);

  // Fast pre-normalized prefix search for in-memory list
  const { matches, totalMatchCount, hasMoreIndexed } = useMemo(() => {
    const q = query.trim();
    if (!q) {
      return { matches: [] as Customer[], totalMatchCount: 0, hasMoreIndexed: false };
    }

    if (useDbIndexSearch) {
      return {
        matches: indexedMatches.matches,
        totalMatchCount: indexedMatches.matches.length,
        hasMoreIndexed: indexedMatches.hasMore,
      };
    }

    const lowerQ = q.toLowerCase();
    const normQ = normalizeDigits(q);
    const startsWithMatches: Customer[] = [];
    const wordStartMatches: Customer[] = [];

    for (let i = 0; i < searchIndex.length; i++) {
      const item = searchIndex[i];
      if (
        item.nameLower.startsWith(lowerQ) ||
        (normQ !== '' && item.phoneDigits.startsWith(normQ))
      ) {
        startsWithMatches.push(item.customer);
      } else if (item.words.some((w) => w.startsWith(lowerQ))) {
        wordStartMatches.push(item.customer);
      }
    }

    const combined = [...startsWithMatches, ...wordStartMatches];
    return {
      matches: combined.slice(0, MAX_RENDERED_RESULTS),
      totalMatchCount: combined.length,
      hasMoreIndexed: false,
    };
  }, [searchIndex, query, useDbIndexSearch, indexedMatches]);

  // Also count duplicates among visible matches in DB-indexed mode
  const visibleDuplicateNames = useMemo(() => {
    if (!useDbIndexSearch) return duplicateNames;
    const counts = new Map<string, number>();
    for (const c of matches) {
      const key = c.name.trim().toLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }, [useDbIndexSearch, duplicateNames, matches]);

  const handleOpenAdd = () => {
    setName(query.trim());
    setPhone('');
    setAddressNote('');
    setFormError('');
    setShowAddModal(true);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError('গ্রাহকের নাম লিখুন।');
      return;
    }

    setSaving(true);
    try {
      const created = await onAddCustomer({
        name: trimmedName,
        phone: phone.trim(),
        addressNote: addressNote.trim(),
      });
      setShowAddModal(false);
      setQuery('');
      onSelectCustomer(created);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'গ্রাহক সংরক্ষণ করা যায়নি।');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-[118dvh] w-full flex-col justify-between bg-white">
      {/* Top Minimal Search Bar (+ Auto-Hiding Install Button above) */}
      <div className="mx-auto w-full max-w-2xl px-2.5 sm:px-4 pt-3 sm:pt-6">
        <div className="mb-2.5 flex justify-end empty:hidden">
          <PWAInstallButton label="ইনস্টল" />
        </div>
        <div className="flex items-center gap-1.5 sm:gap-2.5">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 sm:left-3.5 top-1/2 h-4 w-4 sm:h-5 sm:w-5 -translate-y-1/2 text-slate-400" />
            <input
              ref={searchInputRef}
              type="text"
              lang="bn"
              inputMode="text"
              enterKeyHint="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="গ্রাহকের নাম লিখুন..."
              autoFocus
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              className={`h-11 sm:h-12 w-full rounded-xl border border-slate-300 bg-white pl-8.5 sm:pl-11 text-sm sm:text-base text-slate-900 placeholder:text-[13px] sm:placeholder:text-base placeholder:text-slate-400 focus:border-slate-900 focus:outline-none ${query ? 'pr-7 sm:pr-9' : 'pr-2.5 sm:pr-3'}`}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="মুছুন"
                className="absolute right-1.5 sm:right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleVoice}
            aria-label={isListening ? 'ভয়েস বন্ধ করুন' : 'ভয়েস চালু করুন'}
            title={isListening ? 'ভয়েস শুনছে — শুধু গ্রাহকের নাম বলুন' : 'ভয়েস চালু করুন'}
            className={`flex h-11 w-10 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-xl border transition-colors cursor-pointer ${
              isListening
                ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                : voiceEnabled
                  ? 'border-amber-400 bg-amber-50 text-amber-700'
                  : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            {isListening ? <Mic className="h-4.5 w-4.5 sm:h-5 sm:w-5" /> : <MicOff className="h-4.5 w-4.5 sm:h-5 sm:w-5" />}
          </button>

          <button
            type="button"
            onClick={handleOpenAdd}
            className="inline-flex h-11 sm:h-12 shrink-0 items-center gap-1 sm:gap-1.5 rounded-xl bg-slate-900 px-2.5 sm:px-4 text-xs sm:text-sm font-medium text-white transition-colors hover:bg-slate-800 active:scale-[0.99] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            <span className="hidden sm:inline">নতুন গ্রাহক</span>
            <span className="sm:hidden">নতুন</span>
          </button>

          {onCloseApp && <AppCloseButton variant="inline" onExit={onCloseApp} />}
        </div>

        {(isListening || voiceStatusNote) && (
          <p
            className={`mt-2 px-1 text-xs font-medium ${
              voiceStatusNote ? 'text-rose-600' : 'text-emerald-700'
            }`}
          >
            {voiceStatusNote || 'মাইক চালু আছে — শুধু গ্রাহকের নাম বললেই হিসাব খুলবে।'}
          </p>
        )}

        {/* Blank white area when empty; clean matching customer names when typing */}
        {query.trim() !== '' && (
          <div className="mt-4">
            {matches.length > 0 ? (
              <ul className="divide-y divide-slate-100">
                {matches.map((customer) => {
                  const isDuplicate =
                    (visibleDuplicateNames.get(customer.name.trim().toLowerCase()) || 0) > 1;
                  const meta = [customer.phone, customer.addressNote]
                    .filter(Boolean)
                    .join(' • ');

                  return (
                    <li key={customer.id}>
                      <button
                        type="button"
                        onClick={() => onSelectCustomer(customer)}
                        className="flex w-full items-baseline justify-between gap-3 rounded-lg px-3 py-3.5 text-left transition-colors hover:bg-slate-50 cursor-pointer"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="text-base font-medium text-slate-900">
                            {customer.name}
                          </span>
                          {(isDuplicate || meta) && (
                            <span
                              className={`ml-2 text-xs ${
                                isDuplicate ? 'font-medium text-teal-700' : 'text-slate-400'
                              }`}
                            >
                              {meta || customer.id}
                            </span>
                          )}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="px-3 py-6 text-sm text-slate-400">
                কোনো গ্রাহক পাওয়া যায়নি।
              </p>
            )}

            {(totalMatchCount > MAX_RENDERED_RESULTS || hasMoreIndexed) && (
              <p className="px-3 py-3 text-xs text-slate-400">
                {totalMatchCount > MAX_RENDERED_RESULTS
                  ? `আরও ${totalMatchCount - MAX_RENDERED_RESULTS} জন মিলেছে — আরও অক্ষর লিখুন।`
                  : 'আরও গ্রাহক মিলেছে — আরও অক্ষর লিখুন।'}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Scroll-down footer row: Drive Sync status (left) + Lock Icon ONLY (right) */}
      <footer className="mx-auto flex w-full max-w-2xl items-center justify-between gap-3 px-4 pt-10 pb-8">
        <div className="min-w-0">
          <SyncStatusBadge
            inline
            alwaysShow
            hasGasUrl={hasGasUrl}
            hasCloudAccount={hasCloudAccount}
            isOnline={isOnline}
            isSyncing={isSyncing}
            pendingCount={pendingCount}
            lastError={lastError}
          />
        </div>

        <button
          type="button"
          onClick={onOpenAdmin}
          aria-label="অ্যাডমিন প্যানেল"
          title="অ্যাডমিন প্যানেল"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 transition-colors hover:border-slate-400 hover:bg-slate-50 hover:text-slate-900 active:scale-95 cursor-pointer"
        >
          <Lock className="h-4 w-4" />
        </button>
      </footer>

      {/* Clean Add New Customer Modal */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[2px]"
          onClick={() => setShowAddModal(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h2 className="text-base font-semibold text-slate-900">নতুন গ্রাহক যোগ করুন</h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="বন্ধ করুন"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="mt-4 space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  গ্রাহকের নাম *
                </label>
                <input
                  type="text"
                  lang="bn"
                  required
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setFormError('');
                  }}
                  placeholder="নাম লিখুন"
                  autoFocus
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  ফোন নম্বর
                </label>
                <input
                  type="tel"
                  lang="en"
                  dir="ltr"
                  inputMode="tel"
                  pattern="[0-9+]*"
                  value={phone}
                  onChange={(e) => setPhone(normalizeDigits(e.target.value))}
                  placeholder="01XXXXXXXXX"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none tabular-nums"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  পিতার নাম / ঠিকানা (ঐচ্ছিক)
                </label>
                <input
                  type="text"
                  lang="bn"
                  value={addressNote}
                  onChange={(e) => setAddressNote(e.target.value)}
                  placeholder="একই নামের গ্রাহক চিনতে সহায়ক"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              {formError && <p className="text-xs text-rose-600">{formError}</p>}

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="flex-1 rounded-xl border border-slate-200 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 rounded-xl bg-slate-900 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {saving ? 'সেভ হচ্ছে...' : 'সেভ করুন'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
