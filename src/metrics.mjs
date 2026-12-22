import { actualValuation } from './actual-valuation.mjs';
export const finite = n => typeof n === 'number' && Number.isFinite(n);
export function number(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const clean = String(value).trim().replaceAll(',', '');
  if (!/^-?\d+(\.\d+)?$/.test(clean)) return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}
export const ratio = (a, b) => finite(a) && finite(b) && b > 0 ? a / b * 100 : null;
export function growth(current, previous) {
  if (!finite(current) || !finite(previous)) return { value: null, status: '자료 없음' };
  if (previous <= 0) return { value: null, status: previous < 0 && current > 0 ? '흑자전환' : previous < 0 && current < 0 ? '적자지속' : '비교불가' };
  if (current < 0) return { value: null, status: '적자전환' };
  return { value: (current / previous - 1) * 100, status: 'ok' };
}
export function samePeriodPrevious(previous, current) {
  if (!previous || !current || previous.frequency !== current.frequency || previous.year !== current.year - 1 || previous.quarter !== current.quarter || previous.basis !== current.basis || previous.currency !== current.currency) return false;
  if ((previous.fiscalMonth != null || current.fiscalMonth != null) && previous.fiscalMonth !== current.fiscalMonth) return false;
  if (previous.periodEnd || current.periodEnd) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(previous.periodEnd || '') || !/^\d{4}-\d{2}-\d{2}$/.test(current.periodEnd || '')) return false;
    const [py, pm, pd] = previous.periodEnd.split('-').map(Number);
    const [cy, cm, cd] = current.periodEnd.split('-').map(Number);
    const monthEnd = (year, month, day) => new Date(Date.UTC(year, month, 0)).getUTCDate() === day;
    if (py !== cy - 1 || pm !== cm || (pd !== cd && !(monthEnd(py, pm, pd) && monthEnd(cy, cm, cd)))) return false;
  }
  return true;
}
export function enrichFinancials(records, comparisonRows = []) {
  return records.map(r => {
    const previous = records.find(p => samePeriodPrevious(p, r)) ??
      (r.frequency === 'quarterly' && comparisonRows.find(p => p.status === 'actual' && samePeriodPrevious(p, r)));
    const previousRevenue = previous?.revenue ?? null;
    return { ...r, gpm: ratio(r.grossProfit, r.revenue), opm: ratio(r.operatingProfit, r.revenue), npm: ratio(r.netIncome, r.revenue), parentNpm: ratio(r.netIncomeParent, r.revenue),
      previousRevenue, revenueYoy: growth(r.revenue, previousRevenue).value, debtRatio: ratio(r.liabilities, r.equity) };
  });
}
export function forwardValuation(quote, forward) {
  const unavailable = reason => ({ per: null, pbr: null, status: 'unavailable', reason });
  if (!forward || forward.method !== 'provider_12m') return unavailable('검증된 12개월 선행 EPS·BPS가 없습니다. 연간 추정 PER로 대체하지 않습니다.');
  if (!['market_consensus','demo'].includes(forward.sourceKind)) return unavailable('시장 컨센서스 기반의 12개월 선행 추정치가 아닙니다.');
  if (!quote || !finite(quote.price) || quote.price <= 0) return unavailable('가격이 없습니다.');
  if (!quote.asOf || quote.asOf !== forward.asOf || !quote.shareBasis || quote.shareBasis !== forward.shareBasis) return unavailable('가격·추정치의 기준일 또는 주식수 조정 기준이 일치하지 않습니다.');
  return { asOf: quote.asOf, per: finite(forward.eps) && forward.eps > 0 ? quote.price / forward.eps : null, pbr: finite(forward.bps) && forward.bps > 0 ? quote.price / forward.bps : null, status: 'ok', reason: null, provider: forward.provider, sourceKind: forward.sourceKind, method: forward.method };
}
export function forecastGrowth(snapshot, years = [2027, 2028]) {
  return years.map(year => {
    const curr = snapshot?.rows?.find(r => r.year === year && r.status === 'estimate');
    const prev = snapshot?.rows?.find(r => r.year === year - 1);
    return { year, revenue: curr?.revenue ?? null, operatingProfit: curr?.operatingProfit ?? null, netIncome: curr?.netIncome ?? null, revenueGrowth: growth(curr?.revenue, prev?.revenue), operatingGrowth: growth(curr?.operatingProfit, prev?.operatingProfit), netGrowth: growth(curr?.netIncome, prev?.netIncome) };
  });
}
export function dashboard(bundle, history = [], comparisonRows = []) {
  const actual={...bundle,financials:(bundle.financials || []).filter(row=>row.status==='actual')};
  for (const key of ['forecasts','consensus','forward','historicalForwardPer','consensusCollection','estimateValuation','estimatePerBand','estimatePbrBand','forecastGrowth','valuationHistory']) delete actual[key];
  return { ...actual, financials: enrichFinancials(actual.financials, comparisonRows), ...actualValuation(actual) };
}
