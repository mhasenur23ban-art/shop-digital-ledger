import React, { useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import { BookOpen, Cloud, History, Mail, RefreshCw, ShieldCheck } from 'lucide-react';
import { auth, googleProvider } from '../firebase';
import { PWAInstallButton } from './PWAInstallButton';
import { AppCloseButton } from './AppCloseButton';

interface LoginScreenProps {
  existingLocalCount?: number;
  initialError?: string | null;
  onCloseApp?: () => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  existingLocalCount = 0,
  initialError = null,
  onCloseApp,
}) => {
  const [signingIn, setSigningIn] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(initialError);

  const handleGoogleSignIn = async () => {
    setSigningIn(true);
    setErrorText(null);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      if (cred.user && cred.user.emailVerified === false) {
        await auth.signOut();
        setErrorText(
          'এই Google অ্যাকাউন্টের ইমেইল এখনো যাচাইকৃত (Verified) নয়। অনুগ্রহ করে যাচাইকৃত Gmail ব্যবহার করুন।'
        );
        setSigningIn(false);
      }
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorText('লগইন উইন্ডো বন্ধ করা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।');
      } else if (code === 'auth/popup-blocked') {
        setErrorText(
          'ব্রাউজার পপ-আপ ব্লক করেছে। অনুগ্রহ করে পপ-আপ অনুমতি দিয়ে আবার চেষ্টা করুন।'
        );
      } else if (code === 'auth/network-request-failed') {
        setErrorText('ইন্টারনেট সংযোগ নেই। অনলাইন হয়ে একবার লগইন করুন।');
      } else {
        setErrorText('Google অ্যাকাউন্ট দিয়ে প্রবেশ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।');
      }
      setSigningIn(false);
    }
  };

  return (
    <div className="flex min-h-dvh w-full flex-col bg-slate-50 px-4 pt-3.5 pb-8">
      <div className="flex w-full items-center justify-end gap-2">
        <PWAInstallButton label="ইনস্টল" />
        {onCloseApp && <AppCloseButton variant="inline" onExit={onCloseApp} />}
      </div>
      <div className="flex flex-1 items-center justify-center py-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 sm:p-7 shadow-sm space-y-6">
        <div className="space-y-2 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-900 text-white">
            <BookOpen className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">
            দোকানের ডিজিটাল হিসাব খাতা
          </h1>
          <p className="text-xs leading-relaxed text-slate-500">
            এই ফোনে শুধু প্রথমবার আপনার Google অ্যাকাউন্ট সেট করুন — এরপর আর কখনো লগইন করতে হবে না।
          </p>
        </div>

        <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs text-slate-700">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
            <span>
              <strong>একবার লগইনই যথেষ্ট:</strong> লগইন করার পর এই ফোনে সবসময় চালু থাকবে এবং অফলাইনেও কাজ করবে।
            </span>
          </div>
          <div className="flex items-start gap-2.5">
            <History className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" />
            <span>
              <strong>পুরোনো সব হিস্টোরি ফিরে আসবে:</strong> এক বছর পরেও নতুন যেকোনো ফোনে এই জিমেইল বা বিকল্প জিমেইল দিয়ে ঢুকলেই আগের সব গ্রাহক ও হিসাব চলে আসবে।
            </span>
          </div>
          <div className="flex items-start gap-2.5">
            <Mail className="mt-0.5 h-4 w-4 shrink-0 text-slate-700" />
            <span>
              <strong>বিকল্প Gmail সুবিধা:</strong> অ্যাকাউন্টের ভেতরে বিকল্প জিমেইল সেট করা থাকলে মূল জিমেইল হারালেও বিকল্প জিমেইল দিয়ে পুরো হিসাব পাবেন।
            </span>
          </div>
        </div>

        {existingLocalCount > 0 && (
          <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
            <Cloud className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
            <span>
              এই ফোনে আগে থেকে সংরক্ষিত {existingLocalCount} জন গ্রাহকের হিসাব লগইনের পর স্বয়ংক্রিয়ভাবে আপনার অ্যাকাউন্টে যুক্ত হবে।
            </span>
          </div>
        )}

        {(errorText || initialError) && (
          <p className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
            {errorText || initialError}
          </p>
        )}

        <button
          type="button"
          onClick={handleGoogleSignIn}
          disabled={signingIn}
          className="inline-flex w-full items-center justify-center gap-2.5 rounded-xl bg-slate-900 px-4 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
        >
          {signingIn ? (
            <RefreshCw className="h-4 w-4 animate-spin" />
          ) : (
            <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#FFFFFF"
                d="M21.35 11.1H12v2.92h5.35c-.23 1.5-1.74 4.39-5.35 4.39-3.22 0-5.85-2.67-5.85-5.95s2.63-5.95 5.85-5.95c1.83 0 3.06.78 3.76 1.45l2.56-2.47C16.69 3.96 14.56 3 12 3 7.03 3 3 7.03 3 12s4.03 9 9 9c5.19 0 8.63-3.65 8.63-8.79 0-.59-.06-1.04-.14-1.11z"
              />
            </svg>
          )}
          <span>
            {signingIn
              ? 'অ্যাকাউন্ট যাচাই ও হিসাব প্রস্তুত হচ্ছে...'
              : 'Google অ্যাকাউন্ট দিয়ে প্রবেশ করুন'}
          </span>
        </button>
        </div>
      </div>
    </div>
  );
};
