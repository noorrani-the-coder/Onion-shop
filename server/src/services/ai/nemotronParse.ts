import sharp from 'sharp';

/**
 * NVIDIA Nemotron 3.5 Parse — hosted document-parsing model.
 *
 * Not a chat API: one page image goes up as multipart/form-data and a single
 * `content` string comes back, with Markdown text plus layout tokens
 * (<x_0.12><y_0.30>, <class_Text>) and tables as LaTeX tabular. This file turns
 * that into plain lines the existing parsers already understand.
 *
 * Set NVIDIA_API_KEY to enable it (free key from build.nvidia.com). Without
 * the key, callers skip it and use the local readers.
 *
 * Like every reader in this app, the output is a transcript for a person to
 * verify — never an authority on the numbers.
 */

const URL =
  process.env.NEMOTRON_PARSE_URL ||
  'https://ai.api.nvidia.com/v1/retrieval/nvidia/nemotron-3.5-parse/parse';

/** Model card: recommended maximum input is 1664 x 2048 (w x h). */
const MAX_W = 1664;
const MAX_H = 2048;

export interface NemotronResult {
  text: string;
  finishReason: string;
}

export class NemotronParse {
  public static get isConfigured(): boolean {
    return Boolean(process.env.NVIDIA_API_KEY);
  }

  public static async transcribe(imageBuffer: Buffer): Promise<NemotronResult> {
    const apiKey = process.env.NVIDIA_API_KEY;
    if (!apiKey) throw new Error('NVIDIA_API_KEY is not set.');

    const prepared = await sharp(imageBuffer)
      .rotate()
      .resize({ width: MAX_W, height: MAX_H, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 92 })
      .toBuffer();

    const form = new FormData();
    form.append('document', new Blob([new Uint8Array(prepared)], { type: 'image/jpeg' }), 'page.jpg');
    form.append(
      'options',
      new Blob([JSON.stringify({ decoding: { max_output_tokens: 9000 } })], { type: 'application/json' })
    );

    // NVIDIA's hosted endpoint answers 503/429 now and then ("content safety
    // screening is temporarily unavailable"). On a host with no other good reader
    // that sends the image to Tesseract, so retry a couple of times first.
    let res: Response | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await fetch(URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
        body: form,
        signal: AbortSignal.timeout(60_000),
      });
      if (res.ok || (res.status !== 429 && res.status < 500) || attempt === 2) break;
      await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
    }
    if (!res || !res.ok) {
      if (!res) throw new Error('Nemotron Parse: no response.');
      throw new Error(`Nemotron Parse ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }

    const body = (await res.json()) as { content?: string; finish_reason?: string };
    const text = cleanParseOutput(body.content || '');
    if (!text) throw new Error('Nemotron Parse returned no text.');
    return { text, finishReason: body.finish_reason || 'stop' };
  }
}

/**
 * Strips the model's layout tokens and flattens LaTeX tables into one line per
 * row, so "ONION & 11,477 & BAGS & 35 \\" becomes "ONION 11,477 BAGS 35".
 */
export function cleanParseOutput(content: string): string {
  /**
   * The model lists blocks by type, not by position: on a two-section rate
   * poster it returns every heading first and then both tables, so the rows
   * lose the heading they sit under (and all of them end up under the last
   * heading it printed). Each block is wrapped in its own coordinates —
   * "<x_0.03><y_0.34> ...text... <x_0.96><y_0.51><class_Table>", the leading
   * pair being the top-left corner — so sorting by that corner restores the
   * order a person reads the page in.
   */
  const BLOCK_RE = /<x_([\d.]+)><y_([\d.]+)>([\s\S]*?)<x_[\d.]+><y_[\d.]+><class_[\w-]+>/g;
  const blocks = [...content.matchAll(BLOCK_RE)].map(m => ({ x: Number(m[1]), y: Number(m[2]), text: m[3] }));
  let t = blocks.length
    ? blocks.sort((a, b) => a.y - b.y || a.x - b.x).map(b => b.text).join('\n')
    : content;

  // Layout tokens: <x_0.12> <y_0.30> <class_Section-header> <...>
  t = t.replace(/<(?:x|y)_[\d.]+>/g, '').replace(/<class_[\w-]+>/g, '');

  // LaTeX tables: keep the cells, drop the markup.
  t = t.replace(/\\begin\{tabular\}\{[^}]*\}/g, '').replace(/\\end\{tabular\}/g, '');
  t = t.replace(/\\(?:hline|toprule|midrule|bottomrule)/g, '');
  t = t.replace(/\\\\/g, '\n'); // row break
  t = t.replace(/\s*&\s*/g, ' '); // cell break

  // Markdown noise that is not part of what was printed.
  t = t.replace(/\*\*|__/g, '').replace(/^#{1,6}\s+/gm, '');
  // Markdown emphasis on single words: _BAGS_ / *BAGS* -> BAGS
  t = t.replace(/(^|[\s(])[_*]+([A-Za-z][A-Za-z .&/-]*?)[_*]+(?=$|[\s).,:])/gm, '$1$2');
  // Italic wrappers around a whole line or phrase: "_kindly avoid arguments,_"
  t = t.replace(/^_+|_+$/gm, '');
  // Markdown table pipes and separator rows.
  t = t.replace(/^[ \t]*\|?[ \t]*:?-{2,}[-|: \t]*$/gm, '').replace(/[ \t]*\|[ \t]*/g, ' ');

  const lines = t
    .split('\n')
    .map(l => l.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean);

  // The model sometimes puts a label and its value on separate lines
  // ("DATE" / "30-11-2026 MONDAY", "TOTAL VEHICLES" / "145+350=495"):
  // rejoin them so the downstream parsers see one line.
  const out: string[] = [];
  for (const line of lines) {
    const prev = out[out.length - 1];
    if (prev && /^(DATE|TOTAL(?: VEHICLES?| TRUCKS?)?)\s*:?$/i.test(prev)) {
      out[out.length - 1] = `${prev} ${line}`;
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
}
