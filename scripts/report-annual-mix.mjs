/** Recompute chart, screen and narrative coverage from the exact saved inputs. */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { annualRevenueMix, annualScreenSummary } from '../src/annual-mix.mjs';
import { revenueMixFilter, matchedMixGroups, screenRows } from '../public/screener-model.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=f=>JSON.parse(readFileSync(path.join(root,f),'utf8'));
const universe=read('config/market-universe.json').companies;
const input=read('config/market-annual-mix.json'),bundles=input.bundles||{};
const byYear=new Map(),dims={product:new Set(),division:new Set()},companyYears=new Set();
const errors=[],companies=[],screenEntries=[];
const filter=revenueMixFilter({mixShareMin:'30'});
let dimensionYears=0, independentDescriptions=0, descriptiveFromQuant=0;
for(const {ticker,name} of universe){
  const bundle=bundles[ticker]||{}, model=annualRevenueMix(bundle), summary=annualScreenSummary(model);
  const all=[...model.periods,...model.otherSeries.flatMap(g=>g.periods)];
  if(all.length!==(bundle.periods||[]).length)errors.push({ticker,reason:'수집된 연도·분류가 차트 검증에서 제외됨',saved:bundle.periods?.length,displayed:all.length});
  const years=new Set();
  for(const p of all){
    years.add(p.year);companyYears.add(ticker+'-'+p.year);dims[p.dimension].add(ticker);
    if(!byYear.has(p.year))byYear.set(p.year,new Set());
    byYear.get(p.year).add(ticker);
  }
  dimensionYears+=all.length;
  const row={ticker,name,annualRevenueMix:summary};
  screenEntries.push(row);
  const has30PercentNamedLine=matchedMixGroups(row,filter).length>0;
  const hasBusinessDescriptions=model.divisions.some(i=>typeof i.description==='string' && i.description.trim());
  const hasIndependentDivisionDisclosure=annualRevenueMix({businessDivisions:bundle.businessDivisions}).divisions.some(i=>i.description);
  if(hasIndependentDivisionDisclosure)independentDescriptions++;
  if(hasBusinessDescriptions&&!hasIndependentDivisionDisclosure)descriptiveFromQuant++;
  companies.push({ticker,name,verifiedYears:[...years].sort(),latestAnnualYear:summary?.year||null,has30PercentNamedLine,
    hasBusinessDescriptions,hasIndependentDivisionDisclosure,annualStatus:summary?'verified':'pending_or_unverified'});
}
const unknown=Object.keys(bundles).filter(t=>!companies.some(c=>c.ticker===t));
if(unknown.length)errors.push({reason:'상장사 목록 밖 종목',tickers:unknown});
const eligible=companies.filter(c=>c.has30PercentNamedLine).length;
const screenCount=screenRows(screenEntries,{mixShareMin:'30'}).length;
if(eligible!==screenCount)errors.push({reason:'표시 항목과 스크리너 검색 건수 불일치',matches:eligible,screenCount});
const count=companies.filter(c=>c.verifiedYears.length).length;
const report={asOf:input.asOf||null,universe:universe.length,annualMixCompanies:count,annualMixNotYetVerified:universe.length-count,
  verifiedCompanyYears:companyYears.size,verifiedDimensionYears:dimensionYears,
  byFiscalYear:Object.fromEntries([...byYear].sort().map(([y,vs])=>[y,vs.size])),
  byDimension:Object.fromEntries(Object.entries(dims).map(([d,vs])=>[d,vs.size])),
  searchableWithNamed30PercentLineAtLatest:eligible,
  companiesWithSourceBasedBusinessDescriptions:companies.filter(c=>c.hasBusinessDescriptions).length,
  companiesWithIndependentDivisionDisclosures:independentDescriptions,companiesUsingQuantitativeTableDescriptionsOnly:descriptiveFromQuant,
  renderValidationMismatches:errors,
  unverifiedMeaning:'공시 수집 대기 또는 기간·회계기준·합계가 맞는 매출표를 아직 확인하지 못한 경우를 포함한다. 미공시를 뜻하지 않는다.',
  companies};
if(errors.length)throw Error(JSON.stringify(errors));
const file='docs/ANNUAL_MIX_COVERAGE.json';
const formatted=JSON.stringify(report,null,2)+'\n';
if(process.argv.includes('--check')){
  const existing=read(file);
  if(JSON.stringify(existing)!==JSON.stringify(report))throw Error('연간 매출 구성 커버리지 집계를 갱신해 주세요: node scripts/report-annual-mix.mjs');
}else writeFileSync(path.join(root,file),formatted,'utf8');
console.log(JSON.stringify({...report,companies:undefined}));
