import {
  lookupFractionPrefix,
  lookupNumberWord,
  MULTIPLIER_WORDS,
} from './bengaliNumbers';

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Formats Date as "DD/MM/YYYY hh:mm:ss" */
export function formatDateTime(date: Date = new Date()): string {
  const day = pad2(date.getDate());
  const month = pad2(date.getMonth() + 1);
  const year = date.getFullYear();
  const hours = pad2(date.getHours());
  const mins = pad2(date.getMinutes());
  const secs = pad2(date.getSeconds());
  return `${day}/${month}/${year} ${hours}:${mins}:${secs}`;
}

/** Formats Date as "hh:mm:ss" */
export function formatTimeOnly(date: Date = new Date()): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** Formats money number cleanly with tabular readability */
export function formatAmount(amount: number): string {
  const safe = Number(amount) || 0;
  return safe.toLocaleString('en-IN');
}

/** Generates a permanent, globally unique Transaction_ID (UUID/timestamp hash) */
export function createEntryId(): string {
  const ts = Date.now().toString(36).toUpperCase();
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    const uid = crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();
    return `TXN-${ts}-${uid}`;
  }
  const r1 = Math.floor(Math.random() * 0xffffffff)
    .toString(36)
    .padStart(6, '0')
    .toUpperCase();
  const r2 = Math.floor(Math.random() * 0xffffffff)
    .toString(36)
    .padStart(6, '0')
    .toUpperCase();
  return `TXN-${ts}-${r1}${r2}`;
}

/** Generates a product ID */
export function createProductId(): string {
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `PROD-${Date.now()}-${rand}`;
}

/** Fast prefix-first search for Bengali/English customer or product names */
export function prefixMatchText(target: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  const normalizedTarget = target.trim().toLowerCase();
  if (normalizedTarget.startsWith(q)) return true;
  // Also match start of any word in the name (e.g. searching last name)
  const words = normalizedTarget.split(/\s+/);
  return words.some((w) => w.startsWith(q));
}

/** Converts Bengali numerals (০-৯) to standard English ASCII digits (0-9) */
export function normalizeDigits(input: string): string {
  return input.replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x09e6));
}

/** Parses spoken Bengali/English currency amounts (digits, 0–100+ words, compound hundreds/thousands, fractions & typos) into a clean decimal string */
export function parseSpokenNumber(raw: string): string | null {
  const normalized = normalizeDigits(raw).trim().toLowerCase();
  if (!normalized) return null;

  // 1. Direct numeric match (e.g. "500", "500 টাকা", "250.50", "2 হাজার 500")
  const digitMatches = normalized.match(/\d+(?:\.\d+)?/g);
  if (digitMatches && digitMatches.length > 0) {
    const num = Number(digitMatches[0]);
    if (/হাজার|thousand/.test(normalized) && num < 100) {
      const rest = digitMatches[1] ? Number(digitMatches[1]) : 0;
      if (digitMatches.length === 1 && /দেড়শ|দেড়শ|দেরশ/.test(normalized)) {
        return String(num * 1000 + 150);
      }
      if (digitMatches.length === 1 && /আড়াইশ|আড়াইশ|আরাইশ/.test(normalized)) {
        return String(num * 1000 + 250);
      }
      return String(num * 1000 + rest);
    }
    if (/(?:^|\s)(?:শ|শো|শত|hundred)(?:\s|$)/.test(normalized) && num < 100) {
      const rest = digitMatches[1] ? Number(digitMatches[1]) : 0;
      return String(num * 100 + rest);
    }
    return digitMatches[0];
  }

  // 2. Spoken Bengali number words (full 0–100, compound hundreds/thousands, fractions & vowel/kar typos)
  const tokens = normalized
    .replace(/টাকা|টাকার|টকা|টেকা|পয়সা|পয়সা|হিসাব|লিখো|লিখুন|বসাও|জমা|খরচ|দিয়েছে|দিয়েছে|নিয়েছে|নিয়েছে|দিল|দিলো/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  let total = 0;
  let current = 0;
  let matched = false;
  let pendingFraction = 0;

  for (const tok of tokens) {
    const frac = lookupFractionPrefix(tok);
    if (frac !== undefined) {
      pendingFraction = frac;
      matched = true;
      continue;
    }

    const mult = MULTIPLIER_WORDS[tok];
    if (mult !== undefined) {
      matched = true;
      if (mult === 1000) {
        const base = (current || 1) + pendingFraction;
        total += base * 1000;
        current = 0;
      } else if (mult === 100) {
        const base = (current || 1) + pendingFraction;
        current = base * 100;
      }
      pendingFraction = 0;
      continue;
    }

    const val = lookupNumberWord(tok);
    if (val === null) continue;
    matched = true;

    if (pendingFraction !== 0) {
      if (val >= 100 && val % 1000 === 0) {
        total += (val / 1000 + pendingFraction) * 1000;
      } else if (val >= 100 && val % 100 === 0) {
        current += (val / 100 + pendingFraction) * 100;
      } else if (val >= 1 && val < 100) {
        current += val + pendingFraction;
      } else {
        current += val;
      }
      pendingFraction = 0;
      continue;
    }

    if (val === 1000) {
      total += (current || 1) * 1000;
      current = 0;
    } else if (val === 100) {
      current = (current || 1) * 100;
    } else {
      current += val;
    }
  }

  total += current;
  return matched ? String(Math.round(total * 100) / 100) : null;
}

export interface TodaySmsItem {
  dateTime: string;
  productDetails: string;
  previousBalance: number;
  expenseAmount: number;
  depositAmount: number;
  totalBalance: number;
}

/**
 * Builds Bengali SMS body containing ALL transactions of that day up to the
 * moment of sending, plus opening previous balance, today's totals, and final due.
 */
export function buildTodaySmsHref(params: {
  phone: string;
  customerName: string;
  todayDateStr: string;
  items: TodaySmsItem[];
}): string {
  const cleanPhone = normalizeDigits(params.phone).replace(/[^\d+]/g, '');
  const { customerName, todayDateStr, items } = params;

  if (items.length === 0) {
    const body = encodeURIComponent(`দোকানের হিসাব খাতা\nগ্রাহক: ${customerName}\nতারিখ: ${todayDateStr}`);
    return cleanPhone ? `sms:${cleanPhone}?body=${body}` : `sms:?body=${body}`;
  }

  const openingPrevious = items[0].previousBalance;
  const finalBalance = items[items.length - 1].totalBalance;
  let todayExp = 0;
  let todayDep = 0;

  const lines: string[] = [
    'দোকানের হিসাব খাতা',
    `গ্রাহক: ${customerName}`,
    `তারিখ: ${todayDateStr}`,
    `পূর্বের বাকি: ${formatAmount(openingPrevious)} ৳`,
    '──────────',
  ];

  items.forEach((item, idx) => {
    const timePart = item.dateTime.length >= 16 ? item.dateTime.slice(11, 16) : '';
    const details = item.productDetails.trim();
    const prefix = items.length > 1 ? `${idx + 1}. ` : '';
    const headerLine = [prefix + (details || 'লেনদেন'), timePart ? `(${timePart})` : '']
      .filter(Boolean)
      .join(' ');
    lines.push(headerLine);

    const exp = Number(item.expenseAmount) || 0;
    const dep = Number(item.depositAmount) || 0;
    todayExp += exp;
    todayDep += dep;

    const parts: string[] = [];
    if (exp > 0) parts.push(`খরচ: ${formatAmount(exp)} ৳`);
    if (dep > 0) parts.push(`জমা: ${formatAmount(dep)} ৳`);
    if (parts.length === 0) parts.push('খরচ: 0 ৳');
    lines.push(`  ${parts.join(' | ')}`);
  });

  lines.push('──────────');
  lines.push(`আজকের মোট খরচ: ${formatAmount(todayExp)} ৳`);
  lines.push(`আজকের মোট জমা: ${formatAmount(todayDep)} ৳`);
  lines.push(`মোট বাকি: ${formatAmount(finalBalance)} ৳`);

  const body = encodeURIComponent(lines.join('\n'));
  return cleanPhone ? `sms:${cleanPhone}?body=${body}` : `sms:?body=${body}`;
}

/** Builds Bengali SMS receipt body for native SIM SMS app */
export function buildSmsHref(params: {
  phone: string;
  customerName: string;
  previousBalance: number;
  expenseAmount: number;
  depositAmount: number;
  totalBalance: number;
  productDetails: string;
  dateTime: string;
}): string {
  const cleanPhone = normalizeDigits(params.phone).replace(/[^\d+]/g, '');
  const lines = [
    `দোকানের হিসাব খাতা`,
    `গ্রাহক: ${params.customerName}`,
    `তারিখ ও সময়: ${params.dateTime}`,
  ];
  if (params.productDetails.trim()) {
    lines.push(`বিবরণ: ${params.productDetails.trim()}`);
  }
  lines.push(`পূর্বের বাকি: ${formatAmount(params.previousBalance)} ৳`);
  lines.push(`আজকের খরচ: ${formatAmount(params.expenseAmount)} ৳`);
  lines.push(`আজকের জমা: ${formatAmount(params.depositAmount)} ৳`);
  lines.push(`মোট বাকি: ${formatAmount(params.totalBalance)} ৳`);

  const body = encodeURIComponent(lines.join('\n'));
  return cleanPhone ? `sms:${cleanPhone}?body=${body}` : `sms:?body=${body}`;
}

/** Downloads text content as a file (UTF-8 BOM supported for Excel Bengali CSV) */
export function downloadFile(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  downloadBlob(blob, filename);
}

/** Downloads a Blob directly as a file (handles lakh+ records without string-length limits) */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/** Escapes a cell for CSV export */
export function csvEscape(value: string | number | undefined | null): string {
  const s = value === undefined || value === null ? '' : String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Checks if a spoken utterance is a command to close/exit the app ("ক্রস", "ক্লোজ", "অ্যাপ বন্ধ" etc.) */
export function isVoiceCloseAppCommand(spoken: string): boolean {
  const cleaned = spoken.replace(/[।.,!?]+$/g, '').trim().toLowerCase();
  return /^(?:ক্রস|ক্লোজ|ক্রস\s*করো|ক্রস\s*কর|ক্রস\s*করে\s*দাও|ক্রস\s*দে|ক্লোজ\s*করো|ক্লোজ\s*কর|ক্লোজ\s*করে\s*দাও|অ্যাপ(?:\s*টা)?\s*বন্ধ(?:\s*করো|\s*কর|\s*করে\s*দাও)?|অ্যাপস(?:\s*টা)?\s*বন্ধ(?:\s*করো|\s*কর)?|বন্ধ\s*করো|বন্ধ\s*কর|এক্স|cross|close|exit)$/i.test(
    cleaned
  );
}
