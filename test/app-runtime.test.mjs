import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {exportPreview} from '../scripts/export-preview.mjs';
import vm from 'node:vm';
import {Store} from '../src/store.mjs';
import {createApp} from '../src/server.mjs';
import {companies,companySnapshot} from '../src/catalog.mjs';
import * as chart from '../public/chart-model.mjs';
import * as company from '../public/company-model.mjs';
import * as screen from '../public/screener-model.mjs';
import * as update from '../public/update-model.mjs';
import * as research from '../public/research-model.mjs';
import * as bands from '../public/per-band-model.mjs';

// Execute the real application in strict module-like scope. This catches missing
// bindings/DOM IDs that syntax checks and string-based export tests cannot catch.
function documentFixture(html) {
  class Element {
    constructor(id='',attributes=''){
      this.id=id;this.dataset={};this.handlers={};this.children=[];this.value='';this.innerHTML='';this.textContent='';this.hidden=false;
      this.classList={toggle(){},add(){},remove(){},contains(){return false;}};
      for(const m of attributes.matchAll(/data-([\w-]+)="([^"]+)"/g))this.dataset[m[1].replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=m[2];
    }
    get options(){return this.children;}
    addEventListener(type,handler){(this.handlers[type]??=[]).push(handler);}
    async emit(type,event={}){for(const handler of this.handlers[type]||[])await handler({target:this,preventDefault(){},...event});}
    replaceChildren(...children){this.children=children;if(!children.some(c=>c.value===this.value))this.value=children[0]?.value||'';}
    append(child){this.children.push(child);}
    setAttribute(name,value){this[name]=value;}
    get previousElementSibling(){return this.previous??=new Element();}
    closest(){return this.parent??=new Element();}
    querySelector(selector){
      if(selector==='[data-custom-sort]')return this.children.find(c=>c.dataset.customSort)||null;
      const match=selector.match(/^\[value="([^"]+)"\]$/);
      return match?this.children.find(c=>c.value===match[1])||null:new Element();
    }
    remove(){} focus(){} scrollIntoView(){} reset(){}
  }
  const ids=new Map(),elements=[];
  for(const m of html.matchAll(/<([\w-]+)\b([^>]*?)>/g)){
    const id=m[2].match(/\bid="([^"]+)"/)?.[1],el=new Element(id,m[2]);elements.push(el);
    if(id)ids.set(id,el);
  }
  for(const match of html.matchAll(/<select\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)){
    const element=ids.get(match[1]);
    element.replaceChildren(...[...match[2].matchAll(/<option\s+value="([^"]*)"[^>]*>([\s\S]*?)<\/option>/g)].map(m=>new Option(m[2],m[1])));
  }
  function Option(text,value){const el=new Element();el.textContent=text;el.value=value;return el;}
  const selectors=new Map();
  const nav=[...html.matchAll(/<a\b([^>]*data-view[^>]*)>/g)].map(m=>{
    const el=new Element('',m[1]);el.hash=m[1].match(/href="([^"]+)"/)?.[1];return el;
  });
  const doc={
    getElementById:id=>ids.get(id)||null,
    querySelector:selector=>{
      if(!selectors.has(selector))selectors.set(selector,new Element());
      return selectors.get(selector);
    },
    querySelectorAll:selector=>{
      if(selector==='.navigation a')return nav;
      const attr=selector.match(/^\[data-([\w-]+)\]$/)?.[1];
      if(attr){const key=attr.replace(/-([a-z])/g,(_,c)=>c.toUpperCase());return elements.filter(el=>Object.hasOwn(el.dataset,key));}
      return [];
    },
    addEventListener(){},createElement:()=>new Element()
  };
  return {doc,ids,Option};
}
const companyFixture={ticker:'005930',name:'오프라인 검증기업',market:'KOSPI',basis:'CFS',products:'반도체',fiscalMonth:12};
test('quarterly link opens the YoY chart and exports identical table values without extra bars',async()=>{
  const issuer=companies.find(c=>c.ticker==='451250');
  const snapshot=companySnapshot(issuer,{bundle:()=>null,history:()=>[]});
  const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  const {doc,ids,Option}=documentFixture(html);
  const app=readFileSync(new URL('../public/app.mjs',import.meta.url),'utf8')
    .replace(/^import[^\n]+\n/gm,'').replace(/\nchangeMode\(\);\s*$/,'\nglobalThis.ready=changeMode();');
  const location=new URL('https://example.org/repo/?mode=live&view=dashboard&ticker=451250&frequency=quarterly');
  let csv;
  class DownloadURL extends URL {
    static createObjectURL(blob){csv=blob;return 'blob:test';}
    static revokeObjectURL(){}
  }
  doc.createElement=()=>({click(){}});
  const context=vm.createContext({...chart,...company,...screen,...update,...research,...bands,document:doc,Option,
    URL:DownloadURL,URLSearchParams,Intl,Date,Blob,structuredClone,setTimeout,clearTimeout,console,
    location,history:{replaceState(_state,_title,url){location.href=url.href;}},
    fetch:async url=>({ok:true,json:async()=>url.startsWith('/api/companies')?[issuer]:
      url.startsWith('/api/snapshot')?snapshot:url.startsWith('/api/screener')?{rows:[]}:{} })});
  new vm.Script(app).runInContext(context);
  await context.ready;
  const buttons=doc.querySelectorAll('[data-frequency]');
  const quarterly=buttons.find(b=>b.dataset.frequency==='quarterly');
  assert.equal(quarterly['aria-pressed'],'true');
  const q1 = snapshot.financials.find(r=>r.period==='2025Q1');
  const value = (q1.revenueYoy>0?'+':'')+q1.revenueYoy.toLocaleString('ko-KR',{maximumFractionDigits:1})+'%';
  assert.ok(ids.get('revenue-chart').innerHTML.includes('25Q1 매출액'));
  assert.ok(ids.get('revenue-chart').innerHTML.includes('YoY '+value));
  assert.ok(ids.get('data-table').innerHTML.includes('>'+value+'</td>'));
  await ids.get('download').emit('click');
  const line=(await csv.text()).split('\n').find(s=>s.startsWith('"2025Q1"'));
  // Spreadsheet-safe CSV prefixes signed strings with an apostrophe.
  const csvValue = /^[+-]/.test(value) ? "'"+value : value;
  assert.ok(line.includes('"'+csvValue+'"'));
  await buttons.find(b=>b.dataset.frequency==='annual').emit('click');
  assert.equal(location.searchParams.has('frequency'),false);
  await quarterly.emit('click');
  assert.equal(location.searchParams.get('frequency'),'quarterly');
});
test('built GitHub Pages script boots at a repository subpath and screens annual shares without injected model globals',async t=>{
  const out=path.resolve(import.meta.dirname,'../deliverables');
  mkdirSync(out,{recursive:true});
  const dir=mkdtempSync(path.join(out,'pages-mix-test-'));
  t.after(()=>{assert.equal(path.dirname(dir),out);rmSync(dir,{recursive:true,force:true});});
  const company={ticker:'TEST01',name:'정적 배포 검증기업',market:'KOSPI',sector:'반도체'};
  const row={...company,annualRevenueMix:{year:2025,basis:'CFS',dimension:'product',sourceUrl:'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20260301000001',items:[{name:'DRAM',share:30}]}};
  const {file}=exportPreview({siteBuild:true,directory:dir,requestData:key=>{
    const live=key.endsWith('mode=live');
    if(key.startsWith('/api/companies?'))return live?[company]:[];
    if(key.startsWith('/api/screener?'))return {universe:{loadedCount:live?1:0},rows:live?[row]:[]};
    if(key.startsWith('/api/status?'))return {};
    return {company,financials:[]};
  }});
  const html=readFileSync(file,'utf8');
  const {doc,ids,Option}=documentFixture(html.replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/g,'$1</script>'));
  ids.get('preview-data').textContent=html.match(/<script id="preview-data" type="application\/json">([\s\S]*?)<\/script>/)[1];
  const js=html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\nchangeMode\(\);\s*\n\}\)\(\);\s*$/,'\nglobalThis.ready=changeMode();\n})();');
  const context=vm.createContext({document:doc,Option,URL,URLSearchParams,Intl,Date,Blob,structuredClone,setTimeout,clearTimeout,console,
    location:new URL('https://example.org/stock_screener_jh/?mode=live&view=screener'),history:{replaceState(){}}});
  new vm.Script(js).runInContext(context); await context.ready;
  ids.get('screen-mix-query').value='DRAM';await ids.get('screener-filters').emit('input');
  assert.match(ids.get('screen-table').innerHTML,/DRAM <strong>30%/);
  ids.get('screen-mix-min').value='31';await ids.get('screener-filters').emit('input');
  assert.match(ids.get('screen-result-count').textContent,/0종목 일치/);
});
test('real app loads lists, opens both valuation charts, filters and changes modes without undefined bindings',async()=>{
  const store=new Store(':memory:');
  const financials=[2021,2022,2023,2024,2025].map(year=>({year,period:String(year),periodEnd:year+'-12-31',fiscalMonth:12,
    frequency:'annual',status:'actual',basis:'CFS',currency:'KRW',revenue:100e9,operatingProfit:10e9,eps:100,bps:1000}));
  const prices=Array.from({length:71},(_,i)=>({date:(2021+Math.floor(i/12))+'-'+String(i%12+1).padStart(2,'0')+'-28',close:1000+i*5}));
  // Independent in-memory disclosure exercises catalog export, filtering and rendering.
  const annualMixDisclosures={periods:[{status:'verified',periodType:'annual',year:2025,periodEnd:'2025-12-31',
    basis:'CFS',dimension:'division',unit:'percent',totalRevenue:100,segments:[{name:'메모리',revenue:30,description:'공시한 메모리 제품을 제조합니다.'},{name:'디스플레이',revenue:70}],
    filingId:'20260330000001',sourceUrl:'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20260330000001'}]};
  for (const [year,segments] of [[2021,[['메모리',29.99],['디스플레이',64],['기타',6.01]]],[2023,[['메모리',25],['디스플레이',25],['특수 & 장비',25],['기타',25]]]]) {
    const filingId=`${year+1}0330000001`;
    annualMixDisclosures.periods.push({...annualMixDisclosures.periods[0],year,periodEnd:year+'-12-31',filingId,
      sourceUrl:'https://dart.fss.or.kr/dsaf001/main.do?rcpNo='+filingId,segments:segments.map(([name,revenue])=>({name,revenue}))});
  }
  annualMixDisclosures.periods.push({...annualMixDisclosures.periods[0],year:2024,periodEnd:'2024-12-31',dimension:'product',basis:'OFS',
    filingId:'20250330000001',sourceUrl:'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20250330000001',segments:[{name:'광학필름',revenue:100}]});
  store.saveBundle('live',{company:companyFixture,annualMixDisclosures,capturedAt:'2026-12-04T10:00:00Z',financials,prices,quote:{price:1500,asOf:'2026-12-04',marketCap:100e9},checkedAt:'2026-12-04'});
  const app=createApp({store,companies:[companyFixture],companyDetails:{}});
  try{
    const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8'),{doc,ids,Option}=documentFixture(html);
    const code=readFileSync(new URL('../public/app.mjs',import.meta.url),'utf8').replace(/^import[^\n]+\n/gm,'').replace(/\nchangeMode\(\);\s*$/,'\nglobalThis.__ready=changeMode();');
    const context=vm.createContext({...chart,...company,...screen,...update,...research,...bands,document:doc,Option,
      URL,URLSearchParams,Intl,Date,Blob,structuredClone,setTimeout,clearTimeout,console,
      location:{href:'http://localhost/?mode=live&view=dashboard&ticker=005930',search:'?mode=live&view=dashboard&ticker=005930',protocol:'http:'},
      history:{replaceState(){}},
      fetch:async url=>{
        let status,body;
        const parsed=new URL(url,'http://localhost');
        app.emit('request',{url:parsed.pathname+parsed.search,method:'GET',headers:{host:'localhost'}},{writeHead(s){status=s;},end(value){body=value;}});
        return {ok:status===200,json:async()=>JSON.parse(body)};
      }
    });
    new vm.Script('"use strict";\n'+code+'\nglobalThis.__ui={openCompany,showView,renderScreen};').runInContext(context);
    await context.__ready;
    assert.equal(ids.get('company-name').textContent,'오프라인 검증기업');
    assert.match(ids.get('per-chart').innerHTML,/data-series="PER"/);
    assert.match(ids.get('pbr-chart').innerHTML,/data-series="PBR"/);
    assert.equal(ids.get('summary-per').textContent,'15배');
    assert.equal(ids.get('summary-pbr').textContent,'1.5배');
    const mixHtml=ids.get('dashboard-annual-mix').innerHTML;
    assert.match(mixHtml,/사업부문별 · 연결/);
    assert.equal((mixHtml.match(/class="annual-bar-empty"/g)||[]).length,2,'2022 and 2024 are gaps');
    const chartArea=mixHtml.slice(0,mixHtml.indexOf('<details'));
    assert.match(chartArea,/2021년 · 기타 36%/);
    assert.doesNotMatch(chartArea,/2021년 · 메모리/);
    assert.match(chartArea,/2023년 · 기타 100%/);
    assert.match(chartArea,/2025년 · 메모리 30%/);
    assert.match(mixHtml,/메모리<\/td><td>29.99%<\/td><td>기타/);
    assert.match(mixHtml,/특수 &amp; 장비/);
    assert.match(mixHtml,/href="https:\/\/dart\.fss\.or\.kr\/dsaf001\/main\.do\?rcpNo=20220330000001"/);
    context.__ui.showView('overview');
    assert.equal(ids.get('profile-annual-mix').innerHTML,mixHtml);
    assert.match(ids.get('profile-businesses').innerHTML,/공시한 메모리 제품을 제조합니다/);
    assert.equal(ids.get('profile-business-heading').textContent,'사업부별 설명');
    assert.match(ids.get('division-source').innerHTML,/2025년 · 연결/);
    const selector=ids.get('profile-annual-series');
    assert.deepEqual(selector.options.map(o=>o.value),['division/CFS','product/OFS']);
    assert.equal(ids.get('profile-series-label').hidden,false);
    selector.value='product/OFS';await selector.emit('change');
    const secondSeries=ids.get('profile-annual-mix').innerHTML;
    assert.match(secondSeries,/제품별 · 별도/);
    assert.match(secondSeries,/2024년 · 광학필름 100%/);
    assert.match(secondSeries,/rcpNo=20250330000001/);
    assert.doesNotMatch(secondSeries,/디스플레이|rcpNo=20260330000001/);
    context.__ui.showView('dashboard');
    assert.equal(ids.get('dashboard-annual-series').value,'product/OFS');
    assert.equal(ids.get('dashboard-annual-mix').innerHTML,secondSeries);
    const bandButton=doc.querySelectorAll('[data-valuation-view]').find(b=>b.dataset.valuationView==='band');
    await bandButton.emit('click');
    assert.match(ids.get('per-chart').innerHTML,/data-series="주가"/);
    context.__ui.showView('screener');
    ids.get('screen-pbr-max').value='1.4';context.__ui.renderScreen();
    assert.match(ids.get('screen-result-count').textContent,/0종목 일치/);
    ids.get('screen-pbr-max').value='';context.__ui.renderScreen();
    assert.match(ids.get('screen-result-count').textContent,/1종목 일치/);
    const form=ids.get('screener-filters');
    ids.get('screen-mix-query').value='메모리';await form.emit('input');
    assert.match(ids.get('screen-result-count').textContent,/1종목 일치/);
    assert.match(ids.get('screen-table').innerHTML,/rcpNo=20260330000001[^>]*>2025년 · 연결 · 사업부<\/a><\/small><div>메모리 <strong>30%/);
    ids.get('screen-mix-min').value='31';await form.emit('input');
    assert.match(ids.get('screen-result-count').textContent,/0종목 일치/);
    ids.get('screen-mix-query').value='';ids.get('screen-mix-min').value='';await form.emit('input');
    ids.get('mode').value='demo';await ids.get('mode').emit('change');
    assert.match(ids.get('screen-result-count').textContent,/3종목 일치/);
    await context.__ui.openCompany('DEMO01');
    assert.match(ids.get('pbr-chart').innerHTML,/<svg/);
    assert.equal(ids.get('dashboard-series-label').hidden,true);
    ids.get('mode').value='live';await ids.get('mode').emit('change');
    assert.equal(ids.get('dashboard-annual-series').value,'division/CFS','changing company resets to the primary chart');
  }finally{store.close();}
});

