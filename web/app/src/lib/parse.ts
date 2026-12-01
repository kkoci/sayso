// Deterministic parser for "Buy wine, up to 50, until midnight." No LLM.
// Finds four things: how much (amount), what (category), until when (time of day today), and where
// ("verified shops" = the shops Sayso lists). Anything it can't find becomes a plain question.

export interface Parsed {
  /** Whole and decimal token units as a string, e.g. "50" or "12.5". */
  spend?: string;
  category?: string;
  /** Local time of day the permission ends. */
  until?: { h: number; m: number };
  shops: 'verified';
  /** Plain-English questions for what's missing, in chip order. */
  questions: string[];
}

const CATEGORIES: [RegExp, string][] = [
  [/\b(wines?|reds?|whites?|ros[eé]|rioja|barolo|claret|champagne|prosecco)\b/i, 'wine'],
  [/\b(beers?|ales?|lagers?|ipas?)\b/i, 'beer'],
  [/\b(spirits?|whisk(?:e)?y|gin|vodka|rum)\b/i, 'spirits'],
  [/\b(groceries|grocery|food)\b/i, 'groceries'],
  [/\b(books?)\b/i, 'books'],
  // Last: "a bottle" on its own means wine; "a bottle of gin" was caught above.
  [/\b(bottles?)\b/i, 'wine'],
];

/** Amount: a currency sign, a currency word, or "up to / max / spend / limit" before a number. */
function findSpend(s: string): string | undefined {
  const num = '(\\d{1,6}(?:[.,]\\d{1,2})?)';
  const patterns = [
    new RegExp(`[£$€]\\s?${num}`, 'i'),
    new RegExp(`${num}\\s?(?:ccd|pounds?|quid|euros?|dollars?|bucks)\\b`, 'i'),
    new RegExp(`(?:up to|upto|max(?:imum)?|at most|no more than|under|limit(?: of)?|spend(?: up to)?|budget(?: of)?)\\s+${num}\\b`, 'i'),
  ];
  for (const p of patterns) {
    const m = p.exec(s);
    if (m) {
      const v = m[1]!.replace(',', '.');
      if (Number(v) > 0) return String(Number(v));
    }
  }
  return undefined;
}

function findUntil(s: string, now: Date): { h: number; m: number } | undefined {
  if (/\b(midnight|tonight|end of (?:the )?day|today)\b/i.test(s)) return { h: 23, m: 59 };
  // Groups in every pattern: 1 = hour, 2 = minutes (optional), 3 = am/pm (optional).
  const clock =
    /\b(?:until|till|til|by)\s+(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?(?![\d.,])/i.exec(s) ??
    /\b(\d{1,2}):(\d{2})\s*(am|pm)?\b/i.exec(s) ??
    /\b(\d{1,2})()\s*(am|pm)\b/i.exec(s);
  if (clock) {
    let h = Number(clock[1]);
    const m = clock[2] ? Number(clock[2]) : 0;
    const ampm = clock[3]?.toLowerCase();
    if (ampm === 'pm' && h < 12) h += 12;
    if (ampm === 'am' && h === 12) h = 0;
    if (h <= 23 && m <= 59) return { h, m };
  }
  const span = /\bfor\s+(?:the\s+next\s+)?(\d{1,2}|an?|one|two|three)\s+(hours?|hrs?|minutes?|mins?)\b/i.exec(s);
  if (span) {
    const words: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3 };
    const n = words[span[1]!.toLowerCase()] ?? Number(span[1]);
    const end = new Date(now.getTime() + n * (/^h/i.test(span[2]!) ? 3600_000 : 60_000));
    if (end.getDate() !== now.getDate()) return { h: 23, m: 59 };
    return { h: end.getHours(), m: end.getMinutes() };
  }
  return undefined;
}

export function parseSentence(sentence: string, now = new Date()): Parsed {
  const s = sentence.trim();
  const spend = findSpend(s);
  const category = CATEGORIES.find(([re]) => re.test(s))?.[1];
  const until = findUntil(s, now);
  const questions: string[] = [];
  if (!spend) questions.push('How much can it spend?');
  if (!category) questions.push('What can it buy?');
  if (!until) questions.push('Until when?');
  return { spend, category, until, shops: 'verified', questions };
}

export function untilLabel(u: { h: number; m: number }): string {
  const hh = String(u.h).padStart(2, '0');
  const mm = String(u.m).padStart(2, '0');
  return u.h >= 17 ? `${hh}:${mm} tonight` : `${hh}:${mm} today`;
}
