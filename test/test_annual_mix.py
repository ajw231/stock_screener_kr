"""Regression examples from annual filings and fail-closed checks for lookalike tables."""
from pathlib import Path
import sys
import unittest
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
from annual_mix import extract_annual_mix, extract_business_divisions, clean_segment_names
from report_details import filing_period


def table(headers, rows):
    def cells(tag,values):
        return '<TR>'+''.join('<'+tag+'>'+escape(str(v))+'</'+tag+'>' for v in values)+'</TR>'
    return '<TABLE><THEAD>'+cells('TH',headers)+'</THEAD><TBODY>'+''.join(cells('TD',r) for r in rows)+'</TBODY></TABLE>'


def parse(markup, revenue=10**8, caption='연결기준 제품별 매출 (단위: 백만원)', *, year=2025, month=12, kind='사업', title='주요 제품 및 서비스', basis='CFS', financials=None):
    name = f'{kind}보고서 ({year}.{month:02d})'
    p = filing_period(name,month if kind=='사업' else 12)
    if p is None:
        return []
    filing={'rcept_no':f'{year+1}0323000001','report_nm':name,'period':p,'rcept_dt':f'{year+1}0323'}
    f=financials if financials is not None else [{'frequency':'annual','basis':basis,'status':'actual','year':p['year'],'periodEnd':p['periodEnd'],'currency':'KRW','revenue':revenue}]
    root=ET.fromstring('<DOCUMENT><SECTION-1><TITLE>'+title+'</TITLE><P>'+caption+'</P>'+markup+'</SECTION-1></DOCUMENT>')
    return extract_annual_mix(root,filing,f,basis)


class AnnualMixTests(unittest.TestCase):
    def test_sfa_2025_published_rows_reconcile_and_split_product_vs_business(self):
        # https://kind.krx.co.kr/external/2026/03/23/001039/20260323004733/11011.htm
        s=[['반도체 제조','제품','메모리','저장장치',298306,'81.2%'],
           ['반도체 제조','제품','비메모리','산업용',66621,'18.1%'],
           ['반도체 제조','상품','기타','Module',1539,'0.4%'],
           ['반도체 제조','기타','기타','잉여물품 매각',923,'0.3%'],
           ['합계','합계','합계','합계',367389,'100.0%']]
        raw=table(['사업부문','매출유형','품목','구체적 용도','매출액','비율(%)'],s)
        found={r['dimension']:r for r in parse(raw,367389147993)}
        self.assertEqual({s['name']:s['revenue'] for s in found['product']['segments']},
                         {'메모리':298306*10**6,'비메모리':66621*10**6,'기타':2462*10**6})
        self.assertEqual(found['division']['segments'][0]['name'],'반도체 제조')
        self.assertIn('메모리',found['division']['segments'][0]['description'])
        self.assertEqual(found['product']['unit'],'KRW')

    def test_sk_hynix_2024_keeps_disclosed_combined_product(self):
        # https://kind.krx.co.kr/external/2025/03/19/000711/20250319003248/11011.htm
        raw=table(['사업부문','매출유형','품목','구체적용도','주요상표등','매출액(비율)'],
                  [['반도체 부문','제품 외','DRAM, NAND Flash 등','산업용 전자기기','SK하이닉스','66,192,960(100%)'],
                   ['합계']*5+['66,192,960(100%)']])
        rows=parse(raw,66192960000000,'[제77기 누계] (단위: 백만원)',year=2024)
        product=next(r for r in rows if r['dimension']=='product')
        self.assertEqual(len(product['segments']),1)
        self.assertEqual(product['segments'][0]['name'],'DRAM, NAND Flash 등')
        self.assertEqual(product['totalRevenue'],66192960000000)

    def test_parent_only_2025_cmtx_table_not_promoted_to_consolidated(self):
        # https://kind.krx.co.kr/external/2026/03/23/001242/20260323005557/11011.htm
        rows=[['Silicon Parts',156756],['Ceramic Parts',477],['Sapphire Parts',212],['기타',3068],['합계',160513]]
        mix=table(['품목','매출액'],rows)+'<P>※ 별도재무제표 기준입니다.</P>'
        self.assertEqual(parse(mix,160555762764,'(단위: 백만원)'),[])
        self.assertEqual(parse(mix,160513*10**6,'(단위: 백만원)'),[])
        self.assertEqual(parse(mix,160513*10**6,'(단위: 백만원)',basis='OFS')[0]['segments'][0]['revenue'],156756*10**6)

    def test_current_period_uses_annual_columns_not_prior(self):
        t=table(['제품','2025년 매출액','2024년 매출액'],[['A',70,30],['B',30,70]])
        self.assertEqual([x['revenue'] for x in parse(t)[0]['segments']],[70*10**6,30*10**6])
        self.assertEqual(parse(t.replace('2025년','2023년')),[])
        self.assertEqual(parse(t.replace('2025년','2025년 3분기')),[])
        self.assertEqual(parse(t,kind='반기',month=6),[])
        self.assertEqual(parse(t.replace('2025년','제10기').replace('2024년','제9기'))[0]['year'],2025)
        self.assertEqual(parse(t,month=3)[0]['periodEnd'],'2025-03-31')
        self.assertEqual(parse(table(['제품','매출 비중'],[['x','70%'],['y','30%'],['합계','100%']]),caption='2024년 연결기준 전체매출액대비 비중'),[])

    def test_percent_only_requires_complete_issuer_wide_table_and_explicit_basis(self):
        t=table(['제품명','매출 비중(%)'],[['A','70%'],['B','30%'],['합계','100%']])
        cap='연결기준 전체 매출액 대비 제품 비중'
        row=parse(t,caption=cap,financials=[])[0]
        self.assertEqual((row['unit'],row['totalRevenue'],row['segments'][0]['revenue']),('percent',100,70))
        self.assertNotIn('currency',row)
        for bad in [cap.replace('전체 매출액 대비','주력 제품의'),cap.replace('연결기준','별도기준'),cap.replace('연결기준','')]:
            self.assertEqual(parse(t,caption=bad),[])
        self.assertEqual(parse(t.replace('70%','68%'),caption=cap),[])
        self.assertEqual(parse(t.replace('100%','98%'),caption=cap),[])

    def test_partial_missing_rows_conflicting_total_or_denominator_withheld(self):
        for s in [[['a',80],['b',19]],[['a',80],['b','?']],[['a',80],['b',20],['합계',98]],
                  [['a',100],['b',-1]],[['a',50],['a',50]]]:
            self.assertEqual(parse(table(['품목','매출액'],s)),[])
        good=table(['품목','매출액'],[['a',100]])
        for cap in ['연결기준 제품별 내부매출 (단위: 백만원)','별도기준 매출 (단위: 백만원)','매출 (단위: USD)']:
            self.assertEqual(parse(good,caption=cap),[])
        self.assertEqual(parse(good,financials=[]),[])
        self.assertEqual(parse(good,financials=[{'frequency':'annual','status':'actual','currency':'KRW','year':2025,'basis':'CFS','revenue':10**8,'periodEnd':'2025-09-30'}]),[])

    def test_horizontal_ifrs_segment_external_row_only(self):
        t=table(['구분','반도체','디스플레이','합계'],[['외부고객으로부터의 수익',72,28,100],['부문간매출',5,3,8]])
        rows=parse(t,caption='당기 영업부문별 매출액 · 연결기준 (단위: 백만원)',title='재무제표 주석')
        self.assertEqual([r['revenue'] for r in rows[0]['segments']],[72*10**6,28*10**6])
        self.assertEqual(rows[0]['dimension'],'division')
        self.assertEqual(parse(t,caption='(전기) 영업부문별 매출액 (단위: 백만원)',title='재무제표 주석'),[])
        self.assertEqual(parse(t.replace('외부고객으로부터의 수익','부문수익'),caption='당기 영업부문별 매출액 (단위: 백만원)',title='재무제표 주석'),[])

    def test_hynix_2025_signed_product_note_outranks_generic_group_and_prior_year(self):
        # https://kind.krx.co.kr/external/2026/03/17/000735/20260317002879/11011.htm
        pre='<TABLE><TR><TD>고객과의 계약에서 생기는 수익의 품목별 구분에 대한 공시</TD></TR><TR><TD>당기</TD><TD>(단위 : 백만원)</TD></TR></TABLE>'
        note=table(['','DRAM','NAND Flash','기타','부문 합계'],[['수익(매출액)',74904134,20690084,1552457,97146675]])
        generic=table(['품목','매출액'],[['DRAM, NAND Flash 등',97146675]])
        previous=pre.replace('당기','전기')+note.replace('74904134','74604134').replace('1552457','1852457')
        rs=parse(generic+pre+note+previous,97146675000000,caption='매출액 (연결) · 단위: 백만원')
        self.assertEqual([s['name'] for s in rs[0]['segments']],['DRAM','NAND Flash','기타'])
        self.assertEqual(rs[0]['segments'][0]['revenue'],74904134*10**6)

    def test_conflicts_at_same_precedence_withhold_not_last_writer(self):
        t=table(['품목','매출액'],[['a',65],['b',35]])
        self.assertEqual(parse(t+'<P>제품별 매출 (단위: 백만원)</P>'+t.replace('65','30').replace('35','70')),[])

    def test_domestic_export_subtotal_not_double_counted(self):
        t=table(['품목','구분','2025년 매출액'],[['a','내수',30],['a','수출',40],['a','합계',70],['b','내수',10],['b','수출',20],['b','합계',30]])
        self.assertEqual(parse(t)[0]['totalRevenue'],100*10**6)
        self.assertEqual(parse(t.replace('>70<','>50<')),[])

    def test_thresholds_never_filter_original_filing_lines(self):
        r=parse(table(['품목','매출액'],[['a',29],['b',29],['c',22],['d',20]]))[0]
        self.assertEqual(len(r['segments']),4)
        self.assertIn('rcpNo=',r['sourceUrl'])
        self.assertEqual(r['status'],'verified')

    def test_business_descriptions_do_not_depend_on_a_verified_revenue_table(self):
        # The labels and figures come from SFA Semiconductor FY 2025, above.
        s=[['반도체 제조','메모리','저장장치',298306],['반도체 제조','비메모리','산업용',66621]]
        root=ET.fromstring('<DOC><SECTION-2><TITLE>주요 제품 및 서비스</TITLE><P>(단위: 백만원)</P>'+
                           table(['사업부문','품목','구체적용도','매출액'],s)+'</SECTION-2></DOC>')
        name='사업보고서 (2025.12)'
        f={'report_nm':name,'period':filing_period(name),'rcept_no':'20260323000001','rcept_dt':'20260323'}
        self.assertEqual(extract_annual_mix(root,f,[],'CFS'),[])
        v=extract_business_divisions(root,f)
        self.assertEqual(v['year'],2025)
        self.assertEqual([item['name'] for item in v['items']],['반도체 제조'])
        self.assertIn('비메모리 · 산업용',v['items'][0]['description'])
        self.assertNotIn('revenue',v['items'][0])
        self.assertEqual(v['filingId'],f['rcept_no'])

    def test_text_only_map_without_thead_keeps_declared_divisions_only(self):
        f={'report_nm':'사업보고서 (2025.12)','period':filing_period('사업보고서 (2025.12)'),'rcept_no':'20260323000001'}
        raw='<DOC><SECTION-2><TITLE>1. 사업의 개요</TITLE><TABLE><TBODY><TR><TD>사업부문</TD><TD>사업내용</TD></TR><TR><TD>소재사업</TD><TD>양극재를 생산·판매합니다.</TD></TR></TBODY></TABLE></SECTION-2></DOC>'
        self.assertEqual(extract_business_divisions(ET.fromstring(raw),f)['items'],[{'name':'소재사업','description':'양극재를 생산·판매합니다.'}])
        self.assertIsNone(extract_business_divisions(ET.fromstring(raw.replace('사업부문','품목')),f))

    def test_hitejinro_note_introducing_separate_table_does_not_relabel_consolidated(self):
        rows=table(['품목','매출액'],[['소주',61],['맥주',30],['기타',9]])
        notes='<P>※ 종속회사를 포함한 연결기준으로 작성하였습니다.</P><P>※ 별도기준 주요 제품 현황은 다음과 같습니다. (단위 : 천원)</P>'
        self.assertEqual(parse(rows+notes)[0]['basis'],'CFS')

    def test_accounting_labels_do_not_inflate_product_or_division_coverage(self):
        generic=['제품매출','상품매출','재화의 판매','용역의 제공으로 인한 수익','고객에게 직접 판매하는 재화',
                 '원재료일시불','해외기타매출','제품의 제작 및 설치','한 시점에 이전하는 재화나 서비스','지분법손익','기타 제품 및 상품','기타']
        self.assertEqual(clean_segment_names([{'name':s,'revenue':1} for s in generic]),[])
        names=['전자재료','교재 등 재화의 판매','기타도로안전시설','임대료수입','전기공사','반도체 제품매출']
        source=[{'name':s,'revenue':1} for s in names+generic]
        after=clean_segment_names(source)
        self.assertEqual([s['name'] for s in after],names+['기타'])
        self.assertEqual(after[-1]['revenue'],len(generic))
        self.assertEqual(sum(r['revenue'] for r in after),sum(r['revenue'] for r in source))
        self.assertEqual(parse(table(['품목','매출액'],[['제품매출',81],['용역의 제공',19]])),[])

    def test_miwon_2025_fullwidth_header_and_product_family_labels(self):
        # https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20260316000483
        t=table(['품 목 군','용 도','매 출 액','비율'],[
            ['생활화학제품','퍼스널케어용 계면활성제','198,086,421','44.9%'],
            ['전자재료','디스플레이, 반도체, 전지소재','200,746,597','45.5%'],
            ['기타 제품 및 상품','기타','42,304,491','9.6%'],['계','-','441,137,510','100.0%']])
        t=t.replace('<THEAD>','<THEAD><TR><TH COLSPAN="4">제67기 당기(2025.01.01-2025.12.31) (단위 : 천원)</TH></TR>')
        out=parse(t,441137510000,caption='주요 제품 등의 현황')
        self.assertEqual([s['name'] for s in out[0]['segments']],['생활화학제품','전자재료','기타'])
        self.assertIn('전지소재',out[0]['segments'][1]['description'])
        self.assertAlmostEqual(out[0]['segments'][1]['revenue']*100/out[0]['totalRevenue'],45.5,places=1)
