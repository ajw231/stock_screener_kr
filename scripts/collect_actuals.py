"""Collect realised annual EPS/BPS and monthly closes for every listed issuer.

Only public page requests are used. Estimate columns are discarded before any
data is persisted. A shared rate limiter and resumable checkpoints bound each run.
"""
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
from datetime import datetime, timezone, timedelta, date
from html.parser import HTMLParser
from pathlib import Path
from threading import Event, Lock
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.parse import urlencode, urlsplit
from urllib.error import HTTPError, URLError
import argparse, calendar, json, math, os, re, time
from refresh_naver import _read, _write, _ticker, _number, parse_prices, PublicDataError

VERSION = 1
START = '2021-01-01'
METRICS = {'매출액':'revenue','영업이익':'operatingProfit','당기순이익':'netIncome',
 '지배주주순이익':'netIncomeParent','당기순이익(지배)':'netIncomeParent',
 '자산총계':'assets','부채총계':'liabilities','자본총계':'equity',
 'EPS(원)':'eps','BPS(원)':'bps','발행주식수(보통주)':'commonShares'}

class Tables(HTMLParser):
    def __init__(self):
        super().__init__(); self.tables=[]; self.table=None; self.row=None; self.cell=None
    def handle_starttag(self, tag, attrs):
        if tag=='table': self.table=[]
        elif tag=='tr' and self.table is not None: self.row=[]
        elif tag in ('th','td') and self.row is not None:
            self.cell={'tag':tag,'text':'','attrs':dict(attrs)}
        elif tag=='br' and self.cell is not None: self.cell['text']+=' '
    def handle_data(self, data):
        if self.cell is not None: self.cell['text']+=data
    def handle_endtag(self, tag):
        if tag in ('td','th') and self.cell is not None:
            self.cell['text']=' '.join(self.cell['text'].split()); self.row.append(self.cell); self.cell=None
        elif tag=='tr' and self.row is not None:
            self.table.append(self.row); self.row=None
        elif tag=='table' and self.table is not None:
            self.tables.append(self.table); self.table=None

def source(ticker):
    return {'label':'네이버 증권 기업분석 · 확정 연간 실적',
            'url':f'https://navercomp.wisereport.co.kr/company/c1010001.aspx?cmp_cd={ticker}'}

def _quote_extras(rows, price):
    """Use only explicitly labelled, KRW-denominated fields on this quote date."""
    ranges, changes = [], []
    for row in rows:
        if len(row) != 2 or row[0]['tag'] != 'th' or row[1]['tag'] != 'td':
            continue
        label = ''.join(row[0]['text'].split()).casefold()
        if label in ('52weeks최고/최저', '52주최고/최저'):
            ranges.append(row[1]['text'])
        elif label == '주가/전일대비/수익률':
            changes.append(row[1]['text'].replace('−', '-'))

    fields = {}
    # Accept grouped thousands or plain integers; do not silently remove bad separators.
    won = r'(?:[0-9]{1,3}(?:,[0-9]{3}){1,3}|[0-9]{1,12})'
    if len(ranges) == 1:
        pair = re.fullmatch(rf'({won})\s*원\s*/\s*({won})\s*원', ranges[0])
        if pair:
            high, low = (_number(value) for value in pair.groups())
            if 0 < low <= price <= high:
                fields.update(high52=high, low52=low)

    if len(changes) == 1:
        change = re.fullmatch(
            rf'{won}\s*원\s*/\s*([+-]?{won})\s*원\s*/\s*([+-]?[0-9]{{1,5}}(?:\.[0-9]{{1,4}})?)\s*%',
            changes[0])
        if change:
            delta, pct = (_number(value.lstrip('+')) for value in change.groups())
            previous = price - delta
            # Exclude ambiguous signs and inconsistent splits, while allowing rounding to 0.01%p.
            if previous > 0 and abs(100 * delta / previous - pct) <= 0.005001:
                fields['changePct'] = pct
    return fields

def parse_quote_page(page,ticker,as_of,stamp):
    block=re.search(r'<table\b[^>]*\bid="cTB11"[^>]*>.*?</table>',page,re.S|re.I)
    if not block: raise PublicDataError('quote_schema')
    dates=re.findall(r'\[기준:\s*(\d{4})\.(\d{2})\.(\d{2})\]',page[:block.start()])
    if not dates: raise PublicDataError('quote_date')
    day='-'.join(dates[-1])
    if date.fromisoformat(day).isoformat()>as_of: raise PublicDataError('future_quote')
    parser=Tables(); parser.feed(block[0])
    values={re.sub(r'\s+','',row[0]['text']):row[1]['text'] for row in parser.tables[0] if len(row)==2}
    price=re.match(r'^([\d,]+)\s*원\s*/',values.get('주가/전일대비/수익률',''))
    cap=re.fullmatch(r'([\d,.]+)\s*억원',values.get('시가총액','').strip())
    if not price or not cap: raise PublicDataError('quote_unit')
    price_value=_number(price[1]); cap_value=_number(cap[1])
    if not price_value or not cap_value or price_value<=0 or cap_value<=0: raise PublicDataError('quote_value')
    extras = _quote_extras(parser.tables[0], price_value)
    label = '네이버 증권 · 종가·시가총액'
    if 'high52' in extras: label += '·52주 최고/최저'
    if 'changePct' in extras: label += '·등락률'
    return {'price':price_value,'marketCap':round(cap_value*1e8),'asOf':day,'marketCapAsOf':day,
            'observedAt':stamp,'priceBasis':'provider_unspecified','source':{**source(ticker),'label':label},**extras}

def parse_actual_table(body, ticker, as_of, stamp):
    parser=Tables(); parser.feed(body.decode('utf-8-sig') if isinstance(body,bytes) else body)
    candidates=[]
    for table in parser.tables:
        for header in table:
            # New issuers have empty leading year columns. Preserve their positions
            # instead of rejecting the whole table or shifting metrics into a year.
            if header and any(re.match(r'^\d{4}/\d{2}',c['text']) for c in header) and all(not c['text'] or re.match(r'^\d{4}/\d{2}',c['text']) for c in header):
                candidates.append((table,header))
    if not candidates:
        # The provider serves a labelled, wholly empty financial table for some
        # new issuers and funds. Distinguish that from a broken/unrecognised page.
        empty=[]
        for table in parser.tables:
            if not any([c['text'] for c in row]==['주요재무정보','연간'] for row in table): continue
            metrics=[row for row in table if row and re.sub(r'\s+','',row[0]['text']) in METRICS]
            labels={METRICS[re.sub(r'\s+','',row[0]['text'])] for row in metrics}
            if {'eps','bps'}.issubset(labels) and all(len(row)>1 and all(not c['text'] and not c['attrs'].get('title','').strip() for c in row[1:]) for row in metrics):
                empty.append(table)
        if len(empty)==1: return []
    if len(candidates)!=1: raise PublicDataError('annual_table_schema')
    table,header=candidates[0]; columns=[]; seen=set()
    for cell in header:
        if not cell['text']:
            columns.append(None); continue
        text=cell['text']; match=re.match(r'^(\d{4})/(\d{2})(.*)',text)
        year,month=int(match[1]),int(match[2])
        if not 1<=month<=12: raise PublicDataError('annual_period')
        end=f'{year}-{month:02d}-{calendar.monthrange(year,month)[1]}'
        estimated=bool(re.search(r'\([EPF]\)',text,re.I)) or 'bgE' in cell['attrs'].get('class','')
        basis='CFS' if '연결' in text else 'OFS' if '별도' in text or '개별' in text else None
        if end in seen: raise PublicDataError('ambiguous_fiscal_period')
        seen.add(end)
        columns.append(None if estimated or end>as_of or end<START else {
            'year':year,'quarter':None,'frequency':'annual','period':str(year),'periodEnd':end,
            'fiscalMonth':month,'basis':basis,'currency':'KRW','status':'actual',
            'source':source(ticker),'observedAt':stamp,'shareBasis':'provider_unspecified'})
    found=set()
    for row in table:
        if not row or row[0]['tag']!='th': continue
        label=re.sub(r'\s+','',row[0]['text']); key=METRICS.get(label)
        if not key: continue
        if key in found or len(row)!=len(columns)+1: raise PublicDataError('annual_metric_schema')
        found.add(key)
        for record,cell in zip(columns,row[1:]):
            if record is None: continue
            if 'bgE' in cell['attrs'].get('class',''): raise PublicDataError('estimate_in_actual_column')
            value=_number(cell['attrs'].get('title',cell['text']))
            if value is not None and key not in ('eps','bps','commonShares'): value=round(value*1e8)
            record[key]=value
    if not {'eps','bps'}.issubset(found): raise PublicDataError('missing_per_share_labels')
    result=[r for r in columns if r and any(r.get(k) is not None for k in METRICS.values())]
    if any(r['basis'] is None for r in result): raise PublicDataError('accounting_basis_missing')
    return result

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None

def fetch(url):
    p=urlsplit(url)
    if p.scheme!='https' or p.hostname not in ('navercomp.wisereport.co.kr','fchart.stock.naver.com'):
        raise PublicDataError('invalid_source',fatal=True)
    req=Request(url,headers={'User-Agent':'Mozilla/5.0','Accept':'text/html,application/json,text/xml',
        'Referer':'https://navercomp.wisereport.co.kr/'})
    with build_opener(NoRedirect()).open(req,timeout=18) as res: data=res.read(2_000_001)
    if len(data)>2_000_000: raise PublicDataError('response_too_large')
    return data

def collect(root, *, max_seconds=1800, workers=16, interval=.3, limit=None, fetcher=fetch, now=None):
    root=Path(root); now=now or datetime.now(timezone.utc); stamp=now.isoformat()
    today=now.astimezone(timezone(timedelta(hours=9))).date().isoformat()
    tickers=[_ticker(c['ticker']) for c in _read(root/'config/market-universe.json',{})['companies']]
    if not tickers or len(set(tickers))!=len(tickers): raise ValueError('Invalid universe')
    path=root/'config/market-actuals.json'
    data=_read(path,{'schemaVersion':1,'bundles':{},'ledger':{}})
    previous_status=_read(root/'config/actuals-status.json',{})
    bundles,ledger=data['bundles'],data['ledger']
    for ticker,entry in ledger.items():
        if entry.get('annual',{}).get('status')=='ok' and not bundles.get(ticker,{}).get('annual'):
            entry['annual']['status']='no_data'
    def due(t,component):
        e=ledger.get(t,{}).get(component,{})
        return e.get('version')!=VERSION or e.get('date')!=today or e.get('status') not in ('ok','no_data')
    selected=sorted((t for t in tickers if any(due(t,c) for c in ('annual','prices','quote'))),
        key=lambda t:(t in ledger,ledger.get(t,{}).get('attemptedAt',''),t))
    if limit is not None: selected=selected[:limit]
    stop=Event(); lock=Lock(); next_time=[time.monotonic()]; deadline=time.monotonic()+max_seconds
    counts={'expectedCompanies':len(tickers),'attemptedCompanies':0,'updatedCompanies':0}
    def request(url):
        for attempt in range(2):
            with lock:
                delay=max(0,next_time[0]-time.monotonic())
                if stop.is_set() or time.monotonic()+delay>=deadline: raise PublicDataError('budget_exhausted')
                time.sleep(delay); next_time[0]=time.monotonic()+interval
            try: return fetcher(url)
            except HTTPError as e:
                code=e.code; e.close()
                if code in (401,403,429):
                    stop.set(); raise PublicDataError('access_blocked' if code!=429 else 'rate_limited',fatal=True)
                if code<500 or attempt: raise PublicDataError('http_error')
            except URLError as e:
                if re.search(r'\b(401|403|429)\b',str(e.reason)):
                    stop.set(); raise PublicDataError('access_blocked',fatal=True)
                if attempt: raise PublicDataError('network_error')
            except PublicDataError: raise
            except Exception:
                if attempt: raise PublicDataError('network_error')
    def one(t):
        result={}; checks={}; page=None
        for component in ('annual','prices','quote'):
            if not due(t,component): continue
            try:
                component_state='ok'
                if component=='annual':
                    page=request(source(t)['url']).decode('utf-8-sig')
                    identity=re.search(r'id="hd_cmp_cd"\s+value="([^"]+)"',page)
                    if not identity or identity[1]!=t: raise PublicDataError('ticker_mismatch')
                    enc=re.search(r"encparam:\s*'([^']+)'",page)
                    ident=re.search(r",\s*id:\s*'([^']+)'",page)
                    if not enc or not ident: raise PublicDataError('page_schema')
                    params={'cmp_cd':t,'fin_typ':0,'freq_typ':'Y','extY':1,'extQ':0,'encparam':enc[1],'id':ident[1]}
                    raw=request('https://navercomp.wisereport.co.kr/company/ajax/cF1001.aspx?'+urlencode(params))
                    annual=parse_actual_table(raw,t,today,stamp)
                    if annual: result['annual']=annual
                    else:
                        component_state='no_data'
                        if not bundles.get(t,{}).get('annual'): result['annual']=[]
                elif component=='prices':
                    months=(int(today[:4])-2021)*12+int(today[5:7])+12
                    raw=request('https://fchart.stock.naver.com/sise.nhn?'+urlencode({'symbol':t,'timeframe':'month','count':months,'requestType':0}))
                    result['prices']=parse_prices(raw,t,today)
                else:
                    if page is None: page=request(source(t)['url']).decode('utf-8-sig')
                    identity=re.search(r'id="hd_cmp_cd"\s+value="([^"]+)"',page)
                    if not identity or identity[1]!=t: raise PublicDataError('ticker_mismatch')
                    result['quote']=parse_quote_page(page,t,today,stamp)
                checks[component]={'status':component_state,'date':today,'observedAt':stamp,'version':VERSION}
            except PublicDataError as e:
                checks[component]={'status':'failed','code':e.code,'attemptedAt':stamp,'version':VERSION}
                if e.fatal or e.code=='budget_exhausted': break
            except Exception:
                checks[component]={'status':'failed','code':'parse_error','attemptedAt':stamp,'version':VERSION}
        return t,result,checks
    def checkpoint():
        stats={**counts,'annualCompanies':sum(bool(bundles.get(t,{}).get('annual')) for t in tickers),
          'priceCompanies':sum(bool(bundles.get(t,{}).get('prices')) for t in tickers),
          'bpsCompanies':sum(any(r.get('bps') is not None for r in bundles.get(t,{}).get('annual',[])) for t in tickers),
          'checkedCompanies':sum(t in ledger for t in tickers),
          'quoteCompanies':sum(bool(bundles.get(t,{}).get('quote')) for t in tickers),
          'noAnnualDataCompanies':sum(ledger.get(t,{}).get('annual',{}).get('status')=='no_data' for t in tickers),
          'pendingCompanies':sum(any(due(t,c) for c in ('annual','prices','quote')) for t in tickers)}
        data.update(asOf=today,observedAt=stamp,stats=stats)
        _write(path,data)
        _write(root/'config/actuals-status.json',{'status':'ok' if not stats['pendingCompanies'] else 'partial',
            'observedAt':stamp,'lastSuccessfulAt':stamp if counts['updatedCompanies'] else previous_status.get('lastSuccessfulAt'),
            'counts':stats,'source':{'label':'공시 실적·실제 주가 이력','url':'https://stock.naver.com/'},
            **({'execution':'github_actions','schedule':{'timezone':'Asia/Seoul','time':'03:37',
               'intervalHours':6,'enabled':os.environ.get('AUTO_UPDATE_ENABLED')!='false'}}
               if os.environ.get('GITHUB_ACTIONS')=='true' else {})})
        return stats
    queue=iter(selected); completed=0; failures=0
    with ThreadPoolExecutor(max_workers=max(1,min(16,workers))) as pool:
        futures=set()
        def submit():
            t=next(queue,None)
            if t is not None and not stop.is_set() and time.monotonic()<deadline: futures.add(pool.submit(one,t))
        for _ in range(max(1,min(16,workers))): submit()
        while futures:
            done,futures=wait(futures,return_when=FIRST_COMPLETED)
            for future in done:
                t,result,checks=future.result()
                if not checks: continue
                counts['attemptedCompanies']+=1; completed+=1
                entry=ledger.setdefault(t,{})
                entry.update(checks,attemptedAt=stamp)
                if result:
                    bundles.setdefault(t,{}).update(result,source=source(t),checkedAt=today)
                    counts['updatedCompanies']+=1; failures=0
                else: failures=failures+1 if any(c.get('status')=='failed' for c in checks.values()) else 0
                if failures>=5: stop.set()
                if completed%25==0: print(json.dumps(checkpoint()),flush=True)
                submit()
    return {**checkpoint(),'halted':stop.is_set()}

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__); p.add_argument('--root',type=Path,default=Path(__file__).resolve().parents[1])
    p.add_argument('--max-seconds',type=int,default=1800); p.add_argument('--limit',type=int); p.add_argument('--passes',type=int,default=1)
    a=p.parse_args()
    for _ in range(a.passes):
        result=collect(a.root,max_seconds=a.max_seconds,limit=a.limit); print(json.dumps(result),flush=True)
        if result.get('halted') or not result['pendingCompanies'] or not result['updatedCompanies']: break
