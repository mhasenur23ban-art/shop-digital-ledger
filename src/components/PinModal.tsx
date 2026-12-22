import React, { useEffect, useRef, useState } from 'react';
import { KeyRound, Lock, X } from 'lucide-react';
import { normalizeDigits } from '../utils/format';

export const ADMIN_PIN_STORAGE_KEY = 'shop_ledger_admin_pin';

interface PinModalProps {
  isOpen: boolean;
  storedPin: string | null; // null means no PIN set yet (first-time setup)
  title?: string;
  subtitle?: string;
  onClose: () => void;
  onSuccess: () => void;
  onSetupPin: (newPin: string) => Promise<void>;
}

export const PinModal: React.FC<PinModalProps> = ({
  isOpen,
  storedPin,
  title,
  subtitle,
  onClose,
  onSuccess,
  onSetupPin,
}) => {
  const isFirstTime = !storedPin;

  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setPin('');
      setConfirmPin('');
      setError('');
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [isOpen, isFirstTime]);

  if (!isOpen) return null;

  const handleVerify = (e: React.FormEvent) => {
    e.preventDefault();
    if (pin === storedPin) {
      setPin('');
      setError('');
      onSuccess();
    } else {
      setError('ভুল পিন নম্বর। আবার চেষ্টা করুন।');
      setPin('');
      inputRef.current?.focus();
    }
  };

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pin.length !== 4 || !/^\d{4}$/.test(pin)) {
      setError('অবশ্যই ৪ সংখ্যার পিন দিন।');
      inputRef.current?.focus();
      return;
    }
    if (pin !== confirmPin) {
      setError('দুটি পিন মিলেনি। আবার লিখুন।');
      setConfirmPin('');
      return;
    }

    setSaving(true);
    setError('');
    try {
      await onSetupPin(pin);
      setPin('');
      setConfirmPin('');
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'পিন সেভ করা যায়নি।');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-slate-900">
            {isFirstTime ? (
              <KeyRound className="h-4 w-4 text-teal-700" />
            ) : (
              <Lock className="h-4 w-4 text-slate-600" />
            )}
            <h2 className="text-sm font-semibold">
              {isFirstTime
                ? 'প্রথমবার অ্যাডমিন পিন সেট করুন (Set New Admin PIN)'
                : title || 'অ্যাডমিন পিন'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            aria-label="বন্ধ করুন"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {isFirstTime ? (
          <form onSubmit={handleSetup} className="mt-4 space-y-3.5">
            <p className="text-xs leading-relaxed text-slate-500">
              অ্যাডমিন প্যানেল সুরক্ষিত রাখতে আপনার পছন্দের একটি ৪ সংখ্যার পিন তৈরি করুন।
            </p>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                নতুন ৪ সংখ্যার পিন
              </label>
              <input
                ref={inputRef}
                type="password"
                lang="en"
                dir="ltr"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={4}
                value={pin}
                onChange={(e) => {
                  setPin(normalizeDigits(e.target.value).replace(/\D/g, '').slice(0, 4));
                  setError('');
                }}
                placeholder="••••"
                autoComplete="new-password"
                className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-center text-2xl font-semibold tracking-[0.5em] text-slate-900 focus:border-slate-900 focus:outline-none tabular-nums"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                পিন নিশ্চিত করুন
              </label>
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
                  setError('');
                }}
                placeholder="••••"
                autoComplete="new-password"
                className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-center text-2xl font-semibold tracking-[0.5em] text-slate-900 focus:border-slate-900 focus:outline-none tabular-nums"
              />
            </div>

            {error && <p className="text-center text-xs font-medium text-rose-600">{error}</p>}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 rounded-xl border border-slate-200 py-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={saving || pin.length !== 4 || confirmPin.length !== 4}
                className="flex-1 rounded-xl bg-slate-900 py-2.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              >
                {saving ? 'সেভ হচ্ছে...' : 'পিন সেট করুন'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleVerify} className="mt-4 space-y-4">
            {subtitle && (
              <p className="text-xs leading-relaxed text-slate-500">{subtitle}</p>
            )}
            <div>
              <input
                ref={inputRef}
                type="password"
                lang="en"
                dir="ltr"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={4}
                value={pin}
                onChange={(e) => {
                  setPin(normalizeDigits(e.target.value).replace(/\D/g, '').slice(0, 4));
                  setError('');
                }}
                placeholder="••••"
                autoComplete="off"
                className="w-full rounded-xl border border-slate-300 px-4 py-3 text-center text-2xl font-semibold tracking-[0.5em] text-slate-900 focus:border-slate-900 focus:outline-none tabular-nums"
              />
              {error && <p className="mt-2 text-center text-xs font-medium text-rose-600">{error}</p>}
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 rounded-xl border border-slate-200 py-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={pin.length !== 4}
                className="flex-1 rounded-xl bg-slate-900 py-2.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              >
                প্রবেশ করুন
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
