/**
 * Arrivals boards as the different readers return them. Run: npx ts-node test/arrivalsCases.ts
 */
import { parseArrivalsMessage } from '../src/services/parser/arrivalsParser';

const EXPECT = {
  markets: [
    { name: 'YESWANTHAPURA APMC YARD', rows: ['ONION 56,640 212', 'POTATO 12,524 50', 'GARLIC 3,392 10', 'GINGER 548 15'] },
    { name: 'DASANAPURA SUB MARKET', rows: ['ONION 2,565 09', 'POTATO 458 01', 'GARLIC 410 08', 'GINGER 000 00'] },
  ],
  total: { total: 305, parts: [287, 18] },
  date: '23-12-2026',
};

const FOOTER = `B RAMALINGAPPA & SON'S\n+91 9986669488\n+91 9986669436\nInstagram Reel Description\n`;
const cases: { name: string; text: string }[] = [
  {
    name: 'one cell per line (Gemini default)',
    text: `APMC BENGALURU\nDAILY ARRIVALS REPORT\nDATE 23.12.2026 WEDNESDAY\nYESWANTHAPURA APMC YARD\nITEM\nBAGS\nVEHICLES\nONION\n56,640\n212\nPOTATO\n12,524\n50\nGARLIC\n3,392\n10\nGINGER\n548\n15\nDASANAPURA SUB MARKET\nITEM\nBAGS\nVEHICLES\nONION\n2,565\n09\nPOTATO\n458\n01\nGARLIC\n410\n08\nGINGER\n000\n00\nTOTAL VEHICLES\n287 + 18 = 305\n` + FOOTER,
  },
  {
    name: 'one row per line, units only in the headings',
    text: `APMC BENGALURU\nDAILY ARRIVALS REPORT\nDATE 23.12.2026 WEDNESDAY\nYESWANTHAPURA APMC YARD\nITEM BAGS VEHICLES\nONION 56,640 212\nPOTATO 12,524 50\nGARLIC 3,392 10\nGINGER 548 15\nDASANAPURA SUB MARKET\nITEM BAGS VEHICLES\nONION 2,565 09\nPOTATO 458 01\nGARLIC 410 08\nGINGER 000 00\nTOTAL VEHICLES 287 + 18 = 305\n` + FOOTER,
  },
  {
    name: 'rows with BAGS / VEHICLES words (PaddleOCR style)',
    text: `APMC BENGALURU\nDAILY ARRIVALS REPORT\nDATE 23.12.2026 WEDNESDAY\nYESWANTHAPURA APMC YARD\nITEM BAGS VEHICLES\nONION 56,640 BAGS 212 VEHICLES\nPOTATO 12,524 BAGS 50 VEHICLES\nGARLIC 3,392 BAGS 10 VEHICLES\nGINGER 548 BAGS 15 VEHICLES\nDASANAPURA SUB MARKET\nITEM BAGS VEHICLES\nONION 2,565 BAGS 09 VEHICLES\nPOTATO 458 BAGS 01 VEHICLES\nGARLIC 410 BAGS 08 VEHICLES\nGINGER 000 BAGS 00 VEHICLES\nTOTAL VEHICLES 287+18=305\n` + FOOTER,
  },
];

let failed = 0;
for (const c of cases) {
  const r = parseArrivalsMessage(c.text);
  const got = r.data.markets.map(m => ({ name: m.name, rows: m.products.map(p => `${p.name} ${p.arrival} ${p.vehicles}`) }));
  const problems: string[] = [];
  if (JSON.stringify(got) !== JSON.stringify(EXPECT.markets)) problems.push(`markets\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(EXPECT.markets)}`);
  if (JSON.stringify(r.data.totalVehicles) !== JSON.stringify(EXPECT.total)) problems.push(`total ${JSON.stringify(r.data.totalVehicles)}`);
  if (r.data.reportDateDisplay !== EXPECT.date) problems.push(`date ${r.data.reportDateDisplay}`);
  if (r.warnings.length) problems.push(`warnings: ${r.warnings.join(' | ')}`);
  if (problems.length) { failed++; console.log(`✗ ${c.name}`); problems.forEach(p => console.log(`    ${p}`)); }
  else console.log(`✓ ${c.name}`);
}
console.log(`\n${cases.length - failed}/${cases.length} cases pass`);
process.exit(failed ? 1 : 0);
