import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
from collect_annual_mix import collect, annual_filings, with_revenue_reference, collection_summary
from refresh_dart import DartClient, DartError


def archive(name, data):
    buffer = io.BytesIO()
    with ZipFile(buffer, 'w') as z:
        z.writestr(name, data)
    return buffer.getvalue()


def filing(year, serial=1, *, code='00000001', month=12, corrected=False, published=None):
    published = published or f'{year+1}0301'
    return dict(report_nm=f'{"[기재정정]" if corrected else ""}사업보고서 ({year}.{month:02d})',
                corp_code=code, rcept_dt=published, rcept_no=published+f'{serial:06d}')


class Transport:
    def __init__(self):
        self.reports = {'00000001': [filing(2022), filing(2021)], '00000002': []}
        self.calls = []
        self.fail = {}
        self.reference = None

    def __call__(self, endpoint, p):
        self.calls.append((endpoint, {k:v for k,v in p.items() if k != 'crtfc_key'}))
        if endpoint == 'corpCode.xml':
            return archive('CORPCODE.xml',
                '<result><list><corp_code>00000001</corp_code><stock_code>000001</stock_code></list>'
                '<list><corp_code>00000002</corp_code><stock_code>000002</stock_code></list></result>')
        if endpoint == 'list.json':
            f = self.reports.get(p['corp_code'], [])
            if not f:
                return dict(status='013')
            assert p['bgn_de'] == '20210101' and p['pblntf_detail_ty'] == 'A001'
            return dict(status='000', total_count=len(f), total_page=1, list=f)
        if endpoint == 'document.xml':
            receipt = p['rcept_no']
            if receipt in self.fail:
                return f'<result><status>{self.fail[receipt]}</status></result>'.encode()
            return archive(receipt+'.xml', '<DOCUMENT><COMPANY-NAME AREGCIK="00000001"/></DOCUMENT>')
        if endpoint == 'fnlttSinglAcntAll.json':
            return self.reference or dict(status='013')
        raise AssertionError(endpoint)


def parser(doc, f, financials, basis):
    period = f['period']
    # This test covers transport, reference, storage and resume. The extraction
    # tests exercise the actual DART table parser against separate fixtures.
    amount = next((r['revenue'] for r in financials if r['year'] == period['year'] and r.get('basis') == basis), None)
    if not amount:
        return []
    return [dict(year=period['year'], periodEnd=period['periodEnd'], periodType='annual',
                 filingId=f['rcept_no'], dimension='product', basis=basis, totalRevenue=amount,
                 status='verified', segments=[dict(name='A',revenue=amount)], sourceUrl='https://dart.fss.or.kr/dsaf001/main.do?rcpNo='+f['rcept_no'])]


class AnnualCollectorTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root/'config').mkdir()
        self.transport = Transport()
        self.write('market-universe', dict(companies=[dict(ticker='000001'), dict(ticker='000002')]))
        self.rows = [dict(year=y, periodEnd=f'{y}-12-31', basis='CFS', status='actual', frequency='annual', currency='KRW', revenue=y) for y in (2021,2022)]
        self.write('market-financials', dict(bundles={'000001':dict(basis='CFS', financials=self.rows)}))

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, name, data):
        (self.root/'config'/(name+'.json')).write_text(json.dumps(data), encoding='utf8')

    def read(self, name):
        return json.loads((self.root/'config'/(name+'.json')).read_text('utf8'))

    def run_collect(self, day='2026-12-10', **kwargs):
        return collect(self.root, 'a'*40, day, fetcher=self.transport, sleep=lambda _: None, parser=kwargs.pop('parser',parser), **kwargs)

    def periods(self):
        return self.read('market-annual-mix')['bundles']['000001']['periods']

    def test_backfill_all_years_all_firms_and_no_duplicate_requests(self):
        a = self.run_collect()
        self.assertEqual((a['expectedCompanies'], a['attemptedCompanies'], a['parsedFilings']), (2,2,2))
        self.assertEqual([x['year'] for x in self.periods()], [2021,2022])
        self.assertEqual(self.read('annual-mix-state')['issuers']['000002']['status'], 'no_annual_report')
        self.assertEqual(self.run_collect()['apiCalls'],0)
        self.assertEqual(self.run_collect(day='2026-12-18')['parsedFilings'],0)
        self.assertEqual(self.rows[0]['revenue'],2021)

    def test_latest_filing_for_each_issuer_before_history_and_resume_after_cutoff(self):
        self.transport.reports['00000002'] = [filing(2022,2,code='00000002')]
        self.write('market-financials', dict(bundles={t:dict(basis='CFS', financials=self.rows)
                                                      for t in ('000001','000002')}))
        now = [0]
        def source(endpoint,params):
            result = self.transport(endpoint,params)
            if endpoint=='document.xml' and params['rcept_no']==filing(2022,2)['rcept_no']:
                now[0] = 11
                return archive(params['rcept_no']+'.xml', '<DOCUMENT><COMPANY-NAME AREGCIK="00000002"/></DOCUMENT>')
            return result
        result = collect(self.root, 'a'*40, '2026-12-10', fetcher=source, sleep=lambda _: None,
                         seconds=10, clock=lambda:now[0], parser=parser)
        self.assertEqual((result['attemptedCompanies'],result['companiesWithData'],result['parsedFilings']),(2,2,2))
        self.assertEqual([p['year'] for p in self.periods()],[2022])
        states = self.read('annual-mix-state')['issuers']
        self.assertEqual(states['000001']['status'],'pending')
        self.assertEqual(states['000002']['status'],'checked')
        self.transport.calls.clear()
        resumed = self.run_collect()
        self.assertEqual((resumed['checkedCompanies'],resumed['parsedFilings']),(2,1))
        self.assertEqual([p['rcept_no'] for e,p in self.transport.calls if e=='document.xml'],[filing(2021)['rcept_no']])

    def test_provider_map_failure_stops_once_without_checkpoint_or_secret(self):
        calls = []
        def offline(endpoint,params):
            calls.append(endpoint)
            return b'<result><status>012</status></result>'
        result=collect(self.root,'a'*40,'2026-12-10',fetcher=offline,sleep=lambda _:None)
        self.assertEqual(calls,['corpCode.xml'])
        self.assertEqual((result['fatal'],result['attemptedCompanies']),('012',0))
        self.assertFalse((self.root/'config/annual-mix-state.json').exists())
        message = collection_summary(result)
        self.assertIn('012',message)
        self.assertIn('IP',message)
        self.assertNotIn('a'*40,message)

    def test_division_error_does_not_prevent_later_filings(self):
        def bad_description(doc,f):
            if f['period']['year']==2022:
                raise IndexError('malformed source')
        result = self.run_collect(division_parser=bad_description)
        self.assertEqual(result['errorCodes'],['division_table_parse'])
        self.assertEqual([p['year'] for p in self.periods()],[2021])
        self.assertEqual(self.run_collect(day='2026-12-11')['parsedFilings'],1)

    def test_quota_mid_issuer_resumes_outstanding_receipt_and_retains_success(self):
        missing = filing(2021)['rcept_no']
        self.transport.fail[missing] = '020'
        a = self.run_collect()
        self.assertEqual(a['fatal'],'020')
        self.assertEqual([x['year'] for x in self.periods()], [2022])
        self.transport.fail.clear()
        self.transport.calls.clear()
        b = self.run_collect()
        self.assertEqual(b['parsedFilings'],1)
        self.assertEqual([p['rcept_no'] for endpoint,p in self.transport.calls if endpoint=='document.xml'],[missing])
        self.assertEqual([x['year'] for x in self.periods()],[2021,2022])

    def test_malformed_latest_does_not_starve_older_filings_or_the_next_issuer(self):
        def partially_supported(*args):
            if args[1]['period']['year']==2022:
                raise ValueError('bad source table')
            return parser(*args)
        result=self.run_collect(parser=partially_supported)
        self.assertIn('annual_table_parse',result['errorCodes'])
        self.assertEqual([r['year'] for r in self.periods()],[2021])
        states=self.read('annual-mix-state')['issuers']
        self.assertEqual(states['000001']['status'],'partial')
        self.assertEqual(states['000002']['status'],'no_annual_report')
        self.assertEqual(self.run_collect()['apiCalls'],0)
        self.assertEqual(self.run_collect(day='2026-12-11')['parsedFilings'],1)

    def test_first_build_manual_selection_does_not_move_rotation(self):
        self.run_collect(only_tickers=['000002'])
        self.assertEqual(self.read('annual-mix-state')['offset'],0)
        self.assertFalse((self.root/'config/market-annual-mix.json').exists())
        with self.assertRaisesRegex(ValueError,'Unknown ticker'):
            self.run_collect(only_tickers=['999999'])
        a = self.run_collect(limit=1)
        self.assertEqual(a['companiesWithData'],1)

    def test_revised_report_replaces_correct_year_only_failed_fetch_retains_then_recovers(self):
        self.run_collect()
        revision = filing(2022, 9, corrected=True, published='20261217')
        self.transport.reports['00000001'].append(revision)
        self.transport.fail[revision['rcept_no']] = '014'
        r = self.run_collect(day='2026-12-18')
        self.assertIn('014',r['errorCodes'])
        self.assertEqual(self.periods()[1]['filingId'], filing(2022)['rcept_no'])
        self.transport.fail.clear()
        self.run_collect(day='2026-12-19')
        self.assertEqual([r['filingId'] for r in self.periods()], [filing(2021)['rcept_no'],revision['rcept_no']])

    def test_unreadable_correction_excludes_superseded_split(self):
        self.run_collect()
        revision = filing(2022, 9, corrected=True, published='20261217')
        self.transport.reports['00000001'].append(revision)
        self.run_collect(day='2026-12-18',parser=lambda *args: [])
        self.assertEqual([r['year'] for r in self.periods()], [2021])
        self.assertEqual(self.read('annual-mix-state')['issuers']['000001']['parsed']['2022-12-31']['status'],'needs_review')

    def test_bulk_seed_is_replaced_by_dart_without_dropping_other_dimension(self):
        seed = dict(year=2022,periodEnd='2022-12-31',periodType='annual',dimension='product',sourceKind='dart_bulk')
        self.write('market-annual-mix',dict(schemaVersion=1,bundles={'000001':{'periods':[seed,{**seed,'dimension':'division'}]}}))
        self.run_collect()
        same_year=[r for r in self.periods() if r['year']==2022]
        self.assertEqual(len(same_year),2)
        self.assertEqual([r['filingId'] for r in same_year if r['dimension']=='product'],[filing(2022)['rcept_no']])
        self.assertEqual([r['sourceKind'] for r in same_year if r['dimension']=='division'],['dart_bulk'])

    def test_nondec_history_period_from_filing_and_ambiguous_short_years_are_skipped(self):
        self.transport.reports['00000001']=[filing(2023,1,month=3),filing(2024,2,month=3),filing(2024,3,month=9),
                                            filing(2020),{**filing(2022),'rm':'유철'}, {**filing(2025),'report_nm':'분기보고서 (2025.09)'}]
        fs = annual_filings(DartClient('a'*40,fetcher=self.transport,sleep=lambda _:None),'00000001','2026-12-10')
        self.assertEqual([x['period']['periodEnd'] for x in fs],['2023-03-31'])

    def test_withdrawn_source_removed_on_listing_refresh(self):
        self.run_collect()
        self.transport.reports['00000001'][0]['rm']='철'
        self.run_collect(day='2026-12-19')
        self.assertEqual([r['year'] for r in self.periods()],[2021])

    def test_bad_list_identity_is_not_processed(self):
        self.transport.reports['00000001']=[filing(2022,code='00009999')]
        a = self.run_collect()
        self.assertIn('ticker_mismatch',a['errorCodes'])
        self.assertFalse((self.root/'config/market-annual-mix.json').exists())

    def test_missing_nondec_revenue_fallback_matches_filing_basis_and_real_date(self):
        client = DartClient('a'*40, fetcher=self.transport,sleep=lambda _:None)
        f = {**filing(2024,month=3),'period':dict(year=2024,periodEnd='2024-03-31')}
        item = dict(sj_div='IS', account_id='ifrs-full_Revenue', account_nm='매출액', bsns_year='2024',
                    thstrm_amount='10,000', currency='KRW', reprt_code='11011', corp_code='00000001', fs_div='CFS', rcept_no=f['rcept_no'])
        self.transport.reference = dict(status='000',list=[item])
        rows,basis = with_revenue_reference(client,'00000001',f,[],'CFS')
        self.assertEqual((rows[0]['revenue'],rows[0]['periodEnd'],basis),(10000,'2024-03-31','CFS'))
        for wrong in [dict(currency='USD'),dict(rcept_no='20251001000001'),dict(fs_div='OFS'),dict(corp_code='00000999')]:
            self.transport.reference = dict(status='000', list=[{**item,**wrong}])
            self.assertEqual(with_revenue_reference(client,'00000001',f,[],'CFS')[0],[])

    def test_saved_revenue_change_reprocesses_only_affected_year(self):
        self.run_collect()
        self.rows[0]['revenue']=10900
        self.write('market-financials', dict(bundles={'000001':dict(basis='CFS', financials=self.rows)}))
        a=self.run_collect()
        self.assertEqual(a['parsedFilings'],1)
        self.assertEqual(self.periods()[0]['totalRevenue'],10900)

    def test_zip_to_annual_mix_against_actual_statement_and_no_partial_table(self):
        # The original receipt, actual fiscal-year date, and company code are
        # passed through the full ZIP -> XML -> reconciliation -> JSON path.
        valid = filing(2022)['rcept_no']
        def source(endpoint, params):
            if endpoint!='document.xml':
                return self.transport(endpoint,params)
            receipt = params['rcept_no']
            year, amount = (2022,2022) if receipt==valid else (2021,1700)
            xml = f'''<DOCUMENT><COMPANY-NAME AREGCIK="00000001"/><SECTION-2>
                <TITLE>2. 주요 제품 및 서비스</TITLE><P>연결 기준 제품별 매출액 (단위: 원)</P>
                <TABLE><THEAD><TR><TH>품목</TH><TH>{year}년 매출액</TH></TR></THEAD>
                <TBODY><TR><TD>제품 A</TD><TD>1500</TD></TR><TR><TD>제품 B</TD><TD>{amount-1500}</TD></TR>
                <TR><TD>합계</TD><TD>{amount}</TD></TR></TBODY></TABLE></SECTION-2></DOCUMENT>'''
            return archive(receipt+'.xml',xml.encode())
        a=collect(self.root, 'a'*40, '2026-12-10',fetcher=source,sleep=lambda _:None)
        self.assertEqual(a['parsedFilings'],2)
        self.assertEqual([(r['year'],r['totalRevenue'],r['filingId']) for r in self.periods()],[(2022,2022,valid)])
        self.assertEqual(self.periods()[0]['segments'],[{'name':'제품 A','revenue':1500},{'name':'제품 B','revenue':522}])

    def test_richer_kind_split_survives_generic_same_date_then_later_correction_wins(self):
        same_date=filing(2022)['rcept_dt']
        seed=dict(year=2022,periodEnd='2022-12-31',periodType='annual',dimension='product',basis='CFS',
                  sourceType='kind',filingId='99999999999999',asOf='2023-03-01',status='verified',
                  segments=[{'name':'A','revenue':1100},{'name':'B','revenue':922}])
        self.assertEqual(same_date,seed['asOf'].replace('-',''))
        self.write('market-annual-mix',dict(schemaVersion=1,bundles={'000001':{'periods':[seed]}}))
        self.run_collect()
        self.assertEqual(self.periods()[1],seed)
        changed=filing(2022,99,published='20261217',corrected=True)
        self.transport.reports['00000001'].append(changed)
        self.run_collect(day='2026-12-18')
        self.assertEqual(self.periods()[1]['filingId'],changed['rcept_no'])

    def test_review_invalidates_generic_old_mix_preserving_named_split_and_description(self):
        base=dict(year=2022,periodEnd='2022-12-31',periodType='annual',basis='CFS',
                  filingId=filing(2022)['rcept_no'],status='verified')
        old_product={**base,'dimension':'product','segments':[{'name':'제품','revenue':2022}]}
        old_division={**base,'dimension':'division','segments':[{'name':'반도체','revenue':1111},{'name':'상품','revenue':911}]}
        description={**base,'items':[{'name':'반도체','description':'메모리를 제조합니다.'}]}
        self.write('market-annual-mix',dict(schemaVersion=1,bundles={'000001':dict(periods=[old_product,old_division],businessDivisions=description)}))
        self.run_collect(parser=lambda *a:[])
        saved=self.read('market-annual-mix')['bundles']['000001']
        self.assertEqual([r['dimension'] for r in saved['periods']],['division'])
        self.assertEqual(saved['periods'][0]['segments'],[{'name':'반도체','revenue':1111},{'name':'기타','revenue':911}])
        self.assertEqual(saved['businessDivisions'],description)

    def test_narrative_only_annual_reports_publish_latest_divisions_and_withdrawal_falls_back(self):
        def source(endpoint,params):
            if endpoint!='document.xml':
                return self.transport(endpoint,params)
            receipt=params['rcept_no']
            xml='''<DOCUMENT><COMPANY-NAME AREGCIK="00000001"/><SECTION-2>
            <TITLE>1. 사업의 개요</TITLE><TABLE><THEAD><TR><TH>사업부문</TH><TH>사업내용</TH></TR></THEAD>
            <TBODY><TR><TD>반도체</TD><TD>이 부문은 메모리 반도체를 제조하여 공급합니다.</TD></TR>
            <TR><TD>전력</TD><TD>배전 설비의 제조와 판매를 담당합니다.</TD></TR></TBODY></TABLE></SECTION-2></DOCUMENT>'''
            return archive(receipt+'.xml',xml.encode())
        def gather(day):
            return collect(self.root,'a'*40,day,fetcher=source,sleep=lambda _:None)
        a=gather('2026-12-10')
        self.assertEqual((a['companiesWithData'],a['companiesWithDivisionDescriptions']),(0,1))
        def divisions():
            return self.read('market-annual-mix')['bundles']['000001']['businessDivisions']
        self.assertEqual(divisions()['year'],2022)
        self.assertEqual(divisions()['items'][0]['name'],'반도체')
        self.transport.reports['00000001'][0]['rm']='유철'
        gather('2026-12-18')
        self.assertEqual(divisions()['year'],2021)


if __name__=='__main__':
    unittest.main()
