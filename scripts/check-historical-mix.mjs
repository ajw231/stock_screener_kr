// Offline release audit: compare stored disclosures to independently transcribed
// percentages printed in specific annual/issuer reports. Does not fetch new filings.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {annualRevenueMix} from '../src/annual-mix.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = read(resolve(root,'test/fixtures/annual-mix-historical-checks.json'));
const data = read(process.argv[2] || resolve(root,'config/market-annual-mix.json'));
const results = fixture.cases.map(c => {
  const bundle = data.bundles[c.ticker];
  const periods = (bundle?.periods || []).filter(p => p.year === c.year && p.dimension === c.dimension && p.basis === 'CFS');
  const observed = annualRevenueMix({periods}).periods[0]?.items.find(item => item.name === c.name)?.share ?? null;
  const passes = observed !== null && Math.abs(observed - c.percent) <= c.tolerance &&
    (observed >= 30) === (c.percent >= 30);
  return {ticker:c.ticker, year:c.year, category:c.name, disclosedPercent:c.percent,
    observedPercent:observed, thresholdMatches:observed !== null && (observed >= 30) === (c.percent >= 30),
    passes, reference:c.reference};
});
console.log(JSON.stringify({checked:results.length, passed:results.filter(r=>r.passes).length, results}, null, 2));
if (results.some(row => !row.passes)) process.exitCode=1;
