import sharp from 'sharp';

/**
 * Google Gemini 3.5 Flash-Lite as a cloud fallback reader.
 *
 * Used only when the other readers (PaddleOCR, Nemotron Parse) produced
 * nothing, so a Nemotron outage on a small host no longer drops the image to
 * Tesseract. Set GEMINI_API_KEY (free key from aistudio.google.com) to enable.
 *
 * Like every reader here, the output is a transcript for a person to verify.
 */

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const MAX_W = 1600;

const PROMPT = [
  'Transcribe every piece of text in this image exactly as printed, top to bottom.',
  'Rules:',
  '- One line of output per printed line. Keep a label and its price/number on the same line, e.g. "Big (Hotel quality) 4000-5000".',
  '- Put each section heading on its own line, followed by its rows.',
  '- For a table, write each table row on ONE line with its cells separated by single spaces (e.g. "ONION 56,640 212"), and the column headings on one line (e.g. "ITEM BAGS VEHICLES"). Never put one cell per line.',
  '- Copy numbers digit for digit, keeping commas, "+" and ranges. Never guess, round or fix a number.',
  '- Do not describe the picture, do not add commentary, do not use markdown or code fences.',
  '- Ignore logos and decoration that contain no words.',
].join('\n');

export interface GeminiResult {
  text: string;
}

export class GeminiVision {
  public static get isConfigured(): boolean {
    return Boolean(process.env.GEMINI_API_KEY);
  }

  public static async transcribe(imageBuffer: Buffer): Promise<GeminiResult> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error('GEMINI_API_KEY is not set.');

    const prepared = await sharp(imageBuffer)
      .rotate()
      .resize({ width: MAX_W, withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toBuffer();

    const body = JSON.stringify({
      contents: [
        {
          parts: [
            { text: PROMPT },
            { inline_data: { mime_type: 'image/jpeg', data: prepared.toString('base64') } },
          ],
        },
      ],
      generationConfig: { temperature: 0, maxOutputTokens: 4096 },
    });

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
    let res: Response | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(45_000),
      });
      if (res.ok || (res.status !== 429 && res.status < 500) || attempt === 1) break;
      await new Promise(r => setTimeout(r, 2000));
    }
    if (!res || !res.ok) {
      const detail = res ? (await res.text()).slice(0, 200) : 'no response';
      throw new Error(`Gemini ${res?.status ?? ''}: ${detail}`);
    }

    const json = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const raw = (json.candidates?.[0]?.content?.parts ?? []).map(p => p.text ?? '').join('\n');
    const text = raw
      .replace(/^```[a-z]*\s*$/gim, '')
      .replace(/\*\*/g, '')
      .split('\n')
      .map(l => l.trimEnd())
      .join('\n')
      .trim();
    if (!/\d/.test(text)) throw new Error('Gemini returned no readable text.');
    return { text };
  }
}
