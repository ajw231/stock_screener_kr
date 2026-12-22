import {existsSync, readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const required = [
  'package.json', 'scripts/export-preview.mjs', 'scripts/check-static.mjs',
  'scripts/refresh-market.py', 'scripts/refresh_dart.py', 'scripts/refresh_naver.py',
  'scripts/collect-public.py', 'scripts/collect_actuals.py', '.github/workflows/collect-consensus.yml', 'src/actual-valuation.mjs', 'public/chart-model.mjs',
  'scripts/report_details.py', 'scripts/refresh_details.py',
  'src/annual-mix.mjs', 'scripts/collect_annual_mix.py', 'scripts/annual_mix.py', 'config/market-annual-mix.json',
  '.github/workflows/collect-annual-mix.yml',
  'config/market-actuals.json', '.github/workflows/collect-actuals.yml',
  'public/index.html', 'public/styles.css', 'public/app.mjs',
  'public/company-model.mjs', 'public/screener-model.mjs',
  'public/update-model.mjs', 'public/per-band-model.mjs',
  'config/companies.json', 'config/company-details.json', 'config/market-universe.json',
  'config/market-financials.json', 'config/market-eps.json', 'config/market-quarterly-yoy.json',
  'scripts/backfill-quarterly-yoy.py', 'scripts/import-dart-bulk.py',
  'test/fixtures/market-baseline-2026-12-02.json',
  '.github/workflows/publish-site.yml', '.github/workflows/refresh-market.yml', '.github/workflows/collect-public.yml'
];
const missing = new Set(required.filter(name => !existsSync(path.join(root, name))));
const visit = dir => existsSync(dir) ? readdirSync(dir, {withFileTypes:true}).flatMap(item =>
  item.isDirectory() ? visit(path.join(dir, item.name)) : [path.join(dir, item.name)]) : [];
for (const dir of ['src', 'public', 'scripts', 'test']) {
  for (const file of visit(path.join(root, dir)).filter(file => file.endsWith('.mjs'))) {
    const code = readFileSync(file, 'utf8');
    for (const match of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = path.resolve(path.dirname(file), match[1]);
      if (!existsSync(target)) missing.add(path.relative(root, target).replaceAll('\\', '/'));
    }
  }
}
if (missing.size) {
  for (const name of [...missing].sort()) console.error(`Missing release file: ${name}`);
  console.error('Restore these files in the repository before publishing. Do not skip tests.');
  process.exitCode = 1;
} else console.log('Release source files and relative module imports are present.');
