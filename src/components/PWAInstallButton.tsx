import React, { useState } from 'react';
import { Download, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  /** Compact prominent corner button label ("ইনস্টল") */
  label?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ label = 'ইনস্টল' }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [guideMode, setGuideMode] = useState<'none' | 'ios' | 'browser'>('none');

  // Hide automatically once running as an installed standalone PWA
  if (isInstalled) return null;

  const handleClick = async () => {
    if (isInstallable) {
      const result = await install();
      if (result === 'unavailable') {
        setGuideMode(isIOS ? 'ios' : 'browser');
      }
      return;
    }
    setGuideMode(isIOS ? 'ios' : 'browser');
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        aria-label="অ্যাপ ইনস্টল করুন"
        className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-800 shadow-xs transition-all hover:border-slate-900 hover:bg-slate-900 hover:text-white active:scale-95 cursor-pointer"
      >
        <Download className="h-3.5 w-3.5" />
        <span>{label}</span>
      </button>

      {guideMode !== 'none' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setGuideMode('none')}
        >
          <div
            className="w-full max-w-xs rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
              <h3 className="text-sm font-semibold text-slate-900">
                {guideMode === 'ios' ? 'iPhone / iPad-এ ইনস্টল করুন' : 'অ্যাপ ইনস্টল করুন'}
              </h3>
              <button
                type="button"
                onClick={() => setGuideMode('none')}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                aria-label="বন্ধ করুন"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {guideMode === 'ios' ? (
              <p className="mt-3 text-xs leading-relaxed text-slate-600">
                ১. Safari-এর নিচে <strong>Share</strong> বাটনে ট্যাপ করুন।
                <br />
                ২. নিচে স্ক্রোল করে <strong>Add to Home Screen</strong> নির্বাচন করুন।
              </p>
            ) : (
              <div className="mt-3 space-y-2 text-xs leading-relaxed text-slate-600">
                <p>
                  এই মুহূর্তে ব্রাউজার সরাসরি ইনস্টল পপআপ দেয়নি। সরাসরি Chrome-এ অ্যাপটি খুলে
                  এই <strong>ইনস্টল</strong> বাটনে চাপলেই পপআপ আসবে।
                </p>
                <p>
                  অথবা ব্রাউজারের উপরের <strong>⋮ (তিন ডট)</strong> মেনু থেকে{' '}
                  <strong>Install app / Add to Home screen</strong> চাপুন।
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={() => setGuideMode('none')}
              className="mt-4 w-full rounded-xl bg-slate-900 py-2 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
            >
              ঠিক আছে
            </button>
          </div>
        </div>
      )}
    </>
  );
};
