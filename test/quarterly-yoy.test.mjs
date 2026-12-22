import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {companies, companySnapshot} from '../src/catalog.mjs';
import {enrichFinancials} from '../src/metrics.mjs';
import {financialChart} from '../public/chart-model.mjs';

const history = JSON.parse(readFileSync(new URL('../config/market-quarterly-yoy.json',import.meta.url),'utf8'));
const store = {bundle:()=>null,history:()=>[]};

test('the chart can start at 25Q1 with a 24Q1 denominator, preserving observed values and true gaps',()=>{
  const ref = {period:'2024Q1',year:2024,quarter:1,frequency:'quarterly',status:'actual',
    fiscalMonth:12,periodEnd:'2024-03-31',currency:'KRW',basis:'CFS',revenue:80};
  const row = {...ref,period:'2025Q1',year:2025,periodEnd:'2025-03-31',revenue:100};
  const [one] = enrichFinancials([row],[ref]);
  assert.equal(one.previousRevenue,80);
  assert.equal(one.revenueYoy,25);
  for(const change of [{currency:'USD'},{year:2023},{basis:'OFS'},{quarter:2},{status:'estimate'},
    {fiscalMonth:6},{periodEnd:'2024-06-30'},{frequency:'annual'},{revenue:0},{revenue:null}]) {
    assert.equal(enrichFinancials([row],[{...ref,...change}])[0].revenueYoy,null);
  }
  assert.equal(enrichFinancials([row,{...ref,revenue:50}],[ref])[0].revenueYoy,100);
  assert.equal(enrichFinancials([row,{...ref,revenue:null}],[ref])[0].revenueYoy,null);
});

test('DART quarter revenue is in won, all Q4 periods reconcile and each input has a filing archive',()=>{
  assert.equal(history.currency,'KRW');
  let reconciled=0;
  for(const [ticker,{basis,quarters}] of Object.entries(history.bundles)){
    assert.ok(['CFS','OFS'].includes(basis));
    for(const [period,entry] of Object.entries(quarters)){
      assert.ok(Number.isSafeInteger(entry.revenue),ticker);
      assert.match(history.sourceFiles[entry.file].name,/^\d{4}_[1-4]Q_PL_\d{14}\.zip$/);
      if(entry.q1Ytd) assert.ok(period.endsWith('Q1'));
      if(entry.halfYear != null){
        assert.equal(period,'2024Q1');
        assert.equal(entry.revenue+quarters['2024Q2'].revenue,entry.halfYear);
        assert.ok(Math.abs(entry.halfYear+quarters['2024Q3'].revenue-entry.nineMonths)<=1);
      }
      if(!period.endsWith('Q4')) continue;
      assert.match(history.sourceFiles[entry.nineMonthsFile].name,/_3Q_PL_/);
      assert.equal(entry.annual-entry.nineMonths,entry.revenue,ticker);
      if(period==='2024Q4'){
        const total=[1,2,3].reduce((s,q)=>s+quarters['2024Q'+q].revenue,0);
        assert.ok(Math.abs(total-entry.nineMonths)<=1,ticker);
        reconciled++;
      }
    }
  }
  assert.ok(reconciled>0);
});

test('삐아 chart displays all seven growth observations including the negative fourth quarter',()=>{
  const snapshot = companySnapshot(companies.find(c=>c.ticker==='451250'),store);
  const rows = snapshot.financials.filter(x=>x.frequency==='quarterly' && x.period>='2025Q1' && x.period<='2026Q3')
    .sort((a,b)=>a.period.localeCompare(b.period)).map(r=>({...r,label:r.period.slice(2)}));
  assert.equal(snapshot.financials.some(r=>r.period==='2024Q1'),false);
  const earlier = [12375956226,13651289163,14137715419,57644750090-40164960808];
  assert.deepEqual(rows.slice(0,4).map(r=>r.previousRevenue),earlier);
  const denominators = earlier.concat(rows.slice(0,3).map(r=>r.revenue));
  rows.forEach((r,i)=>assert.equal(r.revenueYoy,(r.revenue/denominators[i]-1)*100));
  const html=financialChart(rows,'revenue','revenueYoy',{barName:'매출액',lineName:'YoY'});
  assert.equal((html.match(/<circle /g)||[]).length,7);
  assert.equal((html.match(/<path /g)||[]).length,6);
  assert.match(html,/25Q1 매출액 .*전년 동기 .*YoY/);
  assert.doesNotMatch(html,/NaN|Infinity|24Q1/);
});

test('independent stored snapshots do not inherit comparison data from the listed company',()=>{
  const company=companies.find(c=>c.ticker==='451250');
  const row={period:'2025Q1',frequency:'quarterly',status:'actual',year:2025,quarter:1,
    periodEnd:'2025-03-31',fiscalMonth:12,currency:'KRW',basis:'CFS',revenue:100};
  const saved=companySnapshot(company,{...store,bundle:()=>({company,financials:[row]})});
  assert.equal(saved.financials[0].revenueYoy,null);
});
