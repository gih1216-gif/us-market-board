"use strict";
const $ = id => document.getElementById(id);
const labels = {
  "^GSPC":"S&P 500", "^IXIC":"나스닥 종합", "^DJI":"다우 산업평균", "^RUT":"러셀 2000",
  "^SOX":"필라델피아 반도체", "^VIX":"변동성 지수", DGS2:"미 국채 2년", DGS10:"미 국채 10년",
  T10Y2Y:"10년−2년 금리차", "^TNX":"미 국채 10년 · 장중", "DX-Y.NYB":"달러 인덱스",
  "KRW=X":"원·달러", XLK:"기술", XLF:"금융", XLV:"헬스케어", XLE:"에너지",
  XLY:"경기소비재", XLP:"필수소비재", XLI:"산업재", XLB:"소재", XLU:"유틸리티",
  XLRE:"부동산", XLC:"통신서비스", "GC=F":"금 선물", "CL=F":"WTI 선물", "BTC-USD":"비트코인"
};
const unknown = "미확인";
const fmt = (n, unit="") => Number.isFinite(n)
  ? n.toLocaleString("ko-KR",{maximumFractionDigits:2,minimumFractionDigits:2})+unit : unknown;
const trend = n => n>0 ? "up" : n<0 ? "down" : "flat";
const delta = (n,unit) => Number.isFinite(n)
  ? (n>0 ? "▲ " : n<0 ? "▼ " : "― ")+fmt(Math.abs(n),unit) : unknown;
const text = s => String(s ?? unknown).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const label = row => text(labels[row.symbol] || row.symbol);
const switcher = document.querySelector(".theme-toggle");
const systemTheme = matchMedia("(prefers-color-scheme: dark)");
function isDark(){
  return document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme==="dark" : systemTheme.matches;
}
function syncTheme(){ switcher.setAttribute("aria-checked",String(isDark())); }
switcher.addEventListener("click",()=>{
  const theme = isDark() ? "light" : "dark";
  document.documentElement.dataset.theme=theme;
  try { localStorage.setItem("market-theme",theme); } catch {}
  syncTheme();
});
syncTheme();
systemTheme.addEventListener("change",syncTheme);
if ("IntersectionObserver" in window && !matchMedia("(prefers-reduced-motion: reduce)").matches){
  document.documentElement.classList.add("js-reveal");
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries) if(entry.isIntersecting){
      entry.target.classList.add("in");
      observer.unobserve(entry.target);
    }
  });
  document.querySelectorAll(".reveal").forEach(el=>observer.observe(el));
}
function spark(row){
  const a=row.spark;
  if(!Array.isArray(a)||!a.length) return '<span class="spark spark-empty">5분봉 미확인</span>';
  const lo=Math.min(...a), hi=Math.max(...a);
  const pts=a.map((n,i)=>[2+196*i/Math.max(1,a.length-1),hi===lo?18:32-28*(n-lo)/(hi-lo)].join(","));
  return `<svg class="spark ${trend(row.pct)}" role="img" aria-label="거래일 5분봉 추이" viewBox="0 0 200 36" preserveAspectRatio="none"><polyline points="${pts.join(" ")}" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
}
const kst = new Intl.DateTimeFormat("ko-KR", {timeZone:"Asia/Seoul", year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hour12:false});
const easternDate = new Intl.DateTimeFormat("en-CA", {timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"});
let snapshot;
const shortKst = new Intl.DateTimeFormat("en-GB", {timeZone:"Asia/Seoul",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
function shortTime(stamp){
  const parts=Object.fromEntries(shortKst.formatToParts(stamp).map(p=>[p.type,p.value]));
  return `${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`;
}
function staleSummary(){
  const marks=document.querySelectorAll("main .old[data-symbol]");
  if(!marks.length) return "";
  const symbols=new Set(Array.from(marks,m=>m.dataset.symbol));
  const oldest=Math.min(...Array.from(marks,m=>Number(m.dataset.stamp)));
  return `${symbols.size}개 항목은 직전 값이에요 · 가장 오래된 값 ${shortTime(oldest)} KST`;
}
function marketState(calendar, now){
  const day = easternDate.format(now);
  if(!calendar || day < calendar.start || day > calendar.end) return "unknown";
  const session = calendar.sessions.find(s=>s.date===day);
  if(!session) return "closed";
  if(now >= Date.parse(session.close) && now < Date.parse(session.after)) return "after";
  if(now >= Date.parse(session.open) && now < Date.parse(session.close)) return "open";
  if(now >= Date.parse(session.pre) && now < Date.parse(session.open)) return "pre";
  return "closed";
}
function updateClock(now=Date.now()){
  if(!snapshot) return;
  const state = marketState(snapshot.calendar,now);
  $("state").textContent = {open:"정규장 거래 중",pre:"프리마켓",after:"애프터마켓",closed:"휴장",unknown:"장 상태 미확인"}[state];
  $("state").className = "badge "+state;
  const updated = Date.parse(snapshot.updated_at_utc);
  const age = now - updated;
  const warn = age > 3*86400000 || (state==="open" && age > 45*60000);
  const delay=warn ? `데이터 갱신이 멈췄을 수 있어요(마지막 갱신 ${kst.format(updated)} KST)` : "";
  const message=[delay,staleSummary()].filter(Boolean).join(" · ");
  $("warning").hidden = !message;
  $("warning").textContent = message;
}
function staleNote(row, fields, detail=""){
  if(!row?.stale) return "";
  const stamps=fields ? fields.map(key=>row.stale_fields?.[key]) : [row.stale_at_utc];
  const stamp=Math.min(...stamps.map(s=>Date.parse(s)).filter(Number.isFinite));
  return Number.isFinite(stamp) ? `<small class="old" data-symbol="${text(row.symbol || "DGS10-DGS2")}" data-stamp="${stamp}">직전 ${detail}${shortTime(stamp)}</small>` : "";
}
function spreadNote(d){
  const [two,ten,official]=d.rates;
  const calc=d.calculated_spread;
  const different=[two.date,ten.date,official.date].every(Boolean) && (two.date!==official.date || ten.date!==official.date);
  const note=different ? "2년·10년과 기준일 다름<br>" : "";
  return `<small class="meta">${note}계산값 10년−2년 · ${text(calc?.date)} · ${fmt(calc?.price,"%p")}${calc?.price<0?" · 역전":""}</small>${staleNote(calc)}`;
}
function tile(row,unit="",isIndex=false,rate=false,extra=""){
  const inversion=row.symbol==="T10Y2Y" && row.price<0 ? " · 역전" : "";
  const change=rate ? delta(row.change,"%p") : delta(row.pct,"%");
  return `<article class="card"><h3>${label(row)}${inversion}</h3><small class="meta">${text(row.symbol)} · ${text(row.date)}</small><div class="value">${fmt(row.price,unit)}</div><div class="delta ${trend(row.change)}">${isIndex?delta(row.change,"")+" · ":""}${change}</div>${isIndex?spark(row):""}${extra}${staleNote(row,isIndex?["price","change","pct"]:undefined)}</article>`;
}
function watch(row){
  const fields=row.stale_fields || {};
  const names=[["시총",["cap"]],["52주",["low","high","position"]],["등락률",["pct","change"]],["기준일",["date"]]]
    .filter(([,keys])=>keys.some(k=>fields[k])).map(([name])=>name);
  const detail=!fields.price && names.length ? names.join("·")+" " : "";
  const cap=row.cap>=1e12?fmt(row.cap/1e12,"조 달러"):Number.isFinite(row.cap)?fmt(row.cap/1e9,"십억 달러"):unknown;
  const bar=Number.isFinite(row.position)?`<span class="track"><i style="width:${Math.max(0,Math.min(100,row.position))}%"></i></span>`:"";
  return `<tr><td><b>${text(row.symbol)}</b>${staleNote(row,undefined,detail)}<small class="range">${text(row.date)}</small></td>
    <td>${fmt(row.price)}</td><td class="${trend(row.pct)}">${delta(row.pct,"%")}</td>
    <td>${fmt(row.position,"%")}${bar}<small class="range">${fmt(row.low)}–${fmt(row.high)}</small></td>
    <td>${cap}</td></tr>`;
}
function render(d){
  snapshot=d;
  $("updated").textContent="갱신 "+new Intl.DateTimeFormat("ko-KR",{timeZone:"Asia/Seoul",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false}).format(new Date(d.updated_at_kst))+" KST";
  $("index-list").innerHTML=d.indices.map(r=>tile(r,"",true)).join("");
  $("rate-list").innerHTML=d.rates.map(r=>tile(r,r.symbol==="T10Y2Y"?"%p":"%",false,true,r.symbol==="T10Y2Y"?spreadNote(d):"")).join("")+tile(d.intraday_rate,"%",false,true)+d.fx.map(r=>tile(r,r.symbol==="KRW=X"?"원":"")).join("");
  $("sector-list").innerHTML=d.sectors.map(r=>{
    const tint=r.pct>0?"--good":r.pct<0?"--crit":"--hold";
    const strength=10+Math.min(55,Math.abs(r.pct || 0)*10);
    return `<div class="sector" style="--tint:var(${tint});--strength:${strength}%"><b>${label(r)}</b><small>${text(r.symbol)}</small><span>${delta(r.pct,"%")}</span>${staleNote(r)}</div>`;
  }).join("");
  $("watch-list").innerHTML=d.watch.map(watch).join("");
  $("coverage").textContent=`미국 시가총액 상위 50개 고정 종목 · ${d.ranking_date} · 시세 확인 ${d.ranking_coverage}/50`;
  for(const key of ["gainers","losers"]){
    $(key).innerHTML=d[key].map(r=>`<li><b>${text(r.symbol)}${staleNote(r)}</b><span class="${trend(r.pct)}">${delta(r.pct,"%")}</span></li>`).join("");
    if(!d[key].length) $(key).textContent=d.ranking_coverage ? "해당 종목 없음" : unknown;
  }
  $("assets").innerHTML=d.assets.map(r=>tile(r," USD")).join("");
  updateClock();
}
async function refresh(){
  try {
    const res=await fetch("data.json?t="+Date.now(),{cache:"no-store"});
    if(!res.ok) throw Error();
    render(await res.json());
    $("notice").textContent="";
  } catch {
    if(!$("index-list").children.length){
      $("state").textContent="장 상태 미확인"; $("updated").textContent="갱신 시각 미확인";
    }
    $("notice").textContent="새 시세를 불러오지 못했어요. 5분 뒤 다시 확인할게요.";
  }
}
refresh();
setInterval(refresh,300000);


setInterval(updateClock,60000);
document.addEventListener("visibilitychange",()=>{if(!document.hidden) updateClock();});
