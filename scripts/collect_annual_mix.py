"""Collect verified annual product/division mixes from 2021 for the entire issuer universe.

Run with DART_API_KEY and optionally --seconds, --tickers or --root. Completed
filings are checkpointed independently from scheduled searches for amendments.
Source: https://opendart.fss.or.kr/guide/detail.do?apiGrpCd=DS001&apiId=2019001
"""
import argparse
import calendar
from collections import deque
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import time

from refresh_dart import DartClient, DartError, corporation_map, _finite, _metric, _number
from refresh_naver import _read, _write
from report_details import read_document
from annual_mix import VERSION as PARSER_VERSION, clean_segment_names

ROOT = Path(__file__).resolve().parents[1]
FIRST_YEAR = 2021
DISCOVERY_DAYS = 7
FATAL = {'010', '011', '012', '020', '901', 'budget_exhausted'}


def annual_filings(client, code, as_of, *, excluded=None):
    """Search by filing date, identify fiscal year from the report title, latest correction wins."""
    found, receipts, expected, page = {}, set(), None, 1
    while True:
        raw = client.get('list.json', corp_code=code, bgn_de='20210101', end_de=as_of.replace('-', ''),
                         pblntf_detail_ty='A001', last_reprt_at='Y', sort='date', sort_mth='desc',
                         page_count='100', page_no=str(page))
        if raw is None and page == 1:
            return []
        try:
            count, pages, rows = int(raw['total_count']), int(raw['total_page']), raw['list']
        except (KeyError, TypeError, ValueError):
            raise DartError('pagination', 'Incomplete annual filing list') from None
        if (not isinstance(rows, list) or not 1 <= pages <= 100 or not 1 <= count <= pages*100
                or (expected is not None and expected != (count, pages))):
            raise DartError('pagination', 'Invalid annual filing list')
        expected = (count, pages)
        for row in rows:
            if not isinstance(row, dict) or row.get('corp_code') != code:
                raise DartError('ticker_mismatch', 'Annual filing issuer mismatch')
            receipt, publication, title = row.get('rcept_no', ''), row.get('rcept_dt', ''), row.get('report_nm', '')
            if (not re.fullmatch(r'\d{14}', receipt) or not re.fullmatch(r'\d{8}', publication)
                    or publication > as_of.replace('-', '') or receipt in receipts):
                raise DartError('receipt', 'Invalid annual filing receipt')
            receipts.add(receipt)
            match = re.search(r'사업보고서\s*\(\s*(20\d{2})\s*\.\s*(\d{1,2})\s*\)', title)
            if '철' in str(row.get('rm', '')) or '철회' in title or '정' in str(row.get('rm', '')):
                if excluded is not None:
                    excluded.add(receipt)
                continue
            if not match:
                continue
            year, month = map(int, match.groups())
            if year < FIRST_YEAR or not 1 <= month <= 12:
                continue
            end = date(year, month, calendar.monthrange(year, month)[1]).isoformat()
            if end > as_of or end.replace('-', '') > publication:
                continue
            f = dict(rcept_no=receipt, rcept_dt=publication, report_nm=title,
                     period=dict(year=year, quarter=4, fiscalMonth=month, period=f'{year}Q4', periodEnd=end))
            if end not in found or (publication, receipt) > (found[end]['rcept_dt'], found[end]['rcept_no']):
                found[end] = f
        if page == pages:
            break
        page += 1
    if len(receipts) != count:
        raise DartError('pagination', 'Annual filing count mismatch')
    # Fiscal year changes can yield two period ends in one year. An annual bar
    # keyed only by year cannot distinguish those. Never pick one by list order.
    years = [f['period']['year'] for f in found.values()]
    if excluded is not None:
        excluded.update(f['rcept_no'] for f in found.values() if years.count(f['period']['year']) > 1)
    return [f for _, f in sorted(found.items(), reverse=True) if years.count(f['period']['year']) == 1]


def _fingerprint(rows, basis, filing):
    year = filing['period']['year']
    amounts = sorted((r.get('periodEnd') or '', str(r.get('revenue')), str(r.get('basis')), str(r.get('currency')))
                     for r in rows if r.get('year') == year and r.get('frequency') == 'annual' and r.get('status') == 'actual')
    value = [PARSER_VERSION, filing['rcept_no'], basis, amounts]
    return hashlib.sha256(json.dumps(value).encode()).hexdigest()[:20]


def _due(previous, key, day):
    if previous.get('key') == key and previous.get('status') == 'needs_review':
        return bool(previous.get('reviewAfter') and previous['reviewAfter'] <= day)
    return (previous.get('key') != key and
            (previous.get('failedKey') != key or previous.get('retryAfter', '') <= day))


def with_revenue_reference(client, code, filing, rows, basis):
    """If bulk actuals omit this year, get the same filing's income statement.

    DART's single-company endpoint also supports non-December year ends. Keep
    the actual period date from the document rather than manufacturing Dec 31.
    """
    period = filing['period']
    end, year = period['periodEnd'], period['year']
    historical = {r.get('basis') for r in rows if r.get('year') == year and r.get('periodEnd') == end
                  and r.get('frequency') == 'annual' and r.get('currency') == 'KRW' and r.get('status') == 'actual'
                  and _finite(r.get('revenue')) and r['revenue'] > 0}
    # Accounting scope sometimes changes. Choose from this year's statements.
    # Prefer consolidated figures whenever DART reports them for the year.
    basis_options = (['CFS','OFS'] if 'CFS' in historical or (basis!='OFS' and 'OFS' in historical)
                     else [basis] if basis in ('CFS', 'OFS') else ['CFS', 'OFS'])
    for mode in basis_options:
        available = {r['revenue'] for r in rows if r.get('year') == year
                     and r.get('periodEnd') == end and r.get('frequency') == 'annual' and r.get('basis') == mode
                     and r.get('status') == 'actual' and r.get('currency') == 'KRW' and _finite(r.get('revenue'))}
        if len(available) == 1 and next(iter(available)) > 0:
            return rows, mode
        response = client.get('fnlttSinglAcntAll.json', corp_code=code, bsns_year=str(year), reprt_code='11011', fs_div=mode)
        if not response:
            continue
        values = {'id': set(), 'name': set()}
        items = response.get('list')
        if not isinstance(items, list):
            raise DartError('schema', 'Invalid DART annual income statement')
        for item in items:
            if not isinstance(item, dict):
                raise DartError('schema', 'Invalid annual account')
            key = _metric(item)
            if not key or key[0] != 'revenue':
                continue
            if (item.get('corp_code') != code or item.get('bsns_year') != str(year)
                    or item.get('reprt_code') != '11011' or item.get('fs_div') not in (None, mode)
                    or item.get('rcept_no') != filing['rcept_no'] or item.get('currency') != 'KRW'):
                return rows, basis
            n = _number(item.get('thstrm_amount'))
            if n is not None:
                values[key[1]].add(n)
        matched = values['id'] or values['name']
        if len(matched) == 1 and next(iter(matched)) > 0:
            # Replace conflicting or incomplete saved totals for this filing
            # in memory only. Never change market-financials.json here.
            clean = [r for r in rows if not (r.get('year') == year and r.get('frequency') == 'annual' and r.get('basis') == mode)]
            return clean + [dict(year=year, periodEnd=end, frequency='annual', status='actual',
                currency='KRW', basis=mode, filingId=filing['rcept_no'], revenue=next(iter(matched)))], mode
        # The company has this accounting basis, but no interpretable KRW
        # revenue. Its separate accounts must not replace consolidated sales.
        break
    return rows, basis


def _date_key(value):
    clean = re.sub(r'[^0-9]', '', str(value or '')[:10])
    return clean if re.fullmatch(r'20\d{6}', clean) else ''


def _publication_cmp(old, filing):
    """Compare publication dates across registries. A bulk export date is not a filing date."""
    source_type = old.get('sourceType', old.get('sourceKind'))
    if source_type=='dart_bulk':
        return -1
    rid = str(old.get('filingId') or '')
    incoming = filing['rcept_no']
    if source_type!='kind' and re.fullmatch(r'\d{14}',rid):
        if rid==incoming:
            return 0
        # DART receipts use the same registry. Same-day sequence identifies
        # a genuinely later correction, unlike unrelated KIND document IDs.
        prior = _date_key(old.get('publishedAt') or old.get('asOf')) or rid[:8]
        if prior==filing['rcept_dt']:
            return 1 if rid>incoming else -1
    else:
        prior = _date_key(old.get('publishedAt') or old.get('asOf'))
    if not prior:
        return -1
    return (prior>filing['rcept_dt']) - (prior<filing['rcept_dt'])


def _merge_periods(old, fresh, filing):
    year = filing['period']['year']
    incoming = {r['dimension']: r for r in fresh}
    keep = []
    for r in old:
        if r.get('year') != year or r.get('periodType') != 'annual':
            keep.append(r)
            continue
        if 'segments' in r:
            items = clean_segment_names(r['segments'])
            if not items:
                # Parser upgrades can invalidate a formerly accepted 100%
                # "제품/상품" line. Do not keep that as a named business mix.
                continue
            if items != r['segments']:
                r = {**r, 'segments':items}
        dim = r.get('dimension')
        priority = _publication_cmp(r, filing)
        candidate = incoming.get(dim)
        richer_same_disclosure = (priority==0 and candidate and r.get('status')=='verified'
                                  and len(r.get('segments', []))>1 and len(candidate.get('segments', []))==1
                                  and r.get('basis')==candidate.get('basis'))
        if priority>0 or richer_same_disclosure:
            # A later verified comparative disclosure or richer detail from
            # the very same report wins over a broad one-bucket reconstruction.
            incoming.pop(dim, None)
            keep.append(r)
        elif dim not in incoming and (not r.get('filingId') or priority==0 or '정정' not in filing['report_nm']):
            # A manual verification of the same report remains valid when the parser
            # cannot read it. A superseded older annual report must not survive a correction.
            keep.append(r)
    return sorted(keep + list(incoming.values()), key=lambda r: (r.get('periodEnd', ''), r.get('dimension', '')))


def _divisions(old, new, filing):
    if not old:
        return new
    end = filing['period']['periodEnd']
    if old.get('periodEnd', '')>end:
        return old
    if old.get('periodEnd')==end:
        priority = _publication_cmp(old,filing)
        if priority>0 or (priority==0 and len(old.get('items',[]))>=len((new or {}).get('items',[]))):
            return old
        if not new and priority<0 and '정정' in filing['report_nm']:
            return None
    return new or old


def collect(root, key, as_of, *, seconds=1200, only_tickers=None, limit=None, fetcher=None,
            sleep=time.sleep, clock=time.monotonic, parser=None, division_parser=None):
    if not re.fullmatch(r'[A-Za-z0-9]{40}', key or ''):
        raise ValueError('Set DART_API_KEY as a repository secret (40 characters).')
    day = date.fromisoformat(as_of)
    root = Path(root)
    cfg = root / 'config'
    index = _read(cfg/'market-universe.json', {}).get('companies', [])
    universe = {c['ticker']: c for c in index}
    if not universe or len(universe) != len(index):
        raise ValueError('No unique issuer universe')
    ids = list(universe)
    if only_tickers is not None:
        if not only_tickers or set(only_tickers)-universe.keys():
            raise ValueError('Unknown ticker')
        ids = list(dict.fromkeys(only_tickers))
    data_path, state_path = cfg/'market-annual-mix.json', cfg/'annual-mix-state.json'
    data = _read(data_path, {'schemaVersion': 1, 'bundles': {}})
    state = _read(state_path, {'schemaVersion': 1, 'issuers': {}, 'offset': 0})
    if data.get('schemaVersion') != 1 or not isinstance(data.get('bundles'), dict):
        raise ValueError('Unsupported annual mix schema')
    if state.get('schemaVersion') != 1 or not isinstance(state.get('issuers'), dict):
        raise ValueError('Unsupported annual mix checkpoint schema')
    financials = _read(cfg/'market-financials.json', {}).get('bundles', {})
    if parser is None:
        from annual_mix import extract_annual_mix as parser
    if division_parser is None:
        from annual_mix import extract_business_divisions as division_parser
    deadline = clock() + seconds
    client = DartClient(key, fetcher=fetcher, sleep=sleep, clock=clock, deadline=deadline)
    offset = state.get('offset', 0) % len(ids) if only_tickers is None else 0
    # On a full-market run process each issuer's newest outstanding filing
    # before older history. Keep the persistent offset in universe coordinates,
    # even when the second pass contains only a small subset of companies.
    order = deque(ids[offset:] + ids[:offset])
    positions = {ticker:i for i,ticker in enumerate(ids)}
    visited = set()
    visits = 0
    result = dict(expectedCompanies=len(universe), attemptedCompanies=0, parsedFilings=0, errorCodes=[])
    mapping, dirty_data, dirty_state = None, False, False
    fatal = None

    def flush():
        nonlocal dirty_data, dirty_state
        # Data first so a crash between the two writes only causes harmless reprocessing.
        if dirty_data:
            data['asOf'] = as_of
            _write(data_path, data)
            dirty_data = False
        if dirty_state:
            _write(state_path, state)
            dirty_state = False

    last_save_at = clock()
    while order:
        if clock() >= deadline or (limit is not None and result['attemptedCompanies'] >= limit):
            break
        ticker = order.popleft()
        s = state['issuers'].get(ticker, {})
        company = universe[ticker]
        annuals = financials.get(ticker, {})
        rows = annuals.get('financials', [])
        basis = annuals.get('basis') or company.get('basis')
        reports = s.get('reports', [])
        indexed = s.get('indexedAt')
        rediscover = not indexed or (day - date.fromisoformat(indexed)).days >= DISCOVERY_DAYS
        parsed = s.get('parsed', {})
        pending = [f for f in reports if _due(parsed.get(f['period']['periodEnd'], {}), _fingerprint(rows, basis, f), as_of)]
        if s.get('retryAfter', '') > as_of or (not rediscover and not pending):
            continue
        if mapping is None:
            try:
                mapping = corporation_map(client.get('corpCode.xml'))
            except DartError as exc:
                # This file is shared across all companies. Do not download it
                # thousands of times or put individual issuers on cooldown.
                result['errorCodes'].append(exc.code)
                fatal = exc.code
                break
        visited.add(ticker)
        visits += 1
        result['attemptedCompanies'] = len(visited)
        try:
            code = mapping.get(ticker)
            if not code:
                # Stock codes may be reused. Never attribute another issuer's filings.
                s.update(indexedAt=as_of, reports=[], parsed={}, status='unmapped')
            else:
                if rediscover or code != s.get('corpCode'):
                    if s.get('corpCode') and code != s['corpCode']:
                        if ticker in data['bundles']:
                            del data['bundles'][ticker]
                            dirty_data = True
                        parsed = {}
                    excluded = set()
                    reports = annual_filings(client, code, as_of, excluded=excluded)
                    if excluded and ticker in data['bundles']:
                        existing = data['bundles'][ticker]
                        retained = [r for r in existing.get('periods', []) if r.get('filingId') not in excluded]
                        if len(retained) != len(existing.get('periods', [])):
                            existing['periods'] = retained
                            dirty_data = True
                        if existing.get('businessDivisions',{}).get('filingId') in excluded:
                            existing.pop('businessDivisions',None)
                            # Re-read earlier available filings to find the latest
                            # non-withdrawn narrative, without manufacturing one.
                            parsed = {}
                            dirty_data = True
                    s.update(indexedAt=as_of, corpCode=code, reports=reports, parsed=parsed)
                handled, deferred = False, False
                for f in reports:
                    end = f['period']['periodEnd']
                    fingerprint = _fingerprint(rows, basis, f)
                    if not _due(parsed.get(end, {}), fingerprint, as_of):
                        continue
                    if handled and only_tickers is None and limit is None:
                        order.append(ticker)
                        deferred = True
                        break
                    handled = True
                    try:
                        doc = read_document(client.get('document.xml', rcept_no=f['rcept_no']), f['rcept_no'], code)
                        entry = data['bundles'].get(ticker, {})
                        old_descriptions = entry.get('businessDivisions')
                        try:
                            new_descriptions = _divisions(old_descriptions, division_parser(doc, f), f)
                        except (ValueError, TypeError, KeyError, IndexError, ArithmeticError) as exc:
                            raise DartError('division_table_parse', 'Unsupported business description table') from exc
                        if new_descriptions != old_descriptions:
                            if new_descriptions:
                                entry['businessDivisions'] = new_descriptions
                            else:
                                entry.pop('businessDivisions',None)
                                # A substantive correction invalidated the displayed
                                # description. Let older years supply a dated fallback.
                                for other in reports:
                                    if other['period']['periodEnd']<end:
                                        parsed.pop(other['period']['periodEnd'],None)
                            entry.setdefault('periods',[])
                            data['bundles'][ticker] = entry
                            dirty_data=True
                        source_rows, source_basis = with_revenue_reference(client, code, f, rows, basis)
                        try:
                            fresh = parser(doc, f, source_rows, source_basis)
                        except (ValueError, TypeError, KeyError, IndexError, ArithmeticError) as exc:
                            raise DartError('annual_table_parse', 'Unsupported filing table') from exc
                    except DartError as exc:
                        if exc.code in FATAL:
                            raise
                        # A problematic recent report must not block older, independent
                        # years. Mark this receipt for retry without replacing its data.
                        result['errorCodes'].append(exc.code)
                        parsed[end] = {**parsed.get(end, {}), 'failedKey':fingerprint, 'errorCode':exc.code,
                                       'status':'retry', 'retryAfter':(day+timedelta(days=1)).isoformat()}
                        continue
                    entry = data['bundles'].get(ticker, {})
                    previous = entry.get('periods', [])
                    merged = _merge_periods(previous, fresh, f)
                    if merged != previous:
                        data['bundles'][ticker] = {**entry, 'periods': merged}
                        dirty_data = True
                    parsed[end] = {'key': fingerprint, 'receipt': f['rcept_no'], 'status': 'verified' if fresh else 'needs_review'}
                    if not fresh:
                        # DART's financial endpoint can lag behind a newly
                        # published report. Older unparsed tables are revisited
                        # more slowly without wasting a request every run.
                        recent = (day-date.fromisoformat(f['rcept_dt'])).days<45
                        parsed[end]['reviewAfter'] = (day+timedelta(days=7 if recent else 90)).isoformat()
                    result['parsedFilings'] += 1
                s['status'] = ('pending' if deferred else
                               'partial' if any(parsed.get(f['period']['periodEnd'], {}).get('status')=='retry' for f in reports)
                               else 'checked' if reports else 'no_annual_report')
            s.pop('retryAfter', None)
            s.pop('errorCode', None)
        except DartError as exc:
            result['errorCodes'].append(exc.code)
            s.update(status='pending', errorCode=exc.code)
            if exc.code in FATAL:
                fatal = exc.code
            else:
                s['retryAfter'] = (day + timedelta(days=1)).isoformat()
        finally:
            state['issuers'][ticker] = s
            if only_tickers is None:
                state['offset'] = (positions[ticker] + (0 if fatal else 1)) % len(ids)
            dirty_state = True
        if fatal or clock() - last_save_at >= 90 or visits % 15 == 0:
            flush()
            last_save_at = clock()
        if fatal:
            break
    flush()
    result.update(apiCalls=client.calls, checkedCompanies=sum(s.get('status') == 'checked' for s in state['issuers'].values()),
                  indexedCompanies=sum(bool(s.get('indexedAt')) for s in state['issuers'].values()),
                  companiesWithData=sum(bool(b.get('periods')) for b in data['bundles'].values()),
                  companiesWithDivisionDescriptions=sum(bool(b.get('businessDivisions',{}).get('items')) for b in data['bundles'].values()),
                  errorCodes=sorted(set(result['errorCodes'])), fatal=fatal)
    return result


def collection_summary(result):
    """Safe Actions report. Never include an authenticated URL or provider message."""
    hints = {
        '010': '저장소 Actions Secret DART_API_KEY의 유효성을 확인하세요.',
        '011': 'DART 인증키 사용이 중지됐습니다.',
        '012': 'DART 인증키에 등록된 허용 IP를 확인하세요.',
        '020': 'DART 일일 한도에 도달했습니다. 다음 실행에서 이어집니다.',
        '901': 'DART 정보 제공 동의 갱신이 필요합니다.',
        'budget_exhausted': '이번 실행의 수집 시간이 끝났습니다. 다음 실행에서 이어집니다.',
        'network': 'DART에 연결할 수 없어 재시도를 예약했습니다.',
        'http': 'DART 서버에 요청을 완료하지 못했습니다.',
    }
    lines = [
        '## DART 연간 제품·사업부 매출 비중',
        '',
        f"- 보고서 목록 확인 누계 {result['indexedCompanies']:,} / {result['expectedCompanies']:,}개사",
        f"- 매출 비중 보유 {result['companiesWithData']:,}개사",
        f"- 이번 실행 대상 {result['attemptedCompanies']:,}개사 · 처리한 보고서 {result['parsedFilings']:,}건",
        f"- DART 조회 {result['apiCalls']:,}회",
    ]
    for code in result['errorCodes']:
        lines.append(f"- `{code}` {hints.get(code, '다음 실행에서 다시 확인합니다.')}")
    return '\n'.join(lines) + '\n'


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--root', type=Path, default=ROOT)
    ap.add_argument('--seconds', type=int, default=1200)
    ap.add_argument('--tickers', help='optional comma-separated stock codes; default is the full universe')
    args = ap.parse_args()
    if args.seconds < 1:
        ap.error('--seconds must be positive')
    today = datetime.now(timezone(timedelta(hours=9))).date().isoformat()
    try:
        result = collect(args.root, os.environ.get('DART_API_KEY'), today, seconds=args.seconds,
                         only_tickers=[t.strip() for t in args.tickers.split(',')] if args.tickers else None)
    except ValueError as exc:
        ap.exit(2, str(exc) + '\n')
    print(json.dumps(result, ensure_ascii=True))
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as out:
            out.write(collection_summary(result))
    # Finite budgets are expected for a full-market backfill and are resumable.
    return int(any(code != 'budget_exhausted' for code in result['errorCodes']))


if __name__ == '__main__':
    raise SystemExit(main())
