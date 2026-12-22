import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const apiKey = process.env.GEMINI_API_KEY?.trim() || '';
const ai = apiKey
  ? new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

interface ParsedLedgerItem {
  name: string;
  quantity: number;
  unit: string;
  rate: number;
  isLumpSum: boolean;
  subtotal: number;
  formattedLine: string;
}

interface ParsedLedgerPayload {
  items: ParsedLedgerItem[];
  totalExpense: number;
  depositAmount: number;
  comment: string;
  cleanedText: string;
  command: 'none' | 'save' | 'back' | 'clear';
}

const SHOP_LEDGER_SYSTEM_INSTRUCTION = `You are a highly accurate Bangladeshi grocery & general store (মুদি দোকান) accounting and Bengali voice-to-text understanding engine.

Your job is to understand natural spoken or messy Bengali/Banglish shop ledger text (including Android speech-to-text typos, missing spaces, vowel/kar errors like আ-কার/এ-কার/ও-কার/ই-কার/উ-কার swapped or missing, completely spaceless multi-item sentences, merged words, and split lines) and convert it into accurate structured line items and amounts.

STRICT RULES FOR BANGLADESHI SHOP ACCOUNTING:
1. Complete Bengali 0–100 Number Words Mastery (NEVER misread or split these words into product names!):
   - 1–20: এক=1, দুই=2, তিন=3, চার=4, পাঁচ/পাচ=5, ছয়=6, সাত=7, আট=8, নয়=9, দশ=10, এগারো=11, বারো=12, তেরো=13, চৌদ্দ/চোদ্দ=14, পনেরো=15, ষোলো/সোলো=16, সতেরো=17, আঠারো=18, উনিশ/ঊনিশ=19, বিশ/কুড়ি=20.
   - 21–39: একুশ=21, বাইশ=22, তেইশ=23, চব্বিশ=24, পঁচিশ/পচিশ=25, ছাব্বিশ=26, সাতাশ=27, আটাশ/আঠাশ=28, ঊনত্রিশ/উনত্রিশ=29, ত্রিশ/তিরিশ=30, একত্রিশ=31, বত্রিশ=32, তেত্রিশ=33, চৌত্রিশ=34, পঁয়ত্রিশ=35, ছত্রিশ=36, সাঁইত্রিশ=37, আটত্রিশ=38, ঊনচল্লিশ=39.
   - 40–59: চল্লিশ=40, একচল্লিশ=41, বিয়াল্লিশ=42, তেতাল্লিশ=43, চুয়াল্লিশ=44, পঁয়তাল্লিশ=45, ছেচল্লিশ=46, সাতচল্লিশ=47, আটচল্লিশ=48, ঊনপঞ্চাশ=49, পঞ্চাশ/পঞ্চাস/পঞ্চোশ/পঞ্চোস=50, একান্ন=51, বায়ান্ন=52, তিপ্পান্ন=53, চুয়ান্ন=54, পঞ্চান্ন=55, ছাপ্পান্ন=56, সাতান্ন=57, আটান্ন=58, ঊনষাট/উনষাট=59.
   - 60–69: ষাট/সাট=60, একষট্টি/একসট্টি=61, বাষট্টি=62, তেষট্টি=63, চৌষট্টি/চোষট্টি=64, পঁয়ষট্টি/পয়ষট্টি/পয়সট্টি=65, ছেষট্টি/ছেসট্টি=66, সাতষট্টি/সাতসট্টি=67, আটষট্টি/আটসট্টি/আঠষট্টি/আটষটি=68, ঊনসত্তর/উনসত্তর/উনসত্তুর=69.
   - 70–79: সত্তর/সত্তুর=70, একাত্তর=71, বাহাত্তর=72, তিয়াত্তর=73, চুয়াত্তর=74, পঁচাত্তর=75, ছিয়াত্তর=76, সাতাত্তর=77, আটাত্তর=78, ঊনআশি/উনআশি/উনাশি=79.
   - 80–99: আশি/আসি=80, একাশি=81, বিরাশি=82, তিরাশি=83, চুরাশি=84, পঁচাশি=85, ছিয়াশি=86, সাতাশি=87, আটাশি=88, ঊননব্বই/উননব্বই/উননবই/উনানব্বই=89, নব্বই/নবই=90, একানব্বই/একানবই=91, বিরানব্বই=92, তিরানব্বই=93, চুরানব্বই=94, পঁচানব্বই/পচানব্বই=95, ছিয়ানব্বই=96, সাতানব্বই=97, আটানব্বই/আঠানব্বই/আটানবই/আটানব্বী=98, নিরানব্বই/নীরানব্বই/নিরানবই/নিরানব্বী=99.
   - Hundreds/Fractions: একশ/একশো/একস=100, দেড়শ/দেড়শো=150, দুইশ/দুশো=200, আড়াইশ=250, আধা/হাফ=0.5, পোয়া/সিকি=0.25, দেড়=1.5, আড়াই=2.5, সাড়ে তিন=3.5.
   - CRITICAL: NEVER split "আটানব্বই" into "আটা"+"নব্বই", NEVER split "নিরানব্বই" into "নিরা"+"নব্বই", NEVER split "ঊননব্বই" into "ঊন"+"নব্বই"!
     * "আলু আটানব্বই টাকা" -> name="আলু", quantity=1, subtotal=98, isLumpSum=true
     * "চিনি নিরানব্বই টাকা" -> name="চিনি", quantity=1, subtotal=99, isLumpSum=true
     * "তেল আটষট্টি টাকা" -> name="তেল", quantity=1, subtotal=68, isLumpSum=true
     * "ডাল ঊননব্বই টাকা" -> name="ডাল", quantity=1, subtotal=89, isLumpSum=true
2. Spaceless & Vowel/Kar-Corrupted Multi-Item Sentences:
   - Tolerate wrong/swapped/missing আ-কার, ই-কার, ঈ-কার, উ-কার, এ-কার, ও-কার and missing spaces!
   - Example: "আলোতিনকেজিপঞ্চোসটাকাকোরচিনিদুইকোজএকসটকা" -> আলু 3 কেজি 50 করে = 150, চিনি 2 কেজি 100 = 200 (WAIT: check if "করে" is present or lump-sum! "কোর" after 50 means "করে", so 3*50=150; "একসটকা" has no "করে", so lump-sum 100; total=250).
   - Example: "আলুতিনকেজিপঞ্চাশটাকাকরেচিনিদুইকেজিএকশটাকা" -> আলু 3 কেজি 50 করে = 150, চিনি (2 কেজি) = 100, total=250.
3. Fix glued/spaceless STT words & typos automatically:
   - "টাকামেরিচ" / "মেরিস" -> "মেরিচ সিগারেট"
   - "সিগারেটচারটে" -> "সিগারেট ৪ টা", "কয়েলতিনটাপাঁচ" -> "কয়েল ৩ টা ৫ টাকা"
   - "গ্লু২৫" -> "সুপার গ্লু ২৫ টাকা", "২ কোজ" / "২ কজী" / "২ কেজ" -> "২ কেজি", "পেকেট" -> "প্যাকেট", "টকা"/"টেকা" -> "টাকা"
   - "তিনটে"/"তিনটু" = 3 টা, "চারটে" = 4 টা, "দুটো" = 2 টা.
4. CRITICAL: Rate vs Total Price in spoken Bengali:
   - PER-UNIT RATE (MULTIPLY qty × rate) when "করে", "কোর", "দরে", "দামে", "প্রতি", "*", "×", OR a rate unit like "কেজি"/"লিটার"/"পিস" appears after the number, or shorthand rate with no "টাকা":
     * "আলু তিন কেজি পঞ্চাশ টাকা করে" -> 3 * 50 = 150, formattedLine: "আলু 3 কেজি 50 করে = 150"
     * "চিনি দুই কেজি ১২০ টাকা করে" -> 2 * 120 = 240, formattedLine: "চিনি 2 কেজি 120 করে = 240"
     * "কলম ৫ টাকা করে একটা" -> 1 * 5 = 5, formattedLine: "কলম 1 টা 5 করে = 5"
     * BANGLADESHI UNIT CONVERSION when multiplied by a per-kg/per-litre rate:
       - "চিনি ৫০০ গ্রাম ১২০ টাকা করে" -> 0.5 * 120 = 60 (NOT 60000!)
       - "মরিচ ২৫০ গ্রাম ৪০০ টাকা করে" -> 0.25 * 400 = 100
       - "তেল ৫০০ মিলি ২০০ টাকা করে" -> 0.5 * 200 = 100
       - "রসুন এক পোয়া আশি টাকা করে" -> ১ পোয়া = 0.25 কেজি, so 0.25 * 80 = 20
   - LUMP-SUM TOTAL (DO NOT MULTIPLY) when "টাকা" or "টাকার" is used WITHOUT "করে"/"দরে"/rate-unit, OR in shorthand comma lists without "টাকা":
     * "পান তিনটে ৫ টাকা" -> subtotal = 5, isLumpSum = true, formattedLine: "পান (3 টা) = 5"
     * "সুপার গ্লু ২৫ টাকা" -> quantity = 1, unit = "", subtotal = 25, isLumpSum = true, formattedLine: "সুপার গ্লু = 25"
     * "আলু ৫০, চিনি ৯৮, তেল ৬৮" -> আলু = 50, চিনি = 98, তেল = 68 (total = 216)
5. If an item still has NO price/rate mentioned yet, do NOT invent a price; skip adding it to "items" and keep it at the end of "cleanedText" without a trailing comma!
6. Deposit & Note & Voice Command extraction:
   - If the text includes cash payment/deposit (e.g. "জমা ৫০০", "পাঁচশ টাকা জমা দিয়েছে", "জমা আটানব্বই"), extract depositAmount (otherwise 0).
   - If the text includes a remark (e.g. "মন্তব্য আগামী সপ্তাহে দিবে"), extract comment (otherwise "").
   - If the text ends with a save/clear command (e.g. "হিসাব সেভ করো", "ওকে"), set command accordingly. NEVER return command="back" — always use "none" instead of "back".
7. cleanedText:
   - Format completed items cleanly in Bengali separated by ", " (with a trailing ", " if all phrases in the input are completed expenses).
8. Use standard English digits (0-9) inside formattedLine numbers (e.g. "3 কেজি", "50") and Bengali product/unit names.`;

const LEDGER_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          quantity: { type: 'number' },
          unit: { type: 'string' },
          rate: { type: 'number' },
          isLumpSum: { type: 'boolean' },
          subtotal: { type: 'number' },
          formattedLine: { type: 'string' },
        },
        required: ['name', 'quantity', 'unit', 'rate', 'isLumpSum', 'subtotal', 'formattedLine'],
      },
    },
    totalExpense: { type: 'number' },
    depositAmount: { type: 'number' },
    comment: { type: 'string' },
    cleanedText: { type: 'string' },
    command: { type: 'string' },
  },
  required: ['items', 'totalExpense', 'depositAmount', 'comment', 'cleanedText', 'command'],
};

function sanitizeParsedPayload(raw: Partial<ParsedLedgerPayload>): ParsedLedgerPayload {
  const safeItems: ParsedLedgerItem[] = Array.isArray(raw.items)
    ? raw.items
        .filter(
          (it) =>
            it &&
            typeof it.name === 'string' &&
            it.name.trim().length > 0 &&
            Number.isFinite(Number(it.subtotal)) &&
            Number(it.subtotal) >= 0
        )
        .map((it) => {
          const name = String(it.name).trim();
          const quantity = Number.isFinite(Number(it.quantity)) ? Number(it.quantity) : 1;
          const unit = typeof it.unit === 'string' ? it.unit.trim() : '';
          const rate = Number.isFinite(Number(it.rate)) ? Number(it.rate) : Number(it.subtotal);
          const isLumpSum = Boolean(it.isLumpSum);
          const subtotal = Math.round(Number(it.subtotal) * 100) / 100;
          const formattedLine =
            typeof it.formattedLine === 'string' && it.formattedLine.trim()
              ? it.formattedLine.trim()
              : isLumpSum
                ? unit
                  ? `${name} (${quantity} ${unit}) = ${subtotal}`
                  : `${name} = ${subtotal}`
                : `${name} ${unit ? `${quantity} ${unit}` : quantity} ${rate} করে = ${subtotal}`;
          return {
            name,
            quantity,
            unit,
            rate,
            isLumpSum,
            subtotal,
            formattedLine,
          };
        })
    : [];

  const totalExpense =
    Math.round(safeItems.reduce((sum, item) => sum + item.subtotal, 0) * 100) / 100;
  const depositAmount =
    Number.isFinite(Number(raw.depositAmount)) && Number(raw.depositAmount) > 0
      ? Math.round(Number(raw.depositAmount) * 100) / 100
      : 0;
  const comment = typeof raw.comment === 'string' ? raw.comment.trim() : '';
  const cleanedText = typeof raw.cleanedText === 'string' ? raw.cleanedText : '';
  const cmdRaw = typeof raw.command === 'string' ? raw.command.trim().toLowerCase() : 'none';
  const command: ParsedLedgerPayload['command'] =
    cmdRaw === 'save' || cmdRaw === 'back' || cmdRaw === 'clear' ? cmdRaw : 'none';

  return {
    items: safeItems,
    totalExpense,
    depositAmount,
    comment,
    cleanedText,
    command,
  };
}

async function callModelForLedger(
  model: string,
  promptText: string,
  thinkingLevel: 'minimal' | 'low',
  timeoutMs: number
) {
  if (!ai) {
    throw Object.assign(new Error('GEMINI_API_KEY is not configured.'), { status: 503 });
  }
  const requestPromise = ai.interactions.create({
    model,
    input: promptText,
    system_instruction: SHOP_LEDGER_SYSTEM_INSTRUCTION,
    generation_config: {
      thinking_level: thinkingLevel,
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: LEDGER_RESPONSE_SCHEMA,
    },
    store: false,
  });

  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeout(() => {
      reject(Object.assign(new Error(`${model} request timed out`), { status: 504 }));
    }, timeoutMs);
  });

  return Promise.race([requestPromise, timeoutPromise]);
}

// Fast in-memory server LRU cache (max 250 entries) for instant repeat responses
const SERVER_CACHE_MAX = 250;
const serverLedgerCache = new Map<string, ParsedLedgerPayload>();

function makeServerCacheKey(text: string): string {
  return text.normalize('NFC').replace(/,\s*$/, '').replace(/\s+/g, ' ').trim();
}

function getServerCached(key: string): ParsedLedgerPayload | null {
  const hit = serverLedgerCache.get(key);
  if (!hit) return null;
  serverLedgerCache.delete(key);
  serverLedgerCache.set(key, hit);
  return hit;
}

function setServerCached(key: string, payload: ParsedLedgerPayload): void {
  if (!key || payload.command !== 'none') return;
  if (serverLedgerCache.size >= SERVER_CACHE_MAX) {
    const oldest = serverLedgerCache.keys().next().value;
    if (oldest !== undefined) serverLedgerCache.delete(oldest);
  }
  serverLedgerCache.set(key, payload);
}

async function createLedgerInteractionWithRetry(promptText: string) {
  try {
    return await callModelForLedger('gemini-4-hydrogen', promptText, 'low', 4500);
  } catch (primaryErr) {
    const msg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    const isTransient = /timeout|timed out|high demand|network|econnreset|503|504|502|500|429/i.test(
      msg
    );
    if (!isTransient) throw primaryErr;
    // Fast resilience fallback to gemini-helium (minimal thinking) when gemini-4-hydrogen hits temporary demand spikes
    return await callModelForLedger('gemini-helium', promptText, 'minimal', 9000);
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.post('/api/ai/parse-ledger', async (req: Request, res: Response) => {
    try {
      if (!ai) {
        res.status(503).json({
          error: 'MISSING_API_KEY',
          message: 'GEMINI_API_KEY is not configured on the server.',
        });
        return;
      }

      const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!rawText) {
        res.json({
          items: [],
          totalExpense: 0,
          depositAmount: 0,
          comment: '',
          cleanedText: '',
          command: 'none',
        });
        return;
      }
      if (rawText.length > 4000) {
        res.status(400).json({ error: 'INPUT_TOO_LONG', message: 'Text exceeds 4000 characters.' });
        return;
      }

      const cacheKey = makeServerCacheKey(rawText);
      const cached = getServerCached(cacheKey);
      if (cached) {
        res.json(cached);
        return;
      }

      const productHints = Array.isArray(req.body?.productHints)
        ? req.body.productHints
            .filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0)
            .slice(0, 35)
        : [];

      const promptParts = [
        productHints.length > 0
          ? `Known shop products (use for spelling hints only if clearly matching): ${productHints.join(', ')}`
          : '',
        `Shop ledger input:\n"""\n${rawText}\n"""`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const interaction = await createLedgerInteractionWithRetry(promptParts);
      const jsonText = interaction.output_text?.trim() || '{}';
      const parsed = JSON.parse(jsonText) as Partial<ParsedLedgerPayload>;
      const sanitized = sanitizeParsedPayload(parsed);
      setServerCached(cacheKey, sanitized);

      res.json(sanitized);
    } catch (err: unknown) {
      const status =
        typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number'
          ? err.status
          : 500;
      const message = err instanceof Error ? err.message : 'Failed to parse ledger text with AI.';
      res.status(status >= 400 && status < 600 ? status : 500).json({
        error: 'AI_PARSE_ERROR',
        message,
      });
    }
  });

  const httpServer = http.createServer(app);

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: ['.run.app', 'localhost', '127.0.0.1'],
        hmr: !disableHmr,
        ws: disableHmr ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    if (disableHmr) {
      // Vite 8 still injects /@vite/client and attempts a WebSocket connection to :24678
      // even when server.hmr=false and server.ws=false. Swap only the transport to a silent
      // no-op so no WebSocket is opened AND import.meta.hot.send() (e.g. vite-plugin-pwa)
      // never throws SendBeforeConnectError. All CSS/style helpers stay intact.
      app.get('/@vite/client', async (_req: Request, res: Response, next) => {
        try {
          const transformed = await vite.transformRequest('/@vite/client');
          if (!transformed) {
            next();
            return;
          }
          const patched = transformed.code.replace(
            /const transport = normalizeModuleRunnerTransport\([\s\S]*?\}\)\(\)\);/,
            'const transport = normalizeModuleRunnerTransport({ async connect() {}, async disconnect() {}, send() {} });'
          );
          res.type('application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          res.send(patched);
        } catch (err) {
          next(err);
        }
      });
    }
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`ShopLedger server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
