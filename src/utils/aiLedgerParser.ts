import { formatAmount } from './format';
import { CalculatedLineItem, ItemizedCalculationResult } from './itemCalculator';

export interface AiLedgerParseResult extends ItemizedCalculationResult {
  depositAmount: number;
  comment: string;
  cleanedText: string;
  command: 'none' | 'save' | 'back' | 'clear';
}

interface RawServerItem {
  name: string;
  quantity: number;
  unit: string;
  rate: number;
  isLumpSum: boolean;
  subtotal: number;
  formattedLine: string;
}

interface RawServerResponse {
  items: RawServerItem[];
  totalExpense: number;
  depositAmount: number;
  comment: string;
  cleanedText: string;
  command: 'none' | 'save' | 'back' | 'clear';
}

// Fast client-side LRU cache (max 200 entries) so repeated or comma-normalized phrases resolve in 0ms
const CLIENT_AI_CACHE_MAX = 200;
const clientAiCache = new Map<string, AiLedgerParseResult>();

function makeCacheKey(text: string): string {
  return text.normalize('NFC').replace(/,\s*$/, '').replace(/\s+/g, ' ').trim();
}

function getCachedAiResult(key: string): AiLedgerParseResult | null {
  const hit = clientAiCache.get(key);
  if (!hit) return null;
  // Refresh LRU recency
  clientAiCache.delete(key);
  clientAiCache.set(key, hit);
  return hit;
}

function setCachedAiResult(key: string, value: AiLedgerParseResult): void {
  if (!key || value.command !== 'none') return;
  if (clientAiCache.size >= CLIENT_AI_CACHE_MAX) {
    const oldest = clientAiCache.keys().next().value;
    if (oldest !== undefined) clientAiCache.delete(oldest);
  }
  clientAiCache.set(key, value);
}

/**
 * Calls server-side Gemini AI (`/api/ai/parse-ledger`) when online
 * to understand messy Bengali STT, 1–100 words, typos, glued words, and natural math.
 * Cached in memory for instant repeat speed.
 */
export async function parseLedgerWithGeminiAI(params: {
  text: string;
  productHints?: string[];
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<AiLedgerParseResult> {
  const cacheKey = makeCacheKey(params.text);
  const cached = getCachedAiResult(cacheKey);
  if (cached) {
    return cached;
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), params.timeoutMs ?? 12000);

  const onExternalAbort = () => controller.abort();
  if (params.signal) {
    if (params.signal.aborted) {
      window.clearTimeout(timeoutId);
      throw new DOMException('Aborted', 'AbortError');
    }
    params.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch('/api/ai/parse-ledger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: params.text,
        productHints: params.productHints ?? [],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as { message?: string } | null;
      throw new Error(errBody?.message || `HTTP ${res.status}`);
    }

    const data = (await res.json()) as RawServerResponse;
    const items: CalculatedLineItem[] = (data.items || []).map((it) => ({
      name: it.name,
      quantity: it.quantity,
      unit: it.unit,
      rate: it.rate,
      subtotal: it.subtotal,
      formattedLine: it.formattedLine,
    }));

    const totalExpense =
      Math.round(items.reduce((sum, it) => sum + (Number(it.subtotal) || 0), 0) * 100) / 100;

    const formattedText =
      items.length > 0
        ? [...items.map((it) => it.formattedLine), `মোট খরচ = ${formatAmount(totalExpense)} ৳`].join(
            '\n'
          )
        : '';

    const result: AiLedgerParseResult = {
      items,
      totalExpense,
      formattedText,
      depositAmount: Number(data.depositAmount) || 0,
      comment: data.comment || '',
      cleanedText: data.cleanedText || '',
      command: data.command || 'none',
    };

    setCachedAiResult(cacheKey, result);
    return result;
  } finally {
    window.clearTimeout(timeoutId);
    if (params.signal) {
      params.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
