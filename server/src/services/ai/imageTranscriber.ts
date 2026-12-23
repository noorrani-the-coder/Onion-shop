import path from 'path';
import sharp from 'sharp';
import { createWorker, PSM } from 'tesseract.js';
import { PaddleOcr } from './paddleOcr';
import { NemotronParse } from './nemotronParse';
import { GeminiVision } from './geminiVision';
import { scoreTranscript } from './readerScore';

/**
 * Reads the text off a photographed or forwarded market report.
 *
 * This deliberately stops at transcription. It could be asked for structured
 * JSON in one shot, but then a misread digit would arrive already dressed as a
 * rate, with nothing to check it against. Producing text first means the
 * existing parser does the structuring it is already tested for, and the
 * operator sees the transcript the numbers came from — so "4300" that should
 * have been "4800" is catchable rather than invisible.
 *
 * Nothing here is authoritative: the result goes to the verify screen for a
 * human to confirm before any poster is made from it.
 */

const OLLAMA_HOST = process.env.OLLAMA_HOST || 'https://ollama.com';
const VISION_MODEL = process.env.OLLAMA_VISION_MODEL || 'gemma4:31b';

/** Below this, even a good model is guessing at four-digit rates. */
const MIN_USEFUL_WIDTH = 500;

/**
 * Upper bound on what gets sent. Big enough for small print on a board,
 * small enough that a trader on mandi data is not uploading 8 megapixels.
 */
const MAX_WIDTH = 1600;

/** Bundled English language data (no runtime download). */
const LANG_PATH = path.dirname(require.resolve('@tesseract.js-data/eng/package.json')) + '/4.0.0_best_int';

const PROMPT = [
  'This is a photograph or screenshot of an Indian agricultural market (APMC) report.',
  'Transcribe every line of text and every number exactly as printed, top to bottom.',
  '',
  'Rules:',
  '- Copy digits exactly, including commas and leading zeros (07 stays 07).',
  '- Keep rate ranges as written, e.g. 4300-4500.',
  '- Do not convert, total, correct or explain anything.',
  '- If a character is unreadable, write ? in its place rather than guessing.',
  '- Output plain text only: no markdown, no commentary, no JSON.',
].join('\n');

export interface TranscriptionResult {
  text: string;
  /** What was actually sent to the model, for the caller to report. */
  source: { width: number; height: number; sentWidth: number };
  /** Which reader produced the text: paddleocr, nemotron, ollama or tesseract. */
  reader?: string;
}

export class ImageTranscriber {
  /** Always true: with no Ollama key the local OCR engine reads the image. */
  public static get isConfigured(): boolean {
    return true;
  }

  /** True when the higher-accuracy Ollama vision model is available. */
  public static get hasVisionModel(): boolean {
    return Boolean(process.env.OLLAMA_API_KEY);
  }

  /**
   * Returns the text visible in `imageBuffer`.
   *
   * Throws rather than returning an empty string: a silent blank would flow
   * into the parser and come back as a report with every field missing, which
   * looks like a bad photo instead of a failed call.
   */
  public static transcribe(imageBuffer: Buffer): Promise<TranscriptionResult> {
    // One image at a time: two readers at once on a small host doubles peak memory.
    const run = ImageTranscriber.queue.then(() => ImageTranscriber.transcribeNow(imageBuffer));
    ImageTranscriber.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private static queue: Promise<void> = Promise.resolve();

  private static async transcribeNow(imageBuffer: Buffer): Promise<TranscriptionResult> {
    const meta = await sharp(imageBuffer).metadata();
    if (!meta.width || !meta.height) throw new Error('That file does not look like an image.');
    if (meta.width < MIN_USEFUL_WIDTH) {
      throw new Error(
        `That image is only ${meta.width}px wide — too small to read rates from reliably. Send a larger screenshot.`
      );
    }
    const dims = (sent: number) => ({ width: meta.width as number, height: meta.height as number, sentWidth: sent });

    /**
     * 1. Run the local PaddleOCR reader and, if NVIDIA_API_KEY is set, Nemotron
     * 3.5 Parse at the same time, then keep whichever transcript scores better.
     * Neither reader wins on every image (Paddle is better on dark photos and
     * the classic rate poster, Nemotron on clean or blurry boards), so the
     * choice is made per image from checks the report itself provides.
     */
    const candidates: { reader: string; text: string; sentWidth: number }[] = [];
    const jobs: Promise<void>[] = [];
    if (PaddleOcr.isEnabled()) {
      jobs.push(
        PaddleOcr.recognise(imageBuffer).then(
          r => { if (r.text.trim()) candidates.push({ reader: 'paddleocr', text: r.text, sentWidth: meta.width as number }); },
          err => console.warn('PaddleOCR failed:', (err as Error).message)
        )
      );
    }
    if (NemotronParse.isConfigured) {
      jobs.push(
        NemotronParse.transcribe(imageBuffer).then(
          r => { if (/\d/.test(r.text)) candidates.push({ reader: 'nemotron', text: r.text, sentWidth: Math.min(meta.width as number, 1664) }); },
          err => console.warn('Nemotron Parse failed:', (err as Error).message)
        )
      );
    }
    await Promise.all(jobs);

    if (candidates.length) {
      // Ties go to PaddleOCR: it is local and deterministic.
      const scored = candidates
        .map(c => ({ c, s: scoreTranscript(c.text) }))
        .sort((a, b) => b.s.score - a.s.score || (a.c.reader === 'paddleocr' ? -1 : 1));
      console.log(
        'Image readers:',
        scored.map(x => `${x.c.reader}=${x.s.score.toFixed(1)} (${x.s.detail})`).join(' | '),
        '-> using', scored[0].c.reader
      );
      const best = scored[0].c;

      // An arrivals board prints its own vehicle totals. If the best local read
      // does not add up to them, a row was lost or misread: give Gemini a go and
      // take its read when it does add up (or is simply better).
      if (scored[0].s.totalsOk === false && GeminiVision.isConfigured) {
        try {
          const g = await GeminiVision.transcribe(imageBuffer);
          const gs = scoreTranscript(g.text);
          console.log(`Image readers: ${best.reader} totals did not match -> gemini=${gs.score.toFixed(1)} (${gs.detail})`);
          if (gs.totalsOk === true || gs.score > scored[0].s.score) {
            return { text: g.text, source: dims(Math.min(meta.width as number, 1600)), reader: 'gemini' };
          }
        } catch (err) {
          console.warn('Gemini second opinion failed:', (err as Error).message);
        }
      }
      return { text: best.text, source: dims(best.sentWidth), reader: best.reader };
    }

    // 1b. Neither primary reader produced text (e.g. Nemotron is down and
    // PaddleOCR is off on a small host): ask Gemini before settling for Tesseract.
    if (GeminiVision.isConfigured) {
      try {
        const g = await GeminiVision.transcribe(imageBuffer);
        console.log('Image readers: primary readers failed -> using gemini');
        return { text: g.text, source: dims(Math.min(meta.width as number, 1600)), reader: 'gemini' };
      } catch (err) {
        console.warn('Gemini failed:', (err as Error).message);
      }
    }

    // 2. Ollama vision, only if a key is configured (optional).
    const apiKey = process.env.OLLAMA_API_KEY;
    if (!apiKey) return this.transcribeLocally(imageBuffer);
    try {
      return await this.transcribeWithOllama(imageBuffer, apiKey);
    } catch (err) {
      // The model is unreachable or refused: fall back to local OCR rather
      // than failing the whole request. Unreadable/too-small images still throw.
      console.warn('Ollama image read failed, falling back to local OCR:', err);
      return this.transcribeLocally(imageBuffer);
    }
  }

  /** Local readers, best first: PaddleOCR (ONNX), then Tesseract (WASM). No key, no internet. */
  private static async transcribeLocally(imageBuffer: Buffer): Promise<TranscriptionResult> {
    const meta = await sharp(imageBuffer).metadata();
    if (!meta.width || !meta.height) throw new Error('That file does not look like an image.');
    if (meta.width < MIN_USEFUL_WIDTH) {
      throw new Error(
        `That image is only ${meta.width}px wide — too small to read rates from reliably. Send a larger screenshot.`
      );
    }
    if (PaddleOcr.isEnabled()) {
      try {
        const r = await PaddleOcr.recognise(imageBuffer);
        if (r.text.trim()) {
          return { text: r.text, source: { width: meta.width, height: meta.height, sentWidth: meta.width }, reader: 'paddleocr' };
        }
      } catch (err) {
        console.warn('PaddleOCR failed, falling back to Tesseract:', (err as Error).message);
      }
    }
    return this.transcribeWithOcr(imageBuffer);
  }

  /** Tesseract (tesseract.js, WASM): plain printed text only. */
  private static async transcribeWithOcr(imageBuffer: Buffer): Promise<TranscriptionResult> {
    const meta = await sharp(imageBuffer).metadata();
    if (!meta.width || !meta.height) throw new Error('That file does not look like an image.');
    if (meta.width < MIN_USEFUL_WIDTH) {
      throw new Error(
        `That image is only ${meta.width}px wide — too small to read rates from reliably. Send a larger screenshot.`
      );
    }

    // OCR does best on large, high-contrast, upright greyscale text.
    const sentWidth = Math.min(Math.max(meta.width, 1800), 2400);
    const prepared = await sharp(imageBuffer)
      .rotate()
      .resize({ width: sentWidth, kernel: 'lanczos3' })
      .grayscale()
      .normalize()
      .sharpen()
      .png()
      .toBuffer();

    const worker = await createWorker('eng', 1, {
      langPath: LANG_PATH,
      gzip: true,
      cacheMethod: 'none',
    });
    try {
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.AUTO,
        preserve_interword_spaces: '1',
      });
      const { data } = await worker.recognize(prepared);
      const text = (data.text || '').trim();
      if (!text || data.confidence < 50) {
        throw new Error('That image could not be read reliably. Try a clearer photo, or paste the text instead.');
      }
      return { text, source: { width: meta.width, height: meta.height, sentWidth } };
    } finally {
      await worker.terminate();
    }
  }

  private static async transcribeWithOllama(
    imageBuffer: Buffer,
    apiKey: string
  ): Promise<TranscriptionResult> {

    const meta = await sharp(imageBuffer).metadata();
    if (!meta.width || !meta.height) throw new Error('That file does not look like an image.');
    if (meta.width < MIN_USEFUL_WIDTH) {
      throw new Error(
        `That image is only ${meta.width}px wide — too small to read rates from reliably. Send a larger screenshot.`
      );
    }

    const sentWidth = Math.min(meta.width, MAX_WIDTH);
    const prepared = await sharp(imageBuffer)
      .rotate() // phone cameras record orientation rather than applying it
      .resize({ width: sentWidth, withoutEnlargement: true, kernel: 'lanczos3' })
      .jpeg({ quality: 90 })
      .toBuffer();

    const response = await fetch(`${OLLAMA_HOST}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: VISION_MODEL,
        stream: false,
        messages: [{ role: 'user', content: PROMPT, images: [prepared.toString('base64')] }],
      }),
    });

    if (!response.ok) {
      throw new Error(`Could not read the image (${response.status}). ${await response.text()}`.slice(0, 300));
    }

    const result = (await response.json()) as { message?: { content?: string } };
    const text = (result.message?.content || '').trim();
    if (!text) throw new Error('The image reader returned nothing. Try a clearer photo.');

    return {
      text,
      source: { width: meta.width, height: meta.height, sentWidth },
    };
  }
}
