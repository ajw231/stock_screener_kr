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
let companies = [], snapshot = null, frequency = 'annual', requestId = 0;
let loading = false, error = null, connection = null, valuationView = 'ratio';
let currentView = 'screener', screening = null, screeningError = null, screenPage = 1;
let screenSort = { key:'marketCap', direction:'desc' }, recentTickers = [];
const initialParams = new URLSearchParams(location.search);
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
function screeningFilters() {
  return { query:$('screen-query').value, market:$('screen-market').value, sector:$('screen-sector').value,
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
  $('connection-badge').href = '#screener-view';
  $('universe-note').textContent = `${demo ? '가상 기업 목록' : complete ? '코스피·코스닥 등록 목록' : '수집된 종목 목록'} · 코스피 ${fmt(counts.kospi)} / 코스닥 ${fmt(counts.kosdaq)}${universe.asOf ? ` · 목록 기준 ${universe.asOf}` : ' · 전체 목록 기준일 미확인'}${universe.scope === 'listed_companies' ? ' · 상장법인 기준, 우선주를 별도 기업으로 중복 집계하지 않음' : ''}`;
  $('coverage-cards').innerHTML = [['등록 종목',counts.total],['실적 제공',counts.financials],['시가총액 제공',counts.quotes],['밸류 추이 제공',counts.valuation]].map(([label,value])=>`<div><span>${label}</span><strong>${fmt(value)}<small>종목</small></strong></div>`).join('');
  const sortLabels = { name:'기업명',market:'시장',financialPeriod:'실적 기간',marketCap:'시가총액',revenue:'매출액',operatingProfit:'영업이익',opm:'영업이익률',revenueYoy:'매출 YoY',operatingYoy:'영업이익 YoY',per:'PER · 연간 실적',pbr:'PBR',perPercentile:'PER 과거 위치',pbrPercentile:'PBR 과거 위치' };
  const sortHeader = (key,label) => `<th scope="col" aria-sort="${screenSort.key === key ? screenSort.direction === 'asc' ? 'ascending' : 'descending' : 'none'}"><button type="button" data-screen-sort="${key}" aria-label="${escape(label)} ${screenSort.key === key && screenSort.direction === 'desc' ? '오름차순' : '내림차순'} 정렬">${escape(label)}<span aria-hidden="true">${screenSort.key === key ? screenSort.direction === 'asc' ? '오름' : '내림' : ''}</span></button></th>`;
  const profitGrowth = row => finite(row.operatingYoy) ? percent(row.operatingYoy) : ['흑자전환','적자전환','적자지속'].includes(row.operatingGrowthStatus) ? row.operatingGrowthStatus : '—';
  $('screen-table').innerHTML = `<table><thead><tr>${sortHeader('name','기업')}${sortHeader('sector','업종')}${mixFilter.active ? '<th scope="col">일치한 제품·사업부</th>' : ''}${sortHeader('marketCap','시가총액¹')}${sortHeader('revenueYoy','매출 성장률')}${sortHeader('operatingYoy','이익 성장률')}${sortHeader('opm','영업이익률')}${sortHeader('per','PER²')}${sortHeader('pbr','PBR²')}${sortHeader('perPercentile','PER 위치³')}${sortHeader('pbrPercentile','PBR 위치³')}<th scope="col"><span class="sr-only">상세</span></th></tr></thead><tbody>${page.rows.map(row=>`<tr><td class="screen-company"><button class="company-link" data-open-company="${escape(row.ticker)}">${escape(row.name)}</button><small>${escape(row.ticker)} · ${escape(row.market)} · ${escape(row.financialPeriod || '기간 미확보')}</small></td><td class="screen-industry" title="${escape(row.originalSector || row.sector)}"><span>${escape(row.sector || '기타')}</span></td>${mixCell(row)}<td title="${escape(quoteTimeLabel({asOf:row.quoteAsOf,observedAt:row.quoteObservedAt}))}">${screenAmount(row.marketCap)}</td><td class="${row.revenueYoy < 0 ? 'negative' : ''}">${percent(row.revenueYoy)}</td><td class="${row.operatingYoy < 0 || row.operatingGrowthStatus==='적자전환' ? 'negative' : ''}">${profitGrowth(row)}</td><td>${finite(row.opm) ? `${fmt(row.opm,1)}%` : '—'}</td><td>${fmt(ttmPer(row),1)}</td><td>${fmt(row.pbr,2)}</td><td>${finite(row.perPercentile)?fmt(row.perPercentile)+'%':'—'}</td><td>${finite(row.pbrPercentile)?fmt(row.pbrPercentile)+'%':'—'}</td><td><button class="quiet" data-open-company="${escape(row.ticker)}" aria-label="${escape(row.name)} 대시보드 보기">보기 →</button></td></tr>`).join('')}</tbody></table>`;
  $('screen-empty').hidden = page.total > 0;
  $('screen-empty').textContent = loading ? '종목 자료를 불러오는 중입니다.' : error || screeningError || (mixFilter.active && !mixFilter.valid ? '매출 비중은 0부터 100까지 입력하세요.' : mixFilter.active && !annualMixCount ? '확인된 연간 매출 구성 공시가 아직 없습니다. 제품·사업부 조건을 지우면 전체 종목을 볼 수 있습니다.' : allRows.length ? '조건에 맞는 종목이 없습니다. 숫자 조건을 완화하거나 데이터 범위를 전체로 바꿔보세요.' : '아직 불러온 종목 자료가 없습니다.');
  $('screen-result-count').textContent = `${fmt(page.total)}종목 일치 / 등록 ${fmt(allRows.length)}종목`;
  $('screen-page').textContent = `${page.page} / ${page.pages}`;
  $('screen-page-summary').textContent = page.total ? `${fmt((page.page-1)*page.pageSize+1)}–${fmt(Math.min(page.page*page.pageSize,page.total))}종목 표시 · 페이지당 ${page.pageSize}종목` : '표시할 종목 없음';
  $('screen-prev').disabled = page.page <= 1;
  $('screen-next').disabled = page.page >= page.pages;
  $('screen-download').disabled = !matches.length || loading;
  const hasPer = allRows.some(row=>finite(ttmPer(row)));
  $('screen-per-max').disabled = !hasPer;
  $('screen-per-max').placeholder = hasPer ? '제한 없음' : '실적 PER 미확보';
  $('screen-per-max').title = hasPer ? '' : '양수인 최근 연간 EPS와 주가가 있는 기업에만 표시합니다.';
  $('universe-source').innerHTML = `${sourceLink(universe.source)}${universe.source ? ' · ' : ''}${complete ? '¹ 시가총액: 십억원 · ² PER·PBR: 최근 연간 실적, 배 · ³ 과거 위치: 현재 배수 이하인 월별 관측치 비중, 낮을수록 과거 대비 낮은 배수' : '전체 상장종목 목록과의 대조가 아직 완료되지 않았습니다.'}${demo ? '' : `<details><summary>갱신 상태와 제공 범위</summary>${refreshHistory(refresh)}<span>적자 기업도 양수 BPS가 있으면 PBR로 비교할 수 있습니다.</span></details>`}`;
  const sortValue = `${screenSort.key}:${screenSort.direction}`;
  $('screen-sort').querySelector('[data-custom-sort]')?.remove();
  if (![...$('screen-sort').options].some(option=>option.value===sortValue)) {
    const option = new Option(`${sortLabels[screenSort.key] || screenSort.key} ${screenSort.direction === 'asc' ? '오름차순' : '내림차순'}`,sortValue);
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
  $('main').scrollIntoView({block:'start'});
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
function renderProfile() {
  const profile = snapshot?.profile, brief = conciseProfile(snapshot);
  $('company-brief-headline').textContent = brief.headline;
  $('company-brief-copy').textContent = brief.summary;
  $('profile-headline').textContent = loading ? '기업 개요를 불러오는 중입니다.' : brief.headline;
  $('profile-summary').textContent = brief.summary;
  $('profile-details').innerHTML = brief.original.map(text=>`<p>${escape(text)}</p>`).join('');
  $('profile-details').closest('details').hidden = !brief.original.length;
  const history = snapshot?.annualRevenueMix, divisions = history?.divisions || [];
  const annualMarkup = annualMixMarkup(snapshot,selectedAnnualPeriods(snapshot));
  $('profile-annual-mix').innerHTML = annualMarkup;
  $('dashboard-annual-mix').innerHTML = annualMarkup;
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
    $('profile-businesses').innerHTML = brief.businesses.length ? brief.businesses.map(b=>`<div class="annual-division"><div><strong>${escape(b.name)}</strong></div><p>${escape(b.description)}</p></div>`).join('') : brief.products.length ? `<div class="product-tags">${brief.products.map(product=>`<span>${escape(product)}</span>`).join('')}</div>` : '';
    divisionSource.textContent = loading ? '' : `${!brief.businesses.length && brief.products.length ? '거래소 등록 제품 목록입니다. ' : ''}사업부별 공시 설명은 아직 확인되지 않았습니다.`;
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
  const hasDashboardData = hasFinancials || hasBands || hasAnnualMix;
  $('dashboard-content').hidden = !loading && !!snapshot && !hasDashboardData;
  $('dashboard-unavailable').hidden = loading || !snapshot || hasDashboardData;
  $('notice').hidden=!loading && !error && !demo && !update.stale && hasDashboardData;
  $('notice').classList.toggle('live', !demo);
  $('notice').textContent = loading ? '기업 자료를 불러오는 중입니다.' : error ? `자료를 읽지 못했습니다: ${error}` : demo ? '샘플 데이터 · 기업 설명과 모든 수치는 가상입니다.' : !hasDashboardData ? '기업 개요만 제공 · 실적과 밸류에이션 자료를 아직 확보하지 못했습니다.' : update.stale ? `${update.staleLabel} · 출처·수집 시각에서 항목별 갱신 상태를 확인하세요.` : '확정 실적과 밸류에이션 · 자료별 기준일은 출처에서 확인할 수 있습니다.';
  document.querySelectorAll('[data-money-unit]').forEach(el=>el.textContent=moneyUnit().label);
  $('company-name').textContent = snapshot?.company.name || (loading ? '불러오는 중…' : '기업 스냅샷');
  $('company-symbol').innerHTML = companyLogo(snapshot?.company);
  $('company-basis').textContent = snapshot?.company.basis === 'OFS' ? '별도' : snapshot?.company.basis === 'CFS' ? '연결' : '기준 미확인';
  $('company-meta').textContent = snapshot ? [snapshot.company.ticker, snapshot.company.market, (snapshot.company.simpleSector || simpleSector(snapshot.company)), snapshot.company.fiscalMonth && `${snapshot.company.fiscalMonth}월 결산`, snapshot.company.basis === 'CFS' ? '연결 재무제표' : snapshot.company.basis === 'OFS' ? '별도 재무제표' : '재무 기준 미확인'].filter(Boolean).join(' · ') : '';
  $('price').textContent = snapshot?.quote && finite(snapshot.quote.price) ? `${fmt(snapshot.quote.price)}원` : '—';
  const quoteTime = quoteTimeLabel(snapshot?.quote || {});
  $('price').previousElementSibling.textContent = finite(snapshot?.quote?.price) ? `참고 주가${quoteTime ? ` · ${quoteTime}` : ' · 시각 미확인'}` : '주가 미확보';
  const capTime=Object.hasOwn(snapshot?.quote || {},'marketCapAsOf') ? quoteTimeLabel({asOf:snapshot.quote.marketCapAsOf,observedAt:snapshot.quote.marketCapObservedAt}) : quoteTime;
  $('market-cap').previousElementSibling.textContent = `시가총액${finite(snapshot?.quote?.marketCap) && capTime ? ` · ${capTime}` : ''}`;
  $('price').title = snapshot?.quote?.observedAt ? `${quoteTimeLabel({observedAt:snapshot.quote.observedAt})} · 거래일 또는 종가 기준일을 뜻하지 않습니다.` : '';
  $('market-cap').textContent = finite(snapshot?.quote?.marketCap) ? `${won(snapshot.quote.marketCap)} ${moneyUnit().label}` : '—';
  $('summary-per').textContent = finite(snapshot?.valuation?.per) ? `${fmt(snapshot.valuation.per,1)}배` : '—';
  $('summary-pbr').textContent = finite(snapshot?.valuation?.pbr) ? `${fmt(snapshot.valuation.pbr,2)}배` : '—';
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
$('mode').addEventListener('change', changeMode);
$('open-screener').addEventListener('click',()=>showView('screener'));
$('screener-filters').addEventListener('submit',event=>{event.preventDefault();const matches=screeningMatches();if(matches.length===1)openCompany(matches[0].ticker);});
$('screener-filters').addEventListener('input',()=>{screenPage=1;renderScreen();});
$('screener-filters').addEventListener('change',()=>{screenPage=1;renderScreen();});
$('screen-reset').addEventListener('click',()=>{$('screener-filters').reset();screenPage=1;renderScreen();});
$('screen-sort').addEventListener('change',()=>{const [key,direction]=$('screen-sort').value.split(':');screenSort={key,direction};screenPage=1;renderScreen();});
$('screen-table').addEventListener('click',event=>{
  const company=event.target.closest('[data-open-company]');
  if(company){openCompany(company.dataset.openCompany);return;}
  const sorter=event.target.closest('[data-screen-sort]');
  if(!sorter)return;
  const key=sorter.dataset.screenSort;
  screenSort={key,direction:screenSort.key===key&&screenSort.direction==='desc'?'asc':'desc'};
  screenPage=1;renderScreen();
});
$('screen-prev').addEventListener('click',()=>{screenPage--;renderScreen();});
$('screen-next').addEventListener('click',()=>{screenPage++;renderScreen();});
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
    ['종목코드','기업명','시장','업종','실적 기간','기말일','회계 기준','시가총액(십억원)','시세 기준일','시세 수신시각(KST)','매출액(십억원)','영업이익(십억원)','순이익(십억원)','영업이익률(%)','매출 YoY(%)','영업이익 YoY(%)','PER(연간 실적, 배)','PBR(연간 실적, 배)','PER 과거 위치(%)','PBR 과거 위치(%)','실적 제공','매출 구성 사업연도',mixFilter.active?'검색에 일치한 제품·사업부와 비중(%)':'매출 30% 이상 제품·사업부와 비중(%)','매출 구성 공시 원문'],
    ...rows.map(row=>[`'${row.ticker}`,row.name,row.market,row.sector,row.financialPeriod,row.periodEnd,row.basis,amount(row.marketCap),row.quoteAsOf,formatSeoulTime(row.quoteObservedAt),amount(row.revenue),amount(row.operatingProfit),amount(row.netIncome),row.opm,row.revenueYoy,row.operatingYoy,ttmPer(row),row.pbr,row.perPercentile,row.pbrPercentile,row.financialsAvailable?'있음':'미확보',row.annualRevenueMix?.year ?? '',...mixCsv(row)])];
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
$('connection-badge').addEventListener('click',()=>{if(currentView!=='screener')document.querySelector('.sources-wrap').open=true;});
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
document.querySelectorAll('[data-frequency]').forEach(button => button.addEventListener('click', () => { frequency = button.dataset.frequency; document.querySelectorAll('[data-frequency]').forEach(b => b.setAttribute('aria-pressed', String(b === button))); render(); }));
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
