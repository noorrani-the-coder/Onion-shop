/**
 * PaddleOCR (ONNX) reader — much better than Tesseract on the stylised,
 * outlined lettering used on APMC arrival boards and forwarded rate posters.
 *
 * It returns boxes, not a clean transcript, so for arrival boards the text is
 * rebuilt row by row from where each word sits: the printed order of words in a
 * detection ("ONION VEHICLES" on its own line, the bag count a line above) is
 * not the order a human reads them. The result is the plain
 * "ONION 11,477 BAGS 35 VEHICLES" shape the arrivals parser already accepts.
 *
 * Like every reader here this is a transcript for a human to verify, never an
 * authority: a single misread digit still reaches the verify screen.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

interface OcrLine {
  text: string;
  mean: number;
  box: number[][];
}

interface OcrEngine {
  detect(input: string | Buffer | Uint8Array): Promise<{ texts: OcrLine[] } | OcrLine[]>;
}

const PRODUCTS = [
  'ONION', 'POTATO', 'GARLIC', 'GINGER', 'TOMATO', 'CHILLI', 'CHILLY', 'CARROT',
  'CABBAGE', 'LEMON', 'BEANS', 'CAPSICUM', 'COCONUT', 'GREEN',
];

let enginePromise: Promise<OcrEngine> | null = null;

/** The package is ESM-only; a plain import() would be compiled to require(). */
const esmImport = new Function('s', 'return import(s)') as (s: string) => Promise<any>;

function getEngine(): Promise<OcrEngine> {
  if (!enginePromise) {
    enginePromise = esmImport('@gutenye/ocr-node')
      .then(mod => (mod.default ?? mod).create() as Promise<OcrEngine>)
      .catch(err => {
        enginePromise = null; // allow a later retry rather than caching the failure
        throw err;
      });
  }
  return enginePromise;
}

/**
 * PaddleOCR (ONNX runtime + OpenCV) needs roughly 700-900 MB while it reads an
 * image. On a 512 MB host (e.g. Render's free tier) that gets the process
 * killed, so it only runs when there is room for it:
 *
 *   ENABLE_PADDLE_OCR=true   force on
 *   ENABLE_PADDLE_OCR=false  force off
 *   (unset)                  on only if the container/host has >= 1 GB
 *
 * With it off, images are read by Nemotron (if NVIDIA_API_KEY is set), then
 * Tesseract. The limit is read from the container's cgroup when there is one.
 */
const MIN_PADDLE_BYTES = 1 * 1024 * 1024 * 1024;

function memoryLimitBytes(): number {
  const constrained = (process as any).constrainedMemory?.() as number | undefined;
  return constrained && constrained > 0 ? Math.min(constrained, os.totalmem()) : os.totalmem();
}

export const PaddleOcr = {
  /** Whether this host has enough memory to run the local PaddleOCR reader. */
  isEnabled(): boolean {
    const flag = (process.env.ENABLE_PADDLE_OCR || '').toLowerCase();
    if (flag === 'true') return true;
    if (flag === 'false') return false;
    return memoryLimitBytes() >= MIN_PADDLE_BYTES;
  },

  /** Resolves true when the native ONNX runtime loads on this host. */
  async isAvailable(): Promise<boolean> {
    try {
      await getEngine();
      return true;
    } catch (err) {
      console.warn('PaddleOCR unavailable:', (err as Error).message);
      return false;
    }
  },

  async recognise(image: Buffer): Promise<{ text: string; lines: number; meanConfidence: number }> {
    const engine = await getEngine();
    // The engine reads from a file path, not a buffer.
    const file = path.join(os.tmpdir(), `ocr-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
    // Detection runs at the image's full size and builds its input from plain JS
    // arrays, so a 1440x2566 poster peaks above 1 GB. Text on these posters is
    // large; a long side of PADDLE_MAX_SIDE keeps it readable at a fraction of the memory.
    const maxSide = Number(process.env.PADDLE_MAX_SIDE) || 960;
    const prepared = await sharp(image)
      .rotate()
      .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
    await fs.promises.writeFile(file, prepared);
    let result: Awaited<ReturnType<OcrEngine['detect']>>;
    try {
      result = await engine.detect(file);
    } finally {
      fs.promises.unlink(file).catch(() => undefined);
    }
    const lines = (Array.isArray(result) ? result : result.texts) ?? [];
    if (!lines.length) throw new Error('No text could be read from that image.');

    const meanConfidence = lines.reduce((s, l) => s + (l.mean ?? 0), 0) / lines.length;
    const rawText = looksLikeArrivalsBoard(lines) ? arrivalsText(lines) : plainText(lines);
    // PaddleOCR sometimes returns full-width brackets, which the row parser does not accept.
    const text = rawText.replace(/（/g, '(').replace(/）/g, ')');
    return { text, lines: lines.length, meanConfidence };
  },
};

function centreY(l: OcrLine): number {
  const ys = l.box.map(p => p[1]);
  return (Math.min(...ys) + Math.max(...ys)) / 2;
}
function leftX(l: OcrLine): number {
  return Math.min(...l.box.map(p => p[0]));
}

function sortedTopDown(lines: OcrLine[]): OcrLine[] {
  return [...lines].sort((a, b) => centreY(a) - centreY(b) || leftX(a) - leftX(b));
}

/** Generic reading order: top to bottom, left to right within a row. */
function plainText(lines: OcrLine[]): string {
  const rows: OcrLine[][] = [];
  for (const l of sortedTopDown(lines)) {
    const last = rows[rows.length - 1];
    const heights = l.box.map(p => p[1]);
    const h = Math.max(...heights) - Math.min(...heights);
    if (last && Math.abs(centreY(last[0]) - centreY(l)) < h * 0.5) last.push(l);
    else rows.push([l]);
  }
  return rows
    .map(r => r.sort((a, b) => leftX(a) - leftX(b)).map(l => l.text).join(' '))
    .map(unglueWords)
    .join('\n');
}

/**
 * Words these reports always contain. PaddleOCR sometimes drops the spaces on
 * styled or tightly-set text ("APMCBENGALURU"); a glued token is only split
 * when it breaks cleanly into these words, so nothing else is ever altered.
 */
const KNOWN_WORDS = [
  'APMC', 'BENGALURU', 'BANGALORE', 'YESWANTHPUR', 'YESWANTHAPURA', 'DASANAPURA', 'ONION', 'ONIONS', 'POTATO',
  'GARLIC', 'GINGER', 'TOMATO', 'MARKET', 'REPORT', 'ARRIVALS', 'ARRIVAL', 'RATES', 'RATE', 'MAHARASHTRA',
  'KARNATAKA', 'VIJAYAPURA', 'NEW', 'OLD', 'TRUCKS', 'BAGS', 'WISE', 'AVERAGE', 'QUALITY', 'MEDIUM', 'EXTRA',
  'BIG', 'ONLY', 'LOT', 'SALES', 'SLOW', 'FAST', 'NORMAL', 'DATE', 'YARD', 'SUB', 'TOTAL', 'VEHICLES', 'WEATHER',
  'CLOUDY', 'SUNNY', 'FOR', 'KG', 'QUINTAL', 'AGRICULTURAL', 'PRODUCE', 'COMMITTEE',
];
const KNOWN_SET = new Set(KNOWN_WORDS);

/** Frequent single-letter OCR confusions in these reports' place names. */
const OCR_FIXES: [RegExp, string][] = [[/VUAYAPURA/gi, 'VIJAYAPURA']];

/** Splits one letters-only word into known words when it breaks cleanly; else returns it unchanged. */
function splitKnown(raw: string): string {
  let word = raw;
  for (const [re, to] of OCR_FIXES) word = word.replace(re, to);
  const upper = word.toUpperCase();
  if (KNOWN_SET.has(upper)) return word;
  if (word.length < 8) return word === raw ? raw : word;
  // Shortest-split DP: dp[i] = word boundaries covering upper[0..i].
  const dp: (number[] | null)[] = new Array(upper.length + 1).fill(null);
  dp[0] = [];
  for (let i = 1; i <= upper.length; i++) {
    for (let j = Math.max(0, i - 14); j < i; j++) {
      if (dp[j] && KNOWN_SET.has(upper.slice(j, i))) {
        const cand = [...dp[j]!, i];
        if (!dp[i] || cand.length < dp[i]!.length) dp[i] = cand;
      }
    }
  }
  const cuts = dp[upper.length];
  if (!cuts || cuts.length < 2) return word;
  const parts: string[] = [];
  let prev = 0;
  for (const c of cuts) { parts.push(word.slice(prev, c)); prev = c; }
  return parts.join(' ');
}

function unglueWords(rawLine: string): string {
  // "onions74,000+" / "RATES3000" / "DATE22.08.2026": a word fused to the number after it.
  const line = rawLine.replace(/([A-Za-z]{3,})(?=\d)/g, '$1 ');
  return line
    .split(/(\s+)/)
    .map(tok => {
      // A number whose zeros were read as the letter o: "74,0o0+" -> "74,000+", "1OO" -> "100".
      if (/^[\d,.+oO-]*\d[\d,.+oO-]*$/.test(tok) && /[oO]/.test(tok)) return tok.replace(/[oO]/g, '0');
      // "TRUCKS-MAHARASHTRAONIONS" -> "TRUCKS - MAHARASHTRA ONIONS": the report
      // layout puts spaces around the dash, and the parser keys on them.
      const compound = /^([A-Za-z]+(?:-[A-Za-z]+)+)([.,:;]*)$/.exec(tok);
      if (compound) return compound[1].split('-').map(splitKnown).join(' - ') + compound[2];
      const m = /^([A-Za-z]+)([.,:;]*)$/.exec(tok);
      if (!m) return tok;
      return splitKnown(m[1]) + m[2];
    })
    .join('');
}

function looksLikeArrivalsBoard(lines: OcrLine[]): boolean {
  const all = lines.map(l => l.text.toUpperCase()).join(' ');
  return /VEHICLE/.test(all) && /BAGS?/.test(all) && PRODUCTS.some(p => all.includes(p));
}

/** "11.477" / "23012" / "4,774" -> "11,477" / "23,012" / "4,774". */
function formatCount(raw: string): string {
  const digits = raw.replace(/[.,\s]/g, '');
  if (!digits) return raw;
  // Keep zero-padded counts exactly as printed ("000", "08").
  if (/^0\d*$/.test(digits)) return digits;
  return Number(digits).toLocaleString('en-US');
}

function numbersIn(text: string): string[] {
  // Strip the total expression and dates so they are never mistaken for counts.
  return text.match(/\d[\d.,]*/g) ?? [];
}

function arrivalsText(lines: OcrLine[]): string {
  const sorted = sortedTopDown(lines);
  const out: string[] = [];

  // Product-name anchors: any line carrying a product word.
  const anchors = sorted
    .map(l => ({ l, product: PRODUCTS.find(p => new RegExp(`\\b${p}`, 'i').test(l.text)) }))
    .filter((a): a is { l: OcrLine; product: string } => Boolean(a.product));

  const used = new Set<OcrLine>();

  for (const l of sorted) {
    const up = l.text.toUpperCase().replace(/\s+/g, ' ').trim();
    const anchor = anchors.find(a => a.l === l);

    // Section headers and headings: text with no digits at all.
    if (!anchor && !/\d/.test(up) && !/^(BAGS?|VEHICLES?)( (BAGS?|VEHICLES?))*$/.test(up)) {
      out.push(spaceOut(up));
      continue;
    }

    if (/TOTAL/.test(up) && /[=+]/.test(up)) {
      out.push(`TOTAL VEHICLES ${up.replace(/^.*?(\d)/, '$1')}`);
      continue;
    }

    if (/^DATE\b|\d{1,2}[-./]\d{1,2}[-./]\d{2,4}/.test(up) && !anchor) {
      out.push(spaceOut(up));
      continue;
    }

    if (anchor) {
      const y = centreY(l);
      // Everything on this row, wherever the detector split it: the bag count
      // sometimes sits in a box centred a little above the product name.
      const near = sorted.filter(o => !used.has(o) && Math.abs(centreY(o) - y) < 45);
      const nums = near.flatMap(o => numbersIn(o.text.toUpperCase()));
      near.forEach(o => used.add(o));
      if (nums.length >= 2) {
        out.push(`${anchor.product} ${formatCount(nums[0])} BAGS ${nums[1]} VEHICLES`);
      } else if (nums.length === 1) {
        out.push(`${anchor.product} ${formatCount(nums[0])} BAGS`);
      }
    }
  }
  return out.join('\n');
}

/** Detectors glue words on stylised text: "YESWANTHAPURAAPMCYARD". */
function spaceOut(s: string): string {
  return s
    .replace(/APMCYARD/g, 'APMC YARD')
    .replace(/([A-Z])APMC/g, '$1 APMC')
    .replace(/([A-Z])SUB\s?MARKET/g, '$1 SUB MARKET')
    .replace(/SUBMARKET/g, 'SUB MARKET')
    .replace(/MARKETCOMMITTEE/g, 'MARKET COMMITTEE')
    .replace(/PURBENGALURU/g, 'PUR BENGALURU')
    .replace(/MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY/g, m => ` ${m} `)
    .replace(/ARRIVALS/g, ' ARRIVALS')
    .replace(/\s+/g, ' ')
    .trim();
}
