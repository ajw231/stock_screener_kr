const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const numericKeys = new Set(['marketCap','revenue','operatingProfit','netIncome','opm','revenueYoy','operatingYoy','per','pbr','perPercentile','pbrPercentile','ttmPer','price','marginDelta','salesCagr3','profitCagr3','cash','debtRatio','roe','drawdown12m','drawdown52','sectorPer','changePct','fcf','ocf']);
const threshold = value => value === '' || value === null || value === undefined ? null : Number(value);
const normalizedLabel = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase('ko-KR').replace(/\s+/gu,'');
const nonProductLabels = new Set(['합계','소계','총계','계','전체','총매출액','총매출','매출합계','매출액합계','연결매출액','total','subtotal','grandtotal']);
export function isOtherRevenueName(name) {
  const key=normalizedLabel(name).replace(/(?:등|등등)$/u,'');
  return /^(?:(?:기타|그외|그밖의)(?:영업수익|수익|매출(?:액)?|제품(?:매출(?:액)?|(?:과|및)(?:상품|용역|서비스))?|상품|서비스|사업(?:부(?:문)?)?|(?:영업)?부문|합계)?(?:\((?:매출액|합계)\))?|others?(?:revenue|sales|products|segments)?)$/u.test(key);
}

// Test the keyword and threshold on the same item before display rounding.
export function revenueMixFilter(filters = {}) {
  const name = normalizedLabel(filters.mixQuery);
  const raw = String(filters.mixShareMin ?? '').trim();
  const min = raw === '' ? 30 : Number(raw);
  return {active: Boolean(name || raw), name, min, valid: Number.isFinite(min) && min >= 0 && min <= 100};
}

export function matchedMixGroups(row, condition) {
  const mix = row.annualRevenueMix;
  if (!condition.valid || !Number.isInteger(mix?.year) || !Array.isArray(mix.items)) return [];
  const alternate=mix.alternate;
  const eligibleAlternate=alternate && ['product','division'].includes(alternate.dimension) && alternate.dimension!==mix.dimension &&
    alternate.year===mix.year && alternate.basis===mix.basis && Array.isArray(alternate.items);
  return (eligibleAlternate?[mix,alternate]:[mix]).flatMap(group=>{
    const items=group.items.filter(item=>{
      const label=normalizedLabel(item?.name);
      return label && !item.isOther && !isOtherRevenueName(label) && !nonProductLabels.has(label)
        && label.includes(condition.name) && isNumber(item.share) && item.share>0 && item.share<=100 && item.share>=condition.min;
    }).sort((a,b)=>b.share-a.share || a.name.localeCompare(b.name,'ko'));
    return items.length?[{year:mix.year,basis:group.basis,dimension:group.dimension,sourceUrl:group.sourceUrl,items}]:[];
  });
}

export function ttmPer(row) {
  return ['annual_actual','ttm'].includes(String(row.valuationBasis || '').toLowerCase()) && isNumber(row.per) && row.per > 0 ? row.per : null;
}

export function screenRows(rows, filters = {}, sort = { key:'marketCap', direction:'desc' }) {
  const query = String(filters.query || '').trim().toLocaleLowerCase('ko-KR');
  const mixFilter = revenueMixFilter(filters);
  if (mixFilter.active && !mixFilter.valid) return [];
  const limits = Object.fromEntries(['capMin','capMax','revenueYoyMin','operatingYoyMin','opmMin','perMax','pbrMax','perPercentileMax','pbrPercentileMax','ttmMax','marginMin','roeMin'].map(key => [key, threshold(filters[key])]));
  if (Object.values(limits).some(value => value !== null && !Number.isFinite(value))) return [];
  if (limits.capMin !== null && limits.capMax !== null && limits.capMin > limits.capMax) return [];
  const atLeast = (value, bound, factor = 1) => bound === null || (isNumber(value) && value >= bound * factor);
  const atMost = (value, bound, factor = 1) => bound === null || (isNumber(value) && value <= bound * factor);
  const filtered = rows.filter(row => {
    switch(filters.preset) {
      case 'accel':
        if (!isNumber(row.previousOperatingYoy) || !isNumber(row.operatingYoy) || row.operatingYoy<=0 || row.operatingYoy<=row.previousOperatingYoy) return false;
        break;
      case 'turn': if (row.operatingGrowthStatus!=='흑자전환') return false; break;
      case 'cheap': if (!atMost(row.perPercentile,20) || !isNumber(row.per) || row.per<=0) return false; break;
      case 'peak': if (!atLeast(row.drawdown12m,-5)) return false; break;
      case 'quality': if (!atLeast(row.revenueYoy,20) || !atLeast(row.opm,15)) return false; break;
      case 'star': if (!filters.stars?.includes(row.ticker)) return false; break;
    }
    if (query && !`${row.name} ${row.ticker}`.toLocaleLowerCase('ko-KR').includes(query)) return false;
    if (filters.market && filters.market !== 'all' && row.market !== filters.market) return false;
    if (filters.sector && filters.sector !== 'all' && row.sector !== filters.sector) return false;
    if (mixFilter.active && !matchedMixGroups(row, mixFilter).length) return false;
    if (filters.coverage === 'financials' && !row.financialsAvailable) return false;
    if (filters.coverage === 'valuation' && !row.perHistoryAvailable && !row.pbrHistoryAvailable) return false;
    if (filters.coverage === 'missing' && row.financialsAvailable) return false;
    if (filters.profitable && (!isNumber(row.operatingProfit) || row.operatingProfit <= 0)) return false;
    return atLeast(row.marketCap, limits.capMin, 1e9) && atMost(row.marketCap, limits.capMax, 1e9)
      && atLeast(row.revenueYoy, limits.revenueYoyMin) && atLeast(row.operatingYoy, limits.operatingYoyMin) && atLeast(row.opm, limits.opmMin)
      && atMost(ttmPer(row), limits.perMax) && atMost(row.pbr,limits.pbrMax)
      && atMost(row.ttmPer,limits.ttmMax) && atLeast(row.marginDelta,limits.marginMin) && atLeast(row.roe,limits.roeMin)
      && atMost(row.perPercentile,limits.perPercentileMax) && atMost(row.pbrPercentile,limits.pbrPercentileMax);
  });
  const key = ['name','ticker','market','sector','financialPeriod',...numericKeys].includes(sort.key) ? sort.key : 'marketCap';
  const direction = sort.direction === 'asc' ? 1 : -1;
  const value = row => key === 'per' ? ttmPer(row) : row[key];
  return filtered.sort((a,b) => {
    const av = value(a), bv = value(b);
    const missingA = numericKeys.has(key) ? !isNumber(av) : av === null || av === undefined || av === '';
    const missingB = numericKeys.has(key) ? !isNumber(bv) : bv === null || bv === undefined || bv === '';
    if (missingA !== missingB) return missingA ? 1 : -1;
    const delta = missingA ? 0 : numericKeys.has(key) ? av - bv : String(av).localeCompare(String(bv),'ko');
    return delta * direction || String(a.ticker).localeCompare(String(b.ticker));
  });
}

export function pageRows(rows, requestedPage = 1, requestedSize = 50) {
  const pageSize = Math.max(1, Math.min(100, Math.trunc(Number(requestedSize)) || 50));
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.max(1, Math.min(pages, Math.trunc(Number(requestedPage)) || 1));
  return { rows:rows.slice((page - 1) * pageSize, page * pageSize), page, pages, pageSize, total:rows.length };
}

export function coverageStats(rows) {
  return { total:rows.length, financials:rows.filter(row=>row.financialsAvailable).length,
    valuation:rows.filter(row=>row.perHistoryAvailable || row.pbrHistoryAvailable).length, quotes:rows.filter(row=>isNumber(row.marketCap)).length,
    kospi:rows.filter(row=>row.market==='KOSPI').length, kosdaq:rows.filter(row=>row.market==='KOSDAQ').length };
}
