import io, pathlib, sys, unittest
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/'scripts'))
import import_annual_mix_notes as notes

class NotesFixture:
    cik=b'00000001';report=b'20251231';members=[b'entity00000001_MemoryMember',b'entity00000001_DisplayMember']
    def __init__(self):
        self.tsv={k:[] for k in ['cntxt.tsv','val.tsv','lab.tsv']}
        self.total=100_000_000;self.fin={'000001':{'basis':'CFS','financials':[{'periodEnd':'2025-12-31','status':'actual','frequency':'annual','revenue':self.total}]}}
        self.row('val.tsv',notes.REGISTRANT,b'txn',b'CFY2025dFY',b'',b'','테스트㈜'.encode())
        self.fact(notes.TOTAL,None,None,str(self.total).encode())
    def row(self,file,*fields):self.tsv[file].append(b'\t'.join([self.cik,self.report,*fields]))
    def fact(self,tag,axis,member,value,start=b'2025-01-01',extra=(),unit=b'KRW'):
        da=[(notes.CFS,notes.CONSOL)]+([(axis,member)] if axis else [])+list(extra)
        context=b'CFY2025dFY_'+b'_'.join(x for pair in da for x in pair)
        for a,m in da:self.row('cntxt.tsv',context,a,b'txn',m,b'txn',b'segment',start,b'2025-12-31',b'')
        self.row('val.tsv',tag,b'txn',context,unit,b'0',value)
        if member in self.members:
            idx=self.members.index(member)
            self.row('lab.tsv',notes.NORMAL_LABEL,member,b'txn',b'ko',['메모리','디스플레이'][idx].encode())
    def pair(self,tag=notes.CONTRACT,axis=notes.PRODUCT,vals=(30_000_000,70_000_000),**opts):
        for member,n in zip(self.members,vals):self.fact(tag,axis,member,str(n).encode(),**opts)
    def bundle(self):
        return notes.extract(lambda n:io.BytesIO(b'\n'.join(self.tsv[n])), '2025_4Q_20261209010017.zip',
              [{'name':'테스트','ticker':'000001'}],self.fin)['bundles'].get('000001',{})
    def run(self):return self.bundle().get('periods',[])

class AnnualNoteImportTests(unittest.TestCase):
    def test_product_denominator_requires_independent_consolidated_annual_total(self):
        f=NotesFixture();f.pair();f.pair();periods=f.run()
        self.assertEqual(len(periods),1);p=periods[0]
        self.assertEqual((p['dimension'],p['year'],p['totalRevenue']),('product',2025,100_000_000))
        self.assertEqual([(i['name'],i['revenue']) for i in p['segments']],[('디스플레이',70_000_000),('메모리',30_000_000)])
        self.assertIn('ifrs-full_RevenueFromContractsWithCustomers',p['sourceId'])
        f.fin['000001']['financials'][0]['revenue']=90_000_000
        self.assertEqual(f.run(),[])
    def test_segments_only_use_explicit_external_sales_and_source_description(self):
        f=NotesFixture();tag=b'entity00000001_ExternalRevenueOfOperatingSegment'
        f.pair(tag,notes.SEGMENT);f.row('lab.tsv',notes.NORMAL_LABEL,tag,b'txn',b'ko','외부고객으로부터의 수익'.encode())
        f.fact(notes.DESC,notes.SEGMENT,f.members[0],'메모리 반도체 생산 및 판매'.encode(),unit=b'')
        p=f.run()[0];self.assertEqual(p['dimension'],'division')
        self.assertEqual(p['segments'][1]['description'],'메모리 반도체 생산 및 판매')
        g=NotesFixture();g.pair(notes.TOTAL,notes.SEGMENT);self.assertEqual(g.run(),[])
    def test_segment_profiles_can_be_used_without_revenue_shares(self):
        f=NotesFixture();f.fact(notes.DESC,notes.SEGMENT,f.members[0],'메모리 반도체 설계 및 생산'.encode(),unit=b'')
        b=f.bundle();self.assertEqual(b['periods'],[])
        info=b['businessDivisions'];self.assertEqual((info['year'],info['basis']),(2025,'CFS'))
        self.assertEqual(info['items'],[{'name':'메모리','description':'메모리 반도체 설계 및 생산'}])
        merged=notes.merge_extractions([{'bundles':{'000001':b}}]);self.assertEqual(merged['bundles']['000001']['businessDivisions'],info)
    def test_partial_foreign_currency_short_duration_and_geography_are_excluded(self):
        for opts in [{'vals':(20_000_000,70_000_000)}, {'unit':b'USD'}, {'start':b'2025-10-01'},
                     {'extra':((b'ifrs-full_GeographicalAreasAxis',b'dart_KRMember'),)}, {'vals':(-10,100_000_010)}]:
            with self.subTest(opts=opts):
                f=NotesFixture();f.pair(**opts);self.assertEqual(f.run(),[])
    def test_conflicting_duplicate_facts_and_no_issuer_match(self):
        f=NotesFixture();f.pair();f.pair(vals=(31_000_000,69_000_000));self.assertEqual(f.run(),[])
        f=NotesFixture();f.pair();f.tsv['val.tsv']=[row for row in f.tsv['val.tsv'] if notes.REGISTRANT not in row]
        self.assertEqual(f.run(),[])
    def test_newest_verified_comparative_replaces_older_report_regardless_of_input_order(self):
        f=NotesFixture();f.pair();current=f.run()[0]
        earlier={**current,'reportEnd':'2025-06-30','sourceArchive':'2025_4Q_20260809010017.zip'}
        wrap=lambda p:{'bundles':{'000001':{'periods':[p]}}}
        for pair in [(earlier,current),(current,earlier)]:
            self.assertEqual(notes.merge_extractions(map(wrap,pair))['bundles']['000001']['periods'],[current])
