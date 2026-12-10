import assert from 'node:assert/strict';
import test from 'node:test';
import {annualRevenueMix, annualScreenSummary} from '../src/annual-mix.mjs';

const receipt = '20260301000001';
const make = (year, extras={})=>({year,periodEnd:year+'-12-31',basis:'CFS',dimension:'product',periodType:'annual',status:'verified',
  filingId:receipt,sourceUrl:'https://dart.fss.or.kr/dsaf001/main.do?rcpNo='+receipt,sourceLabel:'사업보고서',
  totalRevenue:10000,segments:[{name:'A제품',revenue:3000},{name:'B제품',revenue:2999},{name:'C제품',revenue:4001}],...extras});
test('annual screening uses the last verified comparable year, preserves precision, and never sums product and division tables',()=>{
  const amounts=annualRevenueMix({periods:[make(2023),make(2024,{basis:'OFS'}),make(2025),
    make(2025,{dimension:'division',segments:[{name:'가사업부',revenue:10000,description:'공시 사업 설명'}]}),
    make(2026,{periodType:'ytd',periodEnd:'2026-09-30'})]});
  assert.deepEqual(amounts.periods.map(p=>p.year),[2023,2025]);
  assert.deepEqual(amounts.otherSeries.map(g=>[g.dimension,g.basis,g.periods.map(p=>p.year)]),[['division','CFS',[2025]],['product','OFS',[2024]]]);
  assert.equal(amounts.divisions[0].description,'공시 사업 설명');
  const row=annualScreenSummary(amounts);
  assert.equal(row.year,2025);
  assert.deepEqual(row.items.map(i=>i.share),[30,29.99,40.01]);
  assert.equal(row.alternate.dimension,'division');
  assert.equal(row.alternate.items[0].share,100);
  assert.equal(annualScreenSummary(annualRevenueMix({periods:[make(2024,{dimension:'division'}),make(2025)]})).alternate,null);
});
test('withholds partial, quarter, conflicting, unsupported or misattributed mixes; records non-December fiscal end',()=>{
  for(const extra of [{periodType:'quarter'}, {periodEnd:'2024-02-31'}, {periodEnd:'2025-12-31'}, {status:'pending'},
    {dimension:'country'},{segments:[{name:'A',revenue:1800}]},{segments:[{name:'A',revenue:3000},{name:' A ',revenue:7000}]},
    {segments:[{name:'합  계',revenue:10000}]},{segments:[{name:'A',revenue:-1000},{name:'B',revenue:11000}]},
    {sourceUrl:'https://other.example.com/'},{sourceUrl:'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20260301000002'}])
    assert.equal(annualScreenSummary(annualRevenueMix({periods:[make(2024,extra)]})),null,JSON.stringify(extra));
  assert.equal(annualRevenueMix({periods:[make(2024),make(2024,{totalRevenue:9999})]}).periods.length,0);
  assert.equal(annualRevenueMix({periods:[make(2024,{periodEnd:'2024-03-31'})]}).periods[0].periodEnd,'2024-03-31');
});
test('a newer business description can stand alone without implying an older revenue share',()=>{
  const newer={...make(2025),items:[{name:'서비스',description:'기업용 결제 서비스를 운영합니다.'}]};
  const mix=annualRevenueMix({businessDivisions:newer,periods:[make(2024,{dimension:'division'})]});
  assert.equal(mix.divisionYear,2025);
  assert.equal(mix.divisions[0].share,undefined);
  assert.equal(mix.periods[0].year,2024);
  assert.equal(annualScreenSummary(annualRevenueMix({businessDivisions:newer})),null);
});
test('same filing uses a single business card for a segment with an optional 부문 suffix',()=>{
  const period=make(2025,{dimension:'division',segments:[{name:'반도체',revenue:10000}]});
  const businessDivisions={...period,items:[{name:'반도체 부문',description:'메모리를 생산합니다.'},{name:'기타 (*)',description:'부문간 내부거래 조정'}]};
  assert.deepEqual(annualRevenueMix({periods:[period],businessDivisions}).divisions,[{name:'반도체',share:100,description:'메모리를 생산합니다.'}]);
});
