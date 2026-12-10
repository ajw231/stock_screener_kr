"""Verified annual product and segment shares from an issuer's DART annual report.

Amounts must reconcile to that fiscal year's reported external sales on the same
accounting basis. A percent-only table needs an explicit whole-company denominator.
Ambiguous, partial or contradictory tables do not become chart data.
"""
from collections import defaultdict
import re
import unicodedata
from report_details import compact, filing_period, provenance, table_grid, tag, text
from refresh_dart import _finite, _number

VERSION = 3
UNITS = {'원': 1, '천원': 1000, '백만원': 10**6, '억원': 10**8, '십억원': 10**9, '조원': 10**12}
PRODUCT = r'^(?:주요)?(?:품목(?:명|군)?|제품(?:명|군|별|구분)?|제품및서비스|제품[·/ㆍ](?:상품|서비스)|상품명|서비스명|매출품목|대표제품)$'
DIVISION = r'^(?:주요)?(?:사업부(?:문|별)?|사업부문별|사업분야|부문(?:명|별)?|영업부문|사업구분|보고부문)$'
TOTAL = {'계', '합계', '총계', '총합계', '전체', '전체합계', '매출합계', '매출액합계', '합산'}
SUB = {'소계', '부분합계', '부문합계'}
GEO = {'수출', '내수', '국내', '해외', '국외'}
NUMBER = r'[+-]?(?:\d[\d,]*(?:\.\d+)?|\.\d+)'
REVENUE = re.compile(r'매출|영업수익|외부고객|고객과의계약')
INTERNAL = re.compile(r'부문(?:간|내부)(?:매출|수익|거래)|내부(?:거래|매출|수익)|연결조정')
EXTERNAL = re.compile(r'외부(?:고객|매출|수익)|대외매출')
DESCRIPTION = re.compile(r'용도|주요내용|사업내용|주요사업|제품설명|주요서비스|주요제품|주요품목')

# A whole label made of accounting/transaction terms carries no product identity.
# Match the *whole* normalized label; "반도체 제품매출" and "기타 도로안전시설"
# retain their specific words. Amounts from uninformative lines still count in 기타.
_ANONYMOUS_TOKENS = (
    r'기타|그밖의|그외|기타의|기타부문|나머지|그외의|그밖에|및|또는|이나|나|등|와|과|과의|의|그|및그|이외의|외|'
    r'제품|상품|상제품|재화|반제품|원재료|부품|제작품|완제품|용역|서비스|제조|제작|설치|공급|제공|인도|이전|판매|'
    r'일시불|할부|일반|관련|국내|국외|해외|내수|수출|직접|간접|'
    r'매출액|매출|영업수익|수익|수입액|수입|사업부문|사업부|부문|부문별|사업|금액|'
    r'고객에게|고객과|고객|계약에서|계약|생기는|인식하는|이전하는|이전되는|하는|되는|한|'
    r'한시점에|일정기간동안|기간에걸쳐|기간에따라|기타판매|으로인한|로인한|에따른|'
    r'으로부터|로부터|으로|로|에서|에게|인한|따른|에|을|를|이|은|는'
).split('|')
_TOKEN_START = defaultdict(list)
for _word in _ANONYMOUS_TOKENS:
    _TOKEN_START[_word[0]].append(_word)


def _whole_generic(key):
    # Multiple Korean endings can parse the same string. Memoized positions
    # keep the runtime bounded for long labels that end in a specific product.
    reachable={0}
    for i,char in enumerate(key):
        if i in reachable:
            reachable.update(i+len(w) for w in _TOKEN_START.get(char,()) if key.startswith(w,i))
    return len(key) in reachable
_OTHER_DISCLOSURE = {
    'other','others','otherrevenue','otherrevenues','otherproductsandservices',
    'allothersegments','allotherproductsandservices','services','products','salesofgoods',
    '기타등','조정항목','재분류된항목','재분류항목','반품추정매출','반품추정매출액',
    '지분법손익','지분법이익','지분법손실','부문기타','미분류','분류되지않은항목','별도표시되지않는항목'
}


def clean_segment_names(segments):
    """Return named items plus exact residual, or [] if there is no named revenue."""
    if not isinstance(segments,list):
        return []
    named,others,seen=[],[],set()
    for item in segments:
        if not isinstance(item,dict) or not isinstance(item.get('name'),str) or not _finite(item.get('revenue')) or item['revenue']<0:
            return []
        key=re.sub(r'[\s\[\]{}()（）,._/·ㆍ＆&;:＋+|~\-]', '',unicodedata.normalize('NFKC',item['name'])).casefold()
        if not key:
            return []
        if key in _OTHER_DISCLOSURE or _whole_generic(key):
            others.append(item['revenue'])
        else:
            if key in seen:
                return []
            seen.add(key)
            named.append(item)
    if not any(item['revenue']>0 for item in named):
        return []
    return named+([{'name':'기타','revenue':sum(others)}] if others else [])


def _tables(root):
    """Section-scoped captions/units. Avoid walking the many cells of unrelated tables."""
    def walk(parent, title='', context=None):
        context = [] if context is None else context
        children = list(parent)
        for index, child in enumerate(children):
            typ = tag(child)
            if typ in {'TITLE', 'SUBTITLE'}:
                title = (title + ' ' + text(child))[-600:]
                context.clear()
            elif typ in {'P','PC','TU','CAPTION'}:
                if any(tag(node) == 'TABLE' for node in child.iter()):
                    yield from walk(child, title, list(context))
                else:
                    value=text(child)[:1200]
                    if re.search(r'다음과\s*같|아래와\s*같|다음\s*표|아래\s*표',value):
                        context.clear()
                    context.append(value)
                    del context[:-5]
            elif typ == 'TABLE':
                # DART often prints the units in a one-cell layout table.
                rows = []
                for node in child.iter():
                    if tag(node) == 'TR':
                        rows.append(node)
                        if len(rows) > 300:
                            break
                if 1 < len(rows) <= 3:
                    caption=text(child)
                    if len(caption)<=280 and '단위' in caption and not any(_num(text(c)) is not None for tr in rows for c in tr if tag(c) in {'TH','TD','TE'}):
                        context.append(caption)
                        del context[:-5]
                        continue
                if len(rows) == 1:
                    caption = text(child)
                    if len(caption) < 180:
                        context.append(caption)
                        del context[:-5]
                elif 1 < len(rows) <= 300:
                    notes = []
                    for nxt in children[index+1:index+4]:
                        if tag(nxt) not in {'P','PC','TABLE'}:
                            break
                        if tag(nxt) == 'TABLE' and sum(tag(r)=='TR' for r in nxt.iter())>2:
                            break
                        v = text(nxt)
                        if (len(v)>550 or not re.match(r'^(?:※|[(（]?주\s*\d*\s*[).:：）])',v)
                            or re.search(r'다음과\s*같|아래와\s*같|다음\s*표|아래\s*표',v)):
                            break
                        notes.append(v)
                    yield child, title, ' '.join(context+notes)
                    context.clear()
            elif typ.startswith('SECTION'):
                yield from walk(child, title, [])
            else:
                yield from walk(child, title, context)
    yield from walk(root)


def _num(value, *, percent=False):
    v = compact(value).replace('−', '-').replace('％', '%')
    if v in {'-', '–', '—'}:
        return 0  # source's dash on a named line, checked against the total
    if percent:
        return _number(v.rstrip('%')) if re.fullmatch(NUMBER + '%?', v) else None
    combined = re.fullmatch('(' + NUMBER + r')\((' + NUMBER + r')%\)', v)
    return _number(combined[1]) if combined else _number(v)


def _fiscal_columns(header, year):
    """Current-year standalone tables, explicit years, and common 제N기 two-tier headings."""
    ordinals = [int(v) for h in header for v in re.findall(r'제(\d+)기', h)]
    dated = any(re.search(r'20\d{2}|제\d+기|전기|전년|당기', h) for h in header)
    def matches(h):
        if re.search(r'전기|전년|분기|반기|개월|누적', h):
            return False
        yrs = set(re.findall(r'20\d{2}', h))
        if yrs:
            return yrs == {str(year)}
        ords = set(map(int, re.findall(r'제(\d+)기', h)))
        if ords:
            return ords == {max(ordinals)}
        return not dated or '당기' in h
    return matches


def _grid_header(table):
    grid=table_grid(table)
    if not grid:
        return [],[], ''
    meta=[]
    while grid and len(grid[0])>1:
        nonempty=list(dict.fromkeys(v for v in grid[0] if v.strip()))
        if len(nonempty)!=1 or not re.search(r'단위|제\s*\d+\s*기|20\d{2}[년.\-]|당기|전기|매출현황|매출실적',nonempty[0]):
            break
        meta.append(nonempty[0])
        grid=grid[1:]
    if not grid:
        return [],[], ''
    # Full-width caption rows may also be physically inside THEAD.
    physical_headers=[tr for sec in table if tag(sec)=='THEAD' for tr in sec if tag(tr)=='TR']
    n=sum(not (len(list(tr))==1 and text(tr) in meta) for tr in physical_headers)
    if n == 0:
        for i, row in enumerate(grid[:10]):
            if i and any(_num(v) is not None or re.fullmatch(NUMBER+'%', compact(v)) for v in row[1:]):
                # A second header sometimes contains numeric years alone.
                if all(not v.strip() or re.fullmatch(r'20\d{2}(?:년)?|당기|전기|전전기', compact(v)) for v in row[1:]):
                    continue
                n = i
                break
    if not 0 < n < len(grid):
        return grid[0],grid[1:],' '.join(meta)  # descriptive table with no numeric cells
    return [' '.join(dict.fromkeys(r[i] for r in grid[:n] if r[i])) for i in range(len(grid[0]))], grid[n:],' '.join(meta)


def _unit(scope):
    goods = re.findall(r'단위[:：]?\(?[\[\s]*(십억원|백만원|천원|억원|조원|원)', scope)
    return UNITS[goods[0]] if len(set(goods)) == 1 else None


def _accounting_basis(scope):
    c = bool(re.search(r'연결(?:기준|재무|매출|회사|실적)|연결대상(?:회사|법인)|연결기업|\(연결\)', scope))
    o = bool(re.search(r'(?:별도|개별)(?:기준|재무|매출|실적)|지배회사단독|\((?:별도|개별)\)', scope))
    return 'mixed' if c and o else 'CFS' if c else 'OFS' if o else None


def _annual_revenue(financials, period, basis):
    vals = {r['revenue'] for r in financials if r.get('frequency') == 'annual'
            and r.get('year') == period['year'] and r.get('periodEnd', period['periodEnd']) == period['periodEnd']
            and r.get('basis') == basis and r.get('currency') == 'KRW' and r.get('status') == 'actual'
            and _finite(r.get('revenue')) and r['revenue'] > 0}
    return next(iter(vals)) if len(vals) == 1 else None


def _matches_amount(a, b, unit, n):
    # Maximum legitimate absolute discrepancy from rounding units on n lines.
    return b is not None and abs(a-b) <= min(b*0.001, max(1, unit*(n+1)))


def _col_dimensions(hs, scope):
    out = {}
    for i, h in enumerate(hs):
        if re.fullmatch(PRODUCT, h):
            out.setdefault('product', i)
        if re.fullmatch(DIVISION, h):
            out.setdefault('division', i)
    if not out:
        i = next((i for i,h in enumerate(hs) if h == '구분'), None)
        if i is not None and not re.search(r'지역별|고객별|유형별|매출유형', scope):
            if re.search(r'제품별|품목별|제품및서비스별', scope):
                out['product'] = i
            elif re.search(r'부문별|사업부별', scope):
                out['division'] = i
    return out


def _segments(rows, hs, dim_col, amount_col, *, scale, pct, side_col=None):
    # Take the total line instead of domestic/export components when both exist.
    groups, totals, descriptions = defaultdict(list), [], defaultdict(list)
    geography = any(any(compact(v) in GEO for v in r[:amount_col]) for r in rows)
    type_col = next((i for i,h in enumerate(hs[:amount_col]) if h=='매출유형'), None)
    for row in rows:
        name = re.sub(r'\s+', ' ', row[dim_col]).strip()
        key = compact(name)
        amount = _num(row[amount_col], percent=pct)
        if amount is None and re.match(r'^(?:※|[(（]?주\s*\d*\s*[).:：）])',row[0].strip()):
            continue
        if key in {'','-','—'} and amount == 0:
            continue
        if key in {'','-','—'} and type_col is not None:
            label = row[type_col].strip()
            if label and compact(label) not in SUB|TOTAL:
                name, key = label, compact(label)
        geo = [compact(v) for v in row[:amount_col] if compact(v) in GEO]
        before = [compact(v) for v in row[:amount_col]]
        if key in TOTAL or (key in SUB and before[0] in TOTAL):
            if amount is not None and not geo and not any(v in SUB for v in before):
                totals.append(amount*scale)
            continue
        if key in SUB:
            continue
        if not key or len(name)>160 or re.search(r'조정|내부거래|부문간|연결제거|중단사업', key) or key in GEO:
            return None
        if amount is None or amount < 0:
            return None
        side = compact(row[side_col]) if side_col is not None and side_col < amount_col else ''
        if side in TOTAL | SUB:
            continue  # omit an explicitly labeled subtotal, not a new product
        subtotal = any(v in TOTAL | SUB for v in before[dim_col+1:])
        if geography and not geo and not subtotal and not side:
            return None
        typ = compact(row[type_col]) if type_col is not None else ''
        groups[(name, side, typ)].append(('total' if subtotal else geo[0] if geo else 'detail', amount*scale))
        for ci, h in enumerate(hs):
            # Describe a division using its published lines of business/products or a product using its use.
            if ci == dim_col or not (DESCRIPTION.search(h) or (side_col is not None and ci == side_col and re.fullmatch(PRODUCT,h))):
                continue
            v = row[ci].strip()
            if v and len(v)<=180 and compact(v) not in TOTAL|SUB|GEO|{'-'} and v != name and v not in descriptions[name]:
                descriptions[name].append(v)
    if not groups or len(groups)>180:
        return None
    amounts = defaultdict(lambda: 0)
    for (label, _, _), entries in groups.items():
        types = [typ for typ,_ in entries]
        if len(types) != len(set(types)):
            return None
        vals = dict(entries)
        if 'total' in vals:
            if len(vals)>1 and abs(sum(v for k,v in entries if k!='total') - vals['total']) > scale*len(vals):
                return None
            amounts[label] += vals['total']
        elif 'detail' in vals and len(vals) == 1:
            amounts[label] += vals['detail']
        elif set(vals) in ({'국내','해외'}, {'내수','수출'}, {'국내','국외'}):
            amounts[label] += sum(vals.values())
        else:
            return None
    if len(set(totals))>1 or len(amounts)>100 or len({compact(n) for n in amounts}) != len(amounts):
        return None
    return ([{'name': n, 'revenue': a, **({'description': ' · '.join(descriptions[n][:4])[:380]} if descriptions[n] else {})}
             for n,a in amounts.items()], totals)


def _verify(segments, totals, *, expect, scale, pct, scope, explicit_basis, basis):
    total = sum(s['revenue'] for s in segments)
    if not total > 0 or explicit_basis and explicit_basis != basis:
        return False
    if pct:
        whole = re.search(r'전사(?:전체)?(?:매출|기준)|전체매출(?:액)?대비|(?:총|연결|별도)매출액대비|회사전체매출|회사전체기준', scope)
        # Require the issuer-wide denominator and explicit basis for shares only.
        return bool(whole and explicit_basis == basis and totals and abs(totals[0]-100)<0.001 and abs(total-100)<0.051)
    return _matches_amount(total,expect,scale,len(segments)) and (not totals or _matches_amount(total,totals[0],scale,len(segments)))


def _make(filing, basis, dim, segments, pct):
    p, src = filing['period'], provenance(filing)
    return {'year':p['year'],'periodEnd':p['periodEnd'],'periodType':'annual','basis':basis,'dimension':dim,
            **({'unit':'percent'} if pct else {'unit':'KRW','currency':'KRW'}),
            'totalRevenue':100 if pct else sum(s['revenue'] for s in segments),
            'segments':segments,'sourceUrl':src['url'],'sourceLabel':src['label'],'filingId':src['filingId'],
            'publishedAt':src.get('publishedAt'),'status':'verified','measure':'externalRevenue'}


def _horizontal(rows, columns, ctx, basis, actual, filing):
    # IFRS notes often put the segment names in columns, not in rows. Only the
    # explicitly external-sales line for the current accounting period qualifies.
    hs=[compact(h) for h in columns]
    product=bool(re.search(r'품목별|제품별|제품과서비스별|제품및서비스별',ctx))
    if not (product or re.search(r'영업부문|부문별|보고부문|사업부문',ctx)) or re.search(r'전기말|전년|\(전기\)|<전기>|\[전기\]|전기\s*\(?단위|전기[^가-힣]*$',ctx):
        return
    if not re.search(r'당기|'+str(filing['period']['year'])+'년',ctx):
        return
    scale = _unit(ctx)
    if not scale:
        return
    if any(re.search(r'전기|전년|당기|20\d{2}|제\d+기',h) for h in hs[1:]):
        return
    for r in rows:
        is_sales = re.fullmatch(r'수익\(매출액\)|매출액|매출|수익|영업수익|고객과의계약에서생기는수익',compact(r[0]))
        is_external=EXTERNAL.search(compact(r[0])) and re.search(r'매출(?:액)?|수익',compact(r[0])) and not re.search(r'채권|자산|부채',compact(r[0]))
        if not (is_external or product and is_sales):
            continue
        seg,totals = [], []
        for i,h in enumerate(hs[1:],1):
            amount = _num(r[i])
            if amount is None or amount<0 or not h:
                break
            if h in TOTAL|{'부문합계','제품합계','품목합계'}:
                totals.append(amount*scale)
            elif re.search(r'내부|조정|제거',h):
                if amount:
                    break
            elif re.search(r'소계|비율|비중|자산|부채|영업이익',h):
                break
            else:
                seg.append({'name':columns[i].strip(),'revenue':amount*scale})
        else:
            if seg and len({s['name'] for s in seg}) == len(seg) and _verify(seg,totals,expect=actual,scale=scale,pct=False,scope=ctx,explicit_basis=_accounting_basis(ctx),basis=basis):
                yield _make(filing,basis,'product' if product else 'division',seg,False)


def extract_annual_mix(document, filing, financials, basis):
    p = filing.get('period',{})
    annual = filing_period(filing.get('report_nm',''), p.get('fiscalMonth',12))
    if (not annual or annual['quarter']!=4 or p.get('quarter')!=4 or p.get('periodEnd')!=annual['periodEnd']
        or p.get('year')!=annual['year'] or p['year']<2021 or basis not in {'CFS','OFS'}
        or not re.fullmatch(r'\d{14}', str(filing.get('rcept_no','')))):
        return []
    actual = _annual_revenue(financials,p,basis)
    found = defaultdict(list)
    for table,title,caption in _tables(document):
        title, caption = compact(title), compact(caption)
        first = ' '.join(text(r) for r in list(_first_rows(table,4)))
        lead = compact(title+caption+' '+first)
        if not re.search(r'제품|품목|부문|주요상품',lead) or not REVENUE.search(lead):
            continue
        if re.search(r'매입|원재료구매|설비투자|생산능력|자산부채|시장점유율|예상매출|추정매출', first):
            continue
        columns,rows,meta=_grid_header(table)
        caption=caption+' '+compact(meta)
        if not columns:
            continue
        hs = [compact(h) for h in columns]
        ctx = title+' '+caption+' '+' '.join(hs)
        if re.search(r'USD|달러|백만엔|CNY|천유로|지역별|고객별|거래처별',ctx,re.I):
            continue
        for row in _horizontal(rows,columns,ctx,basis,actual,filing):
            # A detailed issuer-wide product note supplies more useful labels than
            # e.g. "DRAM, NAND Flash 등 = 100%" in the business summary.
            found[row['dimension']].append((4 if row['dimension']=='product' and len(row['segments'])>1 else 3,row))
        dims = _col_dimensions(hs,ctx)
        if not dims:
            continue
        explicit_basis = _accounting_basis(ctx)
        if explicit_basis and explicit_basis != basis:
            continue
        # Do not take a comparative-only unlabeled table as today's percentage split.
        if re.search(r'(?:\(전기\)|\[전기\]|<전기>|전기기준)',caption) and not re.search(r'당기|'+str(p['year']),''.join(hs)):
            continue
        year_in_caption = {int(y) for y in re.findall(r'(20\d{2})년',caption)}
        if year_in_caption and p['year'] not in year_in_caption and not re.search(r'당기|'+str(p['year']),''.join(hs)):
            continue
        is_current = _fiscal_columns(hs,p['year'])
        scale = _unit(ctx)
        for i,h in enumerate(hs):
            if not is_current(h):
                continue
            pct = bool(re.search(r'비율|비중|구성비|%',h)) and not bool(re.search(r'매출액\(.*(?:비율|비중|%)',h))
            if not pct and not (scale and (REVENUE.search(h) or re.search(r'금액|제\d+기|20\d{2}|당기',h) and REVENUE.search(ctx))):
                continue
            if re.search(r'이익|매입|원가|자산|증감|증가율|성장률|내수|수출|내부|조정|생산',h):
                continue
            if pct and not REVENUE.search(ctx):
                continue
            # A table with intersegment sales is usable only at a specifically
            # identified external-sales column, or when explicitly net of them.
            if INTERNAL.search(ctx) and not EXTERNAL.search(h) and not re.search(r'내부거래(?:를)?(?:제외|제거)(?:한|후)',ctx):
                continue
            for dim,idx in dims.items():
                if idx>=i:
                    continue
                side = dims.get('division' if dim=='product' else 'product')
                parsed = _segments(rows,hs,idx,i,scale=1 if pct else scale,pct=pct,side_col=side)
                if not parsed:
                    continue
                segments, totals = parsed
                if _verify(segments,totals,expect=actual,scale=scale,pct=pct,scope=ctx,explicit_basis=explicit_basis,basis=basis):
                    priority = (3 if re.search(r'주요제품|제품및서비스',title+caption) else 2 if dims.get('product') is not None else 1) if dim=='product' else (3 if EXTERNAL.search(h) else 2)
                    found[dim].append((priority,_make(filing,basis,dim,segments,pct)))
    result=[]
    for dim, candidates in found.items():
        # Independently reconciled amount columns take priority over rounded percentages.
        cleaned=[]
        for priority,r in candidates:
            items=clean_segment_names(r['segments'])
            if items:
                cleaned.append((priority,{**r,'segments':items}))
        candidates=cleaned
        if not candidates:
            continue
        currency = [pair for pair in candidates if pair[1]['unit']=='KRW']
        candidates = currency or candidates
        best = max(priority for priority,_ in candidates)
        candidates = [r for priority,r in candidates if priority==best]
        sig = lambda r: tuple(sorted((compact(s['name']),s['revenue']) for s in r['segments']))
        if len({sig(r) for r in candidates})==1:
            result.append(max(candidates,key=lambda r: sum(bool(s.get('description')) for s in r['segments'])))
    return result


def _first_rows(table,n):
    for node in table.iter():
        if tag(node)=='TR':
            yield node
            n-=1
            if not n:
                break


def extract_business_divisions(document, filing):
    """Read explicit division-to-activity/product mappings independently of sales.

    No allocation of a company's revenue is implied by a products/activities
    table. Never create organizational divisions out of product labels alone.
    """
    p = filing.get('period',{})
    period = filing_period(filing.get('report_nm',''),p.get('fiscalMonth',12))
    if not period or period['quarter']!=4 or p.get('quarter')!=4 or period['periodEnd']!=p.get('periodEnd') or period['year']!=p.get('year') or p['year']<2021 or not re.fullmatch(r'\d{14}',str(filing.get('rcept_no',''))):
        return None
    candidates=[]
    for node,title,caption in _tables(document):
        section, caption = compact(title),compact(caption)
        if not re.search(r'사업의개요|사업개요|사업의내용|주요(?:제품|상품|서비스)|부문정보|영업부문|사업부문',section+caption):
            continue
        if re.search(r'전기사업연도|전년(?:도)?기준|\(전기\)|중단사업|사업양도|원재료|매입실적|단가변동|설비투자|연구개발',caption+section):
            continue
        caption_years = {int(v) for v in re.findall(r'(20\d{2})년',caption)}
        if caption_years and p['year'] not in caption_years:
            continue
        sample = compact(' '.join(text(r) for r in _first_rows(node,4)))
        if not re.search(r'부문|사업부|사업분야',sample+caption):
            continue
        h,rows,meta=_grid_header(node)
        if not h:
            continue
        caption=caption+' '+compact(meta)
        hs=[compact(k) for k in h]
        di=next((i for i,k in enumerate(hs) if re.fullmatch(DIVISION,k)),None)
        if di is None and re.search(r'사업부문별|영업부문별|사업부별',caption):
            di=next((i for i,k in enumerate(hs) if k=='구분'),None)
        if di is None:
            continue
        activity=[i for i,k in enumerate(hs) if i!=di and re.fullmatch(r'(?:주요)?(?:사업(?:의)?내용|사업영역|영업활동|영위사업|사업개요|사업활동|사업|서비스내용)|주요내용',k)]
        product=[i for i,k in enumerate(hs) if i!=di and (re.fullmatch(PRODUCT,k) or re.fullmatch(r'(?:주요|주력|대표)?(?:생산)?제품(?:등|내용|및서비스|및상품|\(서비스\))?|주요사업제품|주요생산품목',k))]
        use=[i for i,k in enumerate(hs) if i!=di and re.fullmatch(r'(?:구체적|주요)?용도|제품설명',k)]
        if not activity and not product and not use:
            continue
        current = _fiscal_columns(hs,p['year'])
        sales = [i for i,k in enumerate(hs) if current(k) and re.search(r'매출액|외부고객수익',k) and not re.search(r'구성비|비율|비중',k)]
        divisions={}
        for row in rows:
            name=row[di].strip()
            if not name or len(name)>70 or compact(name) in TOTAL|SUB|GEO|{'-','기타조정'} or re.search(r'연결조정|중단사업|내부거래|부문간제거',compact(name)):
                continue
            if len(sales)==1 and _num(row[sales[0]]) == 0:
                continue
            values=[]
            for i in activity+product+use:
                v=' '.join(row[i].split())
                if not v or len(v)>500 or v==name or compact(v) in TOTAL|SUB|GEO|{'-','해당없음','사업내용','주요제품'} or _num(v) is not None:
                    continue
                if v not in values:
                    values.append(v)
            if not values:
                continue
            line=' · '.join(values)
            lines=divisions.setdefault(name,[])
            if line not in lines:
                lines.append(line)
        if not divisions or len(divisions)>50:
            continue
        def concise(lines):
            s=' / '.join(lines)
            return s if len(s)<=440 else s[:436]+' …'
        rank=4 if activity and re.search(r'사업의개요|사업개요|사업부문별',section+caption) else 3 if activity else 2 if product else 1
        items=[{'name':name,'description':concise(lines)} for name,lines in divisions.items()]
        candidates.append((rank,len(items),items,_accounting_basis(caption+' '+section)))
    if not candidates:
        return None
    # Keep a single coherent taxonomy rather than mixing subsidiaries, operating
    # segments, and previous classifications mentioned in other report tables.
    best=max((rank,count) for rank,count,_,_ in candidates)
    chosen=[(items,b) for rank,count,items,b in candidates if (rank,count)==best]
    if len({tuple(sorted(compact(i['name']) for i in items)) for items,_ in chosen})!=1:
        return None
    items,b=max(chosen,key=lambda x:sum(len(i['description']) for i in x[0]))
    src=provenance(filing)
    return {'year':p['year'],'periodEnd':p['periodEnd'],'sourceUrl':src['url'],'filingId':src['filingId'],
            'sourceLabel':src['label'],'publishedAt':src.get('publishedAt'),'items':items,
            **({'basis':b} if b in {'CFS','OFS'} else {})}
