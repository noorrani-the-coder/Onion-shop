/**
 * Section/row extraction across the shapes the image readers actually produce
 * (Gemini, Nemotron, PaddleOCR, pasted WhatsApp text). Each case lists what a
 * person reading the poster would write down; the parser must produce the same.
 *
 * Run: npx ts-node test/sectionCases.ts
 */
import { parseMarketReportDeterministic } from '../src/services/parser/marketParser';

type Row = [string, string];
interface Expect {
  date?: string;
  arrivals?: number;
  sections: { title: string; count?: string; rows: Row[] }[];
  sales?: string;
  weather?: string | null;
}
interface Case { name: string; text: string; expect: Expect }

const HEAD = `APMC BENGALURU ONION MARKET RATE REPORT\nDate. 12.12.2026\napmc wise Arrivals\n92,265 bags (460+ trucks)\n(9 AM to 9 AM)\n`;
const FOOT = `Sales slow. Weather\nRates for 100 kg\nkindly avoid arguments, better trust your own sources.\n`;

const MH: Row[] = [['GARVA 1-2 LOT', '3800-4000'], ['GARVA', '2500-3600'], ['RED', '2000-3000']];
const KA: Row[] = [['BIG', '3200-3600'], ['MUKKAL', '2800-3200'], ['MEDIUM', '2200-2800'], ['GOLTA', '1800-2200'], ['GOLTY', '1000-1200']];
const TWO = {
  date: '2026-12-12', arrivals: 92265, sales: 'Slow', weather: null,
  sections: [
    { title: 'MAHARASHTRA NEW ONIONS', count: '30,000+ bags', rows: MH },
    { title: 'KARNATAKA NEW ONIONS', count: '60,000+ bags', rows: KA },
  ],
} as Expect;

const cases: Case[] = [
  {
    name: 'colon rows, count under heading (12.12 poster)',
    text: HEAD + `MAHARASHTRA NEW ONIONS\n30,000+ bags\nGarva 1-2 lot : 3800-4000\nGarva. : 2500-3600\nRed. : 2000-3000\nKARNATAKA NEW ONIONS\n60,000+ bags\nBig. : 3200-3600\nMukkal : 2800-3200\nMedium : 2200-2800\nGolta. : 1800-2200\nGolty. : 1000-1200\n` + FOOT,
    expect: TWO,
  },
  {
    name: 'markdown table (Gemini/Nemotron)',
    text: HEAD + `## MAHARASHTRA NEW ONIONS\n30,000+ bags\n| Garva 1-2 lot | 3800-4000 |\n| Garva. | 2500-3600 |\n| Red. | 2000-3000 |\n\n## KARNATAKA NEW ONIONS\n60,000+ bags\n| Big. | 3200-3600 |\n| Mukkal | 2800-3200 |\n| Medium | 2200-2800 |\n| Golta. | 1800-2200 |\n| Golty. | 1000-1200 |\n` + FOOT,
    expect: TWO,
  },
  {
    name: 'bullets and bold',
    text: HEAD + `**MAHARASHTRA NEW ONIONS**\n**30,000+ bags**\n- Garva 1-2 lot: 3800-4000\n- Garva: 2500-3600\n- Red: 2000-3000\n**KARNATAKA NEW ONIONS**\n**60,000+ bags**\n* Big: 3200-3600\n* Mukkal: 2800-3200\n* Medium: 2200-2800\n* Golta: 1800-2200\n* Golty: 1000-1200\n` + FOOT,
    expect: TWO,
  },
  {
    name: 'dash separator and spaced ranges',
    text: HEAD + `MAHARASHTRA NEW ONIONS 30,000+ bags\nGarva 1-2 lot - 3800 - 4000\nGarva - 2500 - 3600\nRed - 2000 - 3000\nKARNATAKA NEW ONIONS 60,000+ bags\nBig - 3200 – 3600\nMukkal - 2800 – 3200\nMedium - 2200 – 2800\nGolta - 1800 – 2200\nGolty - 1000 – 1200\n` + FOOT,
    expect: TWO,
  },
  {
    name: 'rupee sign, Rs. and "to" ranges',
    text: HEAD + `MAHARASHTRA NEW ONIONS 30,000+ bags\nGarva 1-2 lot ₹3800-4000\nGarva Rs.2500 to 3600\nRed Rs 2000 to 3000\nKARNATAKA NEW ONIONS 60,000+ bags\nBig ₹3200 to ₹3600\nMukkal ₹2800-₹3200\nMedium Rs.2200-2800\nGolta Rs. 1800 - 2200\nGolty ₹1000-1200\n` + FOOT,
    expect: TWO,
  },
  {
    name: 'state heading and "New onions N bags" on separate lines',
    text: HEAD + `Maharashtra\nNew onions 30,000+ bags\nGarva 1-2 lot : 3800-4000\nGarva. : 2500-3600\nRed. : 2000-3000\nKarnataka\nNew onions 60,000+ bags\nBig. : 3200-3600\nMukkal : 2800-3200\nMedium : 2200-2800\nGolta. : 1800-2200\nGolty. : 1000-1200\n` + FOOT,
    expect: { ...TWO, sections: [
      { title: 'MAHARASHTRA', count: '30,000+ bags', rows: MH },
      { title: 'KARNATAKA', count: '60,000+ bags', rows: KA },
    ] },
  },
  {
    name: 'a "No sales" row is kept out of the next heading',
    text: HEAD + `Maharashtra old onions.\nBig (Hotel quality) 4000-5000\nMukkal. 3000-4000\nChopda 1000-2500\nGolty, Golta, medium No sales\nKARNATAKA New onions 54,000+ bags\nExtra super - 4500-5000\nBig. - 4200-4500\nMukkal - 3800-4200\n` + FOOT,
    expect: { sales: 'Slow', weather: null, date: '2026-12-12', arrivals: 92265, sections: [
      { title: 'MAHARASHTRA OLD ONIONS', rows: [['BIG (HOTEL QUALITY)', '4000-5000'], ['MUKKAL', '3000-4000'], ['CHOPDA', '1000-2500']] },
      { title: 'KARNATAKA NEW ONIONS', count: '54,000+ bags', rows: [['EXTRA SUPER', '4500-5000'], ['BIG', '4200-4500'], ['MUKKAL', '3800-4200']] },
    ] },
  },
  {
    name: 'three sections incl. old onions with "Only 1-2 loads"',
    text: HEAD + `Maharashtra old onions. Only 1-2 loads\nBig (Hotel quality) 4000-5000\nMukkal. 3000-3500\nChopda 1500-3000\nMAHARASHTRA NEW ONIONS\n1-2 lot 4200-4500\nGarva. 3000-4000\nRed. 2000-3800\nKARNATAKA\nNew onions 65,000+ bags\nBig. 3500-4000\nMukkal 3000-3500\nMedium 2500-3000\nGolta. 2000-2500\nGolty. 1000-1500\n` + FOOT,
    expect: { sales: 'Slow', weather: null, date: '2026-12-12', arrivals: 92265, sections: [
      { title: 'MAHARASHTRA OLD ONIONS', count: '1-2 loads', rows: [['BIG (HOTEL QUALITY)', '4000-5000'], ['MUKKAL', '3000-3500'], ['CHOPDA', '1500-3000']] },
      { title: 'MAHARASHTRA NEW ONIONS', rows: [['1-2 LOT', '4200-4500'], ['GARVA', '3000-4000'], ['RED', '2000-3800']] },
      { title: 'KARNATAKA', count: '65,000+ bags', rows: [['BIG', '3500-4000'], ['MUKKAL', '3000-3500'], ['MEDIUM', '2500-3000'], ['GOLTA', '2000-2500'], ['GOLTY', '1000-1500']] },
    ] },
  },
  {
    name: 'date written in other ways',
    text: `APMC BENGALURU\nDate: 12-12-2026\nMaharashtra onions\nBig 4000-4500\nMukkal 3500-4000\nKarnataka onions\nBig 3200-3600\n`,
    expect: { date: '2026-12-12', sections: [
      { title: 'MAHARASHTRA ONIONS', rows: [['BIG', '4000-4500'], ['MUKKAL', '3500-4000']] },
      { title: 'KARNATAKA ONIONS', rows: [['BIG', '3200-3600']] },
    ] },
  },
  {
    name: 'date with slashes and two-digit year',
    text: `APMC BENGALURU\nDate 12/12/26\nOnions\nBig 4000-4500\n`,
    expect: { date: '2026-12-12', sections: [{ title: 'ONIONS', rows: [['BIG', '4000-4500']] }] },
  },
  {
    name: 'rows with a unit suffix',
    text: `APMC BENGALURU\nDate 12.12.2026\nMaharashtra onions\nBig 4000-4500 /qtl\nMukkal 3500-4000 per quintal\nMedium ₹3000-3500 per qtl\n`,
    expect: { date: '2026-12-12', sections: [
      { title: 'MAHARASHTRA ONIONS', rows: [['BIG', '4000-4500'], ['MUKKAL', '3500-4000'], ['MEDIUM', '3000-3500']] },
    ] },
  },
  {
    name: 'single rate rows and comma thousands',
    text: `APMC BENGALURU\nDate 12.12.2026\nPotato\nBig 1,800\nMedium 1,500-1,700\nSmall 1,200\n`,
    expect: { date: '2026-12-12', sections: [
      { title: 'POTATO', rows: [['BIG', '1800'], ['MEDIUM', '1500-1700'], ['SMALL', '1200']] },
    ] },
  },
  {
    name: 'trailing words after the rate',
    text: `APMC BENGALURU\nDate 12.12.2026\nKarnataka onions\nBig 3200-3600 (up 100)\nMukkal 2800-3200 steady\n`,
    expect: { date: '2026-12-12', sections: [
      { title: 'KARNATAKA ONIONS', rows: [['BIG', '3200-3600'], ['MUKKAL', '2800-3200']] },
    ] },
  },
  {
    name: 'label with a leading number',
    text: `APMC BENGALURU\nDate 12.12.2026\nKarnataka onions\n60% kaccha 2500-3000\nBig 3200-3600\n`,
    expect: { date: '2026-12-12', sections: [
      { title: 'KARNATAKA ONIONS', rows: [['60% KACCHA', '2500-3000'], ['BIG', '3200-3600']] },
    ] },
  },
  {
    name: 'sales and weather on separate lines',
    text: `APMC BENGALURU\nDate 12.12.2026\nKarnataka onions\nBig 3200-3600\nSales: Normal\nWeather: Sunny\n`,
    expect: { sales: 'Normal', weather: 'Sunny', sections: [{ title: 'KARNATAKA ONIONS', rows: [['BIG', '3200-3600']] }] },
  },
  {
    name: 'OCR noise lines between sections are ignored',
    text: HEAD + `MAHARASHTRA NEW ONIONS\n30,000+ bags\nGarva 1-2 lot : 3800-4000\nGarva. : 2500-3600\nRed. : 2000-3000\n- - -\n~\nKARNATAKA NEW ONIONS\n60,000+ bags\nBig. : 3200-3600\nMukkal : 2800-3200\nMedium : 2200-2800\nGolta. : 1800-2200\nGolty. : 1000-1200\n` + FOOT,
    expect: TWO,
  },
  {
    name: 'label and rate on separate lines (column layout)',
    text: HEAD + `MAHARASHTRA NEW ONIONS\n30,000+ bags\nGarva 1-2 lot\n3800-4000\nGarva.\n2500-3600\nRed.\n2000-3000\nKARNATAKA NEW ONIONS\n60,000+ bags\nBig.\n3200-3600\nMukkal\n2800-3200\nMedium\n2200-2800\nGolta.\n1800-2200\nGolty.\n1000-1200\n` + FOOT,
    expect: TWO,
  },
  {
    name: 'all labels then all rates (two columns read one after the other)',
    text: HEAD + `KARNATAKA NEW ONIONS\n60,000+ bags\nBig.\nMukkal\nMedium\nGolta.\nGolty.\n3200-3600\n2800-3200\n2200-2800\n1800-2200\n1000-1200\n` + FOOT,
    expect: { sections: [{ title: 'KARNATAKA NEW ONIONS', count: '60,000+ bags', rows: KA }] },
  },
  {
    name: 'rate printed before the label',
    text: HEAD + `KARNATAKA NEW ONIONS\n60,000+ bags\n3200-3600 Big\n2800-3200 Mukkal\n2200-2800 Medium\n1800-2200 Golta\n1000-1200 Golty\n` + FOOT,
    expect: { sections: [{ title: 'KARNATAKA NEW ONIONS', count: '60,000+ bags', rows: KA }] },
  },
  {
    name: 'arrivals worded as Total Arrivals / vehicles',
    text: `APMC BENGALURU\nDate 12.12.2026\nTotal Arrivals: 92,265 bags\nTotal vehicles 460+\nKarnataka onions\nBig 3200-3600\n`,
    expect: { date: '2026-12-12', arrivals: 92265, sections: [{ title: 'KARNATAKA ONIONS', rows: [['BIG', '3200-3600']] }] },
  },
  {
    name: 'WhatsApp style with emoji',
    text: `🧅 APMC BENGALURU 🧅\n📅 Date: 12.12.2026\n🚚 Arrivals: 92,265 bags (460+ trucks)\n\n🔴 Maharashtra new onions\nGarva 3800-4000\nRed 2000-3000\n\n🟢 Karnataka new onions\nBig 3200-3600\nMukkal 2800-3200\n\nSales slow\nWeather ☀️\n`,
    expect: { date: '2026-12-12', arrivals: 92265, sales: 'Slow', weather: 'Sunny', sections: [
      { title: 'MAHARASHTRA NEW ONIONS', rows: [['GARVA', '3800-4000'], ['RED', '2000-3000']] },
      { title: 'KARNATAKA NEW ONIONS', rows: [['BIG', '3200-3600'], ['MUKKAL', '2800-3200']] },
    ] },
  },
  {
    name: 'rates with a space-separated range and decimals in label',
    text: `APMC BENGALURU\nDate 12.12.2026\nKarnataka onions\nBig 3200 3600\nMukkal 2800 3200\n`,
    expect: { date: '2026-12-12', sections: [{ title: 'KARNATAKA ONIONS', rows: [['BIG', '3200-3600'], ['MUKKAL', '2800-3200']] }] },
  },
];

let failed = 0;
for (const c of cases) {
  const { normalized } = parseMarketReportDeterministic(c.text);
  const got = normalized.sections ?? [];
  const problems: string[] = [];

  if (c.expect.date && normalized.reportDate !== c.expect.date) problems.push(`date ${normalized.reportDate} != ${c.expect.date}`);
  if (c.expect.arrivals && normalized.totalArrivals?.value !== c.expect.arrivals) problems.push(`arrivals ${normalized.totalArrivals?.value} != ${c.expect.arrivals}`);
  if (c.expect.sales && normalized.salesStatus !== c.expect.sales) problems.push(`sales ${normalized.salesStatus} != ${c.expect.sales}`);
  if (c.expect.weather !== undefined && (normalized.weather ?? null) !== c.expect.weather) problems.push(`weather ${normalized.weather} != ${c.expect.weather}`);
  if (got.length !== c.expect.sections.length) problems.push(`${got.length} sections, expected ${c.expect.sections.length}: ${got.map(s => s.title).join(' / ')}`);

  c.expect.sections.forEach((es, i) => {
    const gs = got[i];
    if (!gs) return;
    if (!gs.title.toUpperCase().includes(es.title)) problems.push(`section ${i + 1} title "${gs.title}" lacks "${es.title}"`);
    if (es.count && (gs.count ?? '').toLowerCase() !== es.count.toLowerCase()) problems.push(`section ${i + 1} count "${gs.count}" != "${es.count}"`);
    const rows = gs.rows.map(r => `${r.label}=${r.rate?.display}`);
    const want = es.rows.map(([l, d]) => `${l}=${d}`);
    if (rows.join('|') !== want.join('|')) problems.push(`section ${i + 1} rows\n      got:  ${rows.join('; ')}\n      want: ${want.join('; ')}`);
  });

  if (problems.length) {
    failed++;
    console.log(`✗ ${c.name}`);
    problems.forEach(p => console.log(`    ${p}`));
  } else {
    console.log(`✓ ${c.name}`);
  }
}
console.log(`\n${cases.length - failed}/${cases.length} cases pass`);
process.exit(failed ? 1 : 0);
