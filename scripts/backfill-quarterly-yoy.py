"""Extract missing quarterly revenue from official DART PL archives.

Run from the repo root with --as-of YYYY-MM-DD and the PL ZIP paths from
https://opendart.fss.or.kr/disclosureinfo/fnltt/dwld/main.do. Include the
comparison year, subsequent comparative columns and (for non-December year
ends) the preceding calendar year's interim filings. No API key is needed.
"""
import argparse
from collections import Counter
from datetime import date
import importlib.util
import json
from pathlib import Path

spec = importlib.util.spec_from_file_location('dart_bulk', Path(__file__).with_name('import-dart-bulk.py'))
bulk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bulk)


class RevenueImporter(bulk.BulkImporter):
    def ingest_rows(self, header, rows, **kwargs):
        # Use the same header, currency, account and period checks as the
        # financial statements. Only sales are needed for this supplement.
        selected = (r for r in rows if len(r) < 12 or
                    (bulk.account_metric(r[10].strip(), r[11], 'PL') or (None,))[0] == 'revenue')
        super().ingest_rows(header, selected, **kwargs)


def recover_first_quarters(importer):
    """Use H1 minus Q2 only where a second filing independently confirms H1."""
    latest = {}
    for (ticker, basis, period, _, end), candidate in importer.candidates.items():
        key = (ticker, basis, period)
        if key not in latest or latest[key].report_end < end:
            latest[key] = candidate
    recovered = {}
    for (ticker, basis, period), half in latest.items():
        if period != '2024Q2' or half.period['fiscalMonth'] != 12:
            continue
        if (ticker, basis, '2024Q1') in latest:
            continue
        third = latest.get((ticker, basis, '2024Q3'))
        if not third or third.period['fiscalMonth'] != 12 or half.report_end[:4] != third.report_end[:4]:
            continue
        q2, six = (half.resolved(kind)[0]['revenue'] for kind in ('value', 'cumulative'))
        q3, nine = (third.resolved(kind)[0]['revenue'] for kind in ('value', 'cumulative'))
        if None in (q2, six, q3, nine) or six <= q2 or abs(six + q3 - nine) > 1:
            continue
        first = bulk.Candidate(bulk.period_info('2024-03-31', 12, 1), 'PL', half.report_end, basis)
        first.add('revenue', 'id', 'value', six - q2, next(iter(half.files)), half.comparative)
        importer.candidates[ticker, basis, '2024Q1', 'PL', half.report_end] = first
        recovered[ticker] = {'halfYear': six, 'nineMonths': nine}
    return recovered


def extract(importer, financials):
    # A different historical consolidation scope cannot supply a denominator.
    # Keep a single issuer scope, even where the historical archive also has CFS.
    targets = financials['bundles']
    q1_ytd = set()
    for key, candidate in list(importer.candidates.items()):
        ticker, basis, period, _, end = key
        if (basis != targets.get(ticker, {}).get('basis') or candidate.period['year'] < 2024):
            del importer.candidates[key]
            continue
        # Only the first fiscal quarter's YTD is itself a three-month period.
        # Some filings leave '3개월' blank and supply '1분기 누적' alone.
        if candidate.period['quarter'] == 1:
            values, conflicts = candidate.resolved()
            ytd = candidate.resolved('cumulative')[0]['revenue']
            if values['revenue'] is None and 'revenue' not in conflicts and ytd is not None:
                candidate.values[('value', 'revenue')]['id'].add(ytd)
                q1_ytd.add((ticker, period, end))

    recovered = recover_first_quarters(importer)
    # BulkImporter selects the latest reporting vintage, including 전기 3개월.
    # Its Q4 calculation requires all three quarters and an independently
    # reported nine-month total that reconciles within one won.
    normalized = importer.finish()
    files = [item['name'] for item in importer.source_files]
    out = {}
    for ticker, bundle in normalized['bundles'].items():
        if not bundle['financials']:
            continue
        saved = {r['period']: r for r in targets[ticker]['financials']}
        rows = {r['period']: r for r in bundle['financials']}
        quarters = {}
        for period, row in rows.items():
            if row['frequency'] != 'quarterly' or row['revenue'] is None:
                continue
            old = saved.get(period, {})
            if old.get('revenue') is not None or 'revenue' in old.get('suppressedDerivedMetrics', {}):
                continue
            if 'revenue' in old.get('conflicts', []) or 'revenue' in old.get('conflictingMetrics', []):
                continue
            component = row['componentSources']['PL']
            item = {'revenue': row['revenue'], 'periodEnd': row['periodEnd'],
                    'file': files.index(component['sourceFiles'][0])}
            if (ticker, period, component['reportEnd']) in q1_ytd:
                item['q1Ytd'] = True
            if period == '2024Q1' and ticker in recovered:
                item.update(recovered[ticker])
            if row['quarter'] == 4:
                fy = str(row['year'])
                annual = rows[fy]['revenue']
                if saved.get(fy, {}).get('revenue') not in (None, annual):
                    continue
                if any(saved.get(fy + suffix, {}).get('revenue') not in (None, rows[fy + suffix]['revenue'])
                       for suffix in ('Q1', 'Q2', 'Q3')):
                    continue
                item.update(annual=annual, nineMonths=annual - row['revenue'],
                            nineMonthsFile=files.index(row['componentSources']['nineMonthsPL']['sourceFiles'][0]))
            quarters[period] = item
        if quarters:
            out[ticker] = {'basis': bundle['basis'], 'quarters': quarters}
    return {'schemaVersion': 1, 'source': bulk.SOURCE, 'asOf': importer.as_of,
            'currency': 'KRW', 'sourceFiles': importer.source_files, 'bundles': out}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--as-of', required=True)
    parser.add_argument('--output', type=Path, default=Path('config/market-quarterly-yoy.json'))
    parser.add_argument('files', nargs='+', type=Path)
    args = parser.parse_args()
    date.fromisoformat(args.as_of)
    universe = json.loads(Path('config/market-universe.json').read_text('utf8'))
    saved = json.loads(Path('config/market-financials.json').read_text('utf8'))
    importer = RevenueImporter(universe['companies'], args.as_of)
    names = [p.name[:7] for p in args.files]
    if len(names) != len(set(names)) or not all('_PL_' in p.name for p in args.files):
        raise ValueError('Use one DART PL archive per reporting period')
    for path in sorted(args.files):
        importer.ingest_zip(path)
    data = extract(importer, saved)
    counts = Counter(p for b in data['bundles'].values() for p in b['quarters'])
    if not all(counts[f'2024Q{q}'] for q in range(1, 5)):
        raise ValueError('Incomplete comparison year, existing file preserved')
    temp = args.output.with_suffix('.tmp')
    temp.write_text(json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(',', ':')) + '\n',
                    encoding='utf8', newline='\n')
    temp.replace(args.output)
    print(len(data['bundles']), 'issuers', sorted(counts.items()))


if __name__ == '__main__':
    main()
