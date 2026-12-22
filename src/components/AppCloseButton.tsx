import React from 'react';
import { X } from 'lucide-react';

interface AppCloseButtonProps {
  onExit: () => void;
  variant?: 'fixed' | 'inline';
  className?: string;
}

/**
 * Minimal Cross (×) button rendered as a bare multiplication mark without any box/border.
 * Clicking or voicing "ক্রস" closes/exits the app back to the phone home screen.
 */
export const AppCloseButton: React.FC<AppCloseButtonProps> = ({
  onExit,
  variant = 'fixed',
  className = '',
}) => {
  const positionClass =
    variant === 'fixed'
      ? 'fixed top-2.5 right-2.5 sm:top-3.5 sm:right-3.5 z-[70]'
      : 'relative shrink-0';

  return (
    <button
      type="button"
      onClick={onExit}
      title="অ্যাপ বন্ধ করুন (ক্রস)"
      aria-label="অ্যাপ বন্ধ করুন"
      className={`no-print flex h-9 w-8 sm:h-10 sm:w-9 items-center justify-center bg-transparent border-0 p-0 text-slate-600 hover:text-rose-600 active:scale-90 transition-colors cursor-pointer ${positionClass} ${className}`}
    >
      <X className="h-6 w-6 sm:h-6.5 sm:w-6.5" strokeWidth={2.2} />
    </button>
  );
};
