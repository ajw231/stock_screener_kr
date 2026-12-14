import { finite, growth, ratio } from './metrics.mjs';

const positive = value => finite(value) && value > 0;
const valueOf = (row, key) => finite(row?.[key]) ? row[key] : null;
const cagr3 = (end, start) => positive(end) && positive(start)
  ? 100 * (Math.cbrt(end / start) - 1) : null;
const monthIndex = date => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const validDate = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
  && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date);

// The source retains one closing price per month, never daily highs. Compare
// the latest quote with the preceding 12 completed months and the quote itself.
function monthlyDrawdown({ prices = [], quote, corporateActions = [] }) {
  if (!positive(quote?.price) || !validDate(quote.asOf)) return null;
  const month = monthIndex(quote.asOf);
  const closes = new Map();
  for (const item of prices) {
    if (!positive(item?.close) || !validDate(item.date)) continue;
    const diff = month - monthIndex(item.date);
    if (diff < 1 || diff > 12) continue;
    const prior = closes.get(diff);
    if (!prior || item.date > prior.date) closes.set(diff, item);
    else if (item.date === prior.date && item.close !== prior.close) closes.set(diff, {...prior, close:null});
  }
  if (closes.size !== 12) return null;
  const samples = [...closes.values()];
  if (samples.some(item => !positive(item.close))) return null;
  const bases = new Set([quote, ...samples].map(item => item.priceBasis).filter(basis => basis && basis !== 'provider_unspecified'));
  if (bases.size > 1) return null;
  if (corporateActions.some(action => action.adjusted !== true &&
    ['split','reverse_split','stock_split','stock_consolidation'].includes(action.type) &&
    action.date > closes.get(12).date && action.date <= quote.asOf)) return null;
  const high = Math.max(quote.price, ...samples.map(row => row.close));
  return 100 * (quote.price / high - 1);
}

// Use fiscal quarter indices so that missing quarters, fiscal year changes and
// duplicate reports never silently shift the sparkline or TTM denominator.
function indexStatements(snapshot, latest) {
  const quarters = new Map(), annual = new Map();
  const basis = snapshot.company?.basis || latest?.basis;
  const fiscalMonth = latest?.fiscalMonth ?? snapshot.company?.fiscalMonth;
  if (!latest || !['CFS','OFS'].includes(basis) || !Number.isInteger(fiscalMonth) || fiscalMonth < 1 || fiscalMonth > 12) {
    return { quarters, annual };
  }
  for (const row of snapshot.financials) {
    if (row.status !== 'actual' || row.currency !== 'KRW' || row.basis !== basis ||
      (row.fiscalMonth != null && row.fiscalMonth !== fiscalMonth) || !Number.isInteger(row.year) ||
      !validDate(row.periodEnd) || row.periodEnd > latest.periodEnd) continue;
    const yearly = row.frequency === 'annual';
    if (!(yearly || row.frequency === 'quarterly') || (!yearly && ![1,2,3,4].includes(row.quarter))) continue;
    const q = yearly ? 4 : row.quarter;
    const end = new Date(Date.UTC(row.year, fiscalMonth - (4 - q) * 3, 0)).toISOString().slice(0,10);
    if (row.periodEnd !== end) continue;
    const map = yearly ? annual : quarters;
    const key = yearly ? row.year : 4 * row.year + q;
    map.set(key, map.has(key) ? null : row);
  }
  return { quarters, annual };
}

function trailingPer(periods, quote, asOf) {
  if (!positive(quote?.marketCap) || !validDate(asOf) || !periods.every(Boolean)) return null;
  const end = periods.at(-1).periodEnd;
  if (end > asOf || monthIndex(asOf) - monthIndex(end) >= 6) return null;
  const field = periods[0].basis === 'CFS' ? 'netIncomeParent' : 'netIncome';
  if (!periods.every(row => finite(row[field]))) return null;
  const income = periods.reduce((sum, row) => sum + row[field], 0);
  return positive(income) ? quote.marketCap / income : null;
}

export function screenMetrics(snapshot, latest) {
  const { quarters, annual } = indexStatements(snapshot, latest);
  const end = latest?.year * 4 + (latest?.quarter || 4);
  const trend = Array.from({length:8}, (_, index) => quarters.get(end - 7 + index));
  const yearly = latest?.frequency === 'annual';
  const current = yearly ? annual.get(latest.year) : quarters.get(end);
  const prior = yearly ? annual.get(latest.year - 1) : quarters.get(end - 4);
  const margin = ratio(current?.operatingProfit, current?.revenue);
  const priorMargin = ratio(prior?.operatingProfit, prior?.revenue);
  const fy = annual.size ? Math.max(...annual.keys()) : null;
  const recent = annual.get(fy), opening = annual.get(fy - 1), base = annual.get(fy - 3);
  const avgEquity = positive(recent?.equity) && positive(opening?.equity)
    ? (recent.equity + opening.equity) / 2 : null;
  const quote = snapshot.quote || {};
  const marketCapAsOf = quote.marketCapAsOf || quote.asOf || null;
  const datedPrice = positive(quote.price) && validDate(quote.asOf);
  const matchedRange = datedPrice && (!quote.high52AsOf || quote.high52AsOf === quote.asOf);
  const high52 = matchedRange && positive(quote.high52) && quote.high52 >= quote.price ? quote.high52 : null;
  return {
    price:datedPrice ? quote.price : null,
    changePct:datedPrice ? valueOf(quote, 'changePct') : null,
    high52,
    low52:matchedRange && positive(quote.low52) && quote.low52 <= quote.price ? quote.low52 : null,
    marketCapAsOf,
    opTrend:trend.map(row => valueOf(row, 'operatingProfit')),
    previousOperatingYoy:yearly ? null : growth(trend[6]?.operatingProfit, trend[2]?.operatingProfit).value,
    ttmPer:trailingPer(trend.slice(-4), snapshot.quote, marketCapAsOf),
    marginDelta:finite(margin) && finite(priorMargin) ? margin - priorMargin : null,
    drawdown52:high52 ? 100 * (quote.price / high52 - 1) : null,
    drawdown12m:monthlyDrawdown(snapshot),
    cagrYear:recent?.year ?? null,
    salesCagr3:cagr3(recent?.revenue, base?.revenue),
    profitCagr3:cagr3(recent?.operatingProfit, base?.operatingProfit),
    debtRatio:ratio(current?.liabilities, current?.equity),
    cash:valueOf(current, 'cash'),
    roe:ratio(recent?.netIncome, avgEquity),
    ocf:valueOf(recent, 'operatingCashFlow'),
    fcf:valueOf(recent, 'freeCashFlow'),
    sectorPer:null,
    perBasis:snapshot.valuation?.basis || null
  };
}

// Compare positive annual multiples only within a single reporting year and
// accounting basis. Compute before any UI filters are applied.
export function withSectorMedians(rows) {
  const key = row => JSON.stringify([row.sector, row.valuationYear, row.perBasis]);
  const groups = new Map();
  for (const row of rows) {
    if (!positive(row.per) || !row.sector || !row.valuationYear || !row.perBasis) continue;
    const group = key(row);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(row.per);
  }
  const medians = new Map();
  for (const [group, values] of groups) {
    if (values.length < 3) continue;
    values.sort((a,b) => a-b);
    const mid = Math.floor(values.length / 2);
    medians.set(group, values.length % 2 ? values[mid] : (values[mid-1] + values[mid]) / 2);
  }
  return rows.map(row => ({...row, sectorPer:medians.get(key(row)) ?? null}));
}
