import { parseArrivalsMessage } from '../parser/arrivalsParser';

/**
 * Scores an image transcript so two readers' output can be compared without
 * knowing the right answer. Higher is better. It rewards what a good read of
 * these reports must contain, using checks the report itself provides:
 *
 *  - Arrivals board: how many product rows were found, and — the strong signal —
 *    whether each market's vehicle counts add up to the total printed on the
 *    board ("145+350=495").
 *  - Rate report: how many price ranges ("4300-4500") were found.
 *
 * This is a tie-breaker between readers, not a verdict on correctness: the
 * verify screen still has to confirm every number.
 */
export function scoreTranscript(text: string): {
  score: number;
  kind: 'arrivals' | 'rates' | 'unknown';
  detail: string;
  /** Arrivals only: did every market's vehicle count match the printed total? null when there is nothing to check against. */
  totalsOk: boolean | null;
} {
  const arrivals = parseArrivalsMessage(text);
  const markets = arrivals.data.markets;
  const products = markets.reduce((n, m) => n + m.products.length, 0);

  if (products > 0) {
    let score = 1000 + products * 10;
    let matched = 0;
    const parts = arrivals.data.totalVehicles?.parts ?? [];
    markets.forEach((m, i) => {
      const printed = parts[i];
      if (printed === undefined) return;
      const read = m.products.reduce((s, p) => s + (p.vehicleValue ?? 0), 0);
      if (read === printed) matched++;
    });
    score += matched * 50;
    const totalsOk = parts.length ? matched === parts.length && markets.length === parts.length : null;
    return { score, kind: 'arrivals', detail: `${products} rows, ${matched}/${parts.length} market totals match`, totalsOk };
  }

  const ranges = (text.match(/\d{3,5}\s*[-–]\s*\d{3,5}/g) ?? []).length;
  const digits = (text.match(/\d+/g) ?? []).length;
  if (ranges > 0) {
    return { score: ranges * 10 + digits * 0.1, kind: 'rates', detail: `${ranges} price ranges`, totalsOk: null };
  }
  return { score: digits * 0.1, kind: 'unknown', detail: `${digits} numbers`, totalsOk: null };
}
