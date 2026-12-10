// Annual disclosures use one issuer, accounting basis and classification per bar.
// Keep individual shares for screening even if the chart groups some under 기타.
const clean = value => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
const sumLabel = /^(?:(?:총|소)?합계|소계|총매출(?:액)?|매출(?:액)?\s*합계|total|subtotal)$/i;
const size = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const divisionKey = name => clean(name).normalize('NFKC').replace(/\s+/g,'').replace(/(?:사업부문|사업부|부문)$/u,'').toLowerCase();
function joinDivisionDescriptions(amounts, words){
  const remaining=new Set(words);
  const result=amounts.map(item=>{
    const key=divisionKey(item.name);
    const matches=words.filter(x=>divisionKey(x.name)===key);
    const match=words.find(x=>x.name===item.name) || (key && matches.length===1 && amounts.filter(x=>divisionKey(x.name)===key).length===1 ? matches[0] : null);
    if(match) remaining.delete(match);
    return {...item,...(match ? {description:item.description || clean(match.description)} : {})};
  });
  for(const x of remaining)result.push({name:clean(x.name),description:clean(x.description)});
  return result;
}
function evidence(raw) {
  let url;
  try { url = new URL(raw.sourceUrl); } catch { return false; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  if (raw.sourceType === 'dart_bulk') {
    return url.hostname === 'opendart.fss.or.kr' && !!clean(raw.sourceId) && !!clean(raw.sourceLabel);
  }
  if (url.hostname === 'kind.krx.co.kr') return !!clean(raw.filingId || raw.sourceId) && (url.pathname.startsWith('/external/') || url.pathname.includes('disclsviewer'));
  if (url.hostname !== 'dart.fss.or.kr' || !/^\d{14}$/.test(raw.filingId || '')) return false;
  return (url.searchParams.get('rcpNo') || url.searchParams.get('rcpno')) === raw.filingId;
}
function validPeriod(raw) {
  if (!raw || raw.status !== 'verified' || raw.periodType !== 'annual' ||
      !Number.isInteger(raw.year) || raw.year < 2021 || !['product','division'].includes(raw.dimension) ||
      !['CFS','OFS'].includes(raw.basis) || !/^\d{4}-\d{2}-\d{2}$/.test(raw.periodEnd) ||
      +raw.periodEnd.slice(0,4) !== raw.year || !evidence(raw)) return null;
  const parsed = Date.parse(raw.periodEnd + 'T00:00:00Z');
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0,10) !== raw.periodEnd) return null;
  if (!size(raw.totalRevenue) || raw.totalRevenue <= 0 || !Array.isArray(raw.segments) || !raw.segments.length ||
      (raw.unit === 'percent' && raw.totalRevenue !== 100)) return null;
  const names = new Set(), items = [];
  for (const s of raw.segments) {
    const name = clean(s?.name), key = name.normalize('NFKC').replace(/\s+/g,'').toLowerCase();
    if (!name || names.has(key) || sumLabel.test(key) || !size(s?.revenue)) return null;
    names.add(key);
    items.push({name, share:100*s.revenue/raw.totalRevenue, ...(clean(s.description) ? {description:clean(s.description)} : {})});
  }
  const total = items.reduce((n,item)=>n+item.share,0);
  if (Math.abs(total-100) > 0.2000000001 || items.some(i=>i.share>100)) return null;
  // Shares stay as disclosed so 29.99% never crosses the screen threshold due to chart rounding.
  return {year:raw.year,periodEnd:raw.periodEnd,basis:raw.basis,dimension:raw.dimension,items,
    sourceUrl:raw.sourceUrl,sourceLabel:clean(raw.sourceLabel) || 'DART 사업보고서',
    filingId:raw.filingId || null,sourceId:raw.sourceId || null,table:clean(raw.table) || null};
}
export function annualRevenueMix(bundle) {
  const observations = (bundle?.periods || []).map(validPeriod).filter(Boolean);
  // Caller must resolve restatements by filing date. Avoid arbitrary selection if a file is ambiguous.
  const keys = new Map();
  for (const p of observations) {
    const k = [p.year,p.dimension,p.basis].join('/');
    keys.set(k, keys.has(k) ? null : p);
  }
  const candidates = [...keys.values()].filter(Boolean).sort((a,b)=>b.year-a.year ||
    Number(b.basis==='CFS')-Number(a.basis==='CFS') || Number(b.dimension==='product')-Number(a.dimension==='product'));
  const latest = candidates[0];
  const periods = candidates.filter(p=>p.dimension===latest?.dimension && p.basis===latest?.basis).reverse();
  const otherSeries = [];
  for (const p of candidates) {
    if (p.dimension===latest.dimension && p.basis===latest.basis) continue;
    let group=otherSeries.find(g=>g.dimension===p.dimension && g.basis===p.basis);
    if (!group) { group={dimension:p.dimension,basis:p.basis,periods:[]};otherSeries.push(group); }
    group.periods.unshift(p);
  }
  const division = candidates.find(p=>p.dimension==='division');
  const peer = candidates.find(p=>p.year===latest?.year && p.basis===latest?.basis && p.dimension!==latest?.dimension);
  const described = bundle?.businessDivisions;
  const descriptive = described && Number.isInteger(described.year) && described.year>=Math.max(2021,division?.year || 0) &&
    described.periodEnd?.startsWith(described.year+'-') && evidence(described) && Array.isArray(described.items) &&
    described.items.length && described.items.every(i=>clean(i?.name) && clean(i?.description)) &&
    new Set(described.items.map(i=>clean(i.name))).size===described.items.length ? described : null;
  const same = division && descriptive && descriptive.year===division.year && descriptive.filingId===division.filingId &&
    division.filingId && (!descriptive.basis || descriptive.basis===division.basis);
  const words=descriptive?.items.filter(i=>!(/^기타\s*(?:\(\s*[*※\d]+\s*\))?$/u.test(i.name) && /내부거래|연결조정|부문간\s*거래/u.test(i.description))) || [];
  const divisions = !descriptive ? division?.items || [] : !same ?
    words.map(i=>({name:clean(i.name),description:clean(i.description)})) : joinDivisionDescriptions(division.items,words);
  return {threshold:30,periods,otherSeries,alternate:peer ? brief(peer) : null,divisions,divisionYear:descriptive?.year || division?.year || null,
    divisionBasis:descriptive ? descriptive.basis || (same ? division.basis : null) : division?.basis || null,
    divisionSourceUrl:descriptive?.sourceUrl || division?.sourceUrl || null,divisionSourceLabel:descriptive?.sourceLabel || division?.sourceLabel || null};
}
export function annualScreenSummary(mix) {
  const p = mix?.periods?.at(-1);
  if (!p) return null;
  return {...brief(p),alternate:mix.alternate || null};
}
function brief(p) {
  return {year:p.year,basis:p.basis,dimension:p.dimension,sourceUrl:p.sourceUrl,
    items:p.items.map(({name,share})=>({name,share}))};
}
