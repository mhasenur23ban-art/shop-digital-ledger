import React from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  isQuotaError: boolean;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      isQuotaError: false,
    };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const rawMsg = error instanceof Error ? error.message : String(error || '');
    const isQuota = /quota exceeded|resource-exhausted/i.test(rawMsg);
    let friendly = 'অ্যাপে একটি অপ্রত্যাশিত সমস্যা হয়েছে। অনুগ্রহ করে পুনরায় চেষ্টা করুন।';

    try {
      const parsed = JSON.parse(rawMsg);
      if (parsed && typeof parsed.error === 'string') {
        if (/quota exceeded/i.test(parsed.error)) {
          friendly =
            'ক্লাউড ডেটাবেজের দৈনিক বিনামূল্যের সীমা শেষ হয়েছে। আগামীকাল পুনরায় স্বাভাবিক হবে, তবে আপনার ফোনের অফলাইন হিসাব সম্পূর্ণ নিরাপদ আছে।';
        } else if (/permission/i.test(parsed.error)) {
          friendly =
            'এই অ্যাকাউন্টের অনুমতি যাচাই করতে সমস্যা হয়েছে। পুনরায় লগইন বা রিলোড করে চেষ্টা করুন।';
        }
      }
    } catch {
      if (isQuota) {
        friendly =
          'ক্লাউড ডেটাবেজের দৈনিক বিনামূল্যের সীমা শেষ হয়েছে। ফোনের অফলাইন হিসাব নিরাপদ আছে।';
      }
    }

    return {
      hasError: true,
      errorMessage: friendly,
      isQuotaError: isQuota,
    };
  }

  componentDidCatch(error: unknown, errorInfo: React.ErrorInfo) {
    console.error('App ErrorBoundary caught:', error, errorInfo);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-dvh w-full items-center justify-center bg-slate-50 p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm space-y-4">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-50 text-rose-600">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-base font-semibold text-slate-900">
              {this.state.isQuotaError ? 'ক্লাউড সীমা সতর্কতা' : 'সাময়িক সমস্যা হয়েছে'}
            </h1>
            <p className="text-xs leading-relaxed text-slate-600">{this.state.errorMessage}</p>
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className="h-4 w-4" />
            <span>অ্যাপ রিলোড করুন</span>
          </button>
        </div>
      </div>
    );
  }
}
