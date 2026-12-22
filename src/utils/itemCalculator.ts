import { formatAmount, normalizeDigits } from './format';
import {
  BANGLADESHI_GROCERY_PRODUCTS,
  BENGALI_NUMBER_WORDS,
  CURRENCY_EXACT_WORDS,
  FRACTION_PREFIXES,
  fuzzyBnPhoneticKey,
  isCurrencyWord,
  isRateEndWord,
  karAgnosticSkeleton,
  lookupFractionPrefix,
  lookupNumberWord,
  lookupUnit,
  MULTIPLIER_WORDS,
  RATE_END_WORDS,
  TOTAL_ONLY_CURRENCY_WORDS,
  UNIT_NORMALIZATION_MAP,
} from './bengaliNumbers';

export interface CalculatedLineItem {
  name: string;
  quantity: number;
  unit: string;
  rate: number;
  subtotal: number;
  formattedLine: string;
}

export interface ItemizedCalculationResult {
  items: CalculatedLineItem[];
  totalExpense: number;
  formattedText: string;
}

const FILLER_VERBS = new Set([
  'নিল', 'নিলো', 'নিয়েছে', 'নিয়েছে', 'নিলাম', 'নেওয়া', 'নেওয়া', 'নিব', 'নিবে',
  'দিল', 'দিলো', 'দিয়েছে', 'দিয়েছে', 'দিলাম',
  'এবং', 'আর', 'তারপর', 'এরপর', 'সাথে', 'ও', 'মোট', 'সর্বমোট',
]);

const ATTACHABLE_NUMBER_STEMS = new Set(
  Object.keys(BENGALI_NUMBER_WORDS).filter(
    (k) =>
      BENGALI_NUMBER_WORDS[k] > 0 &&
      BENGALI_NUMBER_WORDS[k] < 1000 &&
      !/(টা|টি|টো|টে|টু|খানা|খানি)$/.test(k)
  )
);

// Reuse comprehensive 250+ Bangladeshi grocery & general-store product catalog from bengaliNumbers.ts
const COMMON_SHOP_PRODUCTS = BANGLADESHI_GROCERY_PRODUCTS;

// Build scored DP vocabulary (exact + kar-agnostic skeleton for spaceless corrupted STT)
type SegKind = 'num' | 'unit' | 'curr' | 'rate' | 'prod' | 'filler';
interface SegVocab {
  exactMap: Map<string, { score: number; kind: SegKind }>;
  skelMap: Map<string, { bonus: number; kind: SegKind }>;
  maxLen: number;
}

const SEG_VOCAB: SegVocab = (() => {
  const exactMap = new Map<string, { score: number; kind: SegKind }>();
  const skelMap = new Map<string, { bonus: number; kind: SegKind }>();
  let maxLen = 1;

  const register = (raw: string, kind: SegKind, bonus: number) => {
    const w = raw.normalize('NFC').toLowerCase();
    if (!w || w.length < 2) return;
    if (w.length > maxLen) maxLen = w.length;
    // Subtract a per-token split penalty (-55) so 1 valid long word (e.g. "আটানব্বই") ALWAYS beats
    // 2 shorter words of the same total length (e.g. "আটা"+"নব্বই")!
    const score = w.length * 42 + bonus - 55;
    const prev = exactMap.get(w);
    if (!prev || score > prev.score) exactMap.set(w, { score, kind });

    // Only index kar-agnostic skeleton for length >= 4 words (and >= 5 for products) so short words
    // like "কাজু" never hijack unit skeletons like "কেজি"/"কোজ" in spaceless sentences.
    // Store bonus only (NOT w.length) so DP scores skeleton hits using actual matched slice length!
    const minSkelInputLen = kind === 'prod' ? 5 : 4;
    if (w.length >= minSkelInputLen && /[\u0980-\u09FF]/.test(w)) {
      const sk = karAgnosticSkeleton(w);
      if (sk.length >= 3) {
        const prevSk = skelMap.get(sk);
        if (!prevSk || bonus > prevSk.bonus) skelMap.set(sk, { bonus, kind });
      }
    }
  };

  for (const w of Object.keys(BENGALI_NUMBER_WORDS)) {
    // Skip টা/টি/টো/টে/টু-suffixed number compounds so "পঞ্চাশটা" never steals "টা" from "পঞ্চাশটাকা",
    // while keeping 61–68 Bengali number words (একষট্টি..আটষট্টি) that naturally end in টি.
    if (
      /[\u0980-\u09FF]/.test(w) &&
      (/(ষট্টি|সট্টি|শট্টি|ষটি|সটি|ষটী)$/.test(w) || !/(টা|টি|টো|টে|টু)$/.test(w))
    ) {
      register(w, 'num', 45);
    }
  }
  for (const w of Object.keys(FRACTION_PREFIXES)) register(w, 'num', 35);
  for (const w of Object.keys(MULTIPLIER_WORDS)) {
    if (w.length >= 2) register(w, 'num', 25);
  }
  for (const w of Object.keys(UNIT_NORMALIZATION_MAP)) {
    if (/[\u0980-\u09FF]/.test(w) && w.length >= 2) {
      // Lower bonus for 2-char counter suffixes (টা/টি/টে/টু) so they don't shatter words like আটানব্বই!
      const bonus = /^(টা|টি|টে|টু|টো|মন|লি)$/.test(w) ? -40 : 40;
      register(w, 'unit', bonus);
    }
  }
  for (const w of CURRENCY_EXACT_WORDS) {
    if (/[\u0980-\u09FF]/.test(w)) register(w, 'curr', 50);
  }
  for (const w of RATE_END_WORDS) {
    if (/[\u0980-\u09FF]/.test(w)) register(w, 'rate', 42);
  }
  for (const w of COMMON_SHOP_PRODUCTS) {
    register(w, 'prod', 38);
  }
  for (const w of FILLER_VERBS) {
    register(w, 'filler', 15);
  }

  return { exactMap, skelMap, maxLen };
})();

function isStandaloneKnownWord(word: string): boolean {
  const lower = word.normalize('NFC').toLowerCase();
  if (BENGALI_NUMBER_WORDS[lower] !== undefined) return true;
  if (FRACTION_PREFIXES[lower] !== undefined) return true;
  if (UNIT_NORMALIZATION_MAP[lower] !== undefined) return true;
  if (CURRENCY_EXACT_WORDS.has(lower)) return true;
  if (RATE_END_WORDS.has(lower)) return true;
  if (lookupNumberWord(lower) !== null) return true;
  if (lookupFractionPrefix(lower) !== undefined) return true;
  if (lookupUnit(lower) !== undefined) return true;
  if (isCurrencyWord(lower) || isRateEndWord(lower)) return true;
  return false;
}

/**
 * True Dynamic Programming (longest/highest-scoring known word) segmenter for a single glued Bengali token.
 * Example:
 * - "আলুতিনকেজিপঞ্চাশটাকাকরেচিনিদুইকেজিএকশটাকা" -> ["আলু","তিন","কেজি","পঞ্চাশ","টাকা","করে","চিনি","দুই","কেজি","একশ","টাকা"]
 * - "আটানব্বই" -> ["আটানব্বই"] (NEVER shattered!)
 * - "আটষট্টিটাকা" -> ["আটষট্টি","টাকা"]
 * - "সিগারেটচারটে" -> ["সিগারেট","চারটে"]
 */
function segmentGluedBengaliWord(rawWord: string): string[] {
  const word = rawWord.normalize('NFC');
  const len = word.length;
  // Never split short words or words that are already a single valid Bengali number/unit/currency/rate word
  if (len <= 4 || isStandaloneKnownWord(word)) {
    return [word];
  }

  const lower = word.toLowerCase();
  const dpScore = new Float64Array(len + 1).fill(-1e12);
  const dpPrev = new Int32Array(len + 1).fill(-1);
  const dpKind = new Array<SegKind | 'unk'>(len + 1).fill('unk');
  dpScore[0] = 0;

  // Quick helper to test a slice [s, e)
  const scoreSlice = (s: number, e: number): { score: number; kind: SegKind } | null => {
    const sub = lower.slice(s, e);
    const exact = SEG_VOCAB.exactMap.get(sub);
    if (exact) {
      // Prevent bare "টা/টি/টে/টু" from detaching unless preceded by a valid number word
      // and NEVER detach "টা" when it is actually the start of "টাকা/টাকার"
      if (exact.kind === 'unit' && /^(টা|টি|টে|টু|টো)$/.test(sub)) {
        if (dpKind[s] !== 'num') return null;
        if (sub === 'টা' && /^কা/.test(lower.slice(e))) return null;
      }
      return exact;
    }
    if (sub.length >= 4) {
      const sk = karAgnosticSkeleton(sub);
      if (sk.length >= 3) {
        const skMatch = SEG_VOCAB.skelMap.get(sk);
        if (skMatch) {
          // Never let a fuzzy skeleton match steal "ট"/"টা" from a following "কা"/"ক" (টাকা/টকা).
          if (skMatch.kind === 'num' && /(?:ট|টা)$/.test(sub) && /^ক/.test(lower.slice(e))) {
            return null;
          }
          return { score: sub.length * 32 + skMatch.bonus - 55, kind: skMatch.kind };
        }
      }
    }
    return null;
  };

  for (let i = 0; i < len; i++) {
    if (dpScore[i] < -1e11) continue;

    // Option 1: Try known Bengali dictionary words starting at i (longest up to SEG_VOCAB.maxLen)
    const maxEnd = Math.min(len, i + SEG_VOCAB.maxLen);
    for (let j = i + 2; j <= maxEnd; j++) {
      const m = scoreSlice(i, j);
      if (!m) continue;
      // Only allow splitting "আলো"/"আলু"/etc. at a clean boundary (no trailing lone vowel sign)
      if (j < len && /[\u09BE-\u09CD]/.test(lower[j])) continue;
      const cand = dpScore[i] + m.score;
      if (cand > dpScore[j]) {
        dpScore[j] = cand;
        dpPrev[j] = i;
        dpKind[j] = m.kind;
      }
    }

    // Option 2: Treat unknown span [i, j) as a product name (small negative cost per char so known shop tokens win cleanly)
    const maxUnkEnd = Math.min(len, i + 16);
    for (let j = i + 1; j <= maxUnkEnd; j++) {
      if (j < len && /[\u09BE-\u09CD]/.test(lower[j])) continue;
      const spanLen = j - i;
      const unkCost = -22 * spanLen - 15;
      const cand = dpScore[i] + unkCost;
      if (cand > dpScore[j]) {
        dpScore[j] = cand;
        dpPrev[j] = i;
        dpKind[j] = 'unk';
      }
    }
  }

  // Backtrack segments and merge adjacent unknown spans so brand names stay intact
  const parts: Array<{ text: string; isUnk: boolean }> = [];
  let cur = len;
  while (cur > 0 && dpPrev[cur] >= 0) {
    const prev = dpPrev[cur];
    parts.push({ text: word.slice(prev, cur), isUnk: dpKind[cur] === 'unk' });
    cur = prev;
  }
  if (parts.length === 0) return [word];
  parts.reverse();

  const merged: string[] = [];
  let sawKnown = false;
  for (let idx = 0; idx < parts.length; idx++) {
    const p = parts[idx];
    if (!p.isUnk) sawKnown = true;
    if (p.isUnk && merged.length > 0 && idx > 0 && parts[idx - 1].isUnk) {
      merged[merged.length - 1] += p.text;
    } else {
      merged.push(p.text);
    }
  }

  // Safety check: only split if at least one meaningful shop keyword (num/unit/curr/rate/prod) was recognized
  return sawKnown && merged.length > 1 ? merged : [word];
}

/**
 * Safely splits glued shop words written/dictated without spaces WITHOUT ever corrupting valid
 * 1–100 Bengali number words (like আটানব্বই, নিরানব্বই, আটষট্টি, ঊননব্বই).
 */
function preprocessGluedText(input: string): string {
  const digitSeparated = input
    .normalize('NFC')
    // Insert spaces at letter <-> digit boundaries (e.g. "গ্লু২৫" -> "গ্লু 25", "আলু২কেজি" -> "আলু 2 কেজি")
    .replace(/([a-zA-Z\u0980-\u09FF])(\.\d+|\d)/g, '$1 $2')
    .replace(/(\d)([a-zA-Z\u0980-\u09FF])/g, '$1 $2')
    .replace(/([,;।\n|])/g, ' $1 ')
    .replace(/([×*])/g, ' * ')
    .replace(/@/g, ' @ ')
    .replace(/কে\s+জি/gi, 'কেজি');

  const rawTokens = digitSeparated.split(/[ \t\r]+/).filter(Boolean);
  const out: string[] = [];
  for (const tok of rawTokens) {
    if (/^[,;|।\n×*@]+$/.test(tok) || /^\d/.test(tok) || !/[\u0980-\u09FF]/.test(tok)) {
      out.push(tok);
    } else {
      out.push(...segmentGluedBengaliWord(tok));
    }
  }
  return out.join(' ');
}

type ParsedToken =
  | { kind: 'num'; value: number; raw: string }
  | { kind: 'unit'; raw: string }
  | { kind: 'currency'; raw: string; isTotalOnly: boolean }
  | { kind: 'rateEnd'; raw: string }
  | { kind: 'mul'; raw: string }
  | { kind: 'sep'; isNewline: boolean }
  | { kind: 'word'; raw: string };

function expandRawPiece(piece: string): string[] {
  const clean = piece.trim();
  if (!clean) return [];
  if (/^[,;|।\n]+$/.test(clean)) return [clean];

  // Handle leading dot decimal like ".5" -> "0.5"
  if (/^\.\d+$/.test(clean)) {
    return [`0${clean}`];
  }

  // Handle fractions like "1/2"
  if (/^\d+\/\d+$/.test(clean)) {
    const [a, b] = clean.split('/').map(Number);
    if (b > 0) return [String(a / b)];
  }

  // Separate digits attached to unit/currency/rateEnd (fallback)
  const normalizedNumPrefix = clean.startsWith('.') ? `0${clean}` : clean;
  const digitPrefix = normalizedNumPrefix.match(/^(\d+(?:\.\d+)?)([^\d.\s]+)$/);
  if (digitPrefix) {
    const numPart = digitPrefix[1];
    const suffix = digitPrefix[2].toLowerCase();
    if (lookupUnit(suffix) || isCurrencyWord(suffix) || isRateEndWord(suffix)) {
      return [numPart, suffix];
    }
  }

  // Separate "টা" / "টি" / "টো" / "টে" / "টু" / "খানা" attached to an EXACT valid number stem (e.g. "তিনটে" -> ["তিন", "টা"])
  // NEVER slice "টি" off 61–68 Bengali number words (একষট্টি, আটষট্টি, ছেষট্টি, পঁয়ষট্টি, সাতষট্টি, etc.)
  if (!/(ষট্টি|সট্টি|শট্টি|ষটি|সটি|ষটী)$/.test(clean)) {
    const bnUnitSuffix = clean.match(/^(.+?)(টা|টি|টো|টে|টু|খানা|খানি)$/);
    if (bnUnitSuffix) {
      const stem = bnUnitSuffix[1];
      const unit = bnUnitSuffix[2];
      if (ATTACHABLE_NUMBER_STEMS.has(stem)) {
        return [stem, lookupUnit(unit) || unit];
      }
    }
  }

  return [clean];
}

function tryConsumeNumberPhrase(
  words: string[],
  startIdx: number
): { value: number; nextIndex: number; attachedUnit?: string } | null {
  const firstRaw = words[startIdx];
  const fracVal = lookupFractionPrefix(firstRaw);

  // Case 1: Fraction prefix like "সাড়ে ৩", "সাড়ে তিন", "পৌনে দুই", "সোয়া কেজি" (=> 1.25 কেজি)
  if (fracVal !== undefined && startIdx + 1 < words.length) {
    const nextWord = words[startIdx + 1];
    const nextVal = lookupNumberWord(nextWord);
    if (nextVal !== null) {
      const val = Math.max(0.25, nextVal + fracVal);
      return { value: val, nextIndex: startIdx + 2 };
    }
    const nextUnit = lookupUnit(nextWord);
    if (nextUnit) {
      return {
        value: Math.max(0.25, 1 + fracVal),
        nextIndex: startIdx + 2,
        attachedUnit: nextUnit,
      };
    }
  }

  let idx = startIdx;
  let total = 0;
  let current = 0;
  let consumed = false;

  while (idx < words.length) {
    const w = words[idx];
    const lower = w.toLowerCase();

    if (MULTIPLIER_WORDS[lower] !== undefined) {
      const mult = MULTIPLIER_WORDS[lower];
      if (!consumed && current === 0) {
        current = 1;
      }
      if (mult === 1000) {
        total += (current || 1) * 1000;
        current = 0;
      } else {
        current = (current || 1) * 100;
      }
      consumed = true;
      idx++;
      continue;
    }

    const val = lookupNumberWord(w);
    if (val !== null) {
      // Never merge two standalone numbers < 100 (e.g. "আটা ২ ১২০ করে")
      if (consumed && current > 0 && current < 100) {
        break;
      }
      if (consumed && current === 0 && total === 0) {
        break;
      }
      if (consumed && current >= 100 && val >= 100) {
        break;
      }
      current += val;
      consumed = true;
      idx++;
      continue;
    }

    break;
  }

  if (!consumed) return null;
  return { value: total + current, nextIndex: idx };
}

function formatNumberValue(n: number): string {
  const rounded = Math.round(n * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function tokenizeText(rawText: string): ParsedToken[] {
  // Strip already-formatted calculation summaries so re-parsing is 100% idempotent
  const cleanedInput = preprocessGluedText(
    normalizeDigits(rawText)
      .replace(/মোট\s*খরচ\s*=.*$/gm, '')
      .replace(/(করে|দরে|দর|দামে|টাকায়|টাকায়)\s*=\s*\d[\d,.]*/g, '$1')
  );

  const rawChunks = cleanedInput
    .replace(/([,;।\n|])/g, ' $1 ')
    .replace(/([×*])/g, ' * ')
    .replace(/@/g, ' @ ')
    .replace(/কে\s+জি/gi, 'কেজি')
    .split(/[ \t\r]+/)
    .filter(Boolean);

  const expanded: string[] = [];
  for (const chunk of rawChunks) {
    expanded.push(...expandRawPiece(chunk));
  }

  const tokens: ParsedToken[] = [];
  let i = 0;

  while (i < expanded.length) {
    const tok = expanded[i];
    const lower = tok.toLowerCase();

    if (/^[,;|।\n]+$/.test(tok)) {
      tokens.push({ kind: 'sep', isNewline: tok.includes('\n') && !/[,;|।]/.test(tok) });
      i++;
      continue;
    }

    if (tok === '*' || tok === '@' || lower === 'x' || tok === '×') {
      tokens.push({ kind: 'mul', raw: tok });
      i++;
      continue;
    }

    // Special Bengali standalone fraction without leading "এক": e.g., "পোয়া কেজি" -> 0.25 কেজি
    const nfcLower = lower.normalize('NFC');
    const fkTok = fuzzyBnPhoneticKey(nfcLower);
    if (
      (nfcLower === 'পোয়া' || fkTok === 'পোআ' || fkTok === 'পোয' || fkTok === 'পোযা' || fkTok === 'পোওযা') &&
      i + 1 < expanded.length
    ) {
      const nextUnit = lookupUnit(expanded[i + 1]);
      if (nextUnit) {
        tokens.push({ kind: 'num', value: 0.25, raw: '0.25' });
        tokens.push({ kind: 'unit', raw: nextUnit });
        i += 2;
        continue;
      }
    }

    // Multi-word number phrase (e.g., "সাড়ে তিন", "একশ আটাশ", "2 হাজার 500")
    const numParsed = tryConsumeNumberPhrase(expanded, i);
    if (numParsed) {
      tokens.push({
        kind: 'num',
        value: numParsed.value,
        raw: formatNumberValue(numParsed.value),
      });
      if (numParsed.attachedUnit) {
        tokens.push({ kind: 'unit', raw: numParsed.attachedUnit });
      }
      i = numParsed.nextIndex;
      continue;
    }

    if (isRateEndWord(tok)) {
      tokens.push({ kind: 'rateEnd', raw: lower });
      i++;
      continue;
    }

    if (isCurrencyWord(tok)) {
      tokens.push({
        kind: 'currency',
        raw: tok,
        isTotalOnly: TOTAL_ONLY_CURRENCY_WORDS.has(lower),
      });
      i++;
      continue;
    }

    const matchedUnit = lookupUnit(tok);
    if (matchedUnit) {
      tokens.push({ kind: 'unit', raw: matchedUnit });
      i++;
      continue;
    }

    tokens.push({ kind: 'word', raw: tok });
    i++;
  }

  return tokens;
}

function cleanProductName(words: string[]): string {
  const filtered = [...words];
  while (filtered.length > 0 && FILLER_VERBS.has(filtered[0].toLowerCase())) {
    filtered.shift();
  }
  while (filtered.length > 0 && FILLER_VERBS.has(filtered[filtered.length - 1].toLowerCase())) {
    filtered.pop();
  }
  return filtered.join(' ').trim();
}

function convertQtyForRateUnit(qty: number, qtyUnit: string, rateUnit?: string): {
  effectiveQty: number;
  displayUnit: string;
} {
  // In Bangladeshi grocery math, "৫০০ গ্রাম ১২০ টাকা করে" = 0.5 kg * 120 = 60 ৳
  // and "৫০০ মিলি ২০০ টাকা করে" = 0.5 L * 200 = 100 ৳
  if (qtyUnit === 'গ্রাম' && (rateUnit === 'কেজি' || (!rateUnit && qty >= 50))) {
    return { effectiveQty: qty / 1000, displayUnit: 'গ্রাম' };
  }
  if (qtyUnit === 'মিলি' && (rateUnit === 'লিটার' || (!rateUnit && qty >= 50))) {
    return { effectiveQty: qty / 1000, displayUnit: 'মিলি' };
  }
  // ১ পোয়া = ২৫০ গ্রাম = ০.২৫ কেজি
  if (qtyUnit === 'পোয়া' && (rateUnit === 'কেজি' || !rateUnit)) {
    return { effectiveQty: qty * 0.25, displayUnit: 'পোয়া' };
  }
  return { effectiveQty: qty, displayUnit: qtyUnit };
}

function buildLineItem(
  name: string,
  qty: number,
  qtyDisplay: string,
  unit: string,
  rate: number,
  effectiveQty: number = qty
): CalculatedLineItem {
  const subtotal = Math.round(effectiveQty * rate * 100) / 100;
  const qtyText = unit ? `${qtyDisplay} ${unit}` : qtyDisplay;
  const formattedLine = `${name} ${qtyText} ${formatNumberValue(rate)} করে = ${formatAmount(subtotal)}`;
  return {
    name,
    quantity: qty,
    unit,
    rate,
    subtotal,
    formattedLine,
  };
}

interface InternalParseResult extends ItemizedCalculationResult {
  allTokensConsumed: boolean;
  hasAnyWords: boolean;
}

function parseItemizedInternal(rawText: string): InternalParseResult {
  const tokens = tokenizeText(rawText);
  const items: CalculatedLineItem[] = [];

  let nameWords: string[] = [];
  let i = 0;

  while (i < tokens.length) {
    const t = tokens[i];

    // If a newline separates an unpriced item/qty from its price on the next line
    // (e.g. "পচা সাবান তিনটে\nপনেরো টাকা" or "মেরিচ সিগারেট চারটে\n৬০ টাকা"), bridge the newline!
    if (t.kind === 'sep') {
      if (
        t.isNewline &&
        nameWords.length > 0 &&
        i + 2 < tokens.length &&
        tokens[i + 1].kind === 'num' &&
        (tokens[i + 2].kind === 'currency' || tokens[i + 2].kind === 'rateEnd')
      ) {
        i++;
        continue;
      }
      nameWords = [];
      i++;
      continue;
    }

    // ------------------------------------------------------------------
    // PATTERN A (Rate FIRST, Quantity SECOND):
    // e.g. "কলম ৫ টাকা করে একটা" or "তেল ১৮০ করে ২ লিটার" or "ডিম ১২ টাকা করে ১ হালি"
    // ------------------------------------------------------------------
    if (t.kind === 'num' && i + 1 < tokens.length && nameWords.length > 0) {
      const rateToken = t;
      let j = i + 1;
      let sawExplicitRateEnd = false;

      if (j < tokens.length && tokens[j].kind === 'currency') {
        j++;
      }
      if (j < tokens.length && tokens[j].kind === 'rateEnd') {
        sawExplicitRateEnd = true;
        j++;
      }

      if (sawExplicitRateEnd && j < tokens.length && tokens[j].kind === 'num') {
        const qtyToken = tokens[j] as { kind: 'num'; value: number; raw: string };
        let k = j + 1;
        let qtyUnit = '';
        if (k < tokens.length && tokens[k].kind === 'unit') {
          qtyUnit = (tokens[k] as { kind: 'unit'; raw: string }).raw;
          k++;
        }
        const itemName = cleanProductName(nameWords);
        if (itemName) {
          items.push(
            buildLineItem(itemName, qtyToken.value, qtyToken.raw, qtyUnit, rateToken.value)
          );
          nameWords = [];
          i = k;
          continue;
        }
      }
    }

    // ------------------------------------------------------------------
    // PATTERN B (Quantity + Unit FIRST, Product Name SECOND, Rate LAST):
    // e.g. "২ কেজি আটা ৪০ করে" or "১ টা কলম ৫ টাকা" or "আধা কেজি চিনি ১২০ টাকা করে"
    // ------------------------------------------------------------------
    if (
      t.kind === 'num' &&
      i + 1 < tokens.length &&
      tokens[i + 1].kind === 'unit' &&
      nameWords.length === 0
    ) {
      const qtyToken = t;
      const unitToken = tokens[i + 1] as { kind: 'unit'; raw: string };
      const inlineNameWords: string[] = [];
      let p = i + 2;

      while (p < tokens.length && tokens[p].kind === 'word' && inlineNameWords.length < 5) {
        inlineNameWords.push((tokens[p] as { kind: 'word'; raw: string }).raw);
        p++;
      }

      if (inlineNameWords.length > 0 && p < tokens.length && tokens[p].kind === 'num') {
        const rateToken = tokens[p] as { kind: 'num'; value: number; raw: string };
        let k = p + 1;
        let isTotalOnly = false;
        let hasSignal = false;
        let hasCurrency = false;
        let hasRateEnd = false;
        let rateUnit: string | undefined;

        if (k < tokens.length && tokens[k].kind === 'currency') {
          isTotalOnly = (tokens[k] as { kind: 'currency'; isTotalOnly: boolean }).isTotalOnly;
          hasCurrency = true;
          hasSignal = true;
          k++;
        }
        if (k < tokens.length && tokens[k].kind === 'unit') {
          rateUnit = (tokens[k] as { kind: 'unit'; raw: string }).raw;
          hasSignal = true;
          k++;
        }
        if (k < tokens.length && tokens[k].kind === 'rateEnd') {
          hasSignal = true;
          hasRateEnd = true;
          isTotalOnly = false;
          k++;
        }

        // In spoken Bengali: "<qty> <unit> <name> <amt> টাকা" (WITHOUT করে/unit) is lump-sum total!
        // Whereas "<amt> করে" or "<amt> কেজি" or shorthand "<amt>" (no টাকা) multiplies qty * rate.
        const treatAsTotalPrice =
          isTotalOnly || (hasCurrency && !hasRateEnd && !rateUnit);

        const atBoundary = k >= tokens.length || tokens[k].kind === 'sep';
        const itemName = cleanProductName(inlineNameWords);
        if ((hasSignal || atBoundary) && itemName) {
          if (treatAsTotalPrice) {
            const subtotal = Math.round(rateToken.value * 100) / 100;
            items.push({
              name: itemName,
              quantity: qtyToken.value,
              unit: unitToken.raw,
              rate: rateToken.value,
              subtotal,
              formattedLine: `${itemName} (${qtyToken.raw} ${unitToken.raw}) = ${formatAmount(subtotal)}`,
            });
          } else {
            const conv = convertQtyForRateUnit(qtyToken.value, unitToken.raw, rateUnit);
            items.push(
              buildLineItem(
                itemName,
                qtyToken.value,
                qtyToken.raw,
                conv.displayUnit,
                rateToken.value,
                conv.effectiveQty
              )
            );
          }
          nameWords = [];
          i = k;
          continue;
        }
      }
    }

    // ------------------------------------------------------------------
    // PATTERN C (Standard: Product Name -> Quantity + Unit -> [Optional accidental \n] -> Price/Rate):
    // e.g. "চিনি দুই কেজি ১২০ টাকা করে", "মেরিচ সিগারেট চারটে ৬০ টাকা", "৫০০ গ্রাম জিরা ৮০০ টাকা কেজি"
    // ------------------------------------------------------------------
    if (t.kind === 'num' && i + 1 < tokens.length && tokens[i + 1].kind === 'unit') {
      const qtyToken = t;
      const unitToken = tokens[i + 1] as { kind: 'unit'; raw: string };
      let j = i + 2;

      // Bridge an accidental newline right between "<qty> <unit>" and "<price> টাকা/করে"
      if (
        j < tokens.length &&
        tokens[j].kind === 'sep' &&
        (tokens[j] as { kind: 'sep'; isNewline: boolean }).isNewline &&
        j + 2 < tokens.length &&
        tokens[j + 1].kind === 'num' &&
        (tokens[j + 2].kind === 'currency' || tokens[j + 2].kind === 'rateEnd')
      ) {
        j++;
      }

      let hasMul = false;
      if (j < tokens.length && tokens[j].kind === 'mul') {
        hasMul = true;
        j++;
      } else if (j < tokens.length && tokens[j].kind === 'currency') {
        j++;
      }

      if (j < tokens.length && tokens[j].kind === 'num') {
        const rateToken = tokens[j] as { kind: 'num'; value: number; raw: string };
        let k = j + 1;
        let hasPriceSignal = false;
        let isTotalOnly = false;
        let hasCurrency = false;
        let hasRateEnd = false;
        let rateUnit: string | undefined;

        if (k < tokens.length && tokens[k].kind === 'currency') {
          isTotalOnly = (tokens[k] as { kind: 'currency'; isTotalOnly: boolean }).isTotalOnly;
          hasCurrency = true;
          hasPriceSignal = true;
          k++;
        }
        if (k < tokens.length && tokens[k].kind === 'unit') {
          rateUnit = (tokens[k] as { kind: 'unit'; raw: string }).raw;
          hasPriceSignal = true;
          k++;
        }
        if (k < tokens.length && tokens[k].kind === 'rateEnd') {
          hasPriceSignal = true;
          hasRateEnd = true;
          isTotalOnly = false;
          k++;
        }

        // Key Bangla shop grammar rule:
        // - "বেনসন ২টা ৬০ করে" / "চিনি ২ কেজি ১২০ টাকা করে" / "৫০০ গ্রাম জিরা ৮০০ টাকা কেজি" -> multiply!
        // - "পান তিনটে ৫ টাকা" / "মেরিচ সিগারেট চারটে ৬০ টাকা" / "সয়াবিন তেল হাফ কেজি ৬০ টাকা" -> lump-sum total!
        const treatAsTotalPrice =
          isTotalOnly || (hasCurrency && !hasRateEnd && !rateUnit && !hasMul);

        const atBoundary = k >= tokens.length || tokens[k].kind === 'sep';

        if ((hasPriceSignal || atBoundary) && nameWords.length > 0) {
          const itemName = cleanProductName(nameWords);
          if (itemName) {
            if (treatAsTotalPrice) {
              const subtotal = Math.round(rateToken.value * 100) / 100;
              items.push({
                name: itemName,
                quantity: qtyToken.value,
                unit: unitToken.raw,
                rate: rateToken.value,
                subtotal,
                formattedLine: `${itemName} (${qtyToken.raw} ${unitToken.raw}) = ${formatAmount(subtotal)}`,
              });
            } else {
              const conv = convertQtyForRateUnit(qtyToken.value, unitToken.raw, rateUnit);
              items.push(
                buildLineItem(
                  itemName,
                  qtyToken.value,
                  qtyToken.raw,
                  conv.displayUnit,
                  rateToken.value,
                  conv.effectiveQty
                )
              );
            }
            nameWords = [];
            i = k;
            continue;
          }
        }
      }
    }

    // ------------------------------------------------------------------
    // PATTERN D (Unitless rate):
    // e.g. "কলম ৩ ১৫ করে" or "সাবান ২ * ৩৫ করে"
    // ------------------------------------------------------------------
    if (t.kind === 'num') {
      const qtyToken = t;
      let j = i + 1;
      let hasMul = false;
      if (j < tokens.length && tokens[j].kind === 'mul') {
        hasMul = true;
        j++;
      }
      if (j < tokens.length && tokens[j].kind === 'num') {
        const rateToken = tokens[j] as { kind: 'num'; value: number; raw: string };
        let k = j + 1;
        let hasRateSignal = hasMul;
        if (k < tokens.length && tokens[k].kind === 'currency') {
          k++;
        }
        if (k < tokens.length && tokens[k].kind === 'rateEnd') {
          hasRateSignal = true;
          k++;
        }
        if (hasRateSignal && nameWords.length > 0) {
          const itemName = cleanProductName(nameWords);
          if (itemName) {
            items.push(
              buildLineItem(itemName, qtyToken.value, qtyToken.raw, '', rateToken.value)
            );
            nameWords = [];
            i = k;
            continue;
          }
        }
      }
    }

    // ------------------------------------------------------------------
    // PATTERN E (Lump-sum single price):
    // e.g. "সুপার গ্লু ২৫ টাকা" / "লবণ ৩৫ টাকার" / "৫০ টাকার আটা"
    // ------------------------------------------------------------------
    if (
      t.kind === 'num' &&
      i + 1 < tokens.length &&
      tokens[i + 1].kind === 'currency'
    ) {
      const priceToken = t;
      const currTok = tokens[i + 1] as { kind: 'currency'; isTotalOnly: boolean };
      const afterCurr = i + 2;
      const nextIsRateEnd =
        afterCurr < tokens.length && tokens[afterCurr].kind === 'rateEnd';

      if (!nextIsRateEnd) {
        // Case E1: "<নাম> <দাম> টাকা/টাকার"
        if (nameWords.length > 0) {
          const itemName = cleanProductName(nameWords);
          if (itemName) {
            const subtotal = Math.round(priceToken.value * 100) / 100;
            items.push({
              name: itemName,
              quantity: 1,
              unit: '',
              rate: subtotal,
              subtotal,
              formattedLine: `${itemName} = ${formatAmount(subtotal)}`,
            });
            nameWords = [];
            i = afterCurr;
            continue;
          }
        }

        // Case E2: "<দাম> টাকার <নাম>" (when nameWords is currently empty)
        if (currTok.isTotalOnly && nameWords.length === 0) {
          const inlineName: string[] = [];
          let p = afterCurr;
          while (p < tokens.length && tokens[p].kind === 'word' && inlineName.length < 4) {
            inlineName.push((tokens[p] as { kind: 'word'; raw: string }).raw);
            p++;
          }
          const itemName = cleanProductName(inlineName);
          if (itemName) {
            const subtotal = Math.round(priceToken.value * 100) / 100;
            items.push({
              name: itemName,
              quantity: 1,
              unit: '',
              rate: subtotal,
              subtotal,
              formattedLine: `${itemName} = ${formatAmount(subtotal)}`,
            });
            nameWords = [];
            i = p;
            continue;
          }
        }

        // Case E3: Orphan "<দাম> টাকা" at the very start before another item — discard it so it
        // doesn't poison the next item's name!
        if (nameWords.length === 0) {
          i = afterCurr;
          continue;
        }
      }
    }

    // ------------------------------------------------------------------
    // PATTERN F (Shorthand comma/newline list without saying "টাকা"):
    // e.g. "আলু ৫০, চিনি ৯৮, তেল ৬৮" or "আলু আটানব্বই, চিনি নিরানব্বই"
    // Only triggers on explicit separator OR at end of an existing multi-item list
    // so mid-sentence incomplete typing like "আলু ৫০" (before "টাকা করে") stays untouched.
    // ------------------------------------------------------------------
    if (
      t.kind === 'num' &&
      nameWords.length > 0 &&
      t.value > 0 &&
      (
        (i + 1 < tokens.length && tokens[i + 1].kind === 'sep') ||
        (i + 1 === tokens.length && items.length > 0)
      )
    ) {
      const itemName = cleanProductName(nameWords);
      if (itemName) {
        const subtotal = Math.round(t.value * 100) / 100;
        items.push({
          name: itemName,
          quantity: 1,
          unit: '',
          rate: subtotal,
          subtotal,
          formattedLine: `${itemName} = ${formatAmount(subtotal)}`,
        });
        nameWords = [];
        i += 1;
        continue;
      }
    }

    // Otherwise accumulate word/number as part of the product name (e.g. "7up" or "আটা")
    if (t.kind === 'word' || t.kind === 'num' || t.kind === 'unit') {
      nameWords.push(t.raw);
    }
    i++;
  }

  const totalExpense =
    Math.round(items.reduce((acc, item) => acc + item.subtotal, 0) * 100) / 100;

  const formattedText =
    items.length > 0
      ? [...items.map((it) => it.formattedLine), `মোট খরচ = ${formatAmount(totalExpense)} ৳`].join(
          '\n'
        )
      : '';

  return {
    items,
    totalExpense,
    formattedText,
    allTokensConsumed: items.length > 0 && cleanProductName(nameWords) === '',
    hasAnyWords: tokens.some((tok) => tok.kind !== 'sep'),
  };
}

/**
 * Parses natural spoken or typed Bengali/English shop entries across ALL common word orders,
 * including vowel/STT variations and spaceless/glued phrases.
 */
export function parseItemizedLedgerText(rawText: string): ItemizedCalculationResult {
  const { items, totalExpense, formattedText } = parseItemizedInternal(rawText);
  return { items, totalExpense, formattedText };
}

/**
 * Checks whether the final phrase currently in the box is a completed expense item
 * (so voice/keyboard auto-comma knows when to append ", " cleanly).
 */
export function analyzeLedgerTail(rawText: string): {
  hasTailText: boolean;
  isTailComplete: boolean;
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { hasTailText: false, isTailComplete: false };
  }
  const res = parseItemizedInternal(trimmed);
  return {
    hasTailText: res.hasAnyWords,
    isTailComplete: res.allTokensConsumed,
  };
}

/**
 * Cuts/removes ONLY the latest expense- or amount-centric clause/item from the product details text,
 * keeping all earlier items completely intact.
 * Handles comma/dāri/newline-separated items as well as non-delimited multi-item strings.
 */
export function cutLastLedgerExpenseClause(rawText: string): {
  nextText: string;
  removedClause: string;
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { nextText: '', removedClause: '' };
  }

  // Strip trailing separators and whitespaces first
  const stripped = trimmed.replace(/[,;।|\n\s]+$/, '');

  // 1. Delimiter-based splitting (comma, dāri, newline, semicolon, pipe)
  const lastSepMatch = /[,;।|\n](?!.*[,;।|\n])/s.exec(stripped);
  if (lastSepMatch && lastSepMatch.index !== undefined && lastSepMatch.index > 0) {
    const splitIndex = lastSepMatch.index;
    const remaining = stripped.slice(0, splitIndex).trim().replace(/[,;।|\s]+$/, '');
    const removed = stripped.slice(splitIndex + 1).trim();
    if (removed) {
      return { nextText: remaining, removedClause: removed };
    }
  }

  // 2. Multi-item parsing without delimiters (e.g. "আলু ৫০ টাকা চিনি ১০০ টাকা")
  const parsed = parseItemizedLedgerText(stripped);
  if (parsed.items.length > 1) {
    const lastItem = parsed.items[parsed.items.length - 1];
    if (lastItem.name) {
      const nameIdx = stripped.lastIndexOf(lastItem.name);
      if (nameIdx > 0) {
        const remaining = stripped.slice(0, nameIdx).trim().replace(/[,;।|\s]+$/, '');
        const removed = stripped.slice(nameIdx).trim();
        return { nextText: remaining, removedClause: removed };
      }
    }
  }

  // 3. Fallback: only one expense item or sentence in the box -> cut the whole item
  return { nextText: '', removedClause: stripped };
}
