"""Import product / external segment sales from a downloaded annual OpenDART XBRL notes ZIP.

python scripts/import_annual_mix_notes.py public/2025_4Q_<generation>.zip --output annual-notes-data.json
The official archive contains multi-gigabyte TSV members. Stream them and retain
only annual sales facts, their actual XBRL axes, report labels and source IDs.
"""
from __future__ import annotations
import argparse, collections, datetime, decimal, html, json, pathlib, re, unicodedata, zipfile

ROOT=pathlib.Path(__file__).resolve().parents[1]
LANDING='https://opendart.fss.or.kr/disclosureinfo/fnltt/xbrlnote/main.do'
CFS=b'ifrs-full_ConsolidatedAndSeparateFinancialStatementsAxis'
CONSOL=b'ifrs-full_ConsolidatedMember'
PRODUCT=b'ifrs-full_ProductsAndServicesAxis'
SEGMENT=b'ifrs-full_SegmentsAxis'
CONSOLITEM=b'ifrs-full_SegmentConsolidationItemsAxis'
TOTAL=b'ifrs-full_Revenue'
CONTRACT=b'ifrs-full_RevenueFromContractsWithCustomers'
DESC=b'ifrs-full_DescriptionOfTypesOfProductsAndServicesFromWhichEachReportableSegmentDerivesItsRevenues'
REGISTRANT=b'dart-gcd_EntityRegistrantName'
LEAF_BAD=re.compile(r'^(?:합계|소계|총계|계|보고부문|영업부문|영업부문합계|전체|매출액|매출|제품과용역|제품및서비스)$|내부거래|부문간거래|연결조정|연결제거|부문간제거')
NON_PRODUCT=re.compile(r'한시점에|기간에걸쳐|일정기간동안|^(?:국내|국외|해외|내수|수출)(?:기타)?(?:재화|상품|제품|매출|수익|매출액)?$')
EXT_CONCEPT=re.compile(rb'(?:External(?:Customers?(?:Sales|Revenue)|Revenue|Sales)|(?:Revenue|Sales)s?(?:From|To|Of)ExternalCustomer)',re.I)
EXT_LABEL=re.compile(r'외부고객|외부매출|외부수익|대외매출')
NORMAL_LABEL=b'http://www.xbrl.org/2003/role/label'
def lns(stream):
    tail=b''
    for chunk in iter(lambda:stream.read(2*1024*1024),b''):
        lines=(tail+chunk).split(b'\n');tail=lines.pop()
        yield from lines
    if tail:yield tail
def norm(s):
    s=unicodedata.normalize('NFKC',s)
    return re.sub(r'(주식회사|\(주\)|\s+)','',s).casefold()
def unique(mapping,key,value):
    if key not in mapping:mapping[key]=value
    elif mapping[key]!=value:mapping[key]=None
def money(s):
    try:
        if len(s)>30:return None
        d=decimal.Decimal(s.decode('ascii'))
        return int(d) if d.is_finite() and 0<=d<10**22 and d==d.to_integral_value() else None
    except (ValueError,ArithmeticError,UnicodeError):return None
def label(s):
    return ' '.join(re.sub(r'\s*\[구성요소\]+\s*$', '',s.decode('utf-8','strict').strip()).strip().split())
def valid_year(start,end,report):
    try:
        if len(start)!=10 or len(end)!=10:return False
        a=datetime.date.fromisoformat(start.decode('ascii'));b=datetime.date.fromisoformat(end.decode('ascii'))
        return b.year>=2021 and b.strftime('%Y%m%d')<=report.decode('ascii') and 350<=(b-a).days+1<=380
    except (ValueError,UnicodeError):return False
def approx(a,b):
    # No rescaling of incomplete tables. Agreement within KRW 1,000 or 0.0001%,
    # bounded to one million won for large issuers, accommodates note rounding.
    return abs(a-b)<=min(1_000_000,max(1000,b/1_000_000),b/1000)
def source_id(k):
    return k.decode('utf8')
def extract(streams,archive_name,companies,financials,corp_codes=None,progress=lambda msg:None):
    """streams(name) opens a new binary file; callers must supply the unmodified archive members."""
    if not re.fullmatch(r'20\d{2}_4Q_\d{14}\.zip',archive_name):raise ValueError('An annual OpenDART XBRL note archive is required')
    names={};bycode={};tickers={c['ticker'] for c in companies}
    for c in companies:
        unique(names,norm(c['name']),c['ticker'])
        if c.get('corpCode'):unique(bycode,c['corpCode'],c['ticker'])
    for code,ticker in (corp_codes or {}).items():
        if ticker in tickers:unique(bycode,code,ticker)
    facts=collections.defaultdict(dict);issuer_names=collections.defaultdict(set);s=collections.Counter();end_from_ctx={}
    with streams('val.tsv') as f:
        for line in lns(f):
            if not (b'Revenu' in line or b'External' in line or REGISTRANT in line):continue
            p=line.rstrip(b'\r').split(b'\t',7)
            if len(p)!=8:continue
            cik,rep,tag,_,cid,unit,_,v=p
            if tag==REGISTRANT:
                key=norm(label(v))
                if names.get(key):issuer_names[cik].add(names[key])
                continue
            # The IDs are only a fast prefilter. The true dimensions and dates
            # are validated from cntxt.tsv, including every extra axis.
            if b'ConsolidatedMember' not in cid:continue
            if tag not in (TOTAL,CONTRACT,DESC) and not EXT_CONCEPT.search(tag):continue
            if not ((PRODUCT in cid or SEGMENT in cid) or (tag==TOTAL and cid.count(b'Axis')==1)):continue
            key=(cik,rep,cid)
            if tag==DESC:
                v=' '.join(html.unescape(re.sub(r'<[^>]*>',' ',label(v))).split())
                if not (1<=len(v)<=700 and re.search('[가-힣]',v)):continue
            else:
                if unit!=b'KRW':continue
                v=money(v)
            unique(facts[key],tag,v)
    s['salesContexts']=len(facts);progress(dict(s))
    mapped={}
    for cik in {k[0] for k in facts}:
        codes=issuer_names.get(cik,set());direct=bycode.get(cik.decode('ascii'))
        if direct and (not codes or codes=={direct}):mapped[cik]=direct
        elif not direct and len(codes)==1:mapped[cik]=next(iter(codes))
    # A renamed issuer or ambiguous name match never borrows a different issuer's sales.
    facts={k:v for k,v in facts.items() if k[0] in mapped};dims=collections.defaultdict(dict);invalid=set()
    with streams('cntxt.tsv') as f:
        for line in lns(f):
            if b'ConsolidatedMember' not in line:continue
            p=line.rstrip(b'\r').split(b'\t')
            if len(p)!=11:continue
            cik,rep,cid,axis,_,member,_,_,start,end,instant=p
            key=cik,rep,cid
            if key not in facts:continue
            # Mark any non-duration row or conflicting period/axis ineligible.
            if key not in end_from_ctx:
                end_from_ctx[key]=(start,end) if not instant and valid_year(start,end,rep) else None
            elif end_from_ctx[key]!=(start,end) or instant:invalid.add(key)
            if not axis or not member:invalid.add(key)
            unique(dims[key],axis,member)
    totals={};groups=collections.defaultdict(dict);descs={};need=collections.defaultdict(set)
    for key,vs in facts.items():
        cik,rep,cid=key;dm=dims.get(key,{})
        if key in invalid or not end_from_ctx.get(key) or dm.get(CFS)!=CONSOL or None in dm.values():continue
        _,end=end_from_ctx[key];period=(cik,rep,end)
        if set(dm)=={CFS}:
            if TOTAL in vs:unique(totals,period,vs[TOTAL])
            continue
        ax=PRODUCT if PRODUCT in dm else SEGMENT if SEGMENT in dm else None
        if ax is None:continue
        extra=set(dm)-{CFS,ax}
        if extra:
            if ax!=SEGMENT or extra!={CONSOLITEM} or dm[CONSOLITEM]!=b'ifrs-full_OperatingSegmentsMember':continue
        member=dm[ax];need[(cik,rep)].add(member)
        if any(member.endswith(x) for x in [b'_ProductsAndServicesMember',b'_SegmentsMember',b'_ReportableSegmentsMember']):continue
        for tag,value in vs.items():
            if tag==DESC and ax==SEGMENT:
                unique(descs,(period,member),value)
            # For segments an explicit external customer revenue concept is required.
            # Generic segment revenue can include intersegment transfers even on a consolidated report.
            elif (ax==PRODUCT and tag in (TOTAL,CONTRACT)) or EXT_CONCEPT.search(tag):
                if tag not in (TOTAL,CONTRACT):need[(cik,rep)].add(tag)
                grp=(period,ax,tag,tuple(sorted(extra)))
                unique(groups[grp],member,value)
    s['mappedCIKs']=len(mapped);s['auditedTotals']=len(totals);s['candidateTables']=len(groups);progress(dict(s))
    labels={}
    with streams('lab.tsv') as f:
        for line in lns(f):
            if b'\tko\t' not in line or NORMAL_LABEL not in line:continue
            p=line.rstrip(b'\r').split(b'\t',6)
            if len(p)!=7:continue
            cik,rep,role,tag,_,lang,val=p
            if lang==b'ko' and role==NORMAL_LABEL and tag in need.get((cik,rep),()):
                name=label(val)
                if name:unique(labels,(cik,rep,tag),name)
    canon_desc={};profile_names={}
    for ((cik,rep,end),member),description in descs.items():
        name=labels.get((cik,rep,member))
        if name and len(name)<=120 and description and not LEAF_BAD.search(norm(name)):
            k=(cik,rep,end,norm(name));unique(canon_desc,k,description);profile_names[k]=name
    from annual_mix import clean_segment_names
    candidates=collections.defaultdict(list)
    for (period,ax,tag,_),values in groups.items():
        cik,rep,end=period;ticker=mapped[cik];total=totals.get(period);endstr=end.decode('ascii');year=int(endstr[:4])
        if not total or len(values)<2 or any(n is None for n in values.values()) or not approx(sum(values.values()),total):continue
        # Both the XBRL total and available separately imported income statement must agree.
        other=financials.get(ticker,{})
        pl=[r.get('revenue') for r in other.get('financials',[]) if (r.get('basis') or other.get('basis'))=='CFS' and r.get('periodEnd')==endstr and r.get('frequency')=='annual' and r.get('status')=='actual' and r.get('currency','KRW')=='KRW' and isinstance(r.get('revenue'),(float,int))]
        if pl and not all(approx(x,total) for x in pl):s['inconsistentPL']+=1;continue
        if tag not in (TOTAL,CONTRACT) and not EXT_LABEL.search(norm(labels.get((cik,rep,tag)) or '')):continue
        seg=[];seen=set()
        for member,val in values.items():
            name=labels.get((cik,rep,member)) or ''
            if member in (b'ifrs-full_AllOtherSegmentsMember',b'ifrs-full_AllOtherProductsAndServicesMember'):name='기타'
            if not name or len(name)>120 or norm(name) in seen or LEAF_BAD.search(norm(name)) or (ax==PRODUCT and NON_PRODUCT.search(norm(name))):break
            seen.add(norm(name));item={'name':name,'revenue':val}
            desc=canon_desc.get((cik,rep,end,norm(name))) if ax==SEGMENT else None
            if desc:item['description']=desc
            seg.append(item)
        else:
            if len([p for p in seg if p['revenue']>0])<2:continue
            dim='product' if ax==PRODUCT else 'division'
            seg=clean_segment_names(seg)
            if not seg:continue
            rec={'year':year,'periodEnd':endstr,'periodType':'annual','basis':'CFS','dimension':dim,'currency':'KRW',
                 'totalRevenue':total,'segments':sorted(seg,key=lambda x:(-x['revenue'],x['name'])),'status':'verified','sourceType':'dart_bulk',
                 'sourceUrl':LANDING,'sourceId':f'{archive_name}#{source_id(cik)}/{source_id(rep)}/{endstr}/{source_id(tag)}/{source_id(ax)}',
                 'sourceLabel':'DART 사업보고서 XBRL 주석 · '+('제품 및 용역' if ax==PRODUCT else '외부고객 매출')+' · '+source_id(rep),
                 'sourceArchive':archive_name,'sourceMember':'val.tsv + cntxt.tsv + lab.tsv','sourceTicker':ticker,'sourceCorpCode':source_id(cik),
                 'reportEnd':f'{source_id(rep)[:4]}-{source_id(rep)[4:6]}-{source_id(rep)[6:8]}','sourceConcept':source_id(tag)}
            candidates[ticker,endstr,dim].append(rec)
    bundles={}
    for (ticker,endstr,dim),tables in sorted(candidates.items()):
        report=max(x['reportEnd'] for x in tables);tables=[x for x in tables if x['reportEnd']==report]
        signature=lambda r:tuple(sorted((norm(it['name']),it['revenue']) for it in r['segments']))
        if len({signature(r) for r in tables})!=1:s['conflictingTables']+=1;continue
        chosen=sorted(tables,key=lambda x:x['sourceId'])[0]
        bundles.setdefault(ticker,{'periods':[]})['periods'].append(chosen)
    groups=collections.defaultdict(list)
    for key,description in canon_desc.items():
        if description:groups[key[:3]].append({'name':profile_names[key],'description':description})
    for (cik,rep,end),items in groups.items():
        t=mapped[cik];b=bundles.setdefault(t,{'periods':[]});endstr=source_id(end)
        datestr=source_id(rep);asof=f'{datestr[:4]}-{datestr[4:6]}-{datestr[6:8]}'
        prior=b.get('businessDivisions')
        if prior and (prior['periodEnd'],prior['reportEnd'])>=(endstr,asof):continue
        b['businessDivisions']={'year':int(endstr[:4]),'periodEnd':endstr,'basis':'CFS','sourceTicker':t,'sourceCorpCode':source_id(cik),
            'items':sorted(items,key=lambda x:x['name']),'sourceType':'dart_bulk','sourceUrl':LANDING,'reportEnd':asof,'sourceArchive':archive_name,
            'sourceId':f'{archive_name}#{source_id(cik)}/{datestr}/{endstr}/{source_id(DESC)}','sourceLabel':f'DART 사업보고서 XBRL 주석 · 부문별 주요 제품·서비스 · {datestr}'}
    s['verifiedPeriods']=sum(len(b['periods']) for b in bundles.values());s['verifiedIssuers']=sum(bool(b['periods']) for b in bundles.values())
    s['businessProfiles']=sum(bool(b.get('businessDivisions')) for b in bundles.values());progress(dict(s))
    return {'schemaVersion':1,'bundles':bundles}
def merge_extractions(extractions):
    from annual_mix import clean_segment_names
    periods={};profiles={}
    for result in extractions:
        for ticker,bundle in result['bundles'].items():
            profile=bundle.get('businessDivisions')
            if profile and (ticker not in profiles or (profile['year'],profile['reportEnd'],profile['sourceArchive'])>
                    (profiles[ticker]['year'],profiles[ticker]['reportEnd'],profiles[ticker]['sourceArchive'])):profiles[ticker]=profile
            for rec in bundle['periods']:
                items=clean_segment_names(rec['segments'])
                if not items:continue
                rec={**rec,'segments':items}
                k=(ticker,rec['year'],rec['dimension'],rec['basis']);rank=(rec['reportEnd'],rec['sourceArchive'])
                if k not in periods or rank>(periods[k]['reportEnd'],periods[k]['sourceArchive']):periods[k]=rec
    bundles={}
    for (ticker,_,_,_),rec in sorted(periods.items()):bundles.setdefault(ticker,{'periods':[]})['periods'].append(rec)
    for ticker,profile in profiles.items():bundles.setdefault(ticker,{'periods':[]})['businessDivisions']=profile
    return {'schemaVersion':1,'bundles':bundles}
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('zip',type=pathlib.Path,nargs='+');p.add_argument('--output',type=pathlib.Path,required=True);p.add_argument('--universe',default=ROOT/'config/market-universe.json',type=pathlib.Path);p.add_argument('--financials',default=ROOT/'config/market-financials.json',type=pathlib.Path)
    p.add_argument('--corp-map',type=pathlib.Path,help='Optional verified mapping JSON: OpenDART corp_code to KRX ticker')
    args=p.parse_args()
    companies=json.loads(args.universe.read_text(encoding='utf8'))['companies'];financials=json.loads(args.financials.read_text(encoding='utf8'))['bundles']
    corp_map=json.loads(args.corp_map.read_text(encoding='utf-8-sig')) if args.corp_map else {}
    def each():
        for path in args.zip:
            with zipfile.ZipFile(path) as archive:
                yield extract(archive.open,path.name,companies,financials,corp_map,progress=lambda x:print(path.name,x,flush=True))
    result=merge_extractions(each())
    args.output.write_text(json.dumps(result,ensure_ascii=False,separators=(',',':'))+'\n',encoding='utf8')
if __name__=='__main__':main()
