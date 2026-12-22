/**
 * Complete, high-precision Bengali & English Number, Unit, Currency & Phonetic/Kar-Agnostic
 * Normalization Engine (0–100 + hundreds, thousands, fractions, and shop STT variants).
 *
 * Shared across:
 * - itemCalculator.ts (instant 0ms offline itemized ledger & spaceless DP segmenter)
 * - format.ts (parseSpokenNumber for deposit/expense fields)
 * - LedgerScreen.tsx (extractPureAmount for voice cross-field commands)
 */

// Complete 0–100 Bengali & English number words + common shop fractions & STT spelling variants
export const BENGALI_NUMBER_WORDS: Record<string, number> = {
  // 0 - 9
  শূন্য: 0, শুন্য: 0, শুণ‍্য: 0, জিরো: 0, zero: 0,
  এক: 1, একটা: 1, একটি: 1, একটে: 1, একটো: 1, একখানা: 1, একখানি: 1, একজোড়া: 2, একজোড়া: 2, one: 1,
  দুই: 2, দু: 2, দো: 2, দুইটা: 2, দুটা: 2, দুটি: 2, দুটো: 2, দুটে: 2, দুইটে: 2, দুইটি: 2, দুইটো: 2, দুইটু: 2, দুটু: 2, দুখানা: 2, দুখানি: 2, two: 2,
  তিন: 3, তীন: 3, তিনটা: 3, তিনটে: 3, তিনটি: 3, তিনটো: 3, তিনটু: 3, তিনতি: 3, তিনতা: 3, তিনখানা: 3, three: 3,
  চার: 4, চাইর: 4, চারটা: 4, চারটি: 4, চারটে: 4, চারটো: 4, চারটু: 4, চারখানা: 4, four: 4,
  পাঁচ: 5, পাচ: 5, পাঁছ: 5, পাছ: 5, পাঁচটা: 5, পাচটা: 5, পাঁচটি: 5, পাচটি: 5, পাঁচটে: 5, পাচটে: 5, পাঁচটো: 5, পাঁচটু: 5, পাচটু: 5, five: 5,
  ছয়: 6, ছয়: 6, ছ: 6, ছয়টা: 6, ছয়টা: 6, ছটা: 6, ছটে: 6, ছয়টে: 6, ছয়টে: 6, ছয়টি: 6, ছয়টি: 6, ছটু: 6, six: 6,
  সাত: 7, সাথ: 7, সাতটা: 7, সাতটি: 7, সাতটে: 7, সাতটো: 7, সাতটু: 7, seven: 7,
  আট: 8, আঠ: 8, আটটা: 8, আটটি: 8, আটটে: 8, আটটো: 8, আটটু: 8, eight: 8,
  নয়: 9, নয়: 9, ন: 9, নয়টা: 9, নয়টা: 9, নটা: 9, নটে: 9, নয়টে: 9, নয়টে: 9, নয়টি: 9, নয়টি: 9, নটু: 9, nine: 9,

  // 10 - 19
  দশ: 10, দস: 10, দশটা: 10, দশটি: 10, দশটে: 10, দশটো: 10, দশটু: 10, ten: 10,
  এগারো: 11, এগার: 11, এগারা: 11, এগরো: 11, এগারোটা: 11, এগারটা: 11, eleven: 11,
  বারো: 12, বার: 12, বারা: 12, বারোটা: 12, বারটা: 12, twelve: 12,
  তেরো: 13, তের: 13, তেরা: 13, তেরোটা: 13, তেরটা: 13, thirteen: 13,
  চৌদ্দ: 14, চোদ্দ: 14, চৌদ্দা: 14, চদ্দ: 14, চৌদ্দো: 14, চোদ্দো: 14, চৌদ্দটা: 14, fourteen: 14,
  পনেরো: 15, পনের: 15, পনর: 15, পনরো: 15, পনেরা: 15, পনেরোটা: 15, পনেরটা: 15, fifteen: 15,
  ষোলো: 16, ষোল: 16, সোলো: 16, সোল: 16, শোল: 16, শোলো: 16, ষোলোটা: 16, ষোলটা: 16, sixteen: 16,
  সতেরো: 17, সতের: 17, সতর: 17, সতেরা: 17, সতরো: 17, সতেরোটা: 17, সতেরটা: 17, seventeen: 17,
  আঠারো: 18, আঠার: 18, আঠর: 18, আঠারা: 18, আটারো: 18, আটার: 18, আঠারোটা: 18, আঠারটা: 18, eighteen: 18,
  উনিশ: 19, ঊনিশ: 19, উনিস: 19, উনিষ: 19, উনীশ: 19, উনিশটা: 19, nineteen: 19,

  // 20 - 29
  বিশ: 20, বিস: 20, বিষ: 20, বিশটা: 20, কুড়ি: 20, কুড়ি: 20, কুরি: 20, কুড়িটা: 20, কুড়িটা: 20, twenty: 20,
  একুশ: 21, একুস: 21, একুশটা: 21, বাইশ: 22, বাইস: 22, বাইশটা: 22, তেইশ: 23, তেইস: 23, তেইশটা: 23,
  চব্বিশ: 24, চব্বিস: 24, চবিস: 24, চব্বিশটা: 24,
  পঁচিশ: 25, পচিশ: 25, পঁচিস: 25, পচিস: 25, পঁচিষ: 25, পঁচিশটা: 25, পচিশটা: 25,
  ছাব্বিশ: 26, ছাব্বিস: 26, ছাবিস: 26, সাতাশ: 27, সাতাস: 27, সাতাষ: 27,
  আটাশ: 28, আঠাশ: 28, আটাস: 28, আঠাস: 28,
  ঊনত্রিশ: 29, উনত্রিশ: 29, উনত্রিস: 29, উনতিরিশ: 29, ঊনতিরিশ: 29, উনত্রিষ: 29,

  // 30 - 39
  ত্রিশ: 30, তিরিশ: 30, ত্রিস: 30, তিরিস: 30, ত্রিষ: 30, ত্রিশটা: 30, thirty: 30,
  একত্রিশ: 31, একতিরিশ: 31, একত্রিস: 31,
  বত্রিশ: 32, বতিরিশ: 32, বত্রিস: 32, বত্তিরিশ: 32,
  তেত্রিশ: 33, তেতিরিশ: 33, তেত্রিস: 33, তেত্টিরিশ: 33,
  চৌত্রিশ: 34, চোত্রিশ: 34, চৌতিরিশ: 34, চৌত্রিস: 34,
  পঁয়ত্রিশ: 35, পয়ত্রিশ: 35, পঁয়ত্রিশ: 35, পয়ত্রিশ: 35, পইত্রিশ: 35, পঁয়তিরিশ: 35, পয়তিরিশ: 35, পয়ত্রিস: 35,
  ছত্রিশ: 36, ছতিরিশ: 36, ছত্রিস: 36,
  সাঁইত্রিশ: 37, সাইত্রিশ: 37, সাঁইতিরিশ: 37, সাইতিরিশ: 37, সাঁয়ত্রিশ: 37, সায়ত্রিশ: 37, সাইত্রিস: 37,
  আটত্রিশ: 38, আঠত্রিশ: 38, আটতিরিশ: 38, আটত্রিস: 38,
  ঊনচল্লিশ: 39, উনচল্লিশ: 39, উনচল্লিস: 39, উনচলিশ: 39, ঊনচলিশ: 39,

  // 40 - 49
  চল্লিশ: 40, চল্লিস: 40, চলিশ: 40, চোল্লিশ: 40, চল্লিশটা: 40, forty: 40,
  একচল্লিশ: 41, একচল্লিস: 41, একচলিশ: 41,
  বিয়াল্লিশ: 42, বিয়াল্লিশ: 42, বিয়াল্লিস: 42, বিয়ালিশ: 42, বিআাল্লিশ: 42,
  তেতাল্লিশ: 43, তেতাল্লিস: 43, তেতালিশ: 43,
  চুয়াল্লিশ: 44, চুয়াল্লিশ: 44, চুয়াল্লিস: 44, চুয়ালিশ: 44,
  পঁয়তাল্লিশ: 45, পয়তাল্লিশ: 45, পঁয়তাল্লিশ: 45, পয়তাল্লিশ: 45, পইতাল্লিশ: 45, পয়তাল্লিস: 45, পয়তালিশ: 45,
  ছেচল্লিশ: 46, ছয়চল্লিশ: 46, ছয়চল্লিশ: 46, ছেচল্লিস: 46, ছচল্লিশ: 46,
  সাতচল্লিশ: 47, সাতচল্লিস: 47, সাতচলিশ: 47,
  আটচল্লিশ: 48, আঠচল্লিশ: 48, আটচল্লিস: 48, আটচলিশ: 48,
  ঊনপঞ্চাশ: 49, উনপঞ্চাশ: 49, উনপঞ্চাস: 49, উনপনচাশ: 49,

  // 50 - 59
  পঞ্চাশ: 50, পঞ্চাস: 50, পঞ্চাষ: 50, পনচাশ: 50, পনচাস: 50, পঞ্চোশ: 50, পঞ্চোস: 50, পঞ্চাশটা: 50, fifty: 50,
  একান্ন: 51, একান্নো: 51, একানো: 51, একান: 51,
  বায়ান্ন: 52, বায়ান্ন: 52, বায়ান: 52, বায়ান্নো: 52, বায়ান: 52,
  তিপ্পান্ন: 53, তিপ্পান: 53, তিপান্ন: 53, তিপ্পান্নো: 53,
  চুয়ান্ন: 54, চুয়ান্ন: 54, চুয়ান: 54, চুয়ান্নো: 54,
  পঞ্চান্ন: 55, পঞ্চান: 55, পনচান্ন: 55, পঞ্চান্নো: 55,
  ছাপ্পান্ন: 56, ছাপ্পান: 56, ছাপান্ন: 56, ছাপ্পান্নো: 56,
  সাতান্ন: 57, সাতান: 57, সাতান্নো: 57,
  আটান্ন: 58, আঠান্ন: 58, আটান: 58, আটান্নো: 58,
  ঊনষাট: 59, উনষাট: 59, উনসাট: 59, উনশাট: 59, ঊনসাট: 59, উনষাঠ: 59,

  // 60 - 69
  ষাট: 60, সাট: 60, ষাঠ: 60, শাট: 60, ষাটটা: 60, সাটটা: 60, sixty: 60,
  একষট্টি: 61, একসট্টি: 61, একশট্টি: 61, একষটি: 61, একসটি: 61, একষটী: 61,
  বাষট্টি: 62, বাসট্টি: 62, বাশট্টি: 62, বাষটি: 62, বাসটি: 62,
  তেষট্টি: 63, তেসট্টি: 63, তেশট্টি: 63, তেষটি: 63, তেসটি: 63,
  চৌষট্টি: 64, চৌসট্টি: 64, চৌশট্টি: 64, চোষট্টি: 64, চৌষটি: 64, চোসট্টি: 64,
  পঁয়ষট্টি: 65, পয়ষট্টি: 65, পঁয়ষট্টি: 65, পয়ষট্টি: 65, পয়সট্টি: 65, পঁয়সট্টি: 65, পয়শট্টি: 65, পয়ষটি: 65, পইষট্টি: 65,
  ছেষট্টি: 66, ছেসট্টি: 66, ছেশট্টি: 66, ছয়ষট্টি: 66, ছয়ষট্টি: 66, ছেষটি: 66, ছষট্টি: 66,
  সাতষট্টি: 67, সাতসট্টি: 67, সাতশট্টি: 67, সাতষটি: 67, সাতসটি: 67,
  আটষট্টি: 68, আটসট্টি: 68, আটশট্টি: 68, আঠষট্টি: 68, আঠসট্টি: 68, আটষটি: 68, আটসটি: 68, আঠশট্টি: 68,
  ঊনসত্তর: 69, উনসত্তর: 69, উনসত্তুর: 69, উনসত্তোর: 69, উনসতর: 69, ঊনসত্তুর: 69,

  // 70 - 79
  সত্তর: 70, সত্তোর: 70, সত্তুর: 70, সত্তরটা: 70, seventy: 70,
  একাত্তর: 71, একাত্তুর: 71, একাত্তোর: 71, একাতর: 71,
  বাহাত্তর: 72, বাহাত্তুর: 72, বাহাত্তোর: 72, বাহাতর: 72,
  তিয়াত্তর: 73, তিয়াত্তর: 73, তিয়াত্তুর: 73, তিয়াত্তুর: 73, তিয়াত্তোর: 73, তিয়াতর: 73,
  চুয়াত্তর: 74, চুয়াত্তর: 74, চুয়াত্তুর: 74, চুয়াত্তুর: 74, চুয়াত্তোর: 74, চুয়াতর: 74,
  পঁচাত্তর: 75, পচাত্তর: 75, পঁচাত্তুর: 75, পচাত্তুর: 75, পঁচাত্তোর: 75, পচাতর: 75,
  ছিয়াত্তর: 76, ছিয়াত্তর: 76, ছিয়াত্তুর: 76, ছিয়াাত্তর: 76, ছিয়াত্তোর: 76, ছিয়াতর: 76,
  সাতাত্তর: 77, সাতাত্তুর: 77, সাতাত্তোর: 77, সাতাতর: 77,
  আটাত্তর: 78, আঠাত্তর: 78, আটাত্তুর: 78, আটাত্তোর: 78, আটাতর: 78,
  ঊনআশি: 79, উনআশি: 79, ঊনাশি: 79, উনাশি: 79, উনআসি: 79, উনআশী: 79, উনাসী: 79,

  // 80 - 89
  আশি: 80, আসি: 80, আশী: 80, আসী: 80, আশিটা: 80, eighty: 80,
  একাশি: 81, একাসি: 81, একাশী: 81,
  বিরাশি: 82, বিরাসি: 82, বিরাশী: 82,
  তিরাশি: 83, তিরাসি: 83, তিরাশী: 83,
  চুরাশি: 84, চুরাসি: 84, চুরাশী: 84,
  পঁচাশি: 85, পচাশি: 85, পঁচাসি: 85, পচাসি: 85, পঁচাশী: 85,
  ছিয়াশি: 86, ছিয়াশি: 86, ছিয়াসি: 86, ছিয়াসি: 86, ছিয়াশী: 86,
  সাতাশি: 87, সাতাসি: 87, সাতাশী: 87,
  আটাশি: 88, আঠাশি: 88, আটাসি: 88, আটাশী: 88,
  ঊননব্বই: 89, উননব্বই: 89, উননব্বুই: 89, ঊননব্বুই: 89, উননবই: 89, উননব্যই: 89, ঊননবই: 89, উনানব্বই: 89, ঊনানব্বই: 89,

  // 90 - 99
  নব্বই: 90, নব্বুই: 90, নব্যই: 90, নবই: 90, নব্বইটা: 90, ninety: 90,
  একানব্বই: 91, একানব্বুই: 91, একানবই: 91, একানব্যই: 91,
  বিরানব্বই: 92, বিরানব্বুই: 92, বিরানবই: 92, বিরানব্যই: 92,
  তিরানব্বই: 93, তিরানব্বুই: 93, তিরানবই: 93, তিরানব্যই: 93,
  চুরানব্বই: 94, চুরানব্বুই: 94, চুরানবই: 94, চুরানব্যই: 94,
  পঁচানব্বই: 95, পচানব্বই: 95, পঁচানব্বুই: 95, পচানব্বুই: 95, পঁচানবই: 95, পচানবই: 95, পঁচানব্যই: 95,
  ছিয়ানব্বই: 96, ছিয়ানব্বই: 96, ছিয়ানব্বুই: 96, ছিয়ানব্বুই: 96, ছিয়ানবই: 96, ছিয়ানবই: 96, ছিয়ানব্যই: 96,
  সাতানব্বই: 97, সাতানব্বুই: 97, সাতানবই: 97, সাতানব্যই: 97,
  আটানব্বই: 98, আটানব্বুই: 98, আঠানব্বই: 98, আঠানব্বুই: 98, আটানবই: 98, আঠানবই: 98, আটানব্যই: 98, আটানব্বী: 98,
  নিরানব্বই: 99, নিরানব্বুই: 99, নিরানবই: 99, নিরানব্যই: 99, নীরানব্বই: 99, নীরানব্বুই: 99, নিরানব্বী: 99,

  // Compound hundreds & thousands
  একশ: 100, একশো: 100, একস: 100, একসো: 100, একশত: 100, শত: 100,
  দেড়শ: 150, দেড়শো: 150, দেড়শ: 150, দেড়শো: 150, দেরশ: 150, দেরশো: 150, দেড়শত: 150,
  দুইশ: 200, দুইশো: 200, দুশ: 200, দুশো: 200, দুইশত: 200, দুশত: 200,
  আড়াইশ: 250, আড়াইশো: 250, আড়াইশ: 250, আড়াইশো: 250, আরাইশ: 250, আরাইশো: 250,
  তিনশ: 300, তিনশো: 300, তিনশত: 300,
  চারশ: 400, চারশো: 400, চারশত: 400,
  পাঁচশ: 500, পাঁচশো: 500, পাচশ: 500, পাচশো: 500, পাঁচশত: 500,
  ছয়শ: 600, ছয়শ: 600, ছয়শো: 600, ছয়শো: 600, ছয়শত: 600,
  সাতশ: 700, সাতশো: 700, সাতশত: 700,
  আটশ: 800, আটশো: 800, আটশত: 800,
  নয়শ: 900, নয়শ: 900, নয়শো: 900, নয়শো: 900, নয়শত: 900,
  একহাজার: 1000, দেড়হাজার: 1500, দেড়হাজার: 1500, দেরহাজার: 1500,
  আড়াইহাজার: 2500, আড়াইহাজার: 2500, আরাইহাজার: 2500,
  দুইহাজার: 2000, দুহাজার: 2000, তিনহাজার: 3000, চারহাজার: 4000, পাঁচহাজার: 5000,
  ছয়হাজার: 6000, ছয়হাজার: 6000, সাতহাজার: 7000, আটহাজার: 8000, নয়হাজার: 9000, নয়হাজার: 9000, দশহাজার: 10000,

  // Common fractional quantities
  আধা: 0.5, আধ: 0.5, অর্ধেক: 0.5, অর্ধ: 0.5, অর্ধক: 0.5, হাফ: 0.5, হাপ: 0.5, আফ: 0.5, half: 0.5, আধাটা: 0.5,
  সিকি: 0.25, কোয়াটার: 0.25, quarter: 0.25,
  দেড়: 1.5, দেড়: 1.5, দের: 1.5, দেড়টা: 1.5, দেড়টা: 1.5,
  আড়াই: 2.5, আড়াই: 2.5, আরাই: 2.5, আড়াইটা: 2.5, আড়াইটা: 2.5,
};

export const MULTIPLIER_WORDS: Record<string, number> = {
  শ: 100, শো: 100, শত: 100, hundred: 100,
  হাজার: 1000, হাজারো: 1000, thousand: 1000,
};

export const FRACTION_PREFIXES: Record<string, number> = {
  সাড়ে: 0.5, সাড়ে: 0.5, সারে: 0.5, সড়ে: 0.5, সড়ে: 0.5,
  সোয়া: 0.25, সোয়া: 0.25, সোআ: 0.25, সয়া: 0.25,
  পৌনে: -0.25, পউনে: -0.25, পনে: -0.25,
};

export const UNIT_NORMALIZATION_MAP: Record<string, string> = {
  কেজি: 'কেজি', কোজ: 'কেজি', কোজি: 'কেজি', কজি: 'কেজি', কাজি: 'কেজি', কজী: 'কেজি', কেজী: 'কেজি', কেজে: 'কেজি', কেজ: 'কেজি', কিলো: 'কেজি', কিল: 'কেজি', কিলোগ্রাম: 'কেজি', kg: 'কেজি', kgs: 'কেজি',
  গ্রাম: 'গ্রাম', গ্রা: 'গ্রাম', গরাম: 'গ্রাম', গেরাম: 'গ্রাম', গ্রামে: 'গ্রাম', gm: 'গ্রাম', g: 'গ্রাম',
  লিটার: 'লিটার', লিটা: 'লিটার', লীটার: 'লিটার', লটার: 'লিটার', লিটারে: 'লিটার', 'লিঃ': 'লিটার', লি: 'লিটার', liter: 'লিটার', litre: 'লিটার', l: 'লিটার',
  মিলি: 'মিলি', ml: 'মিলি',
  টা: 'টা', টি: 'টি', টো: 'টো', টে: 'টা', টু: 'টা', খানা: 'খানা', খানি: 'খানি', গোটা: 'টা',
  পিস: 'পিস', পিচ: 'পিস', পীস: 'পিস', পিছ: 'পিস', পীচ: 'পিস', পিসে: 'পিস', পিচে: 'পিস', pcs: 'পিস', pc: 'পিস', piece: 'পিস', pieces: 'পিস',
  প্যাকেট: 'প্যাকেট', পেকেট: 'প্যাকেট', প্যকেট: 'প্যাকেট', প্যাকট: 'প্যাকেট', পাকট: 'প্যাকেট', প্যাকেটে: 'প্যাকেট', পেকেটে: 'প্যাকেট', প্যাক: 'প্যাক', pkt: 'প্যাকেট', pack: 'প্যাকেট',
  বোতল: 'বোতল', বতল: 'বোতল', বোতাল: 'বোতল', বোতলে: 'বোতল',
  বয়াম: 'বয়াম', বয়াম: 'বয়াম',
  ডজন: 'ডজন', ডজোন: 'ডজন', ডজনে: 'ডজন', dozen: 'ডজন',
  হালি: 'হালি', হালী: 'হালি', হালে: 'হালি',
  জোড়া: 'জোড়া', জোড়া: 'জোড়া', জোরা: 'জোড়া',
  বস্তা: 'বস্তা', বস্থা: 'বস্তা', কার্টন: 'কার্টন', কার্টুন: 'কার্টন', বক্স: 'বক্স', box: 'বক্স',
  কৌটা: 'কৌটা', কোটা: 'কৌটা', ক্যান: 'ক্যান', টিন: 'টিন',
  ছড়া: 'ছড়া', ছড়া: 'ছড়া', বান্ডিল: 'বান্ডিল', ফালি: 'ফালি',
  গজ: 'গজ', ফুট: 'ফুট', মণ: 'মণ', মন: 'মণ', সের: 'সের',
  পোয়া: 'পোয়া', পোয়া: 'পোয়া', পোআ: 'পোয়া', পোওয়া: 'পোয়া',
};

export const CURRENCY_EXACT_WORDS = new Set([
  'টাকা', 'টাকার', 'টকা', 'টাক', 'টাকায়', 'টাকায়', 'টাকাই', 'টকায়', 'টাকায়ও', 'টেকা', 'টেকার', 'টোকো', 'টেকে', 'টাকাকে', 'tk', 'taka', '৳',
]);
export const TOTAL_ONLY_CURRENCY_WORDS = new Set(['টাকার', 'টেকার']);
export const RATE_END_WORDS = new Set([
  'করে', 'কোরে', 'কইরা', 'কইরে', 'করেই', 'কোর', 'দরে', 'দর', 'দামে', 'দাম', 'প্রতি', 'পার', 'per',
]);

// Comprehensive Bangladeshi grocery & general-store (মুদি দোকান) product catalog.
// Shared between:
// - lookupNumberWord() protection (so NO grocery product like আটা, আঠা, আদা, ব্রাশ can EVER turn into a number!)
// - itemCalculator.ts spaceless/glued DP segmenter (so spaceless sentences split grocery items accurately)
export const BANGLADESHI_GROCERY_PRODUCTS: readonly string[] = [
  // Staples, Rice, Flour, Lentils (চাল, আটা, ডাল)
  'আলু', 'আলো', 'আটা', 'ময়দা', 'ময়দা', 'সুজি', 'বেসন', 'কর্নফ্লাওয়ার', 'সাগু', 'বার্লি', 'ওটস',
  'চাল', 'চাউল', 'মিনিকেট', 'নাজিরশাইল', 'পোলাও', 'আতপ', 'সিদ্ধ', 'বাসমতি', 'চিনিগুঁড়া',
  'ডাল', 'মসুর', 'মুগ', 'ছোলা', 'খেসারি', 'মাষকলাই', 'বুট', 'মটর', 'অড়হর', 'সয়াবড়ি',
  // Oil, Ghee, Sugar, Salt (তেল, চিনি, লবণ)
  'তেল', 'তৈল', 'সয়াবিন', 'সয়াবিন', 'সরিষা', 'সরিষার', 'পাম', 'নারিকেল', 'ঘি', 'মাখন', 'বাটার',
  'চিনি', 'চীনি', 'লবণ', 'লবন', 'নুন', 'গুড়', 'গুড়', 'মিছরি', 'মধু', 'আখ', 'ভিনেগার', 'বেকিং', 'সোডা',
  // Vegetables & Spices (সবজি ও মসলা)
  'পিয়াজ', 'পেঁয়াজ', 'পেয়াজ', 'পেঁয়াজ', 'পিয়ায', 'রসুন', 'রসূন', 'আদা', 'মরিচ', 'মরীচ', 'কাঁচামরিচ', 'শুকনামরিচ',
  'হলুদ', 'জিরা', 'ধনিয়া', 'ধনে', 'এলাচ', 'এলাচি', 'দারুচিনি', 'লবঙ্গ', 'তেজপাতা', 'গোলমরিচ',
  'মেথি', 'কালোজিরা', 'মৌরি', 'রাঁধুনি', 'পাঁচফোড়ন', 'মসলা', 'পোস্ত', 'জায়ফল', 'জয়ত্রী', 'কেশর', 'সস', 'কেচাপ', 'আচার',
  'সবজি', 'টমেটো', 'বেগুন', 'পটল', 'শসা', 'গাজর', 'মুলা', 'বাঁধাকপি', 'ফুলকপি', 'লাউ', 'কুমড়া', 'চালকুমড়া',
  'ঝিঙ্গা', 'চিচিঙ্গা', 'ঢেঁড়স', 'বরবটি', 'শিম', 'করলা', 'উচ্ছে', 'কচু', 'কাঁঠাল', 'লেবু',
  // Dairy, Eggs, Protein (ডিম, দুধ, মাছ, মাংস)
  'ডিম', 'দুধ', 'পাউডার', 'দই', 'পাস্তুরিত', 'মাছ', 'মাংস', 'গোশত', 'মুরগি', 'মুর্গি', 'গরু', 'খাসি', 'চিংড়ি', 'শুঁটকি',
  // Tea, Coffee, Drinks (চা, কফি, পানীয়)
  'চা', 'চাপাতা', 'কফি', 'হরলিক্স', 'কমপ্ল্যান', 'মালটোভা', 'বোর্নভিটা', 'মিলো',
  'পানি', 'মিনারেল', 'কোক', 'কোমল', 'পেপসি', 'স্প্রাইট', 'ফান্টা', 'সেভেনআপ', 'মিরিন্ডা', 'মোজো', 'ক্লিমন',
  'আরসি', 'স্পিড', 'টাইগার', 'পাওয়ার', 'জুস', 'ফ্রুটো', 'লাচ্ছি', 'আইসক্রিম',
  // Bakery, Snacks, Confectionery (বিস্কুট, নাস্তা, চকলেট)
  'বিস্কুট', 'বিস্কিট', 'কেক', 'পাউরুটি', 'রুটি', 'টোস্ট', 'বান', 'চানাচুর', 'মুড়ি', 'মুড়ি', 'চিড়া', 'চিড়া', 'চিঁড়া', 'খই', 'পাপড়',
  'নুডুলস', 'সেমাই', 'ম্যাগি', 'পাস্তা', 'ম্যাকারনি', 'চিপস', 'চকলেট', 'লজেন্স', 'ক্যান্ডি', 'চুইংগাম',
  'জেলি', 'জ্যাম', 'বাদাম', 'কাজু', 'কিশমিশ', 'খেজুর', 'আনারস',
  // Fruits (ফল)
  'কলা', 'আপেল', 'কমলা', 'মালটা', 'পেয়ারা', 'আঙ্গুর', 'ডালিম', 'তরমুজ', 'বাঙ্গি', 'পেঁপে', 'লিচু', 'জাম', 'বরই', 'ডাব', 'আম',
  // Toiletries, Personal Care, Laundry (সাবান, শ্যাম্পু, ডিটারজেন্ট)
  'সাবান', 'লাক্স', 'লাইফবয়', 'ডেটল', 'স্যাভলন', 'তিব্বত', 'মেরিল', 'স্যান্ডালিনা', 'কীয়া', 'হুইল', 'সার্ফ', 'রিন', 'এক্সেল',
  'ডিটারজেন্ট', 'শ্যাম্পু', 'কন্ডিশনার', 'টুথপেস্ট', 'পেস্ট', 'ব্রাশ', 'মাউথওয়াশ', 'ভ্যাসলিন', 'ক্রিম', 'লোশন',
  'পারফিউম', 'বডিস্প্রে', 'ব্লেড', 'রেজার', 'টিস্যু', 'ন্যাপকিন', 'ডায়াপার', 'কটন', 'তুলা', 'নখকাটা', 'চিরুনি',
  // Household, Cleaning, Utility (কয়েল, ব্যাটারি, স্টেশনারি)
  'কয়েল', 'কয়েল', 'স্প্রে', 'ফিনাইল', 'হারপিক', 'ব্লিচিং', 'লাইজল', 'মোমবাতি', 'দিয়াশলাই', 'ম্যাচ', 'লাইটার',
  'ব্যাটারি', 'বাল্ব', 'লাইট', 'সুপারগ্লু', 'গ্লু', 'আঠা', 'টেপ', 'কসটেপ', 'পলিথিন', 'ব্যাগ', 'বস্তা', 'দড়ি', 'সুতলি', 'তালা', 'চাবি',
  'কাগজ', 'খাতা', 'কলম', 'পেন্সিল', 'রাবার', 'শার্পনার', 'স্কেল', 'খৈল', 'ভুসি', 'ভুষি',
  // Tobacco & Betel (পান, সুপারি, সিগারেট)
  'পান', 'সুপারি', 'জর্দা', 'চুন', 'খয়ের', 'সিগারেট', 'বেনসন', 'গোল্ডলিফ', 'মেরিচ', 'মেরিস', 'ডার্বি', 'হলিউড', 'স্টার', 'নেভি', 'শেখ', 'বিড়ি', 'তামাক', 'গুল',
  // Basic OTC Health items commonly kept in BD grocery shops
  'ওষুধ', 'নাপা', 'এইস', 'সেকলো', 'অ্যান্টাসিড', 'স্যালাইন', 'ওরস্যালাইন', 'ব্যান্ডেজ', 'ভিক্স', 'বাম', 'আয়োডেক্স', 'মুভ',
];

const PRODUCT_EXACT_SET = new Set(
  BANGLADESHI_GROCERY_PRODUCTS.map((p) => p.normalize('NFC').toLowerCase())
);


// Tier 2: Phonetic normalization (preserves main vowels & kars, collapses STT homophones)
export function fuzzyBnPhoneticKey(word: string): string {
  return word
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\u200c\u200d\u0981]/g, '') // strip ZWJ/ZWNJ & chandrabindu
    .replace(/\u09A1\u09BC|\u09A2\u09BC|\u09DC|\u09DD/g, 'র') // decomposed/composed ড়/ঢ় -> র
    .replace(/\u09AF\u09BC|\u09DF/g, 'য') // decomposed/composed য় -> য
    .replace(/ী/g, 'ি')
    .replace(/ূ/g, 'ু')
    .replace(/ঈ/g, 'ই')
    .replace(/ঊ/g, 'উ')
    .replace(/[শষ]/g, 'স')
    .replace(/ণ/g, 'ন')
    .replace(/ঠ/g, 'ট')
    .replace(/ঢ/g, 'ড')
    .replace(/থ/g, 'ত')
    .replace(/ধ/g, 'দ')
    .replace(/ো$/g, '')
    .replace(/(.)\1+/g, '$1');
}

// Tier 3: Kar-agnostic Bengali skeleton (strips all vowel signs আ-কার/ই-কার/এ-কার/ও-কার/উ-কার & hasanta)
// Enables understanding severely misspelled STT words like "পঞ্চোস", "আটানবই", "নিরানব্বী", "একস", "টকা", "কেজ"
export function karAgnosticSkeleton(word: string): string {
  return word
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\u200c\u200d\u0981\u0982\u0983]/g, '') // strip ZWJ/ZWNJ/chandrabindu/anusvara/visarga
    .replace(/\u09A1\u09BC|\u09A2\u09BC|\u09DC|\u09DD/g, 'র') // decomposed/composed ড়/ঢ় -> র
    .replace(/\u09AF\u09BC|\u09DF/g, 'য') // decomposed/composed য় -> য
    .replace(/[\u09BE\u09BF\u09C0\u09C1\u09C2\u09C3\u09C4\u09C7\u09C8\u09CB\u09CC\u09CD]/g, '') // strip all kars + hasanta
    .replace(/ঈ/g, 'ই')
    .replace(/ঊ/g, 'উ')
    .replace(/ঐ/g, 'এ')
    .replace(/ঔ/g, 'ও')
    .replace(/[শষ]/g, 'স')
    .replace(/ণ/g, 'ন')
    .replace(/ঠ/g, 'ট')
    .replace(/ঢ/g, 'ড')
    .replace(/থ/g, 'ত')
    .replace(/ধ/g, 'দ')
    .replace(/ঘ/g, 'গ')
    .replace(/ঝ/g, 'জ')
    .replace(/ভ/g, 'ব')
    .replace(/খ/g, 'ক')
    .replace(/ফ/g, 'প')
    .replace(/ছ/g, 'চ')
    .replace(/(.)\1+/g, '$1');
}

function buildCollisionFreeMap<T>(
  map: Record<string, T>,
  keyFn: (k: string) => string,
  minKeyLen: number
): Record<string, T> {
  const out: Record<string, T> = {};
  const collided = new Set<string>();
  for (const [k, v] of Object.entries(map)) {
    if (k.length < 2) continue;
    const fk = keyFn(k);
    if (fk.length < minKeyLen || collided.has(fk)) continue;
    if (out[fk] !== undefined && out[fk] !== v) {
      delete out[fk];
      collided.add(fk);
      continue;
    }
    out[fk] = v;
  }
  return out;
}

// Exclude টা/টি/টো/টে/টু counter compounds from fuzzy map so "আটটা" NEVER collapses to "আটা" (= flour!)
const FUZZY_BASE_NUMBER_WORDS = Object.fromEntries(
  Object.entries(BENGALI_NUMBER_WORDS).filter(
    ([k]) => /(ষট্টি|সট্টি|শট্টি|ষটি|সটি|ষটী)$/.test(k) || !/(টা|টি|টো|টে|টু)$/.test(k)
  )
);

export const FUZZY_NUMBER_WORD_MAP = buildCollisionFreeMap(
  FUZZY_BASE_NUMBER_WORDS,
  fuzzyBnPhoneticKey,
  2
);

// Protect EVERY grocery product name (exact phonetic + skeleton) from ever colliding with a number word
const PRODUCT_PROTECTED_PHONETIC = new Set(
  BANGLADESHI_GROCERY_PRODUCTS.map((p) => fuzzyBnPhoneticKey(p))
);
const PRODUCT_PROTECTED_SKELETONS = new Set(
  BANGLADESHI_GROCERY_PRODUCTS.map((p) => karAgnosticSkeleton(p))
);

for (const pp of PRODUCT_PROTECTED_PHONETIC) {
  delete FUZZY_NUMBER_WORD_MAP[pp];
}

export const SKELETON_NUMBER_WORD_MAP = buildCollisionFreeMap(
  FUZZY_BASE_NUMBER_WORDS,
  karAgnosticSkeleton,
  3
);
for (const ps of PRODUCT_PROTECTED_SKELETONS) {
  delete SKELETON_NUMBER_WORD_MAP[ps];
}

export const FUZZY_FRACTION_PREFIX_MAP = buildCollisionFreeMap(
  FRACTION_PREFIXES,
  fuzzyBnPhoneticKey,
  2
);
export const FUZZY_UNIT_MAP = buildCollisionFreeMap(
  UNIT_NORMALIZATION_MAP,
  fuzzyBnPhoneticKey,
  2
);
export const SKELETON_UNIT_MAP = buildCollisionFreeMap(
  Object.fromEntries(
    Object.entries(UNIT_NORMALIZATION_MAP).filter(([k]) => k.length >= 3)
  ),
  karAgnosticSkeleton,
  3
);
const UNIT_EXACT_SKELETONS = new Set(
  Object.keys(UNIT_NORMALIZATION_MAP)
    .filter((k) => k.length >= 3 && /[\u0980-\u09FF]/.test(k))
    .map((k) => karAgnosticSkeleton(k))
);
for (const ps of PRODUCT_PROTECTED_SKELETONS) {
  if (!UNIT_EXACT_SKELETONS.has(ps)) {
    delete SKELETON_UNIT_MAP[ps];
  }
}

export const FUZZY_CURRENCY_SET = new Set(
  Array.from(CURRENCY_EXACT_WORDS).map((w) => fuzzyBnPhoneticKey(w))
);
export const SKELETON_CURRENCY_SET = new Set(
  Array.from(CURRENCY_EXACT_WORDS)
    .filter((w) => w.length >= 3)
    .map((w) => karAgnosticSkeleton(w))
);
export const FUZZY_RATE_END_SET = new Set(
  Array.from(RATE_END_WORDS).map((w) => fuzzyBnPhoneticKey(w))
);
export const SKELETON_RATE_END_SET = new Set(
  Array.from(RATE_END_WORDS)
    .filter((w) => w.length >= 3)
    .map((w) => karAgnosticSkeleton(w))
);

// Fast edit distance (capped at maxDist) for typo-tolerant matching on Bengali number words >= 5 chars
const NUMBER_PHONETIC_ENTRIES: Array<[string, number]> = Object.entries(
  FUZZY_NUMBER_WORD_MAP
).filter(([k]) => k.length >= 4 && /[\u0980-\u09FF]/.test(k));

function levenshteinCapped(a: string, b: string, maxDist: number): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  const prev = new Array<number>(lb + 1);
  const curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let minRow = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < minRow) minRow = val;
    }
    if (minRow > maxDist) return maxDist + 1;
    for (let j = 0; j <= lb; j++) prev[j] = curr[j];
  }
  return prev[lb];
}

export function lookupNumberWord(w: string): number | null {
  if (/^\d+(?:\.\d+)?$/.test(w)) return Number(w);
  const lower = w.normalize('NFC').toLowerCase();
  if (BENGALI_NUMBER_WORDS[lower] !== undefined) return BENGALI_NUMBER_WORDS[lower];
  // Hard guard: known Bangladeshi grocery product names (আটা, আঠা, আদা, ব্রাশ, চাল, ডাল, etc.)
  // must NEVER fuzzy/skeleton/edit-distance match into a number!
  if (PRODUCT_EXACT_SET.has(lower)) return null;
  if (lower.length < 2) return null;

  // Tier 2: phonetic match
  const fk = fuzzyBnPhoneticKey(lower);
  if (PRODUCT_PROTECTED_PHONETIC.has(fk)) return null;
  if (FUZZY_NUMBER_WORD_MAP[fk] !== undefined) return FUZZY_NUMBER_WORD_MAP[fk];

  // Tier 3: kar-agnostic skeleton (handles swapped আ-কার / এ-কার / ও-কার / ই-কার / উ-কার)
  if (lower.length >= 3 && /[\u0980-\u09FF]/.test(lower)) {
    const sk = karAgnosticSkeleton(lower);
    if (!PRODUCT_PROTECTED_SKELETONS.has(sk) && SKELETON_NUMBER_WORD_MAP[sk] !== undefined) {
      return SKELETON_NUMBER_WORD_MAP[sk];
    }
  }

  // Tier 4: edit distance 1 for long Bengali number words (len >= 5), e.g., "আটানবই"/"আঠান্বই"/"নিরান্বই"/"আটষটী"
  if (fk.length >= 5 && /[\u0980-\u09FF]/.test(fk)) {
    const skSelf = karAgnosticSkeleton(lower);
    if (PRODUCT_PROTECTED_SKELETONS.has(skSelf)) return null;
    const maxDist = fk.length >= 7 ? 2 : 1;
    let bestVal: number | null = null;
    let bestDist = maxDist + 1;
    for (const [entryKey, val] of NUMBER_PHONETIC_ENTRIES) {
      const d = levenshteinCapped(fk, entryKey, maxDist);
      if (d < bestDist) {
        bestDist = d;
        bestVal = val;
        if (d === 1 && fk.length < 7) break;
      }
    }
    if (bestVal !== null && bestDist <= maxDist) {
      return bestVal;
    }
  }

  return null;
}

export function lookupFractionPrefix(w: string): number | undefined {
  const lower = w.normalize('NFC').toLowerCase();
  if (FRACTION_PREFIXES[lower] !== undefined) return FRACTION_PREFIXES[lower];
  if (lower.length >= 2) {
    return FUZZY_FRACTION_PREFIX_MAP[fuzzyBnPhoneticKey(lower)];
  }
  return undefined;
}

export function lookupUnit(w: string): string | undefined {
  const lower = w.normalize('NFC').toLowerCase();
  if (UNIT_NORMALIZATION_MAP[lower]) return UNIT_NORMALIZATION_MAP[lower];
  if (lower.length < 2) return undefined;
  // Exact/phonetic product names (like "কাজু") must never skeleton-match into a unit (like "কেজি").
  const fk = fuzzyBnPhoneticKey(lower);
  if (PRODUCT_EXACT_SET.has(lower) || PRODUCT_PROTECTED_PHONETIC.has(fk)) {
    return undefined;
  }
  if (FUZZY_UNIT_MAP[fk]) return FUZZY_UNIT_MAP[fk];
  if (lower.length >= 3 && /[\u0980-\u09FF]/.test(lower)) {
    const sk = karAgnosticSkeleton(lower);
    if (SKELETON_UNIT_MAP[sk]) {
      return SKELETON_UNIT_MAP[sk];
    }
  }
  return undefined;
}

export function isCurrencyWord(w: string): boolean {
  const lower = w.normalize('NFC').toLowerCase();
  if (CURRENCY_EXACT_WORDS.has(lower)) return true;
  if (lower.length < 3 || PRODUCT_EXACT_SET.has(lower)) return false;
  // Never treat glued currency+rate words like "টাকাকরে" or "টাকাকোর" as a single currency word!
  if (lower.length > 5 && /(করে|কোরে|কোর|দরে|দর|দামে|প্রতি)$/.test(lower)) {
    return false;
  }
  const fk = fuzzyBnPhoneticKey(lower);
  if (PRODUCT_PROTECTED_PHONETIC.has(fk)) return false;
  if (FUZZY_CURRENCY_SET.has(fk)) return true;
  if (lower.length <= 6 && /[\u0980-\u09FF]/.test(lower)) {
    const sk = karAgnosticSkeleton(lower);
    if (!PRODUCT_PROTECTED_SKELETONS.has(sk) && SKELETON_CURRENCY_SET.has(sk)) {
      return true;
    }
  }
  return false;
}

export function isRateEndWord(w: string): boolean {
  const lower = w.normalize('NFC').toLowerCase();
  if (RATE_END_WORDS.has(lower)) return true;
  if (lower.length < 3 || PRODUCT_EXACT_SET.has(lower)) return false;
  const fk = fuzzyBnPhoneticKey(lower);
  if (PRODUCT_PROTECTED_PHONETIC.has(fk)) return false;
  if (FUZZY_RATE_END_SET.has(fk)) return true;
  if (lower.length <= 6 && /[\u0980-\u09FF]/.test(lower)) {
    const sk = karAgnosticSkeleton(lower);
    if (!PRODUCT_PROTECTED_SKELETONS.has(sk) && SKELETON_RATE_END_SET.has(sk)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks if a spoken phrase consists strictly of numbers (digits or 1–100+ Bengali words),
 * multipliers, fractions, and currency/deposit filler words.
 */
export function isPureSpokenAmountPhrase(rawPhrase: string): boolean {
  const cleaned = rawPhrase
    .replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x09e6))
    .replace(/^(?:নগদ|মোট)\s+/i, '')
    .replace(/\s*(?:দিয়েছে|দিয়েছে|দিল|দিলো|নগদ|হলো|হল)$/i, '')
    .trim();
  if (!cleaned) return false;

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  let sawNumber = false;
  for (const tok of tokens) {
    if (/^\d+(?:\.\d+)?$/.test(tok)) {
      sawNumber = true;
      continue;
    }
    if (isCurrencyWord(tok) || /^(?:পয়সা|পয়সা|নগদ|হলো|হল)$/.test(tok)) {
      continue;
    }
    if (
      MULTIPLIER_WORDS[tok.toLowerCase()] !== undefined ||
      lookupFractionPrefix(tok) !== undefined ||
      lookupNumberWord(tok) !== null
    ) {
      sawNumber = true;
      continue;
    }
    return false;
  }
  return sawNumber;
}
