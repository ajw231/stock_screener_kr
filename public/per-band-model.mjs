import { niceScale } from './chart-model.mjs';
const finite=value=>typeof value==='number' && Number.isFinite(value);
const safe=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=value=>value.toLocaleString('ko-KR',{maximumFractionDigits:2});

export function renderPerBand(band,{view='ratio'}={}) {
  const metric=band?.metric==='bps'?'bps':'eps',name=metric==='bps'?'PBR':'PER';
  if(band?.status!=='ok' || band.method!=='annual_actual')return '<div class="empty"><strong>실적 기준 '+name+' 자료 없음</strong><span>'+safe(band?.reason || '실제 주당지표와 주가를 확인하는 중입니다.')+'</span></div>';
  const rows=(band.points||[]).filter(row=>/^\d{4}-\d{2}-\d{2}$/.test(row.date)&&Number.isFinite(Date.parse(row.date))).sort((a,b)=>a.date.localeCompare(b.date));
  if(!rows.length)return '';
  const ratio=view!=='band',colors=['#91a5ba','#6b9fbe','#3275ad','#b78949','#ad6573'];
  const valid=row=>finite(row[metric])&&row[metric]>0;
  const series=ratio ? [{label:name,color:metric==='bps'?'#158478':'#246ab5',values:rows.map(r=>valid(r)?r.ratio:null)}] :
    [...(band.multiples||[]).map((m,i)=>({label:num(m)+'배',color:colors[i%5],values:rows.map(r=>valid(r)?r.values?.[i]:null)})),
      {label:'주가',color:'#172b45',values:rows.map(r=>r.price)}];
  const values=series.flatMap(s=>s.values).filter(finite);
  if(ratio&&finite(band.current))values.push(band.current);
  if(!values.length)return '';
  const axis=niceScale(values,{minimumStep:ratio?.01:10});
  const w=660,h=280,l=Math.max(65,13+9*Math.max(...axis.ticks.map(t=>num(t).length))),r=22,t=20,b=32,pw=w-l-r,ph=h-t-b;
  const start=Date.parse(band.from||'2021-01-01'),end=Math.max(Date.parse(band.to||rows.at(-1).date),start+86400000);
  const x=date=>l+(Date.parse(date)-start)/(end-start)*pw,y=value=>t+ph-(value-axis.min)/(axis.max-axis.min)*ph;
  let svg='<svg viewBox="0 0 '+w+' '+h+'" role="img" aria-label="2021년부터 실적 기준 '+name+' '+(ratio?'배수 추이':'가격 밴드')+'"><title>'+safe(band.note)+'</title><text x="'+l+'" y="12">'+(ratio?'배':'원')+'</text>';
  for(const tick of axis.ticks)svg+='<line x1="'+l+'" x2="'+(w-r)+'" y1="'+y(tick)+'" y2="'+y(tick)+'" stroke="#e7ebef"/><text x="'+(l-9)+'" y="'+(y(tick)+4)+'" text-anchor="end">'+num(tick)+'</text>';
  for(let year=2021;year<=Number((band.to||rows.at(-1).date).slice(0,4));year++){
    const date=year+'-01-01';if(Date.parse(date)>end)continue;
    svg+='<text x="'+x(date)+'" y="'+(h-8)+'" text-anchor="middle">'+year+'</text>';
  }
  for(const seriesRow of series){
    let segment=[],last=null;
    const flush=()=>{if(segment.length>1)svg+='<polyline data-series="'+safe(seriesRow.label)+'" fill="none" stroke="'+seriesRow.color+'" stroke-width="'+(ratio||seriesRow.label==='주가'?2.6:1.3)+'" points="'+segment.join(' ')+'"/>';segment=[];};
    seriesRow.values.forEach((value,i)=>{
      if(!finite(value)){flush();last=null;return;}
      if(last!==null && Date.parse(rows[i].date)-Date.parse(last)>70*86400000)flush();
      segment.push(x(rows[i].date)+','+y(value));last=rows[i].date;
      svg+='<circle cx="'+x(rows[i].date)+'" cy="'+y(value)+'" r="'+(ratio?2:1.2)+'" fill="'+seriesRow.color+'"><title>'+safe(rows[i].date)+' · '+safe(seriesRow.label)+' '+num(value)+(ratio?'배':'원')+' · '+(rows[i].year||'')+'년 실제 '+metric.toUpperCase()+'</title></circle>';
    });flush();
  }
  if(ratio&&finite(band.current)&&band.asOf){
    svg+='<circle cx="'+x(band.asOf)+'" cy="'+y(band.current)+'" r="4" fill="'+series[0].color+'" stroke="white" stroke-width="1.5"><title>현재 '+num(band.current)+'배 · '+safe(band.asOf)+'</title></circle>';
  }
  svg+='</svg>';
  return '<div class="valuation-canvas">'+svg+'</div>'+(ratio?'':'<div class="per-band-legend">'+series.map(s=>'<span><i style="background:'+s.color+'"></i>'+safe(s.label)+'</span>').join('')+'</div>');
}

