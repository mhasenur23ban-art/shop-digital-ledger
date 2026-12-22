import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Check,
  Download,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  PenTool,
  Phone,
  Printer,
  Share2,
  X,
} from 'lucide-react';
import { Customer, LedgerEntry, Product } from '../types';
import {
  buildSmsHref,
  buildTodaySmsHref,
  createEntryId,
  downloadFile,
  formatAmount,
  formatDateTime,
  formatTimeOnly,
  isVoiceCloseAppCommand,
  normalizeDigits,
  parseSpokenNumber,
  prefixMatchText,
  TodaySmsItem,
} from '../utils/format';
import {
  analyzeLedgerTail,
  cutLastLedgerExpenseClause,
  parseItemizedLedgerText,
} from '../utils/itemCalculator';
import { isPureSpokenAmountPhrase } from '../utils/bengaliNumbers';
import { AiLedgerParseResult, parseLedgerWithGeminiAI } from '../utils/aiLedgerParser';
import { getEntriesForCustomer } from '../db/db';
import { SignaturePadModal } from './SignaturePadModal';
import { buildPrintableStatementHtml } from '../utils/statementHtml';
import { AppCloseButton } from './AppCloseButton';

interface LedgerScreenProps {
  customer: Customer;
  entries: LedgerEntry[];
  totalEntryCount?: number;
  hasMoreEntries?: boolean;
  onLoadMoreEntries?: () => Promise<void>;
  products: Product[];
  onBack: () => void;
  onSaveEntry: (entry: LedgerEntry, updatedCustomer: Customer) => Promise<void>;
  onCloseApp?: () => void;
  // Hands-free live voice dictation props (interim + final)
  voiceEnabled?: boolean;
  isListening?: boolean;
  onToggleVoice?: () => void;
  voiceLive?: { id: number; text: string; isFinal: boolean } | null;
}

type EditableLedgerField = 'product' | 'expense' | 'deposit' | 'comment';

const LiveDateTimeLabel: React.FC = () => {
  const [text, setText] = useState(() => formatDateTime(new Date()));
  useEffect(() => {
    const t = window.setInterval(() => setText(formatDateTime(new Date())), 1000);
    return () => window.clearInterval(t);
  }, []);
  return <>{text}</>;
};

const LiveTimeOnlyLabel: React.FC = () => {
  const [text, setText] = useState(() => formatTimeOnly(new Date()));
  useEffect(() => {
    const t = window.setInterval(() => setText(formatTimeOnly(new Date())), 1000);
    return () => window.clearInterval(t);
  }, []);
  return <>{text}</>;
};

/**
 * SCREEN 3: 7-COLUMN GRID LEDGER TABLE (GRAPH PAPER STYLE)
 * Locked chronological rows above + one active editable row at the bottom.
 */
export const LedgerScreen: React.FC<LedgerScreenProps> = ({
  customer,
  entries,
  totalEntryCount,
  hasMoreEntries = false,
  onLoadMoreEntries,
  products,
  onBack,
  onSaveEntry,
  onCloseApp,
  voiceEnabled = false,
  isListening = false,
  onToggleVoice,
  voiceLive = null,
}) => {
  // Active row state
  const [productDetails, setProductDetails] = useState('');
  const [expenseStr, setExpenseStr] = useState('');
  const [expenseTime, setExpenseTime] = useState('');
  const [depositStr, setDepositStr] = useState('');
  const [depositTime, setDepositTime] = useState('');
  const [comment, setComment] = useState('');
  const [signatureBase64, setSignatureBase64] = useState('');

  // UI state
  const [showProductMenu, setShowProductMenu] = useState(false);
  const [sigModalOpen, setSigModalOpen] = useState(false);
  const [printPreviewOpen, setPrintPreviewOpen] = useState(false);
  const [printNote, setPrintNote] = useState('');
  const [fullExportEntries, setFullExportEntries] = useState<LedgerEntry[] | null>(null);
  const [loadingFullExport, setLoadingFullExport] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [previewSig, setPreviewSig] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [activeField, setActiveField] = useState<EditableLedgerField>('product');

  const activeRowRef = useRef<HTMLTableRowElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const productInputRef = useRef<HTMLTextAreaElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const justSelectedValueRef = useRef<string | null>(null);
  const [popupStyle, setPopupStyle] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
  } | null>(null);

  const lastDictationIdRef = useRef<number>(0);
  const lastVoiceCmdAtRef = useRef<number>(0);
  const lastVoiceCmdTextRef = useRef<string>('');
  const activeFieldRef = useRef<EditableLedgerField>('product');
  const baseTextRef = useRef<string | null>(null);
  const productDetailsRef = useRef<string>(productDetails);
  const depositStrRef = useRef<string>(depositStr);
  const commentRef = useRef<string>(comment);
  const smsLinkRef = useRef<HTMLAnchorElement | null>(null);
  const smsHrefRef = useRef<string>('');

  useEffect(() => {
    productDetailsRef.current = productDetails;
  }, [productDetails]);

  useEffect(() => {
    depositStrRef.current = depositStr;
  }, [depositStr]);

  useEffect(() => {
    commentRef.current = comment;
  }, [comment]);

  const setFocusedField = (field: EditableLedgerField) => {
    activeFieldRef.current = field;
    setActiveField(field);
    baseTextRef.current = null;
  };

  // Focus the product input on the very next paint frame when opening a customer's ledger
  useEffect(() => {
    activeFieldRef.current = 'product';
    setActiveField('product');
    baseTextRef.current = null;
    const raf = requestAnimationFrame(() => {
      productInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [customer.id]);

  const handleSaveRef = useRef<(overrideProductDetails?: string) => Promise<void> | void>(() => {});
  const onBackRef = useRef(onBack);
  useEffect(() => {
    onBackRef.current = onBack;
  }, [onBack]);

  // Instant live voice dictation (interim + final) + zero-wait Bengali shop commands
  useEffect(() => {
    if (!voiceLive || voiceLive.id === lastDictationIdRef.current) return;
    lastDictationIdRef.current = voiceLive.id;
    const spoken = voiceLive.text.trim();
    if (!spoken) return;

    const cleanedCmd = spoken.replace(/[।.,!?]+$/g, '').trim();
    const nowMs = Date.now();

    const extractPureAmount = (rawPhrase: string): string | null => {
      if (!isPureSpokenAmountPhrase(rawPhrase)) return null;
      const cleaned = rawPhrase
        .replace(/^(?:নগদ|মোট)\s+/i, '')
        .replace(/\s*(?:দিয়েছে|দিয়েছে|দিল|দিলো|নগদ|হলো|হল)$/i, '')
        .trim();
      return parseSpokenNumber(cleaned);
    };

    const restoreBeforeCommand = (): string => {
      if (baseTextRef.current !== null) {
        const restored = baseTextRef.current;
        if (productDetailsRef.current.trim() !== restored) {
          setProductDetails(restored);
        }
        baseTextRef.current = null;
        return restored;
      }
      return productDetailsRef.current.trim();
    };

    // Hold interim standalone command-prefix words (e.g. "হিসাব", "সেভ", "জমা", "মেসেজ", "ক্রস") so they never flash
    // into productDetails or get saved before the rest of the command arrives 80ms later.
    if (
      !voiceLive.isFinal &&
      /^(?:হিসাব|হিসাব\s*সেভ|সেভ|ফিরে|ব্যাক|হোমে|জমা|নগদ|নগদ\s*জমা|মন্তব্য|খরচ|সব|সব\s*মুছো|মুছে|পরিষ্কার|ক্লিয়ার|মেসেজ|বার্তা|এসএমএস|ক্রস|ক্লোজ|এক্স)$/i.test(
        cleanedCmd
      )
    ) {
      return;
    }

    // Deduplicate only the exact same command across interim+final; never block subsequent products
    const isDuplicateCmd = (): boolean =>
      lastVoiceCmdTextRef.current === cleanedCmd && nowMs - lastVoiceCmdAtRef.current < 850;
    const markExecutedCmd = () => {
      lastVoiceCmdAtRef.current = nowMs;
      lastVoiceCmdTextRef.current = cleanedCmd;
    };

    // Global Close App command: "ক্রস" / "ক্লোজ" / "অ্যাপ বন্ধ করো"
    if (isVoiceCloseAppCommand(cleanedCmd)) {
      if (isDuplicateCmd()) return;
      markExecutedCmd();
      restoreBeforeCommand();
      onCloseApp?.();
      return;
    }

    // Voice Cut command: "কাট" / "কাটো" / "কেটে দাও"
    // Refined per user request: cuts ONLY the latest expense/amount clause, keeping all earlier items intact!
    if (/^(?:কাট|কাটো|কাট\s*করো|কাট\s*কর|কেটে\s*দাও|কেটে\s*ফেলো|কাট\s*দে|কেটে\s*দে)$/i.test(cleanedCmd)) {
      if (isDuplicateCmd()) return;
      markExecutedCmd();

      const sourceText = baseTextRef.current !== null ? baseTextRef.current : productDetailsRef.current;
      const { nextText, removedClause } = cutLastLedgerExpenseClause(sourceText);

      baseTextRef.current = null;
      setProductDetails(nextText);
      productDetailsRef.current = nextText;
      setAiCalcState(null);
      setShowProductMenu(false);

      if (!expenseManuallyEditedRef.current) {
        const remainingCalc = parseItemizedLedgerText(nextText);
        if (remainingCalc.items.length > 0 && remainingCalc.totalExpense > 0) {
          const nextExpense = String(remainingCalc.totalExpense);
          lastAutoExpenseRef.current = nextExpense;
          setExpenseStr(nextExpense);
          setExpenseTime(formatTimeOnly(new Date()));
        } else {
          lastAutoExpenseRef.current = '';
          setExpenseStr('');
          setExpenseTime('');
        }
      }

      const feedbackMsg = removedClause
        ? `শেষের "${removedClause}" কেটে ফেলা হয়েছে`
        : 'বিবরণীর লেখা কেটে ফেলা হয়েছে';
      setFeedback({ type: 'ok', text: feedbackMsg });
      requestAnimationFrame(() => productInputRef.current?.focus());
      return;
    }

    // Voice Send SMS command: "মেসেজ দে" / "মেসেজ দাও" / "বার্তা দে" / "মেসেজ পাঠান"
    if (
      /^(?:মেসেজ\s*(?:দে|দাও|পাঠাও|পাঠান|সেন্ড(?:\s*করো)?)|বার্তা\s*(?:দে|দাও|পাঠাও|পাঠান)|এসএমএস\s*(?:দে|দাও|পাঠাও|পাঠান))$/i.test(
        cleanedCmd
      )
    ) {
      if (isDuplicateCmd()) return;
      markExecutedCmd();
      restoreBeforeCommand();
      if (smsLinkRef.current) {
        smsLinkRef.current.click();
        setFeedback({ type: 'ok', text: 'মেসেজ পাঠানো হচ্ছে...' });
      } else if (smsHrefRef.current) {
        window.location.href = smsHrefRef.current;
        setFeedback({ type: 'ok', text: 'মেসেজ পাঠানো হচ্ছে...' });
      }
      return;
    }

    // 1. Zero-wait clear / save commands (voice navigation 'ব্যাক' removed per user request)
    if (/^(?:সব\s*মুছো|সব\s*মুছে\s*ফেলো|মুছে\s*ফেলো|পরিষ্কার\s*করো|ক্লিয়ার\s*করো)$/i.test(cleanedCmd)) {
      if (isDuplicateCmd()) return;
      markExecutedCmd();
      baseTextRef.current = null;
      lastAutoExpenseRef.current = '';
      expenseManuallyEditedRef.current = false;
      setProductDetails('');
      setExpenseStr('');
      setExpenseTime('');
      setDepositStr('');
      setDepositTime('');
      setComment('');
      setFeedback({ type: 'ok', text: 'চলতি ঘরের লেখা মুছে ফেলা হয়েছে।' });
      return;
    }

    if (/^(?:হিসাব\s*সেভ(?:\s*করো|\s*করুন)?|সেভ\s*করো|সেভ\s*করুন|হিসাব\s*সেভ|ওকে|ঠিক\s*আছে)$/i.test(cleanedCmd)) {
      if (isDuplicateCmd()) return;
      markExecutedCmd();
      const cleanDetails = restoreBeforeCommand();
      void handleSaveRef.current(cleanDetails);
      return;
    }

    // Handle trailing inline save command in one breath: e.g. "কলম ৫ টাকা করে একটা হিসাব সেভ করো"
    const inlineSaveMatch = /^(.+?)\s+(?:হিসাব\s*সেভ(?:\s*করো|\s*করুন)?|সেভ\s*করো|সেভ\s*করুন)$/i.exec(
      cleanedCmd
    );
    if (inlineSaveMatch && inlineSaveMatch[1].trim()) {
      if (isDuplicateCmd()) return;
      markExecutedCmd();
      const prefixPhrase = inlineSaveMatch[1].trim();
      const base =
        baseTextRef.current !== null
          ? baseTextRef.current
          : productDetailsRef.current.replace(/\s+$/g, '');
      baseTextRef.current = null;
      let combined = prefixPhrase;
      if (base) {
        if (/,\s*$/.test(base)) {
          combined = `${base} ${prefixPhrase}`;
        } else if (analyzeLedgerTail(base).isTailComplete) {
          combined = `${base}, ${prefixPhrase}`;
        } else {
          combined = `${base} ${prefixPhrase}`;
        }
      }
      setProductDetails(combined);
      void handleSaveRef.current(combined);
      return;
    }

    // Discard bare "হিসাব" / "সেভ" / "মেসেজ" / "বার্তা" / "এসএমএস" / "ক্রস" if emitted on silence without follow-up
    if (voiceLive.isFinal && /^(?:হিসাব|সেভ|ব্যাক|মেসেজ|বার্তা|এসএমএস|ক্রস|ক্লোজ|এক্স)$/i.test(cleanedCmd)) {
      baseTextRef.current = null;
      return;
    }

    // 2. Smart cross-field spoken deposit:
    // "জমা ৫০০", "নগদ জমা পাঁচশ", "৫০০ টাকা জমা", "৫০০ টাকা জমা দিয়েছে"
    const depositForward = /^(?:নগদ\s+)?জমা(?:\s+দিয়েছে|\s+দিয়েছে|\s+দিল|\s+দিলো)?\s+(.+)$/i.exec(cleanedCmd);
    const depositReverse = /^(?:নগদ\s+)?(.+?)\s+জমা(?:\s+(?:দিয়েছে|দিয়েছে|দিল|দিলো|নগদ|হলো|হল))?$/i.exec(
      cleanedCmd
    );
    const depositCandidate = depositForward?.[1] ?? depositReverse?.[1] ?? null;
    if (depositCandidate) {
      const parsedDep = extractPureAmount(depositCandidate);
      if (parsedDep !== null) {
        restoreBeforeCommand();
        const nowTime = formatTimeOnly(new Date());
        setDepositStr(parsedDep);
        setDepositTime(nowTime);
        setFeedback(null);
        return;
      }
    }

    // 3. Smart cross-field spoken expense: "খরচ ৫০০" or "৫০০ টাকা খরচ"
    const expenseForward = /^খরচ\s+(.+)$/i.exec(cleanedCmd);
    const expenseReverse = /^(.+?)\s+খরচ$/i.exec(cleanedCmd);
    const expenseCandidate = expenseForward?.[1] ?? expenseReverse?.[1] ?? null;
    if (expenseCandidate) {
      const parsedExp = extractPureAmount(expenseCandidate);
      if (parsedExp !== null) {
        restoreBeforeCommand();
        expenseManuallyEditedRef.current = true;
        const nowTime = formatTimeOnly(new Date());
        setExpenseStr(parsedExp);
        setExpenseTime(nowTime);
        setFeedback(null);
        return;
      }
    }

    // 4. Smart cross-field spoken comment: e.g. "মন্তব্য আগামী সপ্তাহে দিবে"
    const commentCmd = /^মন্তব্য\s+(.+)$/i.exec(cleanedCmd);
    if (commentCmd) {
      restoreBeforeCommand();
      setComment(commentCmd[1].trim());
      setFeedback(null);
      return;
    }

    const field = activeFieldRef.current;

    if (field === 'expense' || field === 'deposit') {
      const parsed = parseSpokenNumber(spoken);
      if (parsed !== null) {
        const nowTime = formatTimeOnly(new Date());
        if (field === 'expense') {
          expenseManuallyEditedRef.current = true;
          setExpenseStr(parsed);
          setExpenseTime(nowTime);
        } else {
          setDepositStr(parsed);
          setDepositTime(nowTime);
        }
        setFeedback(null);
      }
      if (voiceLive.isFinal) {
        baseTextRef.current = null;
      }
      return;
    }

    if (field === 'comment') {
      if (baseTextRef.current === null) {
        baseTextRef.current = commentRef.current.trim();
      }
      const next = baseTextRef.current ? `${baseTextRef.current} ${spoken}` : spoken;
      setComment(next);
      setFeedback(null);
      if (voiceLive.isFinal) {
        baseTextRef.current = null;
      }
      return;
    }

    // Default: product details ("তারিখ ও বিবরণ")
    // Smart continuation + auto-comma:
    // - If user paused mid-item (e.g. "পচা সাবান তিনটে" -> "পনেরো টাকা"), join with space so it completes cleanly.
    // - If the previous item already completed (or ends with comma), join after ", ".
    // - When this utterance finalizes a completed expense item, automatically append ", " for the next item!
    if (baseTextRef.current === null) {
      baseTextRef.current = productDetailsRef.current.replace(/\s+$/g, '');
    }
    const base = baseTextRef.current;
    const isRateModifier =
      /^(?:করে|কোরে|কইরা|কইরে|দরে|দর|দামে|প্রতি|পার|কেজি|লিটার|পিস|টা|টি|হালি|ডজন|টাকা|টাকার)$/i.test(
        cleanedCmd
      );

    let next: string;
    if (!base) {
      next = spoken;
    } else if (isRateModifier) {
      next = `${base.replace(/,\s*$/, '')} ${spoken}`;
    } else if (/,\s*$/.test(base)) {
      next = `${base} ${spoken}`;
    } else if (analyzeLedgerTail(base).isTailComplete) {
      next = `${base}, ${spoken}`;
    } else {
      next = `${base} ${spoken}`;
    }

    if (voiceLive.isFinal && !/,\s*$/.test(next) && analyzeLedgerTail(next).isTailComplete) {
      next = `${next}, `;
    }

    justSelectedValueRef.current = String(next.split(',').length);
    setProductDetails(next);
    setShowProductMenu(false);
    setFeedback(null);
    if (voiceLive.isFinal) {
      baseTextRef.current = null;
    }
  }, [voiceLive]);

  // Col 2: auto-carried forward from the latest row's Col 5 Total
  const previousBalance = useMemo(() => {
    if (entries.length > 0) {
      return entries[entries.length - 1].totalBalance;
    }
    return totalEntryCount && totalEntryCount > 0 ? customer.currentBalance : 0;
  }, [entries, totalEntryCount, customer.currentBalance]);

  // Real-time itemized calculation: 0ms local offline engine + automatic Gemini 4 Hydrogen AI upgrade online
  const localCalc = useMemo(() => parseItemizedLedgerText(productDetails), [productDetails]);
  const [aiCalcState, setAiCalcState] = useState<{
    sourceText: string;
    result: AiLedgerParseResult;
  } | null>(null);
  const productHints = useMemo(
    () => products.slice(0, 35).map((p) => p.name).filter(Boolean),
    [products]
  );

  // Automatic debounced Gemini 4 Hydrogen AI analysis when online (understands messy speech, typos, glued words)
  useEffect(() => {
    const trimmed = productDetails.trim();
    if (!trimmed || trimmed.length < 3) {
      setAiCalcState(null);
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return;
    }
    // Skip redundant AI call if we already have AI result for this exact text (with or without trailing comma)
    const cleanedKey = trimmed.replace(/,\s*$/, '').trim();
    if (
      aiCalcState &&
      (aiCalcState.sourceText === trimmed || aiCalcState.sourceText === cleanedKey)
    ) {
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void parseLedgerWithGeminiAI({
        text: trimmed,
        productHints,
        signal: controller.signal,
      })
        .then((aiResult) => {
          if (controller.signal.aborted) return;
          if (productDetailsRef.current.trim() !== trimmed) return;

          setAiCalcState({ sourceText: trimmed, result: aiResult });

          if (aiResult.command === 'clear') {
            baseTextRef.current = null;
            lastAutoExpenseRef.current = '';
            expenseManuallyEditedRef.current = false;
            setProductDetails('');
            setExpenseStr('');
            setExpenseTime('');
            setDepositStr('');
            setDepositTime('');
            setComment('');
            setAiCalcState(null);
            return;
          }

          // Voice 'back' navigation intentionally disabled per user preference
          if (aiResult.command === 'back') {
            return;
          }

          if (aiResult.depositAmount > 0 && depositStrRef.current === '') {
            setDepositStr(String(aiResult.depositAmount));
            setDepositTime(formatTimeOnly(new Date()));
          }
          if (aiResult.comment && commentRef.current.trim() === '') {
            setComment(aiResult.comment);
          }

          if (aiResult.command === 'save') {
            const cleanForSave = aiResult.cleanedText || trimmed;
            void handleSaveRef.current(cleanForSave);
            return;
          }

          // Automatically place trailing comma when Gemini AI confirms the entered expenses are complete
          if (
            aiResult.items.length > 0 &&
            aiResult.cleanedText.trim().endsWith(',') &&
            !/[,;\n।]\s*$/.test(productDetailsRef.current) &&
            baseTextRef.current === null
          ) {
            const withComma = `${trimmed}, `;
            setAiCalcState({ sourceText: trimmed, result: aiResult });
            setProductDetails(withComma);
          }
        })
        .catch(() => {
          // Silently retain 0ms local calculation if offline or network interrupted
        });
    }, 200);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [productDetails, productHints, aiCalcState]);

  const itemizedCalc = useMemo(() => {
    const trimmed = productDetails.trim();
    const cleanedKey = trimmed.replace(/,\s*$/, '').trim();
    if (
      aiCalcState &&
      (aiCalcState.sourceText === trimmed || aiCalcState.sourceText === cleanedKey) &&
      aiCalcState.result.items.length > 0
    ) {
      return aiCalcState.result;
    }
    return localCalc;
  }, [aiCalcState, localCalc, productDetails]);

  const lastAutoExpenseRef = useRef<string>('');
  const expenseManuallyEditedRef = useRef<boolean>(false);

  // Sync calculated total automatically into Col 3 (আজকের খরচ) as items are spoken/typed
  useEffect(() => {
    if (itemizedCalc.items.length > 0 && itemizedCalc.totalExpense > 0) {
      const nextStr = String(itemizedCalc.totalExpense);
      if (!expenseManuallyEditedRef.current || lastAutoExpenseRef.current !== nextStr) {
        expenseManuallyEditedRef.current = false;
        lastAutoExpenseRef.current = nextStr;
        const nowTime = formatTimeOnly(new Date());
        setExpenseStr(nextStr);
        setExpenseTime(nowTime);
      }
    } else if (lastAutoExpenseRef.current !== '' && !expenseManuallyEditedRef.current) {
      lastAutoExpenseRef.current = '';
      setExpenseStr('');
      setExpenseTime('');
    }
  }, [itemizedCalc.items.length, itemizedCalc.totalExpense]);

  const expenseAmount = Number(expenseStr) || 0;
  const depositAmount = Number(depositStr) || 0;

  // Col 5: real-time auto-calculator (Col 2 + Col 3) - Col 4
  const totalBalance = previousBalance + expenseAmount - depositAmount;

  const updatePopupPosition = useCallback(() => {
    const el = productInputRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < 210 && rect.top > 180;
    const width = Math.max(rect.width, 220);
    const maxLeft = Math.max(8, window.innerWidth - width - 8);
    const left = Math.min(Math.max(8, rect.left), maxLeft);

    if (openUp) {
      setPopupStyle({
        bottom: window.innerHeight - rect.top + 6,
        left,
        width,
      });
    } else {
      setPopupStyle({
        top: rect.bottom + 6,
        left,
        width,
      });
    }
  }, []);

  // Keep floating popup anchored on scroll/resize while visible
  useEffect(() => {
    if (!showProductMenu) return;
    updatePopupPosition();
    const onMove = () => updatePopupPosition();
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [showProductMenu, updatePopupPosition, productDetails]);

  // Close product autocomplete popup on outside click/tap
  useEffect(() => {
    const handleOutside = (e: PointerEvent) => {
      const target = e.target as Node;
      const inWrapper = dropdownRef.current?.contains(target);
      const inPopup = popupRef.current?.contains(target);
      if (!inWrapper && !inPopup) {
        setShowProductMenu(false);
      }
    };
    document.addEventListener('pointerdown', handleOutside);
    return () => document.removeEventListener('pointerdown', handleOutside);
  }, []);

  // Clear cached full export when customer or newest entry changes
  const latestEntryId = entries.length > 0 ? entries[entries.length - 1].id : '';
  useEffect(() => {
    setFullExportEntries(null);
  }, [customer.id, latestEntryId]);

  // Snap active row into view immediately on opening or when a NEW entry is saved at the bottom
  useEffect(() => {
    if (latestEntryId) {
      activeRowRef.current?.scrollIntoView({ behavior: 'auto', block: 'nearest' });
    }
  }, [customer.id, latestEntryId]);

  // Prefix autocomplete against saved products (matches text after the last comma)
  const currentToken = useMemo(() => {
    const parts = productDetails.split(',');
    return parts[parts.length - 1].trim();
  }, [productDetails]);

  const productSuggestions = useMemo(() => {
    if (!products.length) return [];
    if (!currentToken) return [];
    const lowerToken = currentToken.toLowerCase();
    return products
      .filter(
        (p) =>
          p.name.trim().toLowerCase().startsWith(lowerToken) ||
          prefixMatchText(p.name, currentToken)
      )
      .slice(0, 12);
  }, [products, currentToken]);

  const handleSelectProduct = (prod: Product) => {
    const parts = productDetails.split(',');
    parts[parts.length - 1] = ` ${prod.name}`;
    const joined = parts
      .map((s) => s.trim())
      .filter(Boolean)
      .join(', ');

    // Keep suggestions suppressed while the user freely edits this chosen item
    // (e.g. changing "৩ কেজি" to "৪ কেজি") until they clear it, type ",", or Save
    justSelectedValueRef.current = String(parts.length);
    baseTextRef.current = null;
    setProductDetails(joined);
    setShowProductMenu(false);

    // If expense input is still empty and product has default price, suggest it neatly
    if (!expenseStr && prod.defaultPrice > 0) {
      setExpenseStr(String(prod.defaultPrice));
      setExpenseTime(formatTimeOnly(new Date()));
    }

    // Keep the field immediately focused & editable with cursor at the end
    requestAnimationFrame(() => {
      const el = productInputRef.current;
      if (el) {
        el.focus();
        const pos = joined.length;
        try {
          el.setSelectionRange(pos, pos);
        } catch {
          // Ignore if selection API is unavailable
        }
      }
    });
  };

  const handleExpenseChange = (val: string) => {
    expenseManuallyEditedRef.current = true;
    setExpenseStr(val);
    const nowTime = formatTimeOnly(new Date());
    setExpenseTime(val ? nowTime : '');
    setFeedback(null);
  };

  const handleDepositChange = (val: string) => {
    setDepositStr(val);
    const nowTime = formatTimeOnly(new Date());
    setDepositTime(val ? nowTime : '');
    setFeedback(null);
  };

  const handleApplyFormattedDetails = () => {
    if (itemizedCalc.items.length === 0) return;
    baseTextRef.current = null;
    justSelectedValueRef.current = String(itemizedCalc.formattedText.split(',').length);
    setProductDetails(itemizedCalc.formattedText);
    setShowProductMenu(false);
  };

  const handleSave = async (overrideProductDetails?: string) => {
    const hasOverride = typeof overrideProductDetails === 'string';
    const rawDetails = (hasOverride ? overrideProductDetails : productDetails).trim();
    const cleanedKey = rawDetails.replace(/,\s*$/, '').trim();
    let effectiveCalc = hasOverride ? parseItemizedLedgerText(rawDetails) : itemizedCalc;
    let effectiveDeposit = depositAmount;
    let effectiveComment = comment.trim();

    // If online and local parser left anything unparsed (e.g. user hit Save right after speaking),
    // let Gemini 4 Hydrogen resolve messy speech/math before locking the ledger entry.
    const hasFreshAi =
      aiCalcState &&
      (aiCalcState.sourceText === rawDetails || aiCalcState.sourceText === cleanedKey) &&
      aiCalcState.result.items.length > 0;

    if (
      !hasFreshAi &&
      rawDetails.length >= 3 &&
      typeof navigator !== 'undefined' &&
      navigator.onLine &&
      (effectiveCalc.items.length === 0 || !analyzeLedgerTail(rawDetails).isTailComplete)
    ) {
      try {
        const aiResult = await parseLedgerWithGeminiAI({
          text: rawDetails,
          productHints,
          timeoutMs: 1500,
        });
        if (aiResult.items.length > 0) {
          effectiveCalc = aiResult;
        }
        if (effectiveDeposit === 0 && aiResult.depositAmount > 0) {
          effectiveDeposit = aiResult.depositAmount;
        }
        if (!effectiveComment && aiResult.comment) {
          effectiveComment = aiResult.comment;
        }
      } catch {
        // Proceed smoothly with local calculation if AI request times out or fails
      }
    }

    const finalDetails =
      effectiveCalc.items.length > 0 ? effectiveCalc.formattedText : rawDetails;
    const finalExpense =
      expenseManuallyEditedRef.current && expenseAmount !== 0
        ? expenseAmount
        : effectiveCalc.items.length > 0
          ? effectiveCalc.totalExpense
          : expenseAmount;
    const finalTotalBalance = previousBalance + finalExpense - effectiveDeposit;

    const hasContent =
      finalExpense !== 0 ||
      effectiveDeposit !== 0 ||
      finalDetails !== '' ||
      effectiveComment !== '' ||
      signatureBase64 !== '';

    if (!hasContent) {
      setFeedback({ type: 'err', text: 'খরচ, জমা বা বিবরণ লিখুন।' });
      return;
    }

    setSaving(true);
    setFeedback(null);

    try {
      const now = new Date();
      const lockedDateTime = formatDateTime(now);
      const lockedTime = formatTimeOnly(now);

      const newEntry: LedgerEntry = {
        id: createEntryId(),
        customerId: customer.id,
        customerName: customer.name,
        dateTime: lockedDateTime,
        createdAtMs: now.getTime(),
        productDetails: finalDetails,
        previousBalance,
        expenseAmount: finalExpense,
        expenseTime: finalExpense !== 0 ? expenseTime || lockedTime : '',
        depositAmount: effectiveDeposit,
        depositTime: effectiveDeposit !== 0 ? depositTime || lockedTime : '',
        totalBalance: finalTotalBalance,
        totalTime: lockedTime,
        comment: effectiveComment,
        signatureBase64,
        updatedAt: now.toISOString(),
        synced: false,
      };

      const updatedCustomer: Customer = {
        ...customer,
        currentBalance: finalTotalBalance,
        updatedAt: now.toISOString(),
        synced: false,
      };

      await onSaveEntry(newEntry, updatedCustomer);

      // Reset active row for next date/transaction
      justSelectedValueRef.current = null;
      baseTextRef.current = null;
      lastAutoExpenseRef.current = '';
      expenseManuallyEditedRef.current = false;
      activeFieldRef.current = 'product';
      setActiveField('product');
      setShowProductMenu(false);
      setAiCalcState(null);
      setProductDetails('');
      setExpenseStr('');
      setExpenseTime('');
      setDepositStr('');
      setDepositTime('');
      setComment('');
      setSignatureBase64('');
      setFeedback({ type: 'ok', text: 'হিসাব সেভ ও লক করা হয়েছে।' });
      setTimeout(() => setFeedback(null), 2600);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'হিসাব সেভ করা যায়নি।',
      });
    } finally {
      setSaving(false);
    }
  };

  handleSaveRef.current = handleSave;

  // Native SIM SMS link — includes ALL transactions of TODAY up to the moment of sending
  const smsHref = useMemo(() => {
    const nowDateTime = formatDateTime(new Date());
    const todayDateStr = nowDateTime.slice(0, 10);
    const todaySaved: TodaySmsItem[] = entries
      .filter((row) => row.dateTime.slice(0, 10) === todayDateStr)
      .map((row) => ({
        dateTime: row.dateTime,
        productDetails: row.productDetails,
        previousBalance: row.previousBalance,
        expenseAmount: row.expenseAmount,
        depositAmount: row.depositAmount,
        totalBalance: row.totalBalance,
      }));

    const activeDetails =
      itemizedCalc.items.length > 0 ? itemizedCalc.formattedText : productDetails.trim();
    const activeHasData =
      expenseAmount !== 0 || depositAmount !== 0 || activeDetails !== '';

    const combinedToday: TodaySmsItem[] = activeHasData
      ? [
          ...todaySaved,
          {
            dateTime: nowDateTime,
            productDetails: activeDetails,
            previousBalance,
            expenseAmount,
            depositAmount,
            totalBalance,
          },
        ]
      : todaySaved;

    if (combinedToday.length > 0) {
      return buildTodaySmsHref({
        phone: customer.phone,
        customerName: customer.name,
        todayDateStr,
        items: combinedToday,
      });
    }

    // Fallback when no transaction exists today yet and active row is empty
    if (entries.length > 0) {
      const last = entries[entries.length - 1];
      return buildSmsHref({
        phone: customer.phone,
        customerName: customer.name,
        previousBalance: last.previousBalance,
        expenseAmount: last.expenseAmount,
        depositAmount: last.depositAmount,
        totalBalance: last.totalBalance,
        productDetails: last.productDetails,
        dateTime: last.dateTime,
      });
    }

    return buildSmsHref({
      phone: customer.phone,
      customerName: customer.name,
      previousBalance,
      expenseAmount,
      depositAmount,
      totalBalance,
      productDetails: '',
      dateTime: nowDateTime,
    });
  }, [
    customer.phone,
    customer.name,
    entries,
    previousBalance,
    expenseAmount,
    depositAmount,
    totalBalance,
    productDetails,
    itemizedCalc,
  ]);

  useEffect(() => {
    smsHrefRef.current = smsHref;
  }, [smsHref]);

  // Load full history on demand ONLY when Print/Share/Full-SMS is requested
  const resolveFullEntries = useCallback(async (): Promise<LedgerEntry[]> => {
    if (!hasMoreEntries) return entries;
    if (fullExportEntries) return fullExportEntries;
    setLoadingFullExport(true);
    try {
      const all = await getEntriesForCustomer(customer.id, false);
      setFullExportEntries(all);
      return all;
    } finally {
      setLoadingFullExport(false);
    }
  }, [hasMoreEntries, entries, fullExportEntries, customer.id]);

  const activeHistoryRows = fullExportEntries ?? entries;

  // Full history totals for print & share statement
  const historySummary = useMemo(() => {
    let totalExp = 0;
    let totalDep = 0;
    for (const row of activeHistoryRows) {
      totalExp += Number(row.expenseAmount) || 0;
      totalDep += Number(row.depositAmount) || 0;
    }
    return {
      totalExp,
      totalDep,
      finalBalance:
        activeHistoryRows.length > 0
          ? activeHistoryRows[activeHistoryRows.length - 1].totalBalance
          : previousBalance,
    };
  }, [activeHistoryRows, previousBalance]);

  const formatHistoryTextFromRows = useCallback(
    (rows: LedgerEntry[]) => {
      let totalExp = 0;
      let totalDep = 0;
      for (const row of rows) {
        totalExp += Number(row.expenseAmount) || 0;
        totalDep += Number(row.depositAmount) || 0;
      }
      const finalBal = rows.length > 0 ? rows[rows.length - 1].totalBalance : previousBalance;

      const lines: string[] = [
        'দোকানের ডিজিটাল হিসাব খাতা — পূর্ণাঙ্গ হিসাব বিবরণী',
        `গ্রাহক: ${customer.name}`,
      ];
      if (customer.phone) lines.push(`ফোন: ${customer.phone}`);
      if (customer.addressNote) lines.push(`ঠিকানা: ${customer.addressNote}`);
      lines.push(`তারিখ: ${formatDateTime(new Date())}`);
      lines.push('────────────────────────');

      if (rows.length === 0) {
        lines.push('কোনো লেনদেন এখনো সংরক্ষিত নেই।');
      } else {
        rows.forEach((row, idx) => {
          lines.push(`${idx + 1}. ${row.dateTime} | ${row.productDetails || '—'}`);
          const nums = [
            `পূর্বের: ${formatAmount(row.previousBalance)}`,
            `খরচ: ${formatAmount(row.expenseAmount)}`,
            `জমা: ${formatAmount(row.depositAmount)}`,
            `মোট: ${formatAmount(row.totalBalance)} ৳`,
          ].join(' | ');
          lines.push(`   ${nums}`);
          if (row.comment) lines.push(`   মন্তব্য: ${row.comment}`);
        });
      }

      lines.push('────────────────────────');
      lines.push(`সর্বমোট খরচ: ${formatAmount(totalExp)} ৳`);
      lines.push(`সর্বমোট জমা: ${formatAmount(totalDep)} ৳`);
      lines.push(`বর্তমান মোট বাকি: ${formatAmount(finalBal)} ৳`);

      return lines.join('\n');
    },
    [customer, previousBalance]
  );

  const handleFullHistorySms = async () => {
    const rows = await resolveFullEntries();
    const cleanPhone = normalizeDigits(customer.phone).replace(/[^\d+]/g, '');
    const body = encodeURIComponent(formatHistoryTextFromRows(rows));
    const href = cleanPhone ? `sms:${cleanPhone}?body=${body}` : `sms:?body=${body}`;
    const a = document.createElement('a');
    a.href = href;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const fullHistorySmsHref = useMemo(() => {
    if (hasMoreEntries) return '';
    const cleanPhone = normalizeDigits(customer.phone).replace(/[^\d+]/g, '');
    const body = encodeURIComponent(formatHistoryTextFromRows(entries));
    return cleanPhone ? `sms:${cleanPhone}?body=${body}` : `sms:?body=${body}`;
  }, [hasMoreEntries, customer.phone, formatHistoryTextFromRows, entries]);

  const handlePrintHistory = () => {
    setPrintNote('');
    setPrintPreviewOpen(true);
    if (hasMoreEntries && !fullExportEntries) {
      void resolveFullEntries();
    }
  };

  const handleDownloadStatement = async () => {
    const rows = await resolveFullEntries();
    let totalExp = 0;
    let totalDep = 0;
    for (const r of rows) {
      totalExp += Number(r.expenseAmount) || 0;
      totalDep += Number(r.depositAmount) || 0;
    }
    const finalBalance = rows.length > 0 ? rows[rows.length - 1].totalBalance : previousBalance;
    const html = buildPrintableStatementHtml({
      customer,
      entries: rows,
      totalExp,
      totalDep,
      finalBalance,
    });
    const safeName = customer.name.replace(/[\\/:*?"<>|]/g, '_');
    downloadFile(
      html,
      `hisab-${safeName}-${new Date().toISOString().slice(0, 10)}.html`,
      'text/html;charset=utf-8'
    );
    setPrintNote('ফাইল ডাউনলোড হয়েছে! ফাইলটি ওপেন করে সহজেই প্রিন্ট বা PDF সেভ করুন।');
  };

  const handleShareHistory = async () => {
    const rows = await resolveFullEntries();
    const text = formatHistoryTextFromRows(rows);
    const title = `${customer.name} - পূর্ণাঙ্গ হিসাব`;

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, text });
        return;
      } catch (err) {
        // User canceled native share sheet — stay quiet
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }

    // Clipboard fallback when Web Share API is unavailable
    try {
      await navigator.clipboard.writeText(text);
      setFeedback({
        type: 'ok',
        text: 'পূর্ণাঙ্গ হিস্টরি কপি করা হয়েছে — WhatsApp/মেসেজে পেস্ট করে শেয়ার করুন।',
      });
      setTimeout(() => setFeedback(null), 3500);
    } catch {
      setFeedback({
        type: 'err',
        text: 'শেয়ার করা যায়নি। অনুগ্রহ করে প্রিন্ট অপশন ব্যবহার করুন।',
      });
      setTimeout(() => setFeedback(null), 3000);
    }
  };

  return (
    <div className="min-h-dvh w-full bg-white flex flex-col">
      {/* Minimal Top Bar: Back + Customer Name & Phone + Print/Share + Balance */}
      <header className="no-print sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-full items-center gap-2 sm:gap-3 px-2.5 py-2.5 sm:px-5 sm:py-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex h-9 sm:h-10 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 sm:px-3 text-xs sm:text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back</span>
          </button>

          <div className="min-w-0 flex-1">
            <h1 className="truncate text-sm sm:text-lg font-semibold text-slate-900">
              {customer.name}
            </h1>
            <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] sm:text-xs text-slate-500 tabular-nums">
              {customer.phone ? (
                <a
                  href={`tel:${normalizeDigits(customer.phone).replace(/[^\d+]/g, '')}`}
                  className="inline-flex items-center gap-1 truncate text-teal-700 hover:underline"
                  title="সরাসরি কল করুন"
                >
                  <Phone className="h-3 w-3 shrink-0" />
                  <span>{customer.phone}</span>
                </a>
              ) : (
                <span className="truncate">ফোন নম্বর নেই</span>
              )}
              {customer.addressNote && (
                <>
                  <span>•</span>
                  <span className="truncate">{customer.addressNote}</span>
                </>
              )}
            </div>
          </div>

          {/* Printer + Share + SMS + Current Due Balance */}
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            <button
              type="button"
              onClick={handlePrintHistory}
              title="পুরো হিস্টরি প্রিন্ট / PDF"
              aria-label="প্রিন্ট করুন"
              className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition-colors hover:border-slate-400 hover:bg-slate-50 active:scale-95 cursor-pointer"
            >
              <Printer className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={handleShareHistory}
              title="কাস্টমারের সাথে পুরো হিস্টরি শেয়ার করুন"
              aria-label="শেয়ার করুন"
              className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition-colors hover:border-slate-400 hover:bg-slate-50 active:scale-95 cursor-pointer"
            >
              <Share2 className="h-4 w-4" />
            </button>

            {hasMoreEntries ? (
              <button
                type="button"
                onClick={() => void handleFullHistorySms()}
                title="পুরো হিস্টরি মেসেজে পাঠান"
                aria-label="মেসেজ পাঠান"
                className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-emerald-700 transition-colors hover:border-emerald-400 hover:bg-emerald-50 active:scale-95 cursor-pointer"
              >
                <MessageSquare className="h-4 w-4" />
              </button>
            ) : (
              <a
                href={fullHistorySmsHref}
                title="পুরো হিস্টরি মেসেজে পাঠান"
                aria-label="মেসেজ পাঠান"
                className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-emerald-700 transition-colors hover:border-emerald-400 hover:bg-emerald-50 active:scale-95 cursor-pointer"
              >
                <MessageSquare className="h-4 w-4" />
              </a>
            )}

            <div className="pl-1 text-right">
              <div className="text-[10px] leading-tight font-medium text-slate-400">
                বর্তমান বাকি
              </div>
              <div
                className={`text-sm sm:text-base font-bold leading-tight tabular-nums ${
                  previousBalance > 0
                    ? 'text-rose-600'
                    : previousBalance < 0
                      ? 'text-emerald-700'
                      : 'text-slate-800'
                }`}
              >
                {formatAmount(previousBalance)} ৳
              </div>
            </div>

            {onCloseApp && <AppCloseButton variant="inline" onExit={onCloseApp} className="ml-0.5 sm:ml-1" />}
          </div>
        </div>
      </header>

      {/* 7-Column Graph Paper Ledger Table */}
      <main className="no-print flex-1 px-2 py-4 sm:px-5">
        <div className="ledger-scroll overflow-x-auto rounded-lg border border-slate-400 bg-white shadow-xs">
          <table className="ledger-table min-w-[920px] text-xs sm:text-sm">
            <thead>
              <tr className="text-slate-800">
                <th className="w-[24%] px-2.5 py-2.5 text-left font-semibold">
                  <div>১. তারিখ ও বিবরণ</div>
                  <div className="text-[10px] font-normal text-slate-500">Date &amp; Details</div>
                </th>
                <th className="w-[11%] px-2 py-2.5 text-right font-semibold">
                  <div>২. পূর্বের বাকি</div>
                  <div className="text-[10px] font-normal text-slate-500">Previous</div>
                </th>
                <th className="w-[12%] px-2 py-2.5 text-right font-semibold">
                  <div>৩. আজকের খরচ</div>
                  <div className="text-[10px] font-normal text-slate-500">Expense</div>
                </th>
                <th className="w-[12%] px-2 py-2.5 text-right font-semibold">
                  <div>৪. জমার পরিমাণ</div>
                  <div className="text-[10px] font-normal text-slate-500">Deposit</div>
                </th>
                <th className="w-[12%] px-2 py-2.5 text-right font-semibold">
                  <div>৫. মোট হিসাব</div>
                  <div className="text-[10px] font-normal text-slate-500">Total</div>
                </th>
                <th className="w-[15%] px-2.5 py-2.5 text-left font-semibold">
                  <div>৬. মন্তব্য</div>
                  <div className="text-[10px] font-normal text-slate-500">Comment</div>
                </th>
                <th className="w-[14%] px-2 py-2.5 text-center font-semibold">
                  <div>৭. সিগনেচার</div>
                  <div className="text-[10px] font-normal text-slate-500">Signature</div>
                </th>
              </tr>
            </thead>
            <tbody>
              {/* Load Older Rows Button when customer has large history */}
              {hasMoreEntries && onLoadMoreEntries && (
                <tr>
                  <td
                    colSpan={7}
                    className="bg-slate-50 px-3 py-2 text-center"
                  >
                    <button
                      type="button"
                      disabled={loadingOlder}
                      onClick={async () => {
                        setLoadingOlder(true);
                        try {
                          await onLoadMoreEntries();
                        } finally {
                          setLoadingOlder(false);
                        }
                      }}
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                    >
                      <span>
                        {loadingOlder
                          ? 'আগের হিসাব লোড হচ্ছে...'
                          : `আগের আরও হিসাব দেখুন (বর্তমানে সর্বশেষ ${entries.length}টি${
                              totalEntryCount && totalEntryCount > entries.length
                                ? ` / মোট ~${totalEntryCount}টি`
                                : ''
                            })`}
                      </span>
                    </button>
                  </td>
                </tr>
              )}

              {/* Saved & Locked Historical Rows */}
              {entries.map((row) => (
                <tr key={row.id} className="ledger-row-locked">
                  {/* Col 1: Date & Details (locked) */}
                  <td className="px-2.5 py-2">
                    <div className="flex items-start justify-between gap-1.5">
                      <span className="whitespace-pre-line text-sm text-slate-900 break-words leading-snug">
                        {row.productDetails || '—'}
                      </span>
                      <Lock
                        className="mt-0.5 h-3 w-3 shrink-0 text-slate-300"
                        aria-label="লক করা"
                      />
                    </div>
                    <div className="mt-1 font-mono text-[10px] text-slate-400 tabular-nums select-none">
                      {row.dateTime}
                    </div>
                  </td>

                  {/* Col 2: Previous Balance */}
                  <td className="px-2 py-2 text-right font-medium text-slate-700 tabular-nums">
                    {formatAmount(row.previousBalance)}
                  </td>

                  {/* Col 3: Expense + corner timestamp */}
                  <td className="relative px-2 pt-2 pb-5 text-right font-medium text-rose-700 tabular-nums">
                    <div>{row.expenseAmount ? formatAmount(row.expenseAmount) : '0'}</div>
                    {row.expenseTime && (
                      <span className="absolute right-1.5 bottom-1 font-mono text-[9px] text-slate-400">
                        {row.expenseTime}
                      </span>
                    )}
                  </td>

                  {/* Col 4: Deposit + corner timestamp */}
                  <td className="relative px-2 pt-2 pb-5 text-right font-medium text-emerald-700 tabular-nums">
                    <div>{row.depositAmount ? formatAmount(row.depositAmount) : '0'}</div>
                    {row.depositTime && (
                      <span className="absolute right-1.5 bottom-1 font-mono text-[9px] text-slate-400">
                        {row.depositTime}
                      </span>
                    )}
                  </td>

                  {/* Col 5: Total + timestamp */}
                  <td className="relative px-2 pt-2 pb-5 text-right font-semibold text-slate-900 tabular-nums">
                    <div>{formatAmount(row.totalBalance)}</div>
                    {row.totalTime && (
                      <span className="absolute right-1.5 bottom-1 font-mono text-[9px] text-slate-400">
                        {row.totalTime}
                      </span>
                    )}
                  </td>

                  {/* Col 6: Comment */}
                  <td className="px-2.5 py-2 text-slate-700 break-words leading-snug">
                    {row.comment || '—'}
                  </td>

                  {/* Col 7: Signature (read-only preview) */}
                  <td className="px-1.5 py-1.5 text-center align-middle">
                    {row.signatureBase64 ? (
                      <button
                        type="button"
                        onClick={() => setPreviewSig(row.signatureBase64)}
                        className="mx-auto block rounded border border-slate-200 bg-white p-0.5 hover:border-slate-400 cursor-pointer"
                        title="সিগনেচার বড় করে দেখুন"
                      >
                        <img
                          src={row.signatureBase64}
                          alt="স্বাক্ষর"
                          loading="lazy"
                          decoding="async"
                          className="h-9 w-24 object-contain"
                        />
                      </button>
                    ) : (
                      <span className="text-[11px] text-slate-300">—</span>
                    )}
                  </td>
                </tr>
              ))}

              {/* Active Editable Row for New Date / Transaction */}
              <tr ref={activeRowRef} className="ledger-row-active">
                {/* Col 1: Product prefix autocomplete + uneditable auto timestamp */}
                <td className="relative p-1.5">
                  <div ref={dropdownRef} className="relative">
                    <textarea
                      ref={productInputRef}
                      rows={Math.min(6, Math.max(3, productDetails.split('\n').length))}
                      lang="bn"
                      value={productDetails}
                      onFocus={() => {
                        setFocusedField('product');
                        const parts = productDetails.split(',');
                        const lastToken = parts[parts.length - 1].trim();
                        // Do not re-open suggestions while user is editing the item they just picked
                        if (justSelectedValueRef.current === String(parts.length)) {
                          return;
                        }
                        if (lastToken.length >= 1) {
                          updatePopupPosition();
                          setShowProductMenu(true);
                        }
                      }}
                      onChange={(e) => {
                        baseTextRef.current = null;
                        const prevVal = productDetails;
                        let val = e.target.value;
                        const atEnd =
                          e.target.selectionStart === val.length &&
                          e.target.selectionEnd === val.length;

                        // Support Android Gboard voice typing: heal rate modifiers after ", " and
                        // automatically insert ", " when a multi-char voice chunk finishes an expense.
                        if (atEnd && val.length > prevVal.length) {
                          const inserted = val.slice(prevVal.length);
                          if (
                            /,\s*(?:করে|কোরে|দরে|দর|কেজি|লিটার|পিস|টাকা)\s*$/.test(val) &&
                            inserted.trim().length >= 2
                          ) {
                            val = val.replace(/,\s*(করে|কোরে|দরে|দর|কেজি|লিটার|পিস|টাকা)\s*$/, ' $1');
                          }
                          if (
                            inserted.trim().length >= 4 &&
                            !/[,;\n।]\s*$/.test(val) &&
                            analyzeLedgerTail(val).isTailComplete
                          ) {
                            val = `${val.replace(/\s+$/, '')}, `;
                          }
                        }

                        setProductDetails(val);
                        const parts = val.split(',');
                        const lastToken = parts[parts.length - 1].trim();

                        // Re-enable suggestions once field is cleared or a new comma-separated item begins
                        if (val.trim() === '' || justSelectedValueRef.current !== String(parts.length)) {
                          justSelectedValueRef.current = null;
                        }

                        if (lastToken.length >= 1 && justSelectedValueRef.current === null) {
                          updatePopupPosition();
                          setShowProductMenu(true);
                        } else {
                          setShowProductMenu(false);
                        }
                        setFeedback(null);
                      }}
                      placeholder="পণ্যের বিবরণ লিখুন... (যেমন: আটা ৩ কেজি ৫৫ করে)"
                      autoComplete="off"
                      className={`w-full resize-none rounded border bg-white px-2 py-1.5 text-sm leading-snug text-slate-900 placeholder:text-slate-400 focus:outline-none ${
                        isListening && activeField === 'product'
                          ? 'border-emerald-500 ring-1 ring-emerald-400'
                          : 'border-slate-300 focus:border-slate-900'
                      }`}
                    />

                    {/* Real-Time Auto-Calculated Line-by-Line Breakdown */}
                    {itemizedCalc.items.length > 0 && (
                      <div className="mt-1.5 rounded border border-teal-200 bg-teal-50/70 px-2 py-1.5 text-[11px] leading-relaxed text-slate-800">
                        <div className="flex items-center justify-between gap-2 border-b border-teal-200/70 pb-1 mb-1">
                          <span className="font-semibold text-teal-800">অটো হিসাব</span>
                          <button
                            type="button"
                            onClick={handleApplyFormattedDetails}
                            className="text-[10px] font-semibold text-teal-700 underline underline-offset-2 hover:text-teal-900 cursor-pointer"
                          >
                            বক্সে সাজান
                          </button>
                        </div>
                        {itemizedCalc.items.map((item, idx) => (
                          <div key={`${item.name}-${idx}`} className="tabular-nums">
                            {item.formattedLine}
                          </div>
                        ))}
                        <div className="mt-1 border-t border-teal-200/80 pt-1 font-bold text-rose-700 tabular-nums">
                          মোট খরচ = {formatAmount(itemizedCalc.totalExpense)} ৳
                        </div>
                      </div>
                    )}
                    {showProductMenu &&
                      productSuggestions.length > 0 &&
                      popupStyle &&
                      createPortal(
                        <div
                          ref={popupRef}
                          style={{
                            position: 'fixed',
                            top: popupStyle.top,
                            bottom: popupStyle.bottom,
                            left: popupStyle.left,
                            width: popupStyle.width,
                          }}
                          className="z-[9999] max-h-52 overflow-y-auto rounded-xl border border-slate-300 bg-white shadow-2xl"
                        >
                          <div className="sticky top-0 flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-[10px] font-medium text-slate-500">
                            <span>সাজেশন ({productSuggestions.length})</span>
                            <button
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => setShowProductMenu(false)}
                              className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 cursor-pointer"
                              aria-label="বন্ধ করুন"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                          {productSuggestions.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => handleSelectProduct(p)}
                              className="flex w-full items-center justify-between gap-2 border-b border-slate-100 last:border-b-0 px-3 py-2.5 text-left text-sm hover:bg-teal-50 active:bg-teal-100 cursor-pointer"
                            >
                              <span className="font-medium text-slate-900">{p.name}</span>
                              {p.defaultPrice > 0 && (
                                <span className="shrink-0 tabular-nums text-xs text-slate-500">
                                  {formatAmount(p.defaultPrice)} ৳
                                </span>
                              )}
                            </button>
                          ))}
                        </div>,
                        document.body
                      )}
                  </div>
                  <div className="mt-1 px-0.5 font-mono text-[10px] text-slate-500 tabular-nums select-none">
                    <LiveDateTimeLabel />
                  </div>
                </td>

                {/* Col 2: Auto-carried Previous Balance (read-only) */}
                <td className="px-2 py-2.5 text-right font-semibold text-slate-700 tabular-nums">
                  {formatAmount(previousBalance)}
                </td>

                {/* Col 3: Today's Expense Amount + live corner timestamp */}
                <td className="relative p-1.5 pb-5">
                  <input
                    type="number"
                    lang="en"
                    dir="ltr"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    value={expenseStr}
                    onFocus={() => setFocusedField('expense')}
                    onChange={(e) => handleExpenseChange(e.target.value)}
                    placeholder="0"
                    className={`w-full rounded border bg-white px-2 py-1.5 text-right text-sm font-medium text-rose-700 placeholder:text-slate-300 focus:outline-none tabular-nums ${
                      isListening && activeField === 'expense'
                        ? 'border-emerald-500 ring-1 ring-emerald-400'
                        : 'border-slate-300 focus:border-slate-900'
                    }`}
                  />
                  <span className="absolute right-2 bottom-1 font-mono text-[9px] text-slate-400 tabular-nums select-none">
                    {expenseTime || '--:--:--'}
                  </span>
                </td>

                {/* Col 4: Deposit Amount + 1-tap full due shortcut + live corner timestamp */}
                <td className="relative p-1.5 pb-5">
                  <input
                    type="number"
                    lang="en"
                    dir="ltr"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    value={depositStr}
                    onFocus={() => setFocusedField('deposit')}
                    onChange={(e) => handleDepositChange(e.target.value)}
                    placeholder="0"
                    className={`w-full rounded border bg-white px-2 py-1.5 text-right text-sm font-medium text-emerald-700 placeholder:text-slate-300 focus:outline-none tabular-nums ${
                      isListening && activeField === 'deposit'
                        ? 'border-emerald-500 ring-1 ring-emerald-400'
                        : 'border-slate-300 focus:border-slate-900'
                    }`}
                  />
                  {previousBalance > 0 && depositStr === '' && (
                    <button
                      type="button"
                      onClick={() => handleDepositChange(String(previousBalance))}
                      className="mt-1 block w-full rounded border border-emerald-200 bg-emerald-50/70 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer tabular-nums"
                    >
                      পুরো বাকি ({formatAmount(previousBalance)}) জমা
                    </button>
                  )}
                  <span className="absolute right-2 bottom-1 font-mono text-[9px] text-slate-400 tabular-nums select-none">
                    {depositTime || '--:--:--'}
                  </span>
                </td>

                {/* Col 5: Real-time Total Calculation + live timestamp */}
                <td className="relative px-2 py-2.5 pb-5 text-right font-bold text-slate-900 tabular-nums">
                  <div
                    className={
                      totalBalance > 0
                        ? 'text-rose-700'
                        : totalBalance < 0
                          ? 'text-emerald-700'
                          : 'text-slate-900'
                    }
                  >
                    {formatAmount(totalBalance)}
                  </div>
                  <span className="absolute right-2 bottom-1 font-mono text-[9px] text-slate-400 tabular-nums select-none">
                    <LiveTimeOnlyLabel />
                  </span>
                </td>

                {/* Col 6: Comments (native Bengali input for Gboard voice typing) */}
                <td className="p-1.5">
                  <input
                    type="text"
                    lang="bn"
                    value={comment}
                    onFocus={() => setFocusedField('comment')}
                    onChange={(e) => {
                      baseTextRef.current = null;
                      setComment(e.target.value);
                    }}
                    placeholder="মন্তব্য..."
                    className={`w-full rounded border bg-white px-2 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none ${
                      isListening && activeField === 'comment'
                        ? 'border-emerald-500 ring-1 ring-emerald-400'
                        : 'border-slate-300 focus:border-slate-900'
                    }`}
                  />
                </td>

                {/* Col 7: Click to open Canvas Signature Pad */}
                <td className="p-1.5 text-center align-middle">
                  <button
                    type="button"
                    onClick={() => setSigModalOpen(true)}
                    className="mx-auto flex h-12 w-full min-w-[96px] items-center justify-center rounded border border-dashed border-slate-400 bg-white px-1 text-[11px] font-medium text-slate-500 transition-colors hover:border-slate-900 hover:text-slate-900 cursor-pointer"
                  >
                    {signatureBase64 ? (
                      <img
                        src={signatureBase64}
                        alt="স্বাক্ষর"
                        className="h-10 w-full object-contain"
                      />
                    ) : (
                      <span className="inline-flex items-center gap-1">
                        <PenTool className="h-3.5 w-3.5" />
                        <span>সাইন</span>
                      </span>
                    )}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Save & Send SMS Action Row */}
        <div className="mt-4 flex flex-wrap items-center gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="inline-flex flex-1 sm:flex-none items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-slate-900 px-4 sm:px-6 py-3 text-sm font-medium text-white shadow-xs transition-colors hover:bg-slate-800 disabled:opacity-50 active:scale-[0.99] cursor-pointer"
          >
            <Check className="h-4 w-4 shrink-0" />
            <span>{saving ? 'সেভ হচ্ছে...' : 'হিসাব সেভ করুন'}</span>
          </button>

          <a
            ref={smsLinkRef}
            href={smsHref}
            className="inline-flex flex-1 sm:flex-none items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-300 bg-white px-4 sm:px-6 py-3 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 active:scale-[0.99]"
          >
            <MessageSquare className="h-4 w-4 shrink-0 text-teal-700" />
            <span>মেসেজ পাঠান</span>
          </a>

          {onToggleVoice && (
            <button
              type="button"
              onClick={onToggleVoice}
              aria-label={isListening ? 'ভয়েস বন্ধ করুন' : 'ভয়েস চালু করুন'}
              title={isListening ? 'মুখে বললেই বিবরণ লিখছে' : 'ভয়েস চালু করুন'}
              className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition-colors cursor-pointer ${
                isListening
                  ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                  : voiceEnabled
                    ? 'border-amber-400 bg-amber-50 text-amber-700'
                    : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {isListening ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
            </button>
          )}

          {feedback && (
            <span
              className={`text-xs font-medium ${
                feedback.type === 'ok' ? 'text-emerald-700' : 'text-rose-600'
              }`}
            >
              {feedback.text}
            </span>
          )}
        </div>
      </main>

      {/* Smooth Touch Signature Pad Modal */}
      <SignaturePadModal
        isOpen={sigModalOpen}
        initialSignature={signatureBase64}
        customerName={customer.name}
        onClose={() => setSigModalOpen(false)}
        onSave={(png) => setSignatureBase64(png)}
      />

      {/* Read-only signature preview for locked rows */}
      {previewSig && (
        <div
          className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
          onClick={() => setPreviewSig(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2">
              <span className="text-sm font-semibold text-slate-900">সংরক্ষিত সিগনেচার</span>
              <button
                type="button"
                onClick={() => setPreviewSig(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="বন্ধ করুন"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <img
              src={previewSig}
              alt="সংরক্ষিত স্বাক্ষর"
              className="w-full rounded-lg border border-slate-200 bg-white"
            />
          </div>
        </div>
      )}

      {/* Printable Full Statement Preview Modal (Works on Mobile, Desktop, PWA & iframes) */}
      {printPreviewOpen && (
        <div
          className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-5 backdrop-blur-[2px]"
          onClick={() => setPrintPreviewOpen(false)}
        >
          <div
            className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div>
                <h2 className="text-sm sm:text-base font-semibold text-slate-900">
                  প্রিন্ট ও PDF প্রিভিউ — {customer.name}
                </h2>
                <p className="text-[11px] text-slate-500">
                  {loadingFullExport
                    ? 'সব লেনদেন লোড হচ্ছে...'
                    : `মোট ${activeHistoryRows.length}টি লেনদেন`}{' '}
                  • বর্তমান বাকি:{' '}
                  <strong className="text-rose-700 tabular-nums">
                    {formatAmount(historySummary.finalBalance)} ৳
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPrintPreviewOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                aria-label="বন্ধ করুন"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Action Buttons: PDF Download + Share only */}
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50 px-4 py-2.5">
              <button
                type="button"
                onClick={() => void handleDownloadStatement()}
                className="inline-flex flex-1 sm:flex-none items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
              >
                <Download className="h-4 w-4" />
                <span>PDF / ফাইল ডাউনলোড</span>
              </button>

              <button
                type="button"
                onClick={() => void handleShareHistory()}
                className="inline-flex flex-1 sm:flex-none items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-medium text-slate-800 hover:bg-slate-100 cursor-pointer"
              >
                <Share2 className="h-4 w-4 text-sky-700" />
                <span>শেয়ার</span>
              </button>
            </div>

            {printNote && (
              <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-[11px] font-medium text-amber-800">
                {printNote}
              </div>
            )}

            {/* Statement Preview Body (caps DOM preview to latest 250 rows while file download includes 100% of rows) */}
            <div className="flex-1 overflow-auto p-4 bg-white">
              <div className="mb-3 flex items-start justify-between gap-4 border-b-2 border-slate-900 pb-2">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    দোকানের ডিজিটাল হিসাব খাতা
                  </h3>
                  <p className="text-xs text-slate-700 mt-0.5">
                    গ্রাহক: <strong>{customer.name}</strong>
                    {customer.phone ? ` | ফোন: ${customer.phone}` : ''}
                  </p>
                  {customer.addressNote && (
                    <p className="text-[11px] text-slate-600">ঠিকানা: {customer.addressNote}</p>
                  )}
                </div>
                <div className="text-right text-[11px] tabular-nums">
                  <div className="text-slate-500">তারিখ: {formatDateTime(new Date())}</div>
                  <div className="mt-0.5 text-sm font-bold text-rose-700">
                    মোট বাকি: {formatAmount(historySummary.finalBalance)} ৳
                  </div>
                </div>
              </div>

              {activeHistoryRows.length > 250 && (
                <p className="mb-2 rounded-lg bg-slate-50 px-3 py-1.5 text-[11px] text-slate-600">
                  দ্রুত প্রিভিউর জন্য সর্বশেষ ২৫০টি সারি দেখানো হচ্ছে — ডাউনলোডে সম্পূর্ণ{' '}
                  {activeHistoryRows.length}টি লেনদেন থাকবে।
                </p>
              )}

              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-100 text-slate-800">
                      <th className="border border-slate-400 px-2 py-1.5 text-center w-8">#</th>
                      <th className="border border-slate-400 px-2 py-1.5 text-left">
                        তারিখ ও বিবরণ
                      </th>
                      <th className="border border-slate-400 px-2 py-1.5 text-right">
                        পূর্বের বাকি
                      </th>
                      <th className="border border-slate-400 px-2 py-1.5 text-right">খরচ</th>
                      <th className="border border-slate-400 px-2 py-1.5 text-right">জমা</th>
                      <th className="border border-slate-400 px-2 py-1.5 text-right">
                        মোট হিসাব
                      </th>
                      <th className="border border-slate-400 px-2 py-1.5 text-left">মন্তব্য</th>
                      <th className="border border-slate-400 px-2 py-1.5 text-center">সিগনেচার</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeHistoryRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={8}
                          className="border border-slate-300 py-8 text-center text-slate-400"
                        >
                          কোনো লেনদেন সংরক্ষিত নেই।
                        </td>
                      </tr>
                    ) : (
                      activeHistoryRows.slice(-250).map((row, idx, arr) => {
                        const startOffset = activeHistoryRows.length - arr.length;
                        return (
                          <tr key={`prev-${row.id}`}>
                            <td className="border border-slate-300 px-1.5 py-1.5 text-center tabular-nums">
                              {startOffset + idx + 1}
                            </td>
                            <td className="border border-slate-300 px-2 py-1.5">
                              <div className="whitespace-pre-line font-medium text-slate-900">
                                {row.productDetails || '—'}
                              </div>
                              <div className="font-mono text-[10px] text-slate-500">
                                {row.dateTime}
                              </div>
                            </td>
                            <td className="border border-slate-300 px-2 py-1.5 text-right tabular-nums">
                              {formatAmount(row.previousBalance)}
                            </td>
                            <td className="border border-slate-300 px-2 py-1.5 text-right text-rose-700 tabular-nums">
                              {formatAmount(row.expenseAmount)}
                            </td>
                            <td className="border border-slate-300 px-2 py-1.5 text-right text-emerald-700 tabular-nums">
                              {formatAmount(row.depositAmount)}
                            </td>
                            <td className="border border-slate-300 px-2 py-1.5 text-right font-bold tabular-nums">
                              {formatAmount(row.totalBalance)}
                            </td>
                            <td className="border border-slate-300 px-2 py-1.5">
                              {row.comment || '—'}
                            </td>
                            <td className="border border-slate-300 px-1.5 py-1 text-center">
                              {row.signatureBase64 ? (
                                <img
                                  src={row.signatureBase64}
                                  alt="স্বাক্ষর"
                                  loading="lazy"
                                  decoding="async"
                                  className="mx-auto h-7 max-w-[74px] object-contain"
                                />
                              ) : (
                                '—'
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <div className="mt-3 flex flex-wrap justify-end gap-5 border-t border-slate-300 pt-2 text-xs font-bold tabular-nums">
                <span>সর্বমোট খরচ: {formatAmount(historySummary.totalExp)} ৳</span>
                <span>সর্বমোট জমা: {formatAmount(historySummary.totalDep)} ৳</span>
                <span className="text-rose-700">
                  বর্তমান বাকি: {formatAmount(historySummary.finalBalance)} ৳
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
