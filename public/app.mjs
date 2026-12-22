import { profitSeries, revenueComposition } from './company-model.mjs';
import { screenRows, pageRows, coverageStats, ttmPer, revenueMixFilter, matchedMixGroups, isOtherRevenueName } from './screener-model.mjs';
import { refreshSummary, formatSeoulTime, quoteTimeLabel } from './update-model.mjs';
import { conciseProfile, simpleSector } from './research-model.mjs';
import { renderPerBand } from './per-band-model.mjs';
import { amountUnit, financialChart, companyLogo } from './chart-model.mjs';
const $ = id => document.getElementById(id);
const finite = n => typeof n === 'number' && Number.isFinite(n);
const fmt = (n, digits = 0) => finite(n) ? n.toLocaleString('ko-KR', { maximumFractionDigits: digits }) : '—';
const moneyUnit = () => amountUnit(snapshot);
const won = n => finite(n) ? fmt(n / moneyUnit().divisor, moneyUnit().digits) : '—';
const screenAmount = n => finite(n) ? fmt(n / 1e9, 1) : '—';
const percent = n => finite(n) ? `${n > 0 ? '+' : ''}${fmt(n, 1)}%` : '—';
const escape = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ratio = (a, b) => finite(a) && finite(b) && b > 0 ? a / b * 100 : null;
let companies = [], snapshot = null, requestId = 0;
let loading = false, error = null, connection = null, valuationView = 'ratio';
let currentView = 'screener', screening = null, screeningError = null, screenPage = 1;
let screenSort = { key:'marketCap', direction:'desc' }, recentTickers = [];
const initialParams = new URLSearchParams(location.search);
let frequency = initialParams.get('frequency') === 'quarterly' ? 'quarterly' : 'annual';
let initialTicker = initialParams.get('ticker') || '005930';
const mode = () => $('mode').value;
const embeddedData = document.getElementById('preview-data');
const previewData = embeddedData ? JSON.parse(embeddedData.textContent) : null;
const hostedStatic = !!document.getElementById('site-release');
const empty = message => `<div class="empty"><strong>표시할 데이터가 없습니다</strong><span>${escape(message)}</span></div>`;

function syncAddress() {
  if (!['http:', 'https:'].includes(location.protocol)) return;
  const url = new URL(location.href);
  url.searchParams.set('mode', mode());
  const ticker = snapshot?.company?.ticker || $('company').value;
  if (ticker) url.searchParams.set('ticker', ticker);
  url.searchParams.set('view', currentView);
  if (frequency === 'quarterly') url.searchParams.set('frequency', frequency);
  else url.searchParams.delete('frequency');
  history.replaceState(null, '', url);
}

async function api(path) {
  if (previewData) {
    const key = `${path}?mode=${mode()}`;
    if (Object.hasOwn(previewData,key)) return structuredClone(previewData[key]);
    const file = previewData.__files?.[key];
    if (!file) throw new Error('이 기업의 자료 경로를 찾지 못했습니다.');
    const response = await fetch(new URL(file,location.href));
    if (!response.ok) throw new Error('기업 자료를 읽지 못했습니다. 새로고침 후 다시 시도하세요.');
    return response.json();
  }
  const response = await fetch(`${path}?mode=${mode()}`);
  if (!response.ok) throw new Error('데이터를 읽지 못했습니다. 새로고침 후 다시 시도하세요.');
  return response.json();
}
function filterCompanies(preferredTicker = $('company').value) {
  const selected = preferredTicker;
  const needle = $('search').value.trim().toLowerCase();
  const filtered = companies.filter(c => `${c.name} ${c.ticker}`.toLowerCase().includes(needle));
  let visible = filtered.slice(0,100);
  const chosen = filtered.find(c=>c.ticker===selected);
  if (chosen && !visible.includes(chosen)) visible = [chosen,...visible.slice(0,99)];
  $('company').replaceChildren(...visible.map(c => new Option(`${c.name} · ${c.ticker}${mode() === 'live' ? c.dashboardAvailable ? ' · 실적 제공' : ' · 실적 미확보' : ''}`, c.ticker)));
  if (filtered.some(c => c.ticker === selected)) $('company').value = selected;
  if (!filtered.length) $('company').append(new Option('검색 결과 없음', ''));
  $('search-count').textContent = `검색 ${fmt(filtered.length)}종목${filtered.length > 100 ? ' · 선택 목록은 최대 100종목, 기업명 또는 종목코드로 범위를 좁혀주세요.' : ''}`;
  $('search-count').hidden = !needle;
}
async function changeMode() {
  const id = ++requestId;
  companies = []; connection = null; screening = null; screeningError = null; screenPage = 1; recentTickers = [];
  $('company').replaceChildren();
  snapshot = null; error = null; loading = true; render();
  try {
    const [result, status, screenerResult] = await Promise.allSettled([api('/api/companies'), api('/api/status'), api('/api/screener')]);
    if (id !== requestId) return;
    if (result.status !== 'fulfilled') throw result.reason;
    connection = status.status === 'fulfilled' ? status.value : null;
    screening = screenerResult.status === 'fulfilled' ? screenerResult.value : null;
    screeningError = screenerResult.status === 'rejected' ? '종목 스크리닝 자료를 읽지 못했습니다.' : null;
    companies = result.value; $('search').value = ''; filterCompanies(initialTicker || companies[0]?.ticker);
    const sector = $('screen-sector').value;
    $('screen-sector').replaceChildren(new Option('전체 업종','all'), ...[...new Set((screening?.rows || []).map(row=>row.sector).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ko')).map(value=>new Option(value,value)));
    if ([...$('screen-sector').options].some(option=>option.value===sector)) $('screen-sector').value=sector;
    initialTicker = null;
    loading = false;
    if (currentView !== 'screener') await loadSnapshot(); else { render(); syncAddress(); }
  } catch (e) { if (id === requestId) { loading = false; error = e.message; render(); } }
}
async function loadSnapshot() {
  const id = ++requestId;
  const ticker = $('company').value;
  snapshot = null; error = null; loading = true; render();
  if (!ticker) { loading = false; render(); return; }
  try {
    const result = await api(`/api/snapshot/${encodeURIComponent(ticker)}`);
    if (id !== requestId) return;
    snapshot = result;
    recentTickers = [ticker,...recentTickers.filter(value=>value!==ticker)].slice(0,8);
  } catch (e) { if (id !== requestId) return; error = e.message; }
  loading = false; render(); syncAddress();
}
function displayRows() {
  if (!snapshot) return [];
  const actual = snapshot.financials.filter(r => r.frequency === frequency).sort((a, b) => a.period.localeCompare(b.period));
  if (frequency === 'quarterly') return actual.slice(-12).map(r => ({ ...r, label: `${String(r.year).slice(2)}Q${r.quarter}` }));
  return actual.filter(r=>r.year>=2021 && r.status==='actual').map(r=>({...r,label:String(r.year)}));
}
function chart(rows, barKey, lineKey, options={}) {
  return financialChart(rows,barKey,lineKey,{...options,unit:moneyUnit(),id:barKey+'-'+(options.id || 'actual')});
}
function kpi(id, row, key, secondary, secondaryName) {
  $(id).innerHTML = `<strong>${won(row?.[key])}</strong><small>${moneyUnit().label}${row ? ` · ${escape(row.label)}` : ''}</small><span class="accent">${escape(secondaryName)} ${percent(row?.[secondary])}</span>`;
}
function renderWatchlist() {
  $('watchlist-label').textContent = mode() === 'demo' ? '샘플 기업' : recentTickers.length ? '최근 확인한 기업' : '기업 바로 보기';
  const ordered = [...recentTickers.map(ticker=>companies.find(company=>company.ticker===ticker)).filter(Boolean),...companies.filter(company=>!recentTickers.includes(company.ticker))].slice(0,8);
  $('company-count').textContent = ordered.length;
  $('watchlist').innerHTML = ordered.map(c => `<button data-ticker="${escape(c.ticker)}" aria-pressed="${c.ticker === $('company').value && currentView !== 'screener'}"><span class="watchlist-icon">${companyLogo(c)}</span><span class="watchlist-name">${escape(c.name)}<small>${escape(c.ticker)} · ${mode() === 'live' ? c.dashboardAvailable ? '실적 제공' : '실적 미확보' : escape(c.sector || c.market)}</small></span></button>`).join('');
}
function naverLink() {
  const ticker=snapshot?.company?.ticker || $('company').value;
  return /^[A-Za-z0-9]{6}$/.test(ticker || '') ? `<a class="public-data-link" href="https://stock.naver.com/domestic/stock/${encodeURIComponent(ticker)}/info" target="_blank" rel="noopener noreferrer">네이버 증권에서 확인 ↗</a>` : '';
}
function currentRefresh() {
  if (mode() === 'demo') return null;
  return (currentView === 'screener' ? screening?.refresh : snapshot?.refresh) || connection?.refresh || null;
}
function refreshHistory(refresh) {
  const summary = refreshSummary(refresh);
  return `<div class="financial-sources"><strong>갱신 상태</strong> · ${escape(summary.text)}${summary.stale ? `<br><strong class="negative">${escape(summary.staleLabel)}</strong>` : ''}${summary.attemptedAt ? `<br>마지막 시도 ${escape(summary.attemptedAt)} KST` : ''}${summary.sources.map(source=>`<br>${escape(source.label)} · ${escape(source.status)} · 마지막 성공 ${source.successfulAt ? `${escape(source.successfulAt)} KST` : '기록 없음'}${source.stale ? '<strong class="negative"> · 48시간 초과</strong>' : ''}`).join('')}</div>`;
}
function renderConnection() {
  const refresh = currentRefresh(), update = refreshSummary(refresh), demo = mode() === 'demo';
  const count = (snapshot?.financials || []).filter(row=>row.frequency==='annual').length;
  document.querySelector('#sources .source-note').textContent = demo ? '화면 확인용 가상 자료입니다.' : 'PER·PBR은 연간 실제 EPS·BPS 기준입니다. 과거 연도에는 사후 확정 실적을 사용합니다.';
  document.querySelector('#sources .source-heading p').textContent = demo ? '기업과 숫자는 모두 가상입니다.' : '자료별 출처와 기준일을 확인하세요.';
  $('source-company-link').innerHTML = naverLink();
  $('connection-badge').textContent = demo ? '가상 데이터' : count ? '공개 실적 자료' : '기업 개요';
  $('connection-badge').classList.toggle('connected',!demo && !!count);
  const stages = [
    ['과거 실적',count ? `${count}개 연간 실적` : '자료 확인 중','DART 공시 · 연결/별도 기준은 각 기업에 표시'],
    ['밸류에이션',snapshot?.valuation?.year ? `${snapshot.valuation.year}년 확정 실적 기준` : '주당지표 미확보','2021년 이후 월별 주가 · 현재 배수와 과거 위치'],
    ['마지막 갱신',update.successfulAt ? `${update.successfulAt} KST` : '자동 갱신 연결 전',demo ? '가상 자료' : update.resultLabel]
  ];
  $('source-status').innerHTML = stages.map(([title,state,note])=>`<div class="source-step"><span>${escape(title)}</span><strong>${escape(state)}</strong><small>${escape(note)}</small></div>`).join('') + (demo ? '' : refreshHistory(refresh)) + `<div class="financial-sources">${(snapshot?.sources || []).map(sourceLink).join(' · ')}</div>`;
}
function sourceLink(source) {
  if (!source) return '';
  try {
    const url = new URL(source.url);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Unsupported protocol');
    return `<a href="${escape(url.href)}" target="_blank" rel="noopener noreferrer">${escape(source.label)}</a>`;
  } catch { return escape(source.label); }
}
function showView(view, focus = false) {
  currentView = ['screener','dashboard','overview'].includes(view) ? view : 'screener';
  const isScreen = currentView === 'screener';
  document.querySelector('.page-heading').hidden=isScreen;
  $('screener-view').hidden = !isScreen;
  $('company-detail').hidden = isScreen;
  $('open-screener').hidden = isScreen;
  $('download').hidden = isScreen;
  $('page-eyebrow').textContent = isScreen ? 'MARKET SCREENER' : 'COMPANY SNAPSHOT';
  $('page-title').textContent = isScreen ? '종목 검색' : '기업 분석';
  $('page-description').textContent = isScreen ? '코스피·코스닥 · 실적 조건으로 찾기' : '';
  $('company-overview').hidden = currentView !== 'overview';
  $('company-brief').hidden = currentView !== 'dashboard';
  $('dashboard-view').hidden = currentView !== 'dashboard';
  document.querySelectorAll('[data-company-view]').forEach(button => {
    const selected = button.dataset.companyView === currentView;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (focus && selected) button.focus();
  });
  document.querySelectorAll('.navigation a').forEach(link => link.classList.toggle('nav-current', link.dataset.view === currentView && (currentView !== 'dashboard' || link.hash === '#financials')));
  render();
  syncAddress();
  if (!isScreen && !snapshot && !loading && $('company').value) loadSnapshot();
}
// Table definitions are shared by the list, detail drawer and comparison view.
const deskColumns = {
  sector:'업종',price:'주가',changePct:'등락률',marketCap:'시가총액',opTrend:'영업이익 추이',
  revenueYoy:'매출 YoY',operatingYoy:'영업이익 YoY',opm:'영업이익률',marginDelta:'이익률 변화',
  revenue:'매출액',operatingProfit:'영업이익',netIncome:'순이익',salesCagr3:'매출 CAGR 3년',profitCagr3:'영업이익 CAGR 3년',
  per:'연간 PER',ttmPer:'TTM PER',sectorPer:'업종 PER',pbr:'PBR',perPercentile:'연간 PER 위치',pbrPercentile:'PBR 위치',
  drawdown12m:'월말 고점 대비',drawdown52:'52주 고점 대비',roe:'ROE',cash:'현금성자산',debtRatio:'부채비율',ocf:'영업현금흐름',fcf:'잉여현금흐름',financialPeriod:'실적 기준'
};
const deskHelp = {
  price:'최근 종가 · 원',marketCap:'시세 기준일은 종목별로 다릅니다',opTrend:'최근 8개 분기 영업이익 · 왼쪽부터 과거순',
  revenueYoy:'전년 동기 대비 매출 증가율',operatingYoy:'전년 동기 대비 영업이익 증가율',
  marginDelta:'영업이익률의 전년 동기 대비 변화 · %p',salesCagr3:'최근 3년 연평균 매출 성장률',
  profitCagr3:'최근 3년 연평균 영업이익 성장률',ttmPer:'시가총액 ÷ 최근 4분기 지배순이익 합계 · 별도는 당기순이익',
  per:'최근 확정 연간 실적 기준 PER',pbr:'최근 확정 연간 실적 기준 PBR',sectorPer:'같은 연도·회계 기준의 업종 PER 중앙값',
  perPercentile:'2021년 이후 현재 연간 PER 이하였던 월의 비율 · TTM PER과 기준이 다릅니다',pbrPercentile:'2021년 이후 현재 PBR 이하였던 월의 비율',
  drawdown12m:'최근 12개월 월말 종가 고점 대비',drawdown52:'52주 최고가 대비',roe:'최근 연간 순이익 ÷ 기초·기말 평균 자본',
  cash:'현금 및 현금성 자산'
};
const viewKeys = [
  ['marketCap','price','opTrend','revenueYoy','operatingYoy','opm','ttmPer','perPercentile'],
  ['revenue','revenueYoy','operatingProfit','operatingYoy','opTrend','salesCagr3','profitCagr3'],
  ['revenue','operatingProfit','opTrend','opm','marginDelta','netIncome','roe'],
  ['price','per','ttmPer','sectorPer','perPercentile','pbr','pbrPercentile','drawdown12m'],
  ['marketCap','cash','debtRatio','netIncome','roe','financialPeriod']
];
const presetNotes = {all:'',accel:'영업이익 증가율이 직전 분기보다 높고 전년 동기 대비 양수',turn:'전년 동기 영업적자에서 흑자 전환',
  cheap:'2021년 이후 PER 하위 20% 이내',peak:'직전 12개월 월말 고점 대비 하락률 5% 이내 또는 고점 돌파',quality:'매출 증가율 20% 이상 · 영업이익률 15% 이상',star:'별표로 저장한 종목'};
let listView = 0, preset = 'all', compared = [], activePreview = '', editingCols = [];
const iconStar = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 3.05 6.2 6.85 1-4.95 4.8 1.17 6.8L12 17.6l-6.12 3.2 1.17-6.8L2.1 9.2l6.85-1Z"/></svg>';
const watchKey = field => 'equity.snapshot.v2.'+mode()+'.'+field;
function deskRead(field) {
  try {
    const result=JSON.parse(localStorage.getItem(watchKey(field)) || '[]');
    return Array.isArray(result) ? result : [];
  } catch { return []; }
}
const memoryOnly = new Map();
const records = key => memoryOnly.get(watchKey(key)) || deskRead(key);
function saveRecords(field,values) {
  memoryOnly.set(watchKey(field),values);
  try { localStorage.setItem(watchKey(field), JSON.stringify(values)); }
  catch { $('notice').textContent='브라우저 저장이 차단되어 이 화면에서만 유지됩니다.'; $('notice').hidden=false; }
}
function deskAmount(value) {
  if (!finite(value)) return '—';
  return Math.abs(value)>=1e13 ? fmt(value/1e12,1)+'조' : fmt(value/1e9,1)+'<small class="amount-unit">십억</small>';
}
function deskTrend(series) {
  if (!Array.isArray(series) || !series.some(finite)) return '—';
  const actual=series.filter(finite), max=Math.max(0,...actual), min=Math.min(0,...actual);
  const y=n=>2+(max-n)/(max-min||1)*27;
  const zero=y(0);
  const bars=series.map((v,i)=>{
    const x=i*11+2;
    if (!finite(v)) return `<path d="M${x+1} ${zero}h5" stroke="#c7d0de" stroke-width="1.5"/>`;
    const color=v<0?'#e98268':i===series.length-1?'#2459d9':'#88acef';
    return `<rect x="${x}" y="${Math.min(zero,y(v))}" width="7.6" height="${Math.max(1,Math.abs(y(v)-zero))}" rx="1" fill="${color}"/>`;
  }).join('');
  const label=series.map(v=>finite(v)?fmt(v/1e9,1):'—').join(' · ');
  return `<svg class="op-trend" viewBox="0 0 90 32" role="img" aria-label="분기 영업이익 추이, 십억원 단위 ${label}"><title>과거 → 최신 · 십억원&#10;${label}</title><path d="M0 ${zero}H90" stroke="#dfe5ee"/>${bars}</svg>`;
}
function deskVal(r,k) {
  const v=r[k];
  if(k==='opTrend') return deskTrend(v);
  if(k==='sector'||k==='financialPeriod')return escape(v || '—');
  if(k==='operatingYoy' && !finite(v) && ['흑자전환','적자전환','적자지속'].includes(r.operatingGrowthStatus))
    return `<span class="${r.operatingGrowthStatus==='흑자전환'?'rise':'fall'}">${r.operatingGrowthStatus}</span>`;
  if(!finite(v))return '<span class="na">—</span>';
  if(k==='price')return fmt(v)+'원';
  if(['marketCap','cash','revenue','netIncome','operatingProfit','ocf','fcf'].includes(k))return deskAmount(v);
  if(['per','pbr','ttmPer','sectorPer'].includes(k))return fmt(v,k==='pbr'?2:1)+'배';
  if(k.endsWith('Percentile'))return `<span class="position-mini"><i><b style="left:${Math.min(100,Math.max(v,0))}%"></b></i>${fmt(v)}%</span>`;
  if(['revenueYoy','operatingYoy','marginDelta','salesCagr3','profitCagr3','changePct'].includes(k))
    return `<span class="${v>0?'rise':v<0?'fall':''}">${percent(v)}${k==='marginDelta'?'p':''}</span>`;
  return fmt(v,1)+'%';
}
function deskTitle(r,k) {
  if (['price','drawdown12m','drawdown52','changePct'].includes(k))return '주가 기준 '+(r.quoteAsOf || '미확인');
  if (k==='ttmPer'||k==='marketCap') return '시가총액 기준 '+(r.marketCapAsOf||r.quoteAsOf||'미확인')+(k==='ttmPer'?' · '+(r.financialPeriod||'')+'까지 4개 분기':'');
  if (['per','pbr','sectorPer','perPercentile','pbrPercentile'].includes(k))return (r.valuationYear||'')+'년 실적 기준 · '+(deskHelp[k]||'');
  if (k==='sector')return r.originalSector || r.sector || '';
  if (k==='roe'||k.endsWith('Cagr3'))return (r.cagrYear||'')+'년 연간 실적 기준';
  return r.financialPeriod || '';
}
function starButton(r,stars) {
  const checked=stars.includes(r.ticker);
  return `<button type="button" class="row-star" data-star="${escape(r.ticker)}" aria-label="${escape(r.name)} 관심종목" aria-pressed="${checked}" title="${checked?'관심종목 해제':'관심종목 저장'}">${iconStar}</button>`;
}
const deskStock = ticker => screening?.rows.find(r=>r.ticker===ticker);
const columnKeys = () => records('columns'+listView).filter(k=>Object.hasOwn(deskColumns,k));
const activeKeys = () => columnKeys().length ? columnKeys() : viewKeys[listView];
function buildDeskRows(page,mixFilter,mixCell) {
  const keys=activeKeys(), stars=records('stars');
  const th=(key,label)=> {
    const sorted=key===screenSort.key;
    const asc=sorted&&screenSort.direction==='asc';
    const plain=key==='opTrend';
    return `<th class="col-${key}" scope="col" title="${deskHelp[key]||label}" aria-sort="${sorted?(asc?'ascending':'descending'):'none'}">${plain?label+' <small>8Q</small>':`<button data-screen-sort="${key}">${label}${sorted?`<span class="sort-glyph">${asc?'↑':'↓'}</span>`:''}</button>`}</th>`;
  };
  $('screen-table').innerHTML=`<table><thead><tr>${th('name','종목명')}${mixFilter.active?'<th scope="col">일치한 제품·사업부</th>':''}${keys.map(k=>th(k,deskColumns[k])).join('')}<th class="peek-th"><span class="sr-only">미리보기</span></th></tr></thead>
    <tbody>${page.rows.map(r=>{
      const ticker=escape(r.ticker), name=escape(r.name);
      return `<tr data-peek="${ticker}"><td class="desk-company"><div>${starButton(r,stars)}<button class="name-btn" data-open-company="${ticker}" title="${name} 상세 보기"><span class="table-logo">${companyLogo(r)}</span><span><strong>${name}</strong><small>${ticker} · ${escape(r.sector||r.market)}</small></span></button></div></td>${mixCell(r)}${keys.map(k=>`<td class="col-${k}" title="${escape(deskTitle(r,k))}">${deskVal(r,k)}</td>`).join('')}<td class="peek-cell"><button class="peek-btn" aria-label="${name} 미리보기"><svg viewBox="0 0 24 24" class="ico" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg></button></td></tr>`;
    }).join('')}</tbody></table>`;
}
function syncDesk(rows, mixFilter, count) {
  for(const b of document.querySelectorAll('[data-list]'))b.setAttribute('aria-pressed',String(Number(b.dataset.list)===listView));
  for(const b of document.querySelectorAll('[data-preset]')){
    b.setAttribute('aria-pressed',String(b.dataset.preset===preset));
    b.title=presetNotes[b.dataset.preset]||'전략 조건 해제';
  }
  const dates=rows.map(r=>r.quoteAsOf).filter(Boolean);
  const latest=dates.reduce((a,b)=>b>a?b:a,'');
  $('market-stamp').textContent=mode()==='demo'?'샘플':latest?'시세 '+latest.replaceAll('-','.')+(dates.some(d=>d!==latest)?' 기준 · 종목별 상이':' 기준'):'';
  const fields=Array.from(document.querySelectorAll('#advanced input, #advanced select')).filter(el=>el.type==='checkbox'?el.checked:el.value&&el.value!=='all');
  $('filter-count').textContent=fields.length?String(fields.length):'';
  $('compare-count').textContent=compared.length?String(compared.length):'';
  const notes=[presetNotes[preset]];
  if(mixFilter.active)notes.push(`매출 구성 확인 ${fmt(count)}개사 대상 · 비중 ${mixFilter.min}% 이상`);
  const tags=fields.map(el=>{
    const label=(el.type==='checkbox'?el.closest('label').textContent:el.closest('label').firstChild.textContent).trim();
    const val=el.type==='checkbox'?'':el.tagName==='SELECT'?el.selectedOptions[0].textContent:el.value+(el.closest('label').querySelector('small')?.textContent.match(/십억원|%p|%|배/)?.[0]||'');
    return `<button data-remove-filter="${el.id}">${escape(label+' '+val)} ×</button>`;
  });
  $('active-conditions').innerHTML=notes.filter(Boolean).map(n=>`<span>${escape(n)}</span>`).join('')+tags.join('');
  $('active-conditions').hidden=!tags.length&&!notes.some(Boolean);
  $('screen-reset').disabled=!fields.length&&preset==='all'&&!$('screen-query').value&&$('screen-market').value==='all'&&$('screen-sector').value==='all';
}

function screeningFilters() {
  return { preset, stars:preset==="star"?records("stars"):[],ttmMax:$('screen-ttm-max').value, marginMin:$('screen-margin-min').value,roeMin:$('screen-roe-min').value,query:$('screen-query').value, market:$('screen-market').value, sector:$('screen-sector').value,
    coverage:$('screen-coverage').value, capMin:$('screen-cap-min').value, capMax:$('screen-cap-max').value,
    revenueYoyMin:$('screen-growth-min').value, operatingYoyMin:$('screen-profit-growth-min').value, opmMin:$('screen-opm-min').value, perMax:$('screen-per-max').value,
    pbrMax:$('screen-pbr-max').value, perPercentileMax:$('screen-per-position').value, pbrPercentileMax:$('screen-pbr-position').value,
    mixQuery:$('screen-mix-query').value, mixShareMin:$('screen-mix-min').value, profitable:$('screen-profitable').checked };
}
function screeningMatches() { return screenRows(screening?.rows || [], screeningFilters(), screenSort); }
const screenMixLabel = group => group.dimension==='product'?'제품':group.dimension==='division'?'사업부':'공시 항목';
function renderScreen() {
  const allRows = screening?.rows || [], universe = screening?.universe || {}, counts = coverageStats(allRows);
  const refresh = currentRefresh(), update = refreshSummary(refresh);
  const matches = screeningMatches(), page = pageRows(matches, screenPage);
  const mixFilter = revenueMixFilter(screeningFilters());
  const annualMixCount = allRows.filter(row=>row.annualRevenueMix?.items?.length).length;
  $('screen-mix-note').textContent = `연간 매출 구성 확인 ${fmt(annualMixCount)} / ${fmt(allRows.length)}종목. 제품·사업부명만 입력하면 30% 이상, 비중만 입력하면 해당 비중 이상의 항목이 있는 기업을 찾습니다. 기타는 제외합니다.`;
  const mixCell = row => {
    if (!mixFilter.active) return '';
    const groups=matchedMixGroups(row,mixFilter);
    return `<td class="screen-mix-match">${groups.map(group=>{
      const caption=[`${group.year}년`,group.basis==='CFS'?'연결':group.basis==='OFS'?'별도':'',screenMixLabel(group)].filter(Boolean).join(' · ');
      return `<small>${group.sourceUrl?sourceLink({url:group.sourceUrl,label:caption}):escape(caption)}</small>${group.items.map(item=>`<div>${escape(item.name)} <strong>${fmt(item.share,1)}%</strong></div>`).join('')}`;
    }).join('')}</td>`;
  };
  screenPage = page.page;
  const demo = mode() === 'demo';
  const complete = universe.complete === true;
  $('notice').hidden=!loading && !error && !screeningError && !demo && complete && !update.stale;
  $('notice').classList.toggle('live', !demo);
  $('notice').textContent = loading ? '종목 목록과 실적 지표를 불러오는 중입니다.' : error || screeningError || (demo ? '샘플 모드 · 모든 기업과 숫자는 가상입니다.' : complete ? `종목 목록 적재 완료 · 실제 실적 ${fmt(counts.financials)} / ${fmt(counts.total)}종목 · 종목별 자료의 제공 범위와 기준일을 확인하세요.` : `전체 상장종목 적재 미완료 · 현재 ${fmt(counts.total)}종목 등록, 실적 ${fmt(counts.financials)}종목 제공. 이 목록을 전체 시장으로 간주하지 마세요.`);
  if (!demo && !loading && !error && !screeningError && update.stale) $('notice').textContent += ` ${update.staleLabel}.`;
  $('connection-badge').textContent = demo ? '가상 데이터' : complete ? '종목 목록 적재 완료' : '전체 목록 적재 미완료';
  $('connection-badge').classList.toggle('connected', complete && !demo);
  $('connection-badge').href = '#desk-meta';
  $('connection-badge').textContent=demo?'샘플':complete?'데이터 기준':'목록 미완료';
  $('universe-note').textContent = `${demo ? '가상 기업 목록' : complete ? '코스피·코스닥 등록 목록' : '수집된 종목 목록'} · 코스피 ${fmt(counts.kospi)} / 코스닥 ${fmt(counts.kosdaq)}${universe.asOf ? ` · 목록 기준 ${universe.asOf}` : ' · 전체 목록 기준일 미확인'}${universe.scope === 'listed_companies' ? ' · 상장법인 기준, 우선주를 별도 기업으로 중복 집계하지 않음' : ''}`;
  $('coverage-cards').innerHTML = [['등록 종목',counts.total],['실적 제공',counts.financials],['시가총액 제공',counts.quotes],['밸류 추이 제공',counts.valuation]].map(([label,value])=>`<div><span>${label}</span><strong>${fmt(value)}<small>종목</small></strong></div>`).join('');
  const sortLabels = { name:'기업명',market:'시장',financialPeriod:'실적 기간',marketCap:'시가총액',revenue:'매출액',operatingProfit:'영업이익',opm:'영업이익률',revenueYoy:'매출 YoY',operatingYoy:'영업이익 YoY',per:'PER · 연간 실적',pbr:'PBR',perPercentile:'PER 과거 위치',pbrPercentile:'PBR 과거 위치' };
  buildDeskRows(page,mixFilter,mixCell);
  syncDesk(allRows,mixFilter,annualMixCount);
  $('screen-empty').hidden = page.total > 0;
  $('screen-empty').textContent = loading ? '종목 자료를 불러오는 중입니다.' : error || screeningError || (mixFilter.active && !mixFilter.valid ? '매출 비중은 0부터 100까지 입력하세요.' : mixFilter.active && !annualMixCount ? '확인된 연간 매출 구성 공시가 아직 없습니다. 제품·사업부 조건을 지우면 전체 종목을 볼 수 있습니다.' : preset==='star' && !records('stars').length ? '종목 이름 왼쪽의 별을 누르면 이곳에 저장됩니다.' : allRows.length ? '조건에 맞는 종목이 없습니다. 숫자 조건을 완화하거나 데이터 범위를 전체로 바꿔보세요.' : '아직 불러온 종목 자료가 없습니다.');
  $('screen-result-count').textContent = `${fmt(page.total)}종목 일치`;
  $('screen-page').textContent = `${page.page} / ${page.pages}`;
  $('screen-page-summary').textContent = page.total ? `${fmt((page.page-1)*page.pageSize+1)}–${fmt(Math.min(page.page*page.pageSize,page.total))}종목 표시 · 페이지당 ${page.pageSize}종목` : '표시할 종목 없음';
  $('screen-prev').disabled = page.page <= 1;
  $('screen-next').disabled = page.page >= page.pages;
  $('screen-download').disabled = !matches.length || loading;
  const hasPer = allRows.some(row=>finite(ttmPer(row)));
  $('screen-per-max').disabled = !hasPer;
  $('screen-per-max').placeholder = hasPer ? '제한 없음' : '실적 PER 미확보';
  $('screen-per-max').title = hasPer ? '' : '양수인 최근 연간 EPS와 주가가 있는 기업에만 표시합니다.';
  $('universe-source').innerHTML = `${sourceLink(universe.source)}${universe.source ? ' · ' : ''}${complete ? '시가총액·실적 금액은 십억원, 10조원 이상은 조원으로 표시합니다.' : '전체 상장종목 목록과의 대조가 아직 완료되지 않았습니다.'}${demo ? '' : `<details><summary>갱신 상태와 제공 범위</summary>${refreshHistory(refresh)}<span>적자 기업도 양수 BPS가 있으면 PBR로 비교할 수 있습니다.</span></details>`}`;
  const sortValue = `${screenSort.key}:${screenSort.direction}`;
  $('screen-sort').querySelector('[data-custom-sort]')?.remove();
  if (![...$('screen-sort').options].some(option=>option.value===sortValue)) {
    const option = new Option(`${sortLabels[screenSort.key] || deskColumns[screenSort.key] || screenSort.key} ${screenSort.direction === 'asc' ? '오름차순' : '내림차순'}`,sortValue);
    option.dataset.customSort = 'true'; $('screen-sort').append(option);
  }
  $('screen-sort').value = sortValue;
  $('updated').textContent = `목록 기준 ${universe.asOf || '미확인'} · ${demo ? '가상 데이터' : update.text}`;
}
async function openCompany(ticker, view = 'dashboard') {
  if (!companies.some(company=>company.ticker===ticker)) return;
  $('search').value = '';
  filterCompanies(ticker);
  const alreadyLoaded = snapshot?.company?.ticker === ticker;
  if (!alreadyLoaded) { snapshot = null; loading = true; }
  showView(view);
  if (!alreadyLoaded) await loadSnapshot();
  document.querySelector('.site-header').scrollIntoView({block:'start'});
}
// All display shares use the complete, reconciled fiscal-year table supplied by the catalog.
// Group per year so a 28% line is not shown as a named 30%-plus business in a later year.
const annualPalette = ['#205d79','#187264','#ad541e','#665397','#9b4368','#4e6a3c','#2855a3','#855039','#71650f','#346774','#994541','#505774'];
const annualOther = '기타';
const annualBasis = basis => ({CFS:'연결',OFS:'별도'})[basis] || '기준 미확인';
const annualDimension = dimension => dimension === 'product' ? '제품' : '사업부문';
const annualPct = value => value >= 29.995 && value < 30 ? '30% 미만' : `${fmt(value,2)}%`;
let annualSeriesIssuer = '', selectedAnnualSeries = '';
function annualSeriesOptions(history) {
  return [history,...(history?.otherSeries || [])].filter(s=>s?.periods?.length).map(s=>{
    const first=s.periods[0], latest=s.periods.at(-1);
    return {key:latest.dimension+'/'+latest.basis,periods:s.periods,
      label:`${annualDimension(latest.dimension)}별 · ${annualBasis(latest.basis)} · ${first.year===latest.year?latest.year:first.year+'–'+latest.year}년`};
  });
}
function selectedAnnualPeriods(company) {
  const options=annualSeriesOptions(company?.annualRevenueMix);
  const issuer=company?.company?.ticker ? mode()+'/'+company.company.ticker : '';
  if (issuer && issuer !== annualSeriesIssuer) { annualSeriesIssuer=issuer;selectedAnnualSeries=''; }
  const current=options.find(s=>s.key===selectedAnnualSeries) || options[0];
  if (current) selectedAnnualSeries=current.key;
  for (const view of ['profile','dashboard']) {
    const control=$(view+'-annual-series');
    $(view+'-series-label').hidden=options.length<2;
    control.replaceChildren(...options.map(s=>new Option(s.label,s.key)));
    if(current)control.value=current.key;
  }
  return current?.periods || [];
}
function annualYearGroups(period, threshold) {
  const groups = new Map();
  for (const item of period.items) {
    if (item.share <= 0) continue;
    const name = item.share >= threshold && !isOtherRevenueName(item.name) ? item.name : annualOther;
    groups.set(name,(groups.get(name) || 0) + item.share);
  }
  return groups;
}
function annualMixMarkup(company,periods) {
  const history = company?.annualRevenueMix;
  if (!periods.length) return `<p class="annual-empty">${loading ? '공시 자료를 불러오는 중입니다.' : '전체 매출과 대조한 연간 제품·사업부문 비중이 아직 없습니다.'}</p>`;
  const threshold = history.threshold ?? 30;
  const last = periods.at(-1);
  const rows = periods.map(period => ({period,groups:annualYearGroups(period,threshold)}));
  const byYear = new Map(rows.map(row => [row.period.year,row]));
  const names = new Set();
  for (const {groups} of rows.slice().reverse()) {
    for (const [key] of [...groups].sort((a,b)=>b[1]-a[1])) if (key !== annualOther) names.add(key);
  }
  if (rows.some(({groups})=>groups.has(annualOther))) names.add(annualOther);
  const keys = [...names];
  const colors = new Map(keys.map((name,i)=>[name,name===annualOther?'#c8d1d8':annualPalette[i] || `hsl(${Math.round(i*137.51)%360} 47% 34%)`]));
  const lastFinancialYear = Math.max(last.year,history.periods.at(-1).year,...(company.financials || []).filter(r=>r.frequency==='annual' && r.status==='actual').map(r=>r.year).filter(Number.isInteger));
  const years = Array.from({length:lastFinancialYear-2021+1},(_,index)=>2021+index);
  const bar = year => {
    const row = byYear.get(year);
    if (!row) return `<div class="annual-column"><div class="annual-bar-empty"><span>미확보</span></div><span class="annual-year">${year}</span></div>`;
    const {period,groups} = row;
    const label = `${period.year}년 ${annualDimension(period.dimension)}별 매출 비중. `+keys.filter(key=>groups.has(key)).map(key=>`${key} ${annualPct(groups.get(key))}`).join(', ');
    const segments = keys.filter(key=>groups.has(key)).map(key=>{
      const share = groups.get(key), other = key===annualOther;
      return `<div class="annual-slice${other?' annual-other':''}" style="flex-grow:${share};background:${colors.get(key)}" title="${escape(`${year}년 · ${key} ${annualPct(share)}`)}">${share>=14?`<span>${annualPct(share)}</span>`:''}</div>`;
    }).join('');
    return `<div class="annual-column"><div class="annual-bar" role="img" aria-label="${escape(label)}">${segments}</div><span class="annual-year">${period.year}</span></div>`;
  };
  const legend = keys.map(key=>`<li><i aria-hidden="true" style="background:${colors.get(key)}"></i>${escape(key)}</li>`).join('');
  const entries = rows.slice().reverse().map(({period})=>{
    const ordered = period.items.slice().sort((a,b)=>b.share-a.share);
    const sourceId = period.sourceId || period.filingId;
    const rowsHtml=ordered.map((item,index)=>`<tr>${index===0?`<th scope="rowgroup" rowspan="${ordered.length}">${period.year}<small>${escape(period.periodEnd)}</small>${sourceLink({label:(period.sourceLabel || '공시 원문')+' ↗',url:period.sourceUrl})}${sourceId?`<small class="annual-source-id" title="${escape(sourceId)}">${escape(sourceId)}</small>`:''}</th>`:''}<td>${escape(item.name)}</td><td>${annualPct(item.share)}</td><td>${isOtherRevenueName(item.name) || item.share<threshold?'기타':'개별 표시'}</td></tr>`).join('');
    return `<tbody>${rowsHtml}</tbody>`;
  }).join('');
  return `<p class="annual-chart-meta">${annualDimension(last.dimension)}별 · ${annualBasis(last.basis)} 매출 기준 · ${last.year}년까지 공시 확인</p><figure class="annual-figure"><div class="annual-scroll" tabindex="0" aria-label="연간 매출 비중 그래프"><div class="annual-plot" style="min-width:${Math.max(270,years.length*47+42)}px"><div class="annual-axis" aria-hidden="true">${[100,75,50,25,0].map(t=>`<span style="top:${100-t}%">${t}%</span>`).join('')}</div><div class="annual-bars" style="grid-template-columns:repeat(${years.length},minmax(0,1fr))">${years.map(bar).join('')}</div></div></div><figcaption><ul class="annual-legend">${legend}</ul><p>각 연도 매출의 ${threshold}% 이상인 항목을 표시하고 나머지는 기타로 묶었습니다.</p></figcaption></figure><details class="annual-detail"><summary>연도별 전체 항목과 공시 원문</summary><p class="footnote">반올림으로 비중 합계가 100%와 0.2%p 이내로 차이 나면 막대 높이만 100%에 맞춥니다. 표와 30% 기준에는 원래 비중을 사용합니다.</p><div class="annual-table-scroll" tabindex="0" aria-label="연도별 전체 공시 항목"><table><thead><tr><th scope="col">결산연도</th><th scope="col">${annualDimension(last.dimension)}</th><th scope="col">매출 비중</th><th scope="col">차트 표시</th></tr></thead>${entries}</table></div></details>`;
}
// Keep the original disclosure available below the summary. A short, specific
// company introduction takes precedence over the exchange's industry wording.
function businessSummary(profile, brief, mix, registeredIndustry) {
  const readable = value => typeof value === 'string' && /[가-힣a-z0-9]/i.test(value);
  const headline = profile?.headline?.trim();
  if (profile && profile.sourceKind !== 'listing_metadata') {
    if (readable(headline) && headline.length <= 70 && !/[.…]$/.test(headline) && !/^당사/.test(headline))
      return {title:headline, detail:brief.summary};
    if (readable(brief.summary) && brief.summary.length <= 108 && !brief.summary.endsWith('…'))
      return {title:brief.summary, detail:brief.detail};
  }
  const major = mix?.divisions?.find(item=>item.share>=50 && readable(item.description) && item.description.length<=84 && !isOtherRevenueName(item.name));
  if (major) return {
    title:major.description,
    detail:[mix.divisionYear && mix.divisionYear+'년', major.name, '매출 비중 '+annualPct(major.share)].filter(Boolean).join(' · ')
  };
  const products = mix?.periods?.at(-1)?.items?.filter(item=>item.share>=30 && !isOtherRevenueName(item.name))
    .sort((a,b)=>b.share-a.share).map(item=>item.name) || [];
  const listed = brief.products.filter(readable);
  const names = products.length ? products : listed;
  const divisions = (mix?.divisions || []).map(item=>item.name).filter(readable);
  const label = names.length ? names.join(' · ') : divisions.slice(0,3).join(' · ');
  const title = label ? label.length>76 ? label.slice(0,75)+'…' : label : (registeredIndustry || brief.industry);
  const detail = profile?.sourceKind !== 'listing_metadata' ? brief.summary :
    products.length ? `${mix.periods.at(-1).year}년 매출의 30% 이상을 차지한 ${annualDimension(mix.periods.at(-1).dimension)}입니다.` :
    (!listed.length && !divisions.length ? '공시에서 주요 제품 정보를 확인하지 못했습니다.' : '');
  return {title,detail};
}
function renderProfile() {
  const profile = snapshot?.profile, brief = conciseProfile(snapshot);
  const summary = businessSummary(profile, brief, snapshot?.annualRevenueMix, snapshot?.company?.sector);
  $('company-brief-copy').textContent = snapshot ? summary.title : '';
  $('profile-headline').textContent = loading ? '기업 개요를 불러오는 중입니다.' : snapshot ? summary.title : '기업을 선택하세요';
  $('profile-summary').textContent = snapshot ? summary.detail : '';
  $('profile-details').innerHTML = brief.original.map(text=>`<p>${escape(text)}</p>`).join('');
  $('profile-details').closest('details').hidden = !brief.original.length;
  const history = snapshot?.annualRevenueMix, divisions = history?.divisions || [];
  const annualMarkup = annualMixMarkup(snapshot,selectedAnnualPeriods(snapshot));
  $('profile-annual-mix').innerHTML = annualMarkup;
  $('dashboard-annual-mix').innerHTML = annualMarkup;
  $('profile-annual-mix').closest('.annual-overview-grid').classList.toggle('no-annual-mix', !history?.periods?.length);
  const divisionSource = $('division-source');
  const latest = history?.periods?.at(-1);
  if (divisions.length) {
    $('profile-business-heading').textContent='사업부별 설명';
    divisionSource.innerHTML = [history.divisionYear ? `${escape(history.divisionYear)}년` : '',history.divisionBasis?annualBasis(history.divisionBasis):'',sourceLink({label:(history.divisionSourceLabel || '사업보고서 원문')+' ↗',url:history.divisionSourceUrl})].filter(Boolean).join(' · ');
    $('profile-businesses').innerHTML = divisions.slice().sort((a,b)=>(b.share??-1)-(a.share??-1)).map(d=>{
      const exact = brief.businesses.find(b=>b.name===d.name);
      const description = d.description || exact?.description;
      return `<div class="annual-division"><div><strong>${escape(d.name)}</strong>${finite(d.share)?`<span>${annualPct(d.share)}</span>`:''}</div>${description?`<p>${escape(description)}${d.description?'':' <small>· 기업 개요 자료</small>'}</p>`:'<p class="division-empty">세부 제품 설명 미확보</p>'}</div>`;
    }).join('');
  } else if (!brief.businesses.length && latest?.dimension==='product') {
    $('profile-business-heading').textContent='공시 제품별 설명';
    divisionSource.innerHTML = `${escape(latest.year)}년 · ${annualBasis(latest.basis)} · ${sourceLink({label:(latest.sourceLabel || '사업보고서 원문')+' ↗',url:latest.sourceUrl})}<br>확인된 매출 구분은 제품 기준입니다. 사업부별 설명은 아직 확보되지 않았습니다.`;
    const items = latest.items.slice().sort((a,b)=>b.share-a.share);
    const major = items.filter(i=>!isOtherRevenueName(i.name) && i.share >= (history.threshold ?? 30));
    const described = items.filter(i=>!isOtherRevenueName(i.name) && i.description);
    const rows = major.length ? major : described.slice(0,3);
    $('profile-businesses').innerHTML = rows.length ? rows.map(i=>`<div class="annual-division"><div><strong>${escape(i.name)}</strong><span>${annualPct(i.share)}</span></div>${i.description?`<p>${escape(i.description)}</p>`:''}</div>`).join('') : '<p class="footnote">개별 매출 비중이 30% 이상인 제품이 없습니다. 전체 항목은 매출 비중 상세표에 있습니다.</p>';
  } else {
    $('profile-business-heading').textContent = brief.businesses.length ? '공개된 주요 사업' : '주요 제품 · 사업';
    $('profile-businesses').innerHTML = brief.businesses.map(b=>`<div class="annual-division"><div><strong>${escape(b.name)}</strong></div><p>${escape(b.description)}</p></div>`).join('');
    divisionSource.textContent = loading ? '' : '사업부별 공시 설명을 확인하지 못했습니다.';
  }
  const profileState = snapshot?.businessCollection?.components?.profile;
  $('profile-provenance').innerHTML = `<span>${mode() === 'demo' ? '가상 기업 설명' : profile?.sourceKind === 'listing_metadata' ? '거래소 기본 정보 · 상세 설명 미수집' : profile?.sourceKind === 'dart_report_extract' ? 'DART 사업 개요 원문 발췌' : '공식 자료 요약'}${profile?.checkedAt ? ` · 확인 ${escape(profile.checkedAt)}` : ''}</span>${(profile?.sources || []).map(sourceLink).join(' · ')}${profileState?.reason ? `<span>${escape(profileState.reason)}</span>` : ''}`;
}
function renderRevenueMix(mix) {
  $('mix-period').textContent = mix.status === 'ok' ? `${mix.year} Q${mix.quarter}` : '자료 대기';
  $('mix-basis').textContent = mix.status === 'ok' ? `${mix.dimension} · ${mix.basis === 'CFS' ? '연결' : '별도'} · 단독 분기` : '연간·누적 매출로 대체하지 않습니다';
  if (mix.status !== 'ok') {
    $('revenue-mix').innerHTML = empty(loading ? '매출 구성을 불러오는 중입니다.' : mix.reason);
    const source = snapshot?.businessCollection?.latestReport;
    $('mix-source').innerHTML = source ? sourceLink(source) : '전체 종목을 같은 절차로 순차 수집합니다.';
    const tables = snapshot?.revenueDisclosures || [];
    if(tables.length) $('revenue-mix').innerHTML += `<details><summary>공시 매출표 보기</summary><p>아래 표는 최신 단독 분기 비중으로 검증되지 않은 원문 수치입니다.</p>${tables.map(table=>`<p>${escape(table.periodEnd)} · ${escape(({ytd:'누적',annual:'연간',quarter:'분기',unconfirmed:'기간 검증 필요'})[table.periodType] || '기간 검증 필요')} · ${table.basis==='CFS'?'연결':table.basis==='OFS'?'별도':'회계 기준 미확인'} · ${moneyUnit().label}</p><table><thead><tr><th>항목</th><th>매출액</th></tr></thead><tbody>${(table.segments || []).map(row=>`<tr><td>${escape(row.name)}</td><td>${won(row.revenue)}</td></tr>`).join('')}</tbody></table>`).join('')}</details>`;
    return;
  }
  const colors = ['#3976ee', '#14a6a0', '#7657d5', '#df8a19', '#e45f81', '#5eb8ec'];
  let offset = 0;
  const circles = mix.segments.map((row, index) => {
    const segment = `<circle cx="80" cy="80" r="61" fill="none" stroke="${colors[index % colors.length]}" stroke-width="20" pathLength="100" stroke-dasharray="${row.chartShare} ${100 - row.chartShare}" stroke-dashoffset="${-offset}" transform="rotate(-90 80 80)"><title>${escape(row.name)} ${fmt(row.share, 1)}% · ${won(row.revenue)} ${moneyUnit().label}</title></circle>`;
    offset += row.chartShare;
    return segment;
  }).join('');
  const label = `${mix.year}년 ${mix.quarter}분기 매출 구성. ${mix.segments.map(row => `${row.name} ${fmt(row.share, 1)}%`).join(', ')}.`;
  $('revenue-mix').innerHTML = `<div class="mix-donut"><svg viewBox="0 0 160 160" role="img" aria-label="${escape(label)}"><title>${escape(label)}</title>${circles}<text x="80" y="73" text-anchor="middle" class="donut-caption">분기 매출</text><text x="80" y="95" text-anchor="middle" class="donut-total">${won(mix.totalRevenue)}</text><text x="80" y="113" text-anchor="middle" class="donut-unit">${moneyUnit().label}</text></svg></div><div class="mix-legend">${mix.segments.map((row, index) => `<div class="mix-item"><span class="mix-swatch mix-color-${index % 6}" aria-hidden="true"></span><span class="mix-item-name">${escape(row.name)}</span><strong>${fmt(row.share, 1)}%</strong><small>${won(row.revenue)} ${moneyUnit().label}</small></div>`).join('')}</div>`;
  $('mix-source').innerHTML = `${sourceLink({ label: mix.sourceLabel, url: mix.sourceUrl })}<span>${escape(mix.note || '')}</span>`;
}
function tableRows() {
  return displayRows().map(r => [r.period, r.periodEnd || '—', r.fiscalMonth ? `${r.fiscalMonth}월` : '—', '실적', r.basis, won(r.revenue), percent(r.revenueYoy), percent(r.gpm), won(r.operatingProfit), percent(r.opm), won(r.netIncome), percent(r.npm), won(r.netIncomeParent), won(r.cash), percent(r.debtRatio)]);
}
const headers = ['회계 기간', '기말일', '결산월', '구분', '기준', '매출액', 'YoY', 'GPM', '영업이익', 'OPM', '순이익', 'NPM', '지배순이익', '현금', '부채비율'];
// Use reported monthly prices even in years without positive EPS. The latest
// dated quote takes precedence over a stale reading for the same month.
let priceWindow = 0;
function monthlyHistory(data, months) {
  const byMonth = new Map();
  const add = (date, price) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '2021-01-01' || !finite(Date.parse(date)) || !finite(price) || price <= 0) return;
    const month = Number(date.slice(0,4))*12+Number(date.slice(5,7));
    if (!byMonth.has(month) || byMonth.get(month).date <= date) byMonth.set(month,{month,date,price});
  };
  for (const p of data?.perBand?.points || []) add(p.date,p.price);
  add(data?.quote?.asOf,data?.quote?.price);
  const series = [...byMonth.values()].sort((a,b)=>a.month-b.month);
  return months ? series.filter(row=>row.month >= series.at(-1).month - months) : series;
}
function renderPriceTrend() {
  const full = monthlyHistory(snapshot,0);
  $('monthly-panel').hidden = full.length < 2;
  if (full.length < 2) return;
  const rows = priceWindow ? monthlyHistory(snapshot,priceWindow) : full;
  if (rows.length < 2) {
    $('monthly-kpi').textContent = '';
    $('monthly-chart').innerHTML = empty('선택한 기간의 주가가 부족합니다.');
    $('monthly-legend').textContent = '';
    return;
  }
  const first=rows[0], last=rows.at(-1);
  const prices = rows.map(p=>p.price);
  const bottom=Math.min(...prices), top=Math.max(...prices);
  const raw = (top - bottom || top * .1) / 4;
  const power = Math.pow(10,Math.floor(Math.log10(raw)));
  const step = Math.max(1,[1,2,2.5,5,10].find(k=>k*power>=raw)*power);
  const low=Math.max(0,Math.floor(bottom/step)*step-(bottom===top?step:0));
  const high=Math.max(low+step,Math.ceil(top/step)*step+(bottom===top?step:0));
  // Reserve room for thousands separators, including seven- and eight-digit quotes.
  const axisLeft=Math.max(68,14+9*fmt(high,1).length);
  const plotWidth=456-axisLeft;
  const x = row=>axisLeft+plotWidth*(row.month-first.month)/(last.month-first.month);
  const y = value=>210-186*(value-low)/(high-low);
  const label = row=>row.date.slice(2,7).replace('-','.');
  const change = 100 * (last.price/first.price-1);
  const period = first.date+' – '+last.date;
  $('monthly-kpi').innerHTML = `<strong data-direction="${Math.sign(change)}">${percent(change)}</strong><small>기간 등락률</small>`;
  let svg = `<svg viewBox="0 0 480 245" role="img" aria-label="${period} 월별 주가, ${fmt(first.price)}원에서 ${fmt(last.price)}원"><text x="${axisLeft}" y="12">원</text>`;
  for (let v=low; v<=high; v+=step) {
    svg+=`<line x1="${axisLeft}" x2="456" y1="${y(v)}" y2="${y(v)}" stroke="#e8edf5"/><text x="${axisLeft-9}" y="${y(v)+4}" text-anchor="end">${fmt(v,1)}</text>`;
  }
  const spacing = Math.ceil((rows.length-1)/4);
  const path = rows.map((row,i)=>`${!i||row.month!==rows[i-1].month+1?'M':'L'}${x(row)} ${y(row.price)}`).join(' ');
  svg += `<path d="${path}" stroke="currentColor" stroke-width="2.8" stroke-linejoin="round" fill="none"/>`;
  let previousLabel = -Infinity;
  rows.forEach((row,i)=>{
    const px=x(row), py=y(row.price);
    if (row===last || (i%spacing===0 && px-previousLabel>=60 && x(last)-px>=60)) {
      svg+=`<text x="${px}" y="235" text-anchor="middle">${label(row)}</text>`;
      previousLabel=px;
    }
    const width = plotWidth/(last.month-first.month);
    svg+=`<circle cx="${px}" cy="${py}" r="${row===last?4:1.8}" fill="currentColor"/><rect x="${Math.max(axisLeft-8,px-width/2)}" y="20" width="${Math.min(width,px+width/2-axisLeft+8,475-px+width/2)}" height="192" fill="transparent"><title>${row.date} · ${fmt(row.price)}원</title></rect>`;
  });
  $('monthly-chart').innerHTML = svg+'</svg>';
  $('monthly-legend').textContent = '월별 주가 · '+period;
}
document.querySelectorAll('[data-months]').forEach(button=>button.addEventListener('click',()=>{
  priceWindow=Number(button.dataset.months);
  document.querySelectorAll('[data-months]').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
  renderPriceTrend();
}));
function renderValuation() {
  for (const [key,band] of [['per',snapshot?.perBand],['pbr',snapshot?.pbrBand]]) {
    $(key+'-year').textContent=band?.currentYear ? `${band.currentYear}년 확정 실적${band.basis==='CFS'?' · 연결':band.basis==='OFS'?' · 별도':''}` : '실적 미확보';
    $(key+'-kpi').innerHTML=`<strong>${fmt(band?.current,key==='pbr'?2:1)}</strong><small>배${band?.asOf?' · '+escape(band.asOf):''}</small><span class="accent">과거 범위 ${fmt(band?.min,1)} ~ ${fmt(band?.max,1)}배</span>`;
    const unavailableReason=key==='per' ? snapshot?.valuation?.reason : snapshot?.valuation?.pbrReason;
    if (band?.status==='ok' && !finite(band.current) && unavailableReason)
      $(key+'-kpi').innerHTML+=`<small>${escape(unavailableReason)}</small>`;
    $(key+'-chart').innerHTML=renderPerBand(band,{view:valuationView});
    const p=band?.percentile;
    $(key+'-position').innerHTML=finite(p) ? `<div class="position-caption"><span>과거 대비 현재 위치</span><strong>${fmt(p)}%</strong><small>${fmt(band.sampleCount)}개 월별 관측치</small></div><div class="position-track"><i style="left:${Math.max(0,Math.min(100,p))}%"></i></div><div class="position-labels"><span>과거 대비 낮음</span><span>높음</span></div>` : '<p class="muted">현재 배수 또는 과거 12개 월별 관측치 미확보</p>';
    $(key+'-source').innerHTML=sourceLink(band?.source);
  }
}
document.querySelectorAll('[data-valuation-view]').forEach(button=>button.addEventListener('click',()=>{
  valuationView=button.dataset.valuationView;
  document.querySelectorAll('[data-valuation-view]').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
  renderValuation();
}));

function render() {
  if (currentView === 'screener') {
    renderScreen(); renderWatchlist();
    $('download').disabled = !snapshot;
    $('main').setAttribute('aria-busy',String(loading));
    return;
  }
  $('connection-badge').href = '#sources';
  const demo = mode() === 'demo';
  const update = refreshSummary(currentRefresh());
  const hasFinancials = !!snapshot?.financials?.length;
  const hasBands = snapshot?.perBand?.status==='ok' || snapshot?.pbrBand?.status==='ok';
  const hasAnnualMix = !!snapshot?.annualRevenueMix?.periods?.length;
  const hasDashboardData = hasFinancials || hasBands || hasAnnualMix || monthlyHistory(snapshot,0).length>=2;
  $('dashboard-content').hidden = !loading && !!snapshot && !hasDashboardData;
  $('dashboard-unavailable').hidden = loading || !snapshot || hasDashboardData;
  $('notice').hidden=!loading && !error && !demo && !update.stale && hasDashboardData;
  $('notice').classList.toggle('live', !demo);
  $('notice').textContent = loading ? '기업 자료를 불러오는 중입니다.' : error ? `자료를 읽지 못했습니다: ${error}` : demo ? '샘플 데이터 · 기업 설명과 모든 수치는 가상입니다.' : !hasDashboardData ? '기업 개요만 제공 · 실적과 밸류에이션 자료를 아직 확보하지 못했습니다.' : update.stale ? `${update.staleLabel} · 출처·수집 시각에서 항목별 갱신 상태를 확인하세요.` : '확정 실적과 밸류에이션 · 자료별 기준일은 출처에서 확인할 수 있습니다.';
  document.querySelectorAll('[data-money-unit]').forEach(el=>el.textContent=moneyUnit().label);
  $('company-name').textContent = snapshot?.company.name || (loading ? '불러오는 중…' : '기업 스냅샷');
  $('company-symbol').innerHTML = companyLogo(snapshot?.company);
  $('company-basis').textContent = snapshot?.company.basis === 'OFS' ? '별도' : snapshot?.company.basis === 'CFS' ? '연결' : '기준 미확인';
  $('company-meta').textContent = snapshot ? [snapshot.company.ticker, snapshot.company.market, (snapshot.company.simpleSector || simpleSector(snapshot.company)), snapshot.company.fiscalMonth && `${snapshot.company.fiscalMonth}월 결산`].filter(Boolean).join(' · ') : '';
  $('price').textContent = snapshot?.quote && finite(snapshot.quote.price) ? `${fmt(snapshot.quote.price)}원` : '—';
  const quoteTime = quoteTimeLabel(snapshot?.quote || {});
  $('price').previousElementSibling.textContent = finite(snapshot?.quote?.price) ? `참고 주가${quoteTime ? ` · ${quoteTime}` : ' · 시각 미확인'}` : '주가 미확보';
  const capTime=Object.hasOwn(snapshot?.quote || {},'marketCapAsOf') ? quoteTimeLabel({asOf:snapshot.quote.marketCapAsOf,observedAt:snapshot.quote.marketCapObservedAt}) : quoteTime;
  $('market-cap').previousElementSibling.textContent = `시가총액${finite(snapshot?.quote?.marketCap) && capTime ? ` · ${capTime}` : ''}`;
  $('price').title = snapshot?.quote?.observedAt ? `${quoteTimeLabel({observedAt:snapshot.quote.observedAt})} · 거래일 또는 종가 기준일을 뜻하지 않습니다.` : '';
  $('market-cap').textContent = finite(snapshot?.quote?.marketCap) ? `${won(snapshot.quote.marketCap)} ${moneyUnit().label}` : '—';
  $('summary-per').textContent = finite(snapshot?.valuation?.per) ? `${fmt(snapshot.valuation.per,1)}배` : '—';
  $('summary-pbr').textContent = finite(snapshot?.valuation?.pbr) ? `${fmt(snapshot.valuation.pbr,2)}배` : '—';
  const comparable = screening?.rows?.find(row=>row.ticker===snapshot?.company?.ticker);
  const fiscal = snapshot?.valuation?.year ? snapshot.valuation.year+'년' : '연간';
  $('annual-per-label').textContent = fiscal+' PER';
  $('annual-pbr-label').textContent = fiscal+' PBR';
  $('summary-ttm').textContent = finite(comparable?.ttmPer) ? `${fmt(comparable.ttmPer,1)}배` : '—';
  $('summary-sector').textContent = finite(comparable?.sectorPer) ? `${fmt(comparable.sectorPer,1)}배` : '—';
  $('sector-per-label').textContent = (comparable?.sector || '업종')+' PER 중앙값';
  renderPriceTrend();
  $('period-label').textContent = frequency === 'annual' ? '2021년부터 · 확정 연간 실적' : `확보된 최근 ${Math.min(12, snapshot?.financials?.filter(row => row.frequency === 'quarterly').length || 0)}분기 · 단독 분기`;
  const rows = displayRows(), actual = rows, latest = actual.at(-1) || rows.at(-1);
  const revenueLine = $('revenue-line').value, profit = profitSeries($('profit-type').value);
  kpi('revenue-kpi', latest, 'revenue', revenueLine, revenueLine === 'gpm' ? 'GPM' : 'YoY');
  kpi('profit-kpi', latest, profit.key, profit.margin, profit.shortMargin);
  const cashRows = actual.some(row => finite(row.cash)) ? actual : (snapshot?.financials || []).filter(row => row.frequency === 'annual').sort((a,b) => a.year-b.year).slice(-5).map(row=>({...row,label:`${row.year}A`}));
  kpi('cash-kpi', cashRows.at(-1), 'cash', 'debtRatio', '부채비율');
  $('cash-basis').textContent = !actual.some(row => finite(row.cash)) && cashRows.length ? '연말 기준 · 분기 잔액 미확보' : '기말 잔액';
  $('revenue-legend').textContent = revenueLine === 'gpm' ? '매출총이익률' : 'YoY';
  $('profit-title').textContent = profit.name;
  $('profit-legend').textContent = profit.marginName;
  $('revenue-chart').innerHTML = chart(rows, 'revenue', revenueLine, { barName: '매출액', lineName: revenueLine === 'gpm' ? 'GPM' : 'YoY' });
  $('profit-chart').innerHTML = chart(rows, profit.key, profit.margin, { barName: profit.name, lineName: profit.marginName });
  $('cash-chart').innerHTML = chart(cashRows, 'cash', 'debtRatio', { barName: '현금', lineName: '부채비율' });
  renderValuation();
  renderWatchlist(); renderConnection();
  const mix = revenueComposition(snapshot);
  renderProfile(); renderRevenueMix(mix);
  $('revenue-mix-panel').hidden = false;
  $('data-table').innerHTML = `<table><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${tableRows().map(r => `<tr>${r.map(v => `<td>${escape(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  $('issues').textContent = error || (snapshot?.issues || []).join(' / ');
  $('updated').textContent = demo ? snapshot?.capturedAt ? `샘플 기준 ${formatSeoulTime(snapshot.capturedAt) || '미확인'} KST` : '가상 데이터' : `${snapshot?.checkedAt ? `공개자료 확인 ${snapshot.checkedAt} · ` : ''}${update.text}`;
  $('download').disabled = !snapshot;
  $('refresh').disabled = loading || !$('company').value;
  $('main').setAttribute('aria-busy', String(loading));
}
function deskRefresh({resetPage=true,resetScroll=true}={}) {
  if(resetPage)screenPage=1;
  renderScreen();
  if(resetScroll){ $('screen-table').scrollTop=0; $('screen-table').scrollLeft=0; }
}
const popControl=id=>$('pop-body').querySelector('#'+id);
function deskModal(kind,title,body) {
  const dialog=$('desk-pop');
  dialog.dataset.kind=kind;
  $('pop-title').textContent=title;
  $('pop-body').innerHTML=body;
  if(!dialog.open)dialog.showModal();
  $('pop-body').scrollTop=0;
}
function toggleStar(ticker) {
  const stars=records('stars');
  saveRecords('stars',stars.includes(ticker)?stars.filter(t=>t!==ticker):[ticker,...stars]);
  deskRefresh({resetPage:false,resetScroll:false});
  if($('desk-pop').open && $('desk-pop').dataset.kind==='peek')peekStock(ticker);
}
function selectCompare(ticker) {
  if(compared.includes(ticker))compared=compared.filter(t=>t!==ticker);
  else if(compared.length<4 && deskStock(ticker))compared.push(ticker);
  $('compare-count').textContent=compared.length?String(compared.length):'';
}
function stockCompare() {
  const selected=compared.map(deskStock).filter(Boolean);
  const keys=['sector','marketCap','price','financialPeriod','revenueYoy','operatingYoy','opTrend','opm','marginDelta','ttmPer','per','sectorPer','perPercentile','pbr','pbrPercentile','debtRatio','roe','drawdown12m'];
  const body=selected.length?`<div class="side-scroll"><table class="compare-grid"><thead><tr><th>지표</th>${selected.map(r=>`<th><button data-go="${escape(r.ticker)}">${escape(r.name)}</button><button data-compare="${escape(r.ticker)}" aria-label="${escape(r.name)} 제외">×</button></th>`).join('')}</tr></thead><tbody>${keys.map(k=>`<tr><td>${deskColumns[k]}</td>${selected.map(r=>`<td title="${escape(deskTitle(r,k))}">${deskVal(r,k)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:'';
  deskModal('compare','종목 비교',`<label class="compare-input">기업명 또는 종목코드로 최대 4개까지 비교<input type="search" id="compare-search" placeholder="비교할 종목 검색" autocomplete="off" ${selected.length===4?'disabled':''}></label><div id="compare-options"></div>${body}`);
  function suggest(){
    const query=popControl('compare-search').value.trim().toLowerCase();
    const pool=query?screenRows(screening?.rows||[],{query}):[...records('stars').map(deskStock).filter(Boolean),...screeningMatches()];
    const choices=[...new Set(pool)].filter(r=>!compared.includes(r.ticker)).slice(0,5);
    popControl('compare-options').innerHTML=selected.length===4?'':choices.map(r=>`<button data-compare="${escape(r.ticker)}">+ ${escape(r.name)}</button>`).join('')||(query?'검색 결과가 없습니다.':'');
  }
  suggest();popControl('compare-search').addEventListener('input',suggest);
}
async function peekStock(ticker){
  const r=deskStock(ticker);
  if(!r)return;
  activePreview=ticker;
  const key=escape(ticker);
  const isIn=compared.includes(ticker);
  const highlight=['opm','revenueYoy','operatingYoy','per','sectorPer','ttmPer','pbr','perPercentile','pbrPercentile','drawdown12m'];
  if(finite(r.drawdown52))highlight.push('drawdown52');
  deskModal('peek','종목 미리보기',`<div class="peek-identity"><span class="table-logo">${companyLogo(r)}</span><div><h3>${escape(r.name)}</h3><small>${escape([r.ticker,r.market,r.sector].join(' · '))}</small></div>${starButton(r,records('stars'))}</div>
    <p id="peek-copy">기업 개요를 읽고 있습니다.</p>
    <div class="peek-numbers"><div>종가 · ${escape(r.quoteAsOf||'')}<b>${finite(r.price)?fmt(r.price)+'원':'—'}</b></div><div>시가총액<b>${deskAmount(r.marketCap)}</b></div></div>
    <div class="peek-trend"><div>최근 8분기 영업이익<small>${escape(r.financialPeriod||'')} 기준</small></div>${deskTrend(r.opTrend)}</div>
    <dl>${highlight.map(k=>`<div title="${escape(deskHelp[k]||'')}"><dt>${deskColumns[k]}</dt><dd>${deskVal(r,k)}</dd></div>`).join('')}</dl>
    <div class="peek-controls"><button class="xl-btn" data-compare="${key}">${isIn||compared.length>=4?'비교표 보기':'비교에 추가'}</button><button class="xl-btn blue" data-go="${key}">기업 상세 보기</button></div>`);
  try {
    const data=await api('/api/snapshot/'+encodeURIComponent(ticker));
    if(activePreview===ticker && popControl('peek-copy'))popControl('peek-copy').textContent=conciseProfile(data).summary;
  }catch{if(activePreview===ticker && popControl('peek-copy'))popControl('peek-copy').textContent='기업 개요를 불러오지 못했습니다.';}
}
function editColumns(){
  const available=Object.keys(deskColumns).filter(k=>!['changePct','drawdown52','ocf','fcf'].includes(k)||screening?.rows.some(r=>finite(r[k])));
  deskModal('columns','표시 열 편집',`<p>현재 탭에 표시할 지표를 선택하세요.</p><div class="column-checks">${available.map(k=>`<label title="${escape(deskHelp[k]||'')}"><input type="checkbox" value="${k}" ${editingCols.includes(k)?'checked':''}>${deskColumns[k]}</label>`).join('')}</div><div class="pop-actions"><button class="xl-btn" id="restore-columns">기본값</button><button class="xl-btn blue" id="apply-columns" ${editingCols.length?'':'disabled'}>적용</button></div>`);
  popControl('restore-columns').addEventListener('click',()=>{editingCols=[...viewKeys[listView]];editColumns();});
  popControl('apply-columns').addEventListener('click',()=>{
    saveRecords('columns'+listView,editingCols); $('desk-pop').close();deskRefresh();
  });
}
function savedScreens() {
  const saved=records('filters');
  deskModal('saved','저장 조건',`<p>검색어, 필터, 보고 있는 탭과 정렬을 이 브라우저에 저장합니다.</p><form id="preset-form"><input maxlength="32" id="preset-name" placeholder="조건 이름" aria-label="조건 이름" required><button class="xl-btn blue">현재 조건 저장</button></form><div class="saved-list">${saved.map((v,i)=>`<div><button data-restore="${i}">${escape(v.name)}</button><button data-drop="${i}" aria-label="${escape(v.name)} 삭제">삭제</button></div>`).join('')||'저장한 조건이 없습니다.'}</div>`);
  popControl('preset-form').addEventListener('submit',e=>{
    e.preventDefault();
    const name=popControl('preset-name').value.trim();
    if(!name)return;
    const fields=Object.fromEntries(Array.from($('screener-filters').elements).filter(el=>el.id&&['INPUT','SELECT'].includes(el.tagName)).map(el=>[el.id,el.type==='checkbox'?el.checked:el.value]));
    saveRecords('filters',[{name,fields,sort:screenSort,preset,listView},...saved]); savedScreens();
  });
}
$('desk-pop').addEventListener('change',e=>{
  if(e.target.type!=='checkbox'||$('desk-pop').dataset.kind!=='columns')return;
  const key=e.target.value;
  editingCols=e.target.checked?[...editingCols,key]:editingCols.filter(k=>k!==key);
  popControl('apply-columns').disabled=!editingCols.length;
});
$('desk-pop').addEventListener('click',e=>{
  const dialog=$('desk-pop');
  if(e.target===dialog){
    const b=dialog.getBoundingClientRect();
    if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)dialog.close();
  }
  const b=e.target.closest('button'); if(!b)return;
  const d=b.dataset;
  if(b.id==='pop-close'){dialog.close();return;}
  if(d.star){toggleStar(d.star);return;}
  if(d.go){dialog.close();openCompany(d.go);return;}
  if(d.compare){
    if(dialog.dataset.kind==='compare'||!compared.includes(d.compare))selectCompare(d.compare);
    stockCompare();return;
  }
  if(d.drop!==undefined){saveRecords('filters',records('filters').filter((_,i)=>i!==Number(d.drop)));savedScreens();return;}
  if(d.restore!==undefined){
    const item=records('filters')[Number(d.restore)];if(!item)return;
    $('screener-filters').reset();
    for(const el of $('screener-filters').elements){
      if(!el.id||!Object.hasOwn(item.fields,el.id))continue;
      if(el.type==='checkbox')el.checked=!!item.fields[el.id]; else el.value=item.fields[el.id];
    }
    preset=Object.hasOwn(presetNotes,item.preset)?item.preset:'all';
    listView=Number.isInteger(item.listView)&&viewKeys[item.listView]?item.listView:0;
    if(Object.hasOwn(deskColumns,item.sort?.key)||item.sort?.key==='name')screenSort=item.sort;
    dialog.close();deskRefresh();
  }
});
$('screen-columns').addEventListener('click',()=>{editingCols=[...activeKeys()];editColumns();});
$('screen-saved').addEventListener('click',savedScreens);
$('screen-compare').addEventListener('click',stockCompare);
function showFilters(show){
  $('advanced').hidden=!show;
  $('more-filters').setAttribute('aria-expanded',String(show));
}
$('more-filters').addEventListener('click',()=>showFilters($('advanced').hidden));
$('apply-filters').addEventListener('click',()=>{if($('screener-filters').reportValidity())showFilters(false);});
$('active-conditions').addEventListener('click',e=>{
  const el=$(e.target.dataset.removeFilter);
  if(!el)return;
  if(el.type==='checkbox')el.checked=false;else el.value=el.tagName==='SELECT'?'all':'';
  deskRefresh();
});
document.querySelectorAll('[data-preset]').forEach(b=>b.addEventListener('click',()=>{
  preset=b.dataset.preset;deskRefresh();
}));
document.querySelectorAll('[data-list]').forEach(b=>b.addEventListener('click',()=>{
  listView=Number(b.dataset.list);deskRefresh();
}));
document.addEventListener('keydown',e=>{
  if(e.key==='/'&&currentView==='screener'&&!$('desk-pop').open&&!/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)&&!e.ctrlKey&&!e.altKey&&!e.metaKey){
    e.preventDefault();$('screen-query').focus();
  }
});

$('mode').addEventListener('change',()=>{compared=[];preset='all';listView=0;$('screener-filters').reset();return changeMode();});
$('open-screener').addEventListener('click',()=>showView('screener'));
$('screener-filters').addEventListener('submit',event=>{event.preventDefault();const matches=screeningMatches();if(matches.length===1)openCompany(matches[0].ticker);else showFilters(false);});
$('screener-filters').addEventListener('input',()=>deskRefresh());
$('screener-filters').addEventListener('change',()=>deskRefresh());
$('screen-reset').addEventListener('click',()=>{$('screener-filters').reset();preset='all';screenSort={key:'marketCap',direction:'desc'};deskRefresh();});
$('screen-sort').addEventListener('change',()=>{const [key,direction]=$('screen-sort').value.split(':');screenSort={key,direction};deskRefresh();});
$('screen-table').addEventListener('click',event=>{
  const star=event.target.closest('[data-star]');
  if(star){toggleStar(star.dataset.star);return;}
  if(event.target.closest('a'))return;
  const company=event.target.closest('[data-open-company]');
  if(company){openCompany(company.dataset.openCompany);return;}
  const sorter=event.target.closest('[data-screen-sort]');
  if(!sorter){
    const row=event.target.closest('[data-peek]');
    if(row)peekStock(row.dataset.peek);
    return;
  }
  const key=sorter.dataset.screenSort;
  screenSort={key,direction:screenSort.key===key&&screenSort.direction==='desc'?'asc':'desc'};
  deskRefresh({resetScroll:false});$('screen-table').scrollTop=0;
});
$('screen-prev').addEventListener('click',()=>{screenPage--;deskRefresh({resetPage:false});});
$('screen-next').addEventListener('click',()=>{screenPage++;deskRefresh({resetPage:false});});
$('screen-download').addEventListener('click',()=>{
  const cell=value=>{let text=value===null||value===undefined?'':String(value);if(typeof value==='string'&&/^[=+@-]/.test(text))text=`'${text}`;return `"${text.replaceAll('"','""')}"`;};
  const amount=value=>finite(value)?value/1e9:null;
  const filters=screeningFilters(), mixFilter=revenueMixFilter(filters);
  const mixCsv=row=>{
    const groups=matchedMixGroups(row,mixFilter);
    return [groups.map(group=>screenMixLabel(group)+' · '+group.items.map(i=>i.name+' '+fmt(i.share,2)+'%').join(', ')).join(' / '),
      groups.filter(group=>group.sourceUrl).map(group=>screenMixLabel(group)+' '+group.sourceUrl).join(' / ')];
  };
  const rows=screenRows(screening?.rows || [],filters,screenSort);
  const csvRows=[['종목 스크리닝 결과',mode()==='demo'?'가상 데이터':'실제 공개자료','목록 기준',screening?.universe?.asOf||'미확인','전체 목록 적재 완료',String(screening?.universe?.complete===true)],
    ['목록 출처',screening?.universe?.source?.label||'',screening?.universe?.source?.url||''],
    ['적용 조건',JSON.stringify(filters),'정렬',`${screenSort.key}:${screenSort.direction}`],
    ['종목코드','기업명','시장','업종','실적 기간','기말일','회계 기준','시가총액(십억원)','시세 기준일','시세 수신시각(KST)','매출액(십억원)','영업이익(십억원)','순이익(십억원)','영업이익률(%)','매출 YoY(%)','영업이익 YoY(%)','PER(연간 실적, 배)','PBR(연간 실적, 배)','PER 과거 위치(%)','PBR 과거 위치(%)','실적 제공','매출 구성 사업연도',mixFilter.active?'검색에 일치한 제품·사업부와 비중(%)':'매출 30% 이상 제품·사업부와 비중(%)','매출 구성 공시 원문','종가(원)','TTM PER','업종 연간 PER 중앙값','영업이익률 변화(%p)','매출 CAGR(3년, %)','영업이익 CAGR(3년, %)','ROE(%)','부채비율(%)','현금(십억원)','월말 고점 대비(%)','52주 고점 대비(%)','시가총액 기준일'],
    ...rows.map(row=>[`'${row.ticker}`,row.name,row.market,row.sector,row.financialPeriod,row.periodEnd,row.basis,amount(row.marketCap),row.quoteAsOf,formatSeoulTime(row.quoteObservedAt),amount(row.revenue),amount(row.operatingProfit),amount(row.netIncome),row.opm,row.revenueYoy,row.operatingYoy,ttmPer(row),row.pbr,row.perPercentile,row.pbrPercentile,row.financialsAvailable?'있음':'미확보',row.annualRevenueMix?.year ?? '',...mixCsv(row),row.price,row.ttmPer,row.sectorPer,row.marginDelta,row.salesCagr3,row.profitCagr3,row.roe,row.debtRatio,amount(row.cash),row.drawdown12m,row.drawdown52,row.marketCapAsOf])];
  const content='\uFEFF'+csvRows.map(row=>row.map(cell).join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob([content],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download=`equity-screen-${mode()}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
});
$('search').addEventListener('input', () => { const before = $('company').value; filterCompanies(); if ($('company').value !== before) loadSnapshot(); });
$('company').addEventListener('change', loadSnapshot);
$('open-covered-company').addEventListener('click', () => { $('screen-coverage').value='financials'; screenPage=1; showView('screener'); });
$('refresh').addEventListener('click', loadSnapshot);
$('watchlist').addEventListener('click', event => { const button = event.target.closest('[data-ticker]'); if (button) {document.querySelector('.recent-menu').open=false;openCompany(button.dataset.ticker,currentView==='overview'?'overview':'dashboard');} });
document.querySelector('.brand').addEventListener('click',event=>{event.preventDefault();showView('screener');$('main').scrollIntoView({block:'start'});});
$('connection-badge').addEventListener('click',()=>{if(currentView!=='screener')document.querySelector('.sources-wrap').open=true;else $('desk-meta').open=true;});
document.querySelectorAll('.navigation a').forEach(link => link.addEventListener('click', () => { if (link.dataset.view) showView(link.dataset.view); document.querySelectorAll('.navigation a').forEach(item => item.classList.toggle('nav-current', item === link)); }));
const viewButtons = [...document.querySelectorAll('[data-company-view]')];
viewButtons.forEach((button, index) => {
  button.addEventListener('click', () => showView(button.dataset.companyView));
  button.addEventListener('keydown', event => {
    const next = ({ ArrowRight: (index + 1) % 2, ArrowLeft: (index + 1) % 2, Home: 0, End: 1 })[event.key];
    if (next === undefined) return;
    event.preventDefault(); showView(viewButtons[next].dataset.companyView, true);
  });
});
$('view-dashboard').addEventListener('click', () => { showView('dashboard', true); $('tab-dashboard').scrollIntoView({ block: 'start' }); });
for (const view of ['profile','dashboard']) $(view+'-annual-series').addEventListener('change',event=>{
  selectedAnnualSeries=event.target.value;
  renderProfile();
});
for (const id of ['revenue-line', 'profit-type']) $(id).addEventListener('change', render);
const frequencyButtons = document.querySelectorAll('[data-frequency]');
frequencyButtons.forEach(button => {
  button.setAttribute('aria-pressed', String(button.dataset.frequency === frequency));
  button.addEventListener('click', () => {
    frequency = button.dataset.frequency;
    frequencyButtons.forEach(b => b.setAttribute('aria-pressed', String(b === button)));
    render();
    syncAddress();
  });
});
$('download').addEventListener('click', () => {
  // Text cells starting with spreadsheet formula characters are escaped.
  const csvCell = value => { let s = String(value ?? ''); if (/^[=+@-]/.test(s)) s = `'${s}`; return `"${s.replaceAll('"', '""')}"`; };
    const provenance = [`${snapshot.company.name} (${snapshot.company.ticker})`, mode() === 'demo' ? '모든 수치 가상' : '실제 공개자료', '확정 실적 기준', `금액: ${moneyUnit().label}`, '시세 기준일', snapshot.quote?.asOf || '미확인', '시세 수신시각(KST)', formatSeoulTime(snapshot.quote?.observedAt) || '미확인'];
  const mix = revenueComposition(snapshot);
  const composition = mix.status === 'ok' ? [[], ['최근 분기 매출 구성', mix.period, mix.basis, mix.dimension, mix.sourceLabel, mix.sourceUrl || '', mix.checkedAt || ''], ['항목', `매출액(${moneyUnit().label})`, '비중(%)'], ...mix.segments.map(row => [row.name, won(row.revenue), fmt(row.share, 2)])] : [[], ['최근 분기 매출 구성', mix.reason]];
  const annual = snapshot?.annualRevenueMix;
  if (annual?.periods?.length) composition.push([],['연간 매출 비중'],['결산연도','결산일','회계 기준','분류','공시 항목','비중(%)','차트 표시','출처'],...annualSeriesOptions(annual).flatMap(series=>series.periods.flatMap(p=>p.items.map(item=>[p.year,p.periodEnd,annualBasis(p.basis),annualDimension(p.dimension),item.name,item.share,isOtherRevenueName(item.name) || item.share<(annual.threshold??30)?'기타':item.name,p.sourceUrl]))));
  const sources = (snapshot.sources || []).map(source=>[source.label,source.url]);
  const content = '\uFEFF' + [provenance, headers, ...tableRows(), [], ['실적 기준 월별 밸류에이션'], ['주가 기준일','주가(원)','실적 연도','EPS(원)','PER(배)','BPS(원)','PBR(배)'], ...(snapshot.perBand?.points||[]).map(p=>{const b=snapshot.pbrBand?.points?.find(r=>r.date===p.date);return [p.date,p.price,p.year,p.eps,p.ratio,b?.bps,b?.ratio];}), ...composition, [], ['자료 출처'], ...sources].map(r => r.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = `snapshot-${snapshot.company.ticker}-${frequency}-${mode()}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
document.addEventListener('error',event=>{if(event.target?.classList?.contains('company-logo'))event.target.classList.add('logo-failed');},true);
const initialMode = initialParams.get('mode');
if (hostedStatic) {
  $('mode').querySelector('[value="live"]').textContent = '기업 공개자료';
  $('refresh').hidden = true;
}
$('mode').value = ['demo', 'live'].includes(initialMode) ? initialMode : 'live';
showView(initialParams.get('view') || 'screener');
changeMode();
