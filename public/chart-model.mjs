const finite = n => typeof n === 'number' && Number.isFinite(n);
const safe = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const format = (v, digits=1) => finite(v) ? v.toLocaleString('ko-KR',{maximumFractionDigits:digits}) : '—';

// One amount unit per company, shared by KPIs, charts, tables and CSV exports.
export function amountUnit(snapshot) {
  const rows = (snapshot?.financials || []).filter(r=>r.status==='actual');
  const annual = rows.filter(r => r.frequency !== 'quarterly' && finite(r.revenue));
  return annual.some(r => r.revenue > 1e13)
    ? {divisor:1e12,label:'조원',digits:2}
    : {divisor:1e9,label:'십억원',digits:1};
}

export function niceScale(values, {minimumStep=0.1}={}) {
  const numbers=values.filter(finite);
  const min=Math.min(0,...numbers), max=Math.max(0,...numbers);
  if(min===max) return {min:0,max:1,step:0.25,ticks:[0,.25,.5,.75,1]};
  const raw=(max-min)/4, power=10**Math.floor(Math.log10(raw));
  let step=Math.max(minimumStep,max-min>=10?10:0,[1,2,5,10].find(n=>n*power>=raw)*power);
  let low=Math.floor(min/step)*step, high=Math.ceil(max/step)*step;
  // Use pleasant decimal ticks, including on the independent percentage axis.
  const clean=n=>Number(n.toPrecision(12));
  const ticks=[];
  for(let v=low;v<=high+step/100;v+=step)ticks.push(clean(v));
  return {min:clean(low),max:clean(high),step:clean(step),ticks};
}

export function financialChart(rows, barKey, lineKey, {unit={divisor:1e9,label:'십억원',digits:1},id='financial',lineUnit='%',lineName='',barName=''}={}) {
  rows=rows.filter(row=>row.status==='actual');
  if(!rows.some(r=>finite(r[barKey])||finite(r[lineKey])))return '<div class="empty"><strong>표시할 데이터가 없습니다</strong><span>해당 항목의 공개 자료가 없습니다.</span></div>';
  const w=480,h=245,top=24,bottom=35,ph=h-top-bottom;
  const bars=rows.map(r=>finite(r[barKey])?r[barKey]/unit.divisor:null), lines=rows.map(r=>r[lineKey]);
  const br=niceScale(bars),lr=niceScale(lines),hasLines=lines.some(finite);
  const gutter=scale=>14+9*Math.max(...scale.ticks.map(v=>format(v,2).length));
  const left=Math.max(64,gutter(br)),right=hasLines?Math.max(53,gutter(lr)):24,pw=w-left-right;
  const y=(v,r)=>top+ph-(v-r.min)/(r.max-r.min)*ph,x=i=>left+pw*(i+.5)/rows.length;
  const text=(tx,ty,v,anchor='end')=>`<text x="${tx}" y="${ty}" text-anchor="${anchor}">${safe(v)}</text>`;
  let svg=`<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${safe(barName+' · '+lineName)}"><title>${safe(barName)} · 확정 실적. ${safe(lineName)} · 실제 실적 비율.</title>`;
  for(const value of br.ticks){const py=y(value,br);svg+=`<line x1="${left}" x2="${w-right}" y1="${py}" y2="${py}" stroke="#e8edf5"/>`+text(left-9,py+4,format(value,2));}
  if(hasLines)for(const value of lr.ticks)svg+=text(w-right+9,y(value,lr)+4,format(value,2),'start');
  svg+=text(left,12,unit.label,'start');if(hasLines)svg+=text(w-right,12,lineUnit);
  const bw=Math.min(32,pw/rows.length*.57);
  const yoyDetail = i => {
    if (lineKey !== 'revenueYoy' || !finite(lines[i]) || !finite(rows[i].previousRevenue)) return '';
    const prior = format(rows[i].previousRevenue / unit.divisor, unit.digits);
    return ` · 전년 동기 ${prior}${safe(unit.label)} · YoY ${lines[i] > 0 ? '+' : ''}${format(lines[i],1)}%`;
  };
  bars.forEach((v,i)=>{if(!finite(v))return;svg+=`<rect data-status="actual" x="${x(i)-bw/2}" y="${Math.min(y(0,br),y(v,br))}" width="${bw}" height="${Math.abs(y(0,br)-y(v,br))}" rx="3" fill="#3976ee"><title>${safe(rows[i].label)} ${safe(barName)} ${format(v,unit.digits)}${unit.label}${yoyDetail(i)}</title></rect>`;});
  // Missing observations always break the line.
  lines.forEach((v,i)=>{if(!finite(v))return;if(i&&finite(lines[i-1])){svg+=`<path data-status="actual" d="M${x(i-1)} ${y(lines[i-1],lr)}L${x(i)} ${y(v,lr)}" fill="none" stroke="#d57516" stroke-width="2.4"/>`;}svg+=`<circle cx="${x(i)}" cy="${y(v,lr)}" r="3.2" fill="#d57516" stroke="#d57516" stroke-width="1.5"><title>${safe(rows[i].label+' '+lineName)} ${format(v,1)}${safe(lineUnit)}</title></circle>`;});
  rows.forEach((r,i)=>{if(rows.length<=8 || (rows.length-1-i)%2===0)svg+=text(x(i),h-10,r.label,'middle');});
  return svg+'</svg>';
}

export function companyLogo(company) {
  const ticker=company?.ticker || '';
  const placeholder='<svg class="logo-placeholder" viewBox="0 0 32 32" aria-label="기업 로고 미제공"><path d="M7 28V8l12-4v24M19 13h6v15M4 28h24M11 11h3m-3 5h3m-3 5h3m7-4h1m-1 5h1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  if(!/^[0-9A-Z]{6}$/.test(ticker))return placeholder;
  return `<img class="company-logo" src="https://ssl.pstatic.net/imgstock/fn/real/logo/stock/Stock${ticker}.svg" alt="${safe(company.name)} 로고" loading="lazy" referrerpolicy="no-referrer">`+placeholder;
}
