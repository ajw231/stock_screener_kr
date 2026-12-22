import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { publicSnapshot } from './public-snapshots.mjs';
import { dashboard, finite, growth, samePeriodPrevious } from './metrics.mjs';
import { revenueComposition } from '../public/company-model.mjs';
import { simpleSector } from '../public/research-model.mjs';
import { annualRevenueMix, annualScreenSummary } from './annual-mix.mjs';
import { screenMetrics, withSectorMedians } from './screen-metrics.mjs';

const config = name => new URL(`../config/${name}.json`, import.meta.url);
const read = (name, fallback) => existsSync(fileURLToPath(config(name))) ? JSON.parse(readFileSync(config(name), 'utf8')) : fallback;
const references = read('companies', []);
export const universe = read('market-universe', { complete:false, companies:references, scope:'listed_companies' });
const financials = read('market-financials', { bundles:{} });
const quarterlySales = read('market-quarterly-yoy', { bundles:{} });
const quotes = read('market-quotes', { quotes:{} });
const publicMarket = read('market-public', { bundles:{} });
const actualMarket = read('market-actuals', { bundles:{},ledger:{} });
const reportDetails = read('market-details', { bundles:{} });
const annualMix = read('market-annual-mix', { bundles:{} });
const actualEps = read('market-eps', { bundles:{} });
export const refreshStatus = read('refresh-status', {status:'not_configured',lastSuccessfulAt:null,sources:{}});
delete refreshStatus.sources?.consensus;
const actualStatus = read('actuals-status', null);
if (actualStatus) refreshStatus.sources = {...refreshStatus.sources, actuals:actualStatus};
if (actualStatus?.schedule) {
  refreshStatus.schedule=actualStatus.schedule;
  refreshStatus.execution=actualStatus.execution;
}
refreshStatus.limitations=(refreshStatus.limitations || []).filter(text=>!/(전망|추정|컨센서스)/.test(text));
if (actualStatus?.lastSuccessfulAt && (!refreshStatus.lastSuccessfulAt || actualStatus.lastSuccessfulAt>refreshStatus.lastSuccessfulAt)) {
  refreshStatus.lastSuccessfulAt=actualStatus.lastSuccessfulAt;
  refreshStatus.lastAttemptAt=actualStatus.observedAt;
  refreshStatus.status=actualStatus.status;
}
export const companies = universe.companies.map(company => ({ ...references.find(row=>row.ticker===company.ticker), ...company,
  simpleSector:simpleSector(company),
  basis:financials.bundles[company.ticker]?.basis || references.find(row=>row.ticker===company.ticker)?.basis || null }));
const hasFlows = row => ['revenue','operatingProfit','netIncome'].some(key=>finite(row[key]));
export const financialsAvailable = bundle => (bundle?.financials || []).some(hasFlows);

// Keep the base year outside the chart, statement list and rolling metrics.
// Later DART imports always take precedence over this historical supplement.
function addQuarterlyRevenue(records, company, basis) {
  const bundle = quarterlySales.bundles[company.ticker];
  const comparisons = [];
  if (!bundle || bundle.basis !== basis || quarterlySales.currency !== 'KRW') return comparisons;
  for (const [period, entry] of Object.entries(bundle.quarters)) {
    const [year, quarter] = period.split('Q').map(Number);
    const fiscalMonth = company.fiscalMonth;
    if (!Number.isInteger(fiscalMonth) || !Number.isSafeInteger(entry.revenue) ||
        ![1,2,3,4].includes(quarter) || !Number.isInteger(year)) continue;
    const periodEnd = new Date(Date.UTC(year, fiscalMonth - 3 * (4 - quarter), 0)).toISOString().slice(0,10);
    if (periodEnd !== entry.periodEnd) continue;
    const sourceFiles = [entry.file,entry.nineMonthsFile].filter(Number.isInteger)
      .map(index => quarterlySales.sourceFiles[index]?.name);
    if (!sourceFiles.length || sourceFiles.some(name => !name)) continue;
    const source = {...quarterlySales.source, sourceFiles};
    if (entry.halfYear != null) {
      const second = bundle.quarters[year+'Q2'], third = bundle.quarters[year+'Q3'];
      if (quarter !== 1 || !second || !third || entry.halfYear - second.revenue !== entry.revenue ||
          !Number.isSafeInteger(entry.nineMonths) || Math.abs(entry.halfYear + third.revenue - entry.nineMonths) > 1) continue;
      source.derivation = 'half_year_minus_q2';
    }
    if (quarter === 4) {
      const sales = [1,2,3].map(q => records.find(r => r.period === year+'Q'+q)?.revenue ??
        bundle.quarters[year+'Q'+q]?.revenue);
      const annual = records.find(r => r.period === String(year) && r.basis === basis)?.revenue;
      if (!Number.isSafeInteger(entry.annual) || !Number.isSafeInteger(entry.nineMonths) ||
          (finite(annual) && annual !== entry.annual) || !sales.every(finite) ||
          Math.abs(sales.reduce((sum,n)=>sum+n,0) - entry.nineMonths) > 1 ||
          entry.annual - entry.nineMonths !== entry.revenue) continue;
      source.derivation = 'annual_minus_nine_months';
    }
    const row = {period, year, quarter, periodEnd, fiscalMonth, basis, status:'actual', currency:'KRW',
      frequency:'quarterly', revenue:entry.revenue, asOf:quarterlySales.asOf, source};
    if (year < 2025) {
      comparisons.push(row);
      continue;
    }
    const index = records.findIndex(r => r.period === period);
    if (index === -1) records.push(row);
    else {
      const current = records[index];
      if (current.revenue != null || current.basis !== basis || current.currency !== 'KRW' ||
          current.periodEnd !== periodEnd || current.fiscalMonth !== fiscalMonth ||
          current.suppressedDerivedMetrics?.revenue || current.conflicts?.includes('revenue') ||
          current.conflictingMetrics?.includes('revenue')) continue;
      records[index] = {...current, revenue:entry.revenue, revenueSource:source};
    }
  }
  records.sort((a,b) => a.periodEnd.localeCompare(b.periodEnd) || Number(a.frequency==='annual') - Number(b.frequency==='annual'));
  return comparisons;
}

function listingProfile(company) {
  return {
    headline:company.products || `${company.sector || '업종 미확인'} 기업`,
    summary:`${company.name}은(는) ${company.market} 상장기업입니다. 거래소 분류 업종은 ${company.sector || '미확인'}입니다.`,
    details:[company.products ? `거래소에 등록된 주요 제품·사업: ${company.products}` : '거래소 목록에 주요 제품 설명이 없습니다.',
      [company.listedAt && `상장일 ${company.listedAt}`,company.region && `소재 지역 ${company.region}`,company.fiscalMonth && `${company.fiscalMonth}월 결산`].filter(Boolean).join(' · ')].filter(Boolean),
    businessModel:company.products ? `주요 제품·사업: ${company.products}` : '세부 사업 설명 미확보',
    businesses:company.products ? [{name:'주요 제품·사업',description:company.products}] : [],
    checkedAt:universe.asOf, sourceKind:'listing_metadata',
    sources:[universe.source,company.homepage && {label:'회사 홈페이지',url:company.homepage}].filter(Boolean)
  };
}

export function companySnapshot(company, store, details = {}) {
  const stored = store.bundle('live',company.ticker);
  const reference = publicSnapshot(company);
  const bulk = financials.bundles[company.ticker];
  const collected = stored?.financials?.length ? stored : null;
  const web = collected ? {} : publicMarket.bundles[company.ticker] || {};
  const data = collected || (bulk ? { ...reference, ...bulk, sourceKind:'market_public_snapshot', checkedAt:bulk.checkedAt || bulk.financials.map(row=>row.asOf).filter(Boolean).sort().at(-1) || financials.asOf,
    issues:[...(reference?.issues || []),...(bulk.issues || [])],
    sources:[financials.source,...(reference?.sources || [])].filter(Boolean)
  } : reference || stored || {});
  const basis = collected?.company?.basis || collected?.financials?.[0]?.basis || bulk?.basis || data.company?.basis || company.basis || actualMarket.bundles[company.ticker]?.annual?.at(-1)?.basis || null;
  let quote = web.quote || collected?.quote || quotes.quotes[company.ticker] || data.quote || null;
  const supplemental = collected ? {} : actualMarket.bundles[company.ticker] || {};
  if (supplemental.quote && (!quote?.asOf || supplemental.quote.asOf>=quote.asOf)) quote=supplemental.quote;
  const prices = collected?.prices || supplemental.prices || web.prices || [];
  const latestPrice = prices.at(-1);
  if (latestPrice && (!finite(quote?.price) || !quote?.asOf || latestPrice.date > quote.asOf)) {
    // A more recent price cannot inherit a previous trading day's move or 52-week range.
    const { high52, low52, high52AsOf, changePct, ...retained } = quote || {};
    quote={...retained,marketCapAsOf:quote?.marketCapAsOf || quote?.asOf || null,marketCapObservedAt:quote?.marketCapObservedAt || quote?.observedAt || null,
      price:latestPrice.close,asOf:latestPrice.date,observedAt:actualMarket.observedAt || null,priceBasis:latestPrice.priceBasis,source:supplemental.source || web.source};
  }
  const epsRows = collected ? [] : [...(actualEps.bundles[company.ticker]?.annual || []).map(row=>({...row,bulkEps:true})),...(web.financials || [])];
  const records = (data.financials || []).filter(row=>row.status==='actual').map(row=>{
    if(row.frequency!=='annual' || Object.hasOwn(row,'eps'))return row;
    const supplement = epsRows.find(item=>item.year===row.year && item.basis===row.basis && item.currency===row.currency && finite(item.eps)
      && (!item.periodEnd || item.periodEnd===row.periodEnd)
      && (!item.bulkEps || (item.epsSource?.reportEnd || item.source?.reportEnd)===(row.componentSources?.PL?.reportEnd || row.source?.reportEnd)));
    return supplement ? {...row,eps:supplement.eps,epsSource:supplement.epsSource || supplement.source,epsShareBasis:supplement.epsShareBasis || supplement.shareBasis || 'reported',epsObservedAt:supplement.observedAt || supplement.asOf} : row;
  });
  const comparisons = collected ? [] : addQuarterlyRevenue(records, company, basis);
  const publicActuals = (supplemental.annual || []).filter(row=>row.status==='actual' && (!basis || row.basis===basis));
  for (const row of publicActuals) {
    const existing=records.find(item=>item.frequency==='annual' && item.periodEnd===row.periodEnd && item.basis===row.basis);
    if (!existing) records.push({...row});
    else {
      // Preserve DART figures. Fill only absent metrics, with their own source.
      for(const key of ['revenue','operatingProfit','netIncome','netIncomeParent','assets','liabilities','equity','eps','bps'])
        if(!finite(existing[key]) && finite(row[key])) {existing[key]=row[key];existing[`${key}Source`]=row.source;}
    }
  }
  // Financial statements keep their DART basis. Valuation may use a complete
  // public annual series on a different explicitly labelled basis, never a mix.
  const valuationBasis=(supplemental.annual || []).filter(row=>row.status==='actual' && ['CFS','OFS'].includes(row.basis))
    .toSorted((a,b)=>a.periodEnd.localeCompare(b.periodEnd)).at(-1)?.basis || basis;
  const valuationPublic=(supplemental.annual || []).filter(row=>row.status==='actual' && row.basis===valuationBasis);
  const valuationActuals=records.filter(row=>row.frequency==='annual' && (!valuationBasis || row.basis===valuationBasis)).map(row=>{
    const item=valuationPublic.find(item=>item.periodEnd===row.periodEnd && item.basis===row.basis);
    return item ? {...row,eps:finite(item.eps)?item.eps:row.eps,bps:finite(item.bps)?item.bps:row.bps,
      epsSource:finite(item.eps)?item.source:row.epsSource,bpsSource:finite(item.bps)?item.source:row.bpsSource,
      epsShareBasis:finite(item.eps)?item.shareBasis:row.epsShareBasis,bpsShareBasis:finite(item.bps)?item.shareBasis:row.bpsShareBasis} : row;
  });
  for (const row of valuationPublic)
    if (!valuationActuals.some(item=>item.periodEnd===row.periodEnd && item.basis===row.basis)) valuationActuals.push({...row});
  valuationActuals.sort((a,b)=>a.periodEnd.localeCompare(b.periodEnd));
  // Stored bundles are an independent snapshot, just as for web quotes above.
  // A later file refresh must not mix business details into that snapshot.
  const report = collected ? {} : reportDetails.bundles[company.ticker] || {};
  const result = {
    ...data, company:{...company,basis}, mode:'live',capturedAt:data.capturedAt || null,refresh:refreshStatus,
    quote,
    sources:[...(data.sources || []),...(quote?.source && !(data.sources || []).some(source=>source.url===quote.source.url) ? [quote.source] : [])],
    financials:records,valuationActuals,valuationBasis,
    prices,priceBasis:web.priceBasis || null,corporateActions:collected?.corporateActions || web.corporateActions || [],
    publicSource:{label:'네이버 증권',url:`https://stock.naver.com/domestic/stock/${company.ticker}/info`},
    publicCollection:{status:web.status || 'not_collected',components:web.componentStatus || {},errors:web.componentErrors || []},
    actualsCollection:collected ? null : actualMarket.ledger[company.ticker] || null,
    profile:report.profile || data.profile || details[company.ticker]?.profile || web.profile || listingProfile(company),
    revenueMix:report.revenueMix || data.revenueMix || details[company.ticker]?.revenueMix || null,
    annualRevenueMix:annualRevenueMix(collected ? collected.annualMixDisclosures : annualMix.bundles[company.ticker]),
    businessCollection:{components:report.components || {profile:{status:'not_collected'},revenueMix:{status:'not_collected'}},
      attemptedAt:report.attemptedAt || null,latestReport:report.latestReport || null,period:report.period || null},
    revenueDisclosures:report.disclosures || [],
    issues:[...(data.issues || []).filter(issue=>!/(전망|추정|컨센서스|선행|consensus|forecast)/i.test(issue)), ...(!records.length ? ['지원되는 원화 재무제표를 확보하지 못했습니다. 신규 상장·외화 보고 기업 등은 개별 공시 확인이 필요합니다.'] : [])]
  };
  return dashboard(result,store.history('live',company.ticker),comparisons);
}

export function screenRow(snapshot) {
  const company = snapshot.company;
  const rows = snapshot.financials.filter(hasFlows).sort((a,b)=>(b.periodEnd || b.period).localeCompare(a.periodEnd || a.period));
  const latest = rows[0];
  const previous = latest && rows.find(row=>samePeriodPrevious(row,latest));
  return {ticker:company.ticker,name:company.name,market:company.market,sector:company.simpleSector || simpleSector(company),originalSector:company.sector,basis:company.basis,
    ...screenMetrics(snapshot, latest),
    financialPeriod:latest?.period || null,periodEnd:latest?.periodEnd || null,financialFrequency:latest?.frequency || null,
    revenue:latest?.revenue ?? null,operatingProfit:latest?.operatingProfit ?? null,netIncome:latest?.netIncome ?? null,
    opm:latest?.opm ?? null,revenueYoy:latest?.revenueYoy ?? null,operatingYoy:growth(latest?.operatingProfit,previous?.operatingProfit).value,
    operatingGrowthStatus:growth(latest?.operatingProfit,previous?.operatingProfit).status,
    marketCap:snapshot.quote?.marketCap ?? null,quoteAsOf:snapshot.quote?.asOf || null,quoteObservedAt:snapshot.quote?.observedAt || null,
    per:snapshot.valuation?.per ?? null,pbr:snapshot.valuation?.pbr ?? null,valuationBasis:'annual_actual',valuationYear:snapshot.valuation?.year ?? null,financialsAvailable:financialsAvailable(snapshot),
    perPercentile:snapshot.perBand?.percentile ?? null,pbrPercentile:snapshot.pbrBand?.percentile ?? null,
    perHistoryAvailable:snapshot.perBand?.status==='ok',pbrHistoryAvailable:snapshot.pbrBand?.status==='ok',
    profileAvailable:!!snapshot.profile && snapshot.profile.sourceKind!=='listing_metadata',
    annualRevenueMix:annualScreenSummary(snapshot.annualRevenueMix),
    revenueMixAvailable:revenueComposition(snapshot).status==='ok',financialsAsOf:snapshot.checkedAt || null};
}

export function marketScreen(list, store, details) {
  return {asOf:financials.asOf || universe.asOf,refresh:refreshStatus,
    universe:{...universe,companies:undefined,loadedCount:list.length,complete:universe.complete===true && list.length===universe.expectedCount},
    rows:withSectorMedians(list.map(company=>screenRow(companySnapshot(company,store,details))))};
}
