import test from 'node:test';
import assert from 'node:assert/strict';
import { screenMetrics, withSectorMedians } from '../src/screen-metrics.mjs';
import { screenRow, companySnapshot } from '../src/catalog.mjs';
import { dashboard } from '../src/metrics.mjs';

function report(year, quarter, extra = {}) {
  const fiscalMonth = extra.fiscalMonth ?? 12;
  const month = fiscalMonth - 3 * (4 - (quarter ?? 4));
  return {
    year, quarter, fiscalMonth, basis:'CFS', currency:'KRW', status:'actual',
    periodEnd:new Date(Date.UTC(year,month,0)).toISOString().slice(0,10),
    frequency:quarter ? 'quarterly' : 'annual',
    period:quarter ? String(year)+'Q'+quarter : String(year),
    revenue:100, operatingProfit:10, netIncomeParent:5, netIncome:10,
    equity:200, liabilities:80, cash:0, ...extra
  };
}
const quarters = (extra = {}) => Array.from({length:8}, (_, i) =>
  report(2024 + Math.floor(i/4), i%4 + 1, {operatingProfit:i+1, ...extra}));
const input = financials => ({
  company:{ticker:'TEST',name:'Test',basis:'CFS',sector:'industry'},
  quote:{asOf:'2026-01-30',marketCap:400,price:80}, financials
});
const approx = (actual, expected) => assert.ok(Number.isFinite(actual) && Math.abs(actual-expected)<1e-8);

test('chronological standalone quarters, percentage points and the correct trailing denominator', () => {
  const reports = quarters();
  const row = screenRow(dashboard(input([...reports].reverse())));
  assert.deepEqual(row.opTrend,[1,2,3,4,5,6,7,8]);
  assert.equal(row.previousOperatingYoy,(7/3-1)*100);
  assert.equal(row.marginDelta,4);
  assert.equal(row.ttmPer,20);
  assert.equal(row.cash,0);
  assert.equal(row.debtRatio,40);
  assert.equal(row.roe,null);
  assert.equal(row.ocf,null);
  assert.equal(row.fcf,null);
  const separate = input(quarters({basis:'OFS'}));
  separate.company.basis='OFS';
  assert.equal(screenRow(dashboard(separate)).ttmPer,10);
});

test('missing, duplicated, differently scoped or non-actual quarters leave a gap and invalidate TTM', () => {
  for (const change of [
    rows => rows.splice(5,1), rows => rows.push({...rows[5]}),
    rows => {rows[5].status='estimate';}, rows => {rows[5].basis='OFS';},
    rows => {rows[5].currency='USD';}, rows => {rows[5].fiscalMonth=6;},
    rows => {rows[5].periodEnd='2025-03-31';}
  ]) {
    const rows=quarters();
    change(rows);
    const data=screenMetrics(input(rows),rows[7] || rows.at(-1));
    assert.deepEqual(data.opTrend,[1,2,3,4,5,null,7,8]);
    assert.equal(data.ttmPer,null);
  }
  const noFlows=screenRow(dashboard(input([report(2025,3,{
    revenue:null, operatingProfit:null, netIncome:null, netIncomeParent:null
  })])));
  assert.deepEqual(noFlows.opTrend,Array(8).fill(null));
  assert.equal(noFlows.ttmPer,null);
});

test('CFS missing parent earnings, losses and dated market caps cannot yield a misleading multiple', () => {
  for (const netIncomeParent of [null, 0, -2]) {
    const data=screenRow(dashboard(input(quarters({netIncomeParent}))));
    assert.equal(data.ttmPer,null);
  }
  for (const marketCapAsOf of ['2025-12-30','2026-07-01']) {
    const snapshot=input(quarters());
    snapshot.quote.marketCapAsOf=marketCapAsOf;
    assert.equal(screenRow(dashboard(snapshot)).ttmPer,null);
  }
  const nonDecember = input(quarters({fiscalMonth:6}));
  nonDecember.quote.asOf='2025-08-30';
  assert.equal(screenRow(dashboard(nonDecember)).ttmPer,20);
});

test('growth requires positive values on both ends, annual ROE uses average equity, Q4 is never the FY total', () => {
  const annual=[
    report(2022,null,{revenue:100, operatingProfit:-10}),
    report(2024,null,{equity:100}),
    report(2025,null,{revenue:133.1, operatingProfit:-20, netIncome:15, equity:200})
  ];
  const row=screenRow(dashboard(input([...annual,...quarters()])));
  approx(row.salesCagr3,10);
  assert.equal(row.cagrYear,2025);
  assert.equal(row.profitCagr3,null);
  assert.equal(row.roe,10);
  assert.equal(row.opTrend.at(-1),8);
  assert.equal(row.ttmPer,20);
  for (const base of [report(2022,null,{basis:'OFS'}),report(2022,null,{revenue:0}),
    report(2022,null,{fiscalMonth:6}),report(2022,null,{status:'estimate'})]) {
    assert.equal(screenRow(dashboard(input([base, ...annual.slice(1)]))).salesCagr3,null);
  }
});

test('monthly closing highs are distinct from dated 52-week highs, with no look-ahead or fill', () => {
  const snapshot=input([]);
  snapshot.prices=Array.from({length:12}, (_, i) => ({
    date:new Date(Date.UTC(2025,i+1,0)).toISOString().slice(0,10),close:i===2?100:75
  }));
  snapshot.prices.push({date:'2026-01-30',close:999},{date:'2026-02-25',close:900});
  const metric=()=>screenMetrics(snapshot);
  approx(metric().drawdown12m,-20);
  assert.equal(metric().drawdown52,null);
  Object.assign(snapshot.quote,{high52:160,low52:50,changePct:0});
  assert.equal(metric().drawdown52,-50);
  assert.equal(metric().changePct,0);
  assert.equal(metric().low52,50);
  snapshot.quote.high52=70;
  assert.equal(metric().drawdown52,null);
  snapshot.corporateActions=[{type:'split',date:'2025-08-18'}];
  assert.equal(metric().drawdown12m,null);
  snapshot.corporateActions=[];
  snapshot.prices.splice(1,1);
  assert.equal(metric().drawdown12m,null);
});

test('a newer price cannot carry an outdated daily move or 52-week high into the result', () => {
  const data=input(quarters());
  data.prices=[{date:'2026-02-01',close:83}];
  Object.assign(data.quote,{changePct:1,high52:100,low52:50});
  const result=screenRow(companySnapshot(data.company,{bundle:()=>data,history:()=>[]}));
  assert.equal(result.price,83);
  assert.equal(result.marketCapAsOf,'2026-01-30');
  assert.equal(result.changePct,null);
  assert.equal(result.drawdown52,null);
  assert.equal(result.low52,null);
});

test('positive annual PER sector medians are stable across accounting bases and reporting years', () => {
  const row={sector:'A',valuationYear:2025,perBasis:'CFS',per:2};
  const sample=[8,40,10,14,null,0,-4].map(per=>({...row,per}));
  const rest=[{...row,sector:'B'},{...row,valuationYear:2024},{...row,perBasis:'OFS'}];
  const result=withSectorMedians([...sample,...rest]);
  for (const entry of result.slice(0,sample.length)) assert.equal(entry.sectorPer,12);
  for (const entry of result.slice(sample.length)) assert.equal(entry.sectorPer,null);
  assert.equal(withSectorMedians(sample.slice(0,3))[0].sectorPer,10);
  assert.equal(withSectorMedians(sample.slice(0,2))[0].sectorPer,null);
});
