import React from 'react';

interface SyncStatusBadgeProps {
  hasGasUrl: boolean;
  hasCloudAccount?: boolean;
  isOnline: boolean;
  isSyncing: boolean;
  pendingCount: number;
  lastError: string | null;
  /** Render as a compact inline indicator (e.g. opposite the Admin Lock icon) */
  inline?: boolean;
  /** Force display even when no Drive URL has been configured yet */
  alwaysShow?: boolean;
}

/**
 * Live sync status indicator:
 * - 🟡 আপলোড হচ্ছে... (Syncing)
 * - 🟢 ক্লাউড / ড্রাইভে আপডেটেড (Synced)
 * - 🔴 অফলাইন - নেট পেলেই অটো-আপলোড হবে (Pending: X)
 */
export const SyncStatusBadge: React.FC<SyncStatusBadgeProps> = ({
  hasGasUrl,
  hasCloudAccount = true,
  isOnline,
  isSyncing,
  pendingCount,
  lastError,
  inline = false,
  alwaysShow = false,
}) => {
  if (!alwaysShow && !hasGasUrl && !hasCloudAccount && isOnline && pendingCount === 0) {
    return null;
  }

  let bgClass = 'border-emerald-200 bg-emerald-50 text-emerald-800';
  let label = hasGasUrl
    ? '🟢 ক্লাউড ও ড্রাইভে আপডেটেড (Synced)'
    : hasCloudAccount
    ? '🟢 অ্যাকাউন্টে আপডেটেড (Synced)'
    : '🟢 লোকাল সেভ চালু';

  if (isSyncing) {
    bgClass = 'border-amber-200 bg-amber-50 text-amber-800';
    label = '🟡 আপলোড হচ্ছে... (Syncing)';
  } else if (!isOnline || pendingCount > 0 || lastError) {
    if (!isOnline && pendingCount === 0) {
      bgClass = 'border-amber-200 bg-amber-50 text-amber-800';
      label = '🟡 অফলাইন (সব হিসাব সংরক্ষিত)';
    } else if (!isOnline) {
      bgClass = 'border-rose-200 bg-rose-50 text-rose-800';
      label = `🔴 অফলাইন - নেট পেলেই অটো-আপলোড হবে (Pending: ${pendingCount})`;
    } else if (hasGasUrl || hasCloudAccount) {
      bgClass = 'border-rose-200 bg-rose-50 text-rose-800';
      label = `🔴 অপেক্ষমাণ - অটো-আপলোড হচ্ছে (Pending: ${pendingCount})`;
    } else {
      bgClass = 'border-rose-200 bg-rose-50 text-rose-800';
      label = `🔴 ড্রাইভ লিংক যুক্ত নেই (Pending: ${pendingCount})`;
    }
  }

  if (inline) {
    return (
      <div
        role="status"
        aria-live="polite"
        className={`print:hidden inline-flex items-center rounded-full border px-3 py-1.5 text-[11px] font-medium leading-tight transition-colors ${bgClass}`}
      >
        <span>{label}</span>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={`print:hidden flex w-full items-center justify-center border-b px-3 py-1.5 text-[11px] sm:text-xs font-medium transition-colors ${bgClass}`}
    >
      <span>{label}</span>
    </div>
  );
};
