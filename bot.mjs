// Bitvavo Signal-Bot: prüft die USDC-Märkte (Handel gegen USDC, Gebühr 0,05 %), lernt aus dem Kursverlauf,
// schickt Kauf- und Verkaufssignale per ntfy und führt ein Logbuch. Gleiche Logik wie die Radar-App.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import {AUTO,RISK,floorDec,floor2,tagUTC,rangliste,signal,planeOrders,pruefeOrder,abgleichen,planStatus,endeTagUTC,planText,wertKassenbuch,rueckgangWarnung,kalibrierung,pruefeAusfuehrung,findeFng,marktAmpel,gewichtJeCoin,liquideFuerAuto} from './auto-logik.mjs';
const API='https://api.bitvavo.com/v2';
const CG='https://api.coingecko.com/api/v3';
const MIN_VOL=50000, MIN_VOL30=1000000;   // > 50k $ am letzten Tag UND > 1 Mio. $ in den letzten 30 Tagen (USDC-Märkte)
// Gehandelt wird gegen USDC. Alte Positionen aus EUR-Märkten bleiben in EUR (0,25 %), bis sie verkauft sind.
const QS='-USDC';
const isEur=mk=>!!mk&&mk.endsWith('-EUR'), feeOf=mk=>isEur(mk)?0.0025:0.0005, cy=mk=>isEur(mk)?'€':'$';
// Umsatz in € der letzten h Stunden aus den Kerzen; null, wenn die geladenen Kerzen dafür nicht weit genug zurückreichen
const volSum=(d,h)=>{const n=Math.round(h/TFH[TF]);if(d.c.length<n&&d.c.length>=HIST)return null;let s=0;for(let i=Math.max(0,d.c.length-n);i<d.c.length;i++)s+=d.v[i]*d.c[i];return s};
const vol3d=d=>volSum(d,72)??0;
const eligible=m=>!isEur(m.market)&&m.vol>=MIN_VOL&&(m.vol30d??0)>=MIN_VOL30;
const SRBARS={'15m':96,'1h':48,'4h':30};   // Bars für Unterstützung/Widerstand
const DAY={'15m':96,'1h':24,'4h':6};       // Bars pro 24h
const TFH={'15m':.25,'1h':1,'4h':4};       // Stunden pro Kerze
const TFMS={'15m':9e5,'1h':36e5,'4h':144e5};
const FEE=0.0005;  // Gebühr pro Seite (Bitvavo USDC-Märkte 0,05 %)
// Trade-Aufbau: Risiko R = max(sl × ATR, minRisk × Kurs), Ziel = tp × R, Haltedauer h Stunden.
// Der GitHub-Bot testet regelmässig, welcher Aufbau nach Gebühren am besten funktioniert, und veröffentlicht ihn.
let GEO={sl:2,minRisk:0.02,tp:2,h:24};
const STABLE=new Set(['USDCV','EUROP','EURCV','USDC','USDT','EURC','DAI','EURT','PYUSD','FDUSD','TUSD','USDE','EURI','USDS','RLUSD','EURQ','EURR']);
const riskOf=(e,a)=>Math.max(GEO.sl*a,GEO.minRisk*e);
const horBars=()=>Math.max(2,Math.round(GEO.h/TFH[TF]));
const HIST=1000, RETRAIN_MS=30*60e3;

const clip=(v,a,b)=>Math.max(a,Math.min(b,v));
const fmtP=v=>{if(v==null||isNaN(v))return'–';const a=Math.abs(v);const d=a>=1000?2:a>=1?3:a>=0.01?5:8;return v.toLocaleString('de-CH',{minimumFractionDigits:Math.min(d,2),maximumFractionDigits:d})};
const fmtV=v=>v>=1e6?(v/1e6).toFixed(v>=1e7?0:1)+'M':(v/1e3).toFixed(0)+'K';
const pct=v=>(v>0?'+':'')+v.toFixed(2)+'%';
const fmtR=v=>(v>0?'+':'')+v.toFixed(2)+' R';
/* ---------- Indikatoren ---------- */
function ema(a,n){const k=2/(n+1),o=[];let p;a.forEach((v,i)=>{p=i?v*k+p*(1-k):v;o.push(p)});return o}
function rsi(c,n=14){const o=Array(c.length).fill(50);let g=0,l=0;for(let i=1;i<c.length;i++){const d=c[i]-c[i-1],up=Math.max(d,0),dn=Math.max(-d,0);if(i<=n){g+=up;l+=dn;if(i===n){g/=n;l/=n;o[i]=100-100/(1+g/(l||1e-9))}}else{g=(g*(n-1)+up)/n;l=(l*(n-1)+dn)/n;o[i]=100-100/(1+g/(l||1e-9))}}return o}
function boll(c,n=20,k=2){const o=Array(c.length).fill(null);let s=0,s2=0;for(let i=0;i<c.length;i++){s+=c[i];s2+=c[i]*c[i];if(i>=n){s-=c[i-n];s2-=c[i-n]*c[i-n]}if(i>=n-1){const m=s/n,sd=Math.sqrt(Math.max(0,s2/n-m*m));o[i]={m,u:m+k*sd,l:m-k*sd}}}return o}
function atr(h,l,c,n=14){const o=Array(c.length).fill(null);let p=0;for(let i=0;i<c.length;i++){const tr=i?Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])):h[i]-l[i];if(i<n){p+=tr;if(i===n-1){p/=n;o[i]=p}}else{p=(p*(n-1)+tr)/n;o[i]=p}}return o}
// ADX nach Wilder (Trendstärke und Richtung)
function adx(h,l,c,n=14){const N=c.length,P=Array(N).fill(0),M=Array(N).fill(0),X=Array(N).fill(0);let sT=0,sP=0,sM=0,a=0;
  for(let i=1;i<N;i++){const up=h[i]-h[i-1],dn=l[i-1]-l[i],pd=up>dn&&up>0?up:0,md=dn>up&&dn>0?dn:0,tr=Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1]));
    if(i<=n){sT+=tr;sP+=pd;sM+=md}else{sT=sT-sT/n+tr;sP=sP-sP/n+pd;sM=sM-sM/n+md}
    if(i>=n){const p=100*sP/(sT||1e-9),m=100*sM/(sT||1e-9),dx=100*Math.abs(p-m)/((p+m)||1e-9);P[i]=p;M[i]=m;a=i<2*n?(a*(i-n)+dx)/(i-n+1):(a*(n-1)+dx)/n;X[i]=a}}
  return{P,M,X}}
// Höchstwert der vorherigen w Kerzen (ohne die aktuelle)
function priorMax(h,w){const o=Array(h.length).fill(null),q=[];for(let i=0;i<h.length;i++){while(q.length&&q[0]<i-w)q.shift();o[i]=q.length?h[q[0]]:null;while(q.length&&h[q[q.length-1]]<=h[i])q.pop();q.push(i)}return o}
// Marktlage Bitcoin je Zeitpunkt: [24h-Veränderung, Trend über/unter EMA 50]
let BTCX=new Map();
function setBtc(src=data){BTCX=new Map();const d=src['BTC'+QS];if(!d)return;const D=DAY[TF];for(let i=0;i<d.c.length;i++)BTCX.set(d.ts[i],[i>=D?d.c[i]/d.c[i-D]-1:0,d.c[i]>d.e50[i]?1:-1])}
// Zusätzliche Daten, die Bitvavo-Kerzen nicht enthalten: Fear & Greed (Tag), Orderbuch je Markt (Stunde), CoinGecko-Marktdaten (Stunde)
const EXT={fg:new Map(),ob:new Map(),cg:new Map()},HOUR=36e5,DAYMS=864e5;
function fgAt(ts){const v=EXT.fg.get(Math.floor(ts/DAYMS)*DAYMS);return v==null?null:v}
function obAt(mk,ts){const m=EXT.ob.get(mk);if(!m)return null;const h=Math.floor(ts/HOUR)*HOUR;return m.get(h)||m.get(h-HOUR)||m.get(h-2*HOUR)||null}
function cgAt(ts){const h=Math.floor(ts/HOUR)*HOUR;return EXT.cg.get(h)||EXT.cg.get(h-HOUR)||EXT.cg.get(h-2*HOUR)||null}
function prep(cand,mk=''){
  const ts=cand.map(x=>+x[0]),o=cand.map(x=>+x[1]),h=cand.map(x=>+x[2]),l=cand.map(x=>+x[3]),c=cand.map(x=>+x[4]),v=cand.map(x=>+x[5]);
  const e12=ema(c,12),e26=ema(c,26),mm=c.map((_,i)=>e12[i]-e26[i]),ms=ema(mm,9),mh=mm.map((x,i)=>x-ms[i]);
  const B=boll(c),bw=B.map((b,i)=>b?(b.u-b.l)/b.m:null),vr=v.map((x,i)=>{if(i<20)return 1;let s=0;for(let k=i-20;k<i;k++)s+=v[k];return x/((s/20)||1e-9)});
  const D=DAY[TF],pv=[0],pp=[0];for(let i=0;i<c.length;i++){pv.push(pv[i]+v[i]);pp.push(pp[i]+v[i]*(h[i]+l[i]+c[i])/3)}
  const vw=c.map((_,i)=>{const a=Math.max(0,i-D+1),sv=pv[i+1]-pv[a];return sv>0?(pp[i+1]-pp[a])/sv:c[i]});          // VWAP der letzten 24h
  const rv=c.map((_,i)=>{if(i<8*D)return 1;const v24=pv[i+1]-pv[i+1-D],v7=(pv[i+1-D]-pv[i+1-8*D])/7;return v24/(v7||1e-9)}); // 24h-Volumen ggü. Schnitt der 7 Tage davor
  const AX=adx(h,l,c);
  return{mk,ts,o,h,l,c,v,e20:ema(c,20),e50:ema(c,50),e200:ema(c,200),R:rsi(c),mh,B,bw,A:atr(h,l,c),vr,vw,rv,adx:AX.X,pdi:AX.P,mdi:AX.M,hi24:priorMax(h,D),hi7:priorMax(h,7*D)};
}

/* ---------- Merkmale, aus denen das Modell lernt ---------- */
const FEATS=[
 {n:'Trend EMA 20/50',f:(d,i)=>d.c[i]>d.e50[i]&&d.e20[i]>d.e50[i]?1:d.c[i]<d.e50[i]&&d.e20[i]<d.e50[i]?-1:0,t:v=>v>0?'Aufwärtstrend: Kurs und EMA 20 über EMA 50':'Abwärtstrend: Kurs und EMA 20 unter EMA 50'},
 {n:'Lage zu EMA 200',f:(d,i)=>i<200?0:d.c[i]>d.e200[i]?1:-1,t:v=>v>0?'Kurs über EMA 200 (übergeordnet positiv)':'Kurs unter EMA 200 (übergeordnet negativ)'},
 {n:'EMA-Kreuzung frisch',f:(d,i)=>{for(let k=i-2;k<=i;k++){if(d.e20[k-1]<=d.e50[k-1]&&d.e20[k]>d.e50[k])return 1;if(d.e20[k-1]>=d.e50[k-1]&&d.e20[k]<d.e50[k])return -1}return 0},t:v=>v>0?'Frisches Golden Cross EMA 20/50':'Frisches Death Cross EMA 20/50'},
 {n:'RSI überverkauft <30',f:(d,i)=>d.R[i]<30?1:0,t:(v,d,i)=>'RSI '+d.R[i].toFixed(0)+': überverkauft'},
 {n:'RSI überkauft >70',f:(d,i)=>d.R[i]>70?1:0,t:(v,d,i)=>'RSI '+d.R[i].toFixed(0)+': überkauft'},
 {n:'RSI 50–65',f:(d,i)=>d.R[i]>=50&&d.R[i]<=65?1:0,t:(v,d,i)=>'RSI '+d.R[i].toFixed(0)+': gesundes Momentum'},
 {n:'RSI dreht nach oben',f:(d,i)=>d.R[i]<45&&d.R[i]>d.R[i-3]?1:0,t:(v,d,i)=>'RSI '+d.R[i].toFixed(0)+' dreht von unten nach oben'},
 {n:'MACD-Kreuzung',f:(d,i)=>d.mh[i]>0&&d.mh[i-1]<=0?1:d.mh[i]<0&&d.mh[i-1]>=0?-1:0,t:v=>v>0?'MACD kreuzt Signallinie nach oben':'MACD kreuzt Signallinie nach unten'},
 {n:'MACD-Dynamik',f:(d,i)=>d.mh[i]>0&&d.mh[i]>d.mh[i-1]?1:d.mh[i]<0&&d.mh[i]<d.mh[i-1]?-1:0,t:v=>v>0?'MACD-Histogramm positiv und steigend':'MACD-Histogramm negativ und fallend'},
 {n:'Unter unterem Bollinger-Band',f:(d,i)=>d.B[i]&&d.c[i]<d.B[i].l?1:0,t:()=>'Kurs unter unterem Bollinger-Band'},
 {n:'Über oberem Bollinger-Band',f:(d,i)=>d.B[i]&&d.c[i]>d.B[i].u?1:0,t:()=>'Kurs über oberem Bollinger-Band'},
 {n:'Bollinger-Squeeze',f:(d,i)=>{if(i<80)return 0;let m=1e9;for(let k=i-60;k<=i;k++)if(d.bw[k]!=null&&d.bw[k]<m)m=d.bw[k];return d.bw[i]<=m*1.15?1:0},t:()=>'Bollinger-Squeeze: Bänder eng, Ausbruch möglich'},
 {n:'Volumenspitze',f:(d,i)=>d.vr[i]>1.8?(d.c[i]>d.o[i]?1:-1):0,t:(v,d,i)=>'Volumen '+d.vr[i].toFixed(1)+'× Schnitt mit '+(v>0?'grüner Kerze (Kaufdruck)':'roter Kerze (Verkaufsdruck)')},
 {n:'24h-Momentum',num:1,f:(d,i)=>{const D=DAY[TF];return i<D?0:clip((d.c[i]/d.c[i-D]-1)*10,-1.5,1.5)},t:v=>'24h-Momentum '+pct(v*10)},
 {n:'Volatilität (ATR %)',num:1,f:(d,i)=>clip(d.A[i]/d.c[i]*100/3,0,2),t:v=>'Volatilität '+(v*3).toFixed(2)+'% pro Kerze'},
 {n:'Abstand zu EMA 50',num:1,f:(d,i)=>clip((d.c[i]-d.e50[i])/(d.A[i]||1e-9)/3,-1,1),t:v=>'Kurs '+Math.abs(v*3).toFixed(1)+' ATR '+(v>0?'über':'unter')+' EMA 50'},

 // Erweiterung v2: VWAP, ADX, relatives Volumen, Ausbrüche, Bitcoin-Marktlage, Tageszeit, Kombinationen
 {g:'v2',n:'Abstand zum 24h-VWAP',num:1,f:(d,i)=>clip((d.c[i]-d.vw[i])/(d.A[i]||1e-9)/3,-1,1),t:v=>'Kurs '+Math.abs(v*3).toFixed(1)+' ATR '+(v>0?'über':'unter')+' dem 24h-VWAP'},
 {g:'v2',n:'Trendstärke (ADX)',num:1,f:(d,i)=>clip(d.adx[i]/50,0,1.5),t:v=>'ADX '+(v*50).toFixed(0)+': '+(v*50>=25?'kräftiger Trend':'kaum Trend')},
 {g:'v2',n:'ADX-Richtung',f:(d,i)=>d.adx[i]>=25?(d.pdi[i]>d.mdi[i]?1:-1):0,t:v=>v>0?'Starker Trend nach oben (ADX ≥ 25, +DI vorne)':'Starker Trend nach unten (ADX ≥ 25, −DI vorne)'},
 {g:'v2',n:'Relatives Volumen 24h/7T',num:1,f:(d,i)=>clip(Math.log2(d.rv[i]||1),-2,3),t:v=>'Volumen 24h '+(2**v).toFixed(1)+'× der Vorwoche'},
 {g:'v2',n:'Abstand zum 24h-Hoch',num:1,f:(d,i)=>d.hi24[i]==null?0:clip((d.c[i]-d.hi24[i])/(d.A[i]||1e-9)/3,-1,1),t:v=>v>=0?'Über dem 24h-Hoch':'Kurs '+Math.abs(v*3).toFixed(1)+' ATR unter dem 24h-Hoch'},
 {g:'v2',n:'Ausbruch über 7-Tage-Hoch',f:(d,i)=>d.hi7[i]!=null&&d.c[i]>d.hi7[i]?1:0,t:()=>'Ausbruch über das 7-Tage-Hoch'},
 {g:'v2',n:'Bitcoin 24h',num:1,f:(d,i)=>clip(((BTCX.get(d.ts[i])||[0])[0])*10,-1.5,1.5),t:v=>'Bitcoin 24h '+pct(v*10)},
 {g:'v2',n:'Bitcoin-Trend',f:(d,i)=>(BTCX.get(d.ts[i])||[0,0])[1],t:v=>v>0?'Bitcoin über EMA 50 (Rückenwind)':'Bitcoin unter EMA 50 (Gegenwind)'},
 {g:'v2',n:'Session Europa (7–13 UTC)',f:(d,i)=>{const h=new Date(d.ts[i]).getUTCHours();return h>=7&&h<13?1:0},t:()=>'Europa-Session'},
 {g:'v2',n:'Session USA (13–21 UTC)',f:(d,i)=>{const h=new Date(d.ts[i]).getUTCHours();return h>=13&&h<21?1:0},t:()=>'US-Session'},
 {g:'v2',n:'Session spät (21–24 UTC)',f:(d,i)=>new Date(d.ts[i]).getUTCHours()>=21?1:0,t:()=>'Späte Session'},
 {g:'v2',n:'RSI tief im Aufwärtstrend',f:(d,i)=>d.R[i]<40&&d.c[i]>d.e50[i]&&d.e20[i]>d.e50[i]?1:0,t:(v,d,i)=>'Rücksetzer im Aufwärtstrend (RSI '+d.R[i].toFixed(0)+')'},
 {g:'v2',n:'Ausbruch mit Volumen',f:(d,i)=>d.hi24[i]!=null&&d.c[i]>d.hi24[i]&&d.vr[i]>1.5?1:0,t:(v,d,i)=>'Ausbruch über das 24h-Hoch mit '+d.vr[i].toFixed(1)+'× Volumen'},
 {g:'v2',n:'Coin und Bitcoin im Aufwärtstrend',f:(d,i)=>d.c[i]>d.e50[i]&&d.e20[i]>d.e50[i]&&(BTCX.get(d.ts[i])||[0,0])[1]>0?1:0,t:()=>'Coin und Bitcoin beide im Aufwärtstrend'},

 // Stimmung (Fear & Greed, rückwirkend verfügbar)
 {g:'fg',n:'Fear & Greed',num:1,f:(d,i)=>{const v=fgAt(d.ts[i]);return v==null?NaN:(v-50)/25},t:v=>'Fear & Greed '+Math.round(v*25+50)},
 {g:'fg',n:'Fear & Greed 7 Tage',num:1,f:(d,i)=>{const a=fgAt(d.ts[i]),b=fgAt(d.ts[i]-7*DAYMS);return a==null||b==null?NaN:clip((a-b)/20,-2,2)},t:v=>'Fear & Greed '+(v>0?'+':'')+Math.round(v*20)+' Punkte in 7 Tagen'},
 {g:'fg',n:'Extreme Angst (F&G < 25)',f:(d,i)=>{const v=fgAt(d.ts[i]);return v==null?NaN:v<25?1:0},t:()=>'Extreme Angst am Markt'},
 // Orderbuch (wird vom Bot gesammelt)
 {g:'ob',n:'Spread',num:1,f:(d,i)=>{const o=obAt(d.mk,d.ts[i]);return o?clip(Math.log10(o.spread+0.01)+1,-1,3):NaN},t:v=>'Spread '+(10**(v-1)-0.01).toFixed(2)+' %'},
 {g:'ob',n:'Markttiefe ±2 %',num:1,f:(d,i)=>{const o=obAt(d.mk,d.ts[i]);return o?clip(Math.log10(o.b2+o.a2+1)-4,-3,3):NaN},t:v=>'Markttiefe ±2 %: '+fmtV(10**(v+4))+' $'},
 {g:'ob',n:'Orderbuch-Ungleichgewicht',num:1,f:(d,i)=>{const o=obAt(d.mk,d.ts[i]);return o?o.imb:NaN},t:v=>v>0?'Mehr Kauf- als Verkaufsaufträge nahe am Kurs':'Mehr Verkaufs- als Kaufaufträge nahe am Kurs'},
 // CoinGecko-Marktdaten (werden vom Bot gesammelt)
 {g:'cg',n:'Gesamtmarkt 24h',num:1,f:(d,i)=>{const c=cgAt(d.ts[i]);return c&&c.chg!=null?clip(c.chg/5,-2,2):NaN},t:v=>'Krypto-Gesamtmarkt 24h '+pct(v*5)},
 {g:'cg',n:'BTC-Dominanz 24h',num:1,f:(d,i)=>{const a=cgAt(d.ts[i]),b=cgAt(d.ts[i]-DAYMS);return a&&b&&a.dom!=null&&b.dom!=null?clip(a.dom-b.dom,-2,2):NaN},t:v=>'BTC-Dominanz '+(v>0?'+':'')+v.toFixed(2)+' Prozentpunkte in 24h'},
 {g:'cg',n:'Trending auf CoinGecko',f:(d,i)=>{const c=cgAt(d.ts[i]);return c&&c.tr?(c.tr.has(d.mk.split('-')[0])?1:0):NaN},t:()=>'Trending auf CoinGecko'},
];
// Welche Merkmalgruppen aktiv sind, entscheidet der wöchentliche Vergleich des Bots ('v1' = Basis, '+v2', '+fg', '+ob', '+cg')
const GROUP_NAMES={v2:'erweitert',fg:'Fear & Greed',ob:'Orderbuch',cg:'CoinGecko'};
let FEATSET='v1',GROUPS=new Set(),ACTIVE=FEATS.filter(F=>!F.g),K=ACTIVE.length;
function setFeatSet(s){GROUPS=new Set(String(s||'v1').split('+').filter(x=>GROUP_NAMES[x]));
  FEATSET=['v1',...Object.keys(GROUP_NAMES).filter(x=>GROUPS.has(x))].join('+').replace(/^v1\+v2/,'v2');
  ACTIVE=FEATS.filter(F=>!F.g||GROUPS.has(F.g));K=ACTIVE.length}
const featLabel=()=>['Basis',...Object.keys(GROUP_NAMES).filter(x=>GROUPS.has(x)).map(x=>GROUP_NAMES[x])].join(' + ');
const feat=(d,i)=>ACTIVE.map(F=>F.f(d,i));

/* Ergebnis eines Kaufs bei Kerze i: Ziel vor Stop? */
function outcome(d,i){
  return outcomeG(d,i,GEO);
}
function outcomeG(d,i,g){
  const e=d.c[i],a=d.A[i],R=Math.max(g.sl*a,g.minRisk*e),tp=e+g.tp*R,sl=e-R,H=Math.max(2,Math.round(g.h/TFH[TF]));
  const fee=2*FEE*e/R; // Bitvavo-Gebühr für Kauf und Verkauf, in R
  for(let k=i+1;k<=i+H&&k<d.c.length;k++){if(d.l[k]<=sl)return{y:0,r:-1-fee};if(d.h[k]>=tp)return{y:1,r:g.tp-fee}}
  const k=Math.min(i+H,d.c.length-1);return{y:0,r:(d.c[k]-e)/R-fee};
}

/* ---------- Lernen: logistische Regression ---------- */
function fit(X,y,n,iters=160,K=ACTIVE.length){
  // Fehlende Werte (NaN, z. B. vor Beginn der Datensammlung) zählen als neutral
  const mu=new Float64Array(K),sd=new Float64Array(K),cn=new Float64Array(K);
  for(let i=0;i<n;i++)for(let k=0;k<K;k++){const v=X[i*K+k];if(v===v){mu[k]+=v;cn[k]++}}for(let k=0;k<K;k++)mu[k]=cn[k]?mu[k]/cn[k]:0;
  for(let i=0;i<n;i++)for(let k=0;k<K;k++){const v=X[i*K+k];if(v===v)sd[k]+=(v-mu[k])**2}for(let k=0;k<K;k++)sd[k]=cn[k]?Math.sqrt(sd[k]/cn[k])||1:1;
  const Z=new Float64Array(n*K);for(let i=0;i<n;i++)for(let k=0;k<K;k++){const v=X[i*K+k];Z[i*K+k]=v===v?(v-mu[k])/sd[k]:0}
  let base=0;for(let i=0;i<n;i++)base+=y[i];base=clip(base/n,.01,.99);
  const w=new Float64Array(K),g=new Float64Array(K);let b=Math.log(base/(1-base));const lr=.8,lam=2e-3;
  for(let it=0;it<iters;it++){g.fill(0);let gb=0;
    for(let i=0;i<n;i++){let s=b;for(let k=0;k<K;k++)s+=w[k]*Z[i*K+k];const e=1/(1+Math.exp(-s))-y[i];gb+=e;for(let k=0;k<K;k++)g[k]+=e*Z[i*K+k]}
    b-=lr*gb/n;for(let k=0;k<K;k++)w[k]-=lr*(g[k]/n+lam*w[k]);}
  return{w:Array.from(w),b,mu:Array.from(mu),sd:Array.from(sd),base};
}
function predict(m,x){let s=m.b;for(let k=0;k<m.w.length;k++){const v=x[k];if(v===v)s+=m.w[k]*(v-m.mu[k])/m.sd[k]}return 1/(1+Math.exp(-s))}
function contrib(m,x){return x.map((v,k)=>v===v?m.w[k]*(v-m.mu[k])/m.sd[k]:0)}

// src: Kursverlauf je Markt; stride: nur jede n-te Kerze verwenden (bei sehr langem Verlauf)
async function trainModel(src=data,stride=1,minTs=0,maxTs=Infinity,outFn=outcome){
  setStat('Lerne aus der Vergangenheit: sammle Beispiele…','');await tick();
  const S=[];const H=horBars();
  for(const mk of Object.keys(src)){const d=src[mk];for(let i=210;i<d.c.length-H;i+=stride){if(!d.A[i]||d.ts[i]<minTs||d.ts[i]>=maxTs)continue;const o=outFn(d,i);S.push({mk,ts:d.ts[i],x:feat(d,i),y:o.y,r:o.r})}}
  if(S.length<500)throw new Error('zu wenig Verlaufsdaten zum Lernen');
  S.sort((a,b)=>a.ts-b.ts);
  const n=S.length,cut=Math.floor(n*.75);
  const X=new Float64Array(n*K),Y=new Float64Array(n);S.forEach((s,i)=>{for(let k=0;k<K;k++)X[i*K+k]=s.x[k];Y[i]=s.y});
  setStat(`Trainiere Testmodell auf ${cut.toLocaleString('de-CH')} historischen Signalen…`,'');await tick();
  const ev=fit(X,Y,cut);
  // Test auf den jüngsten 25 %, die das Modell nicht gesehen hat
  const test=S.slice(cut).map(s=>({...s,p:predict(ev,s.x)})).sort((a,b)=>a.p-b.p);
  const nb=10,buckets=[];for(let q=0;q<nb;q++){const part=test.slice(Math.floor(q*test.length/nb),Math.floor((q+1)*test.length/nb));buckets.push({n:part.length,win:part.reduce((s,x)=>s+x.y,0)/part.length,r:part.reduce((s,x)=>s+x.r,0)/part.length})}
  const baseWin=test.reduce((s,x)=>s+x.y,0)/test.length,baseR=test.reduce((s,x)=>s+x.r,0)/test.length;
  // Coin-spezifische Bilanz der besten 30 % Signale im Testzeitraum
  const thr=test[Math.floor(test.length*.7)].p,coin={};
  test.forEach(s=>{if(s.p<thr)return;const c=coin[s.mk]||(coin[s.mk]={n:0,w:0,r:0});c.n++;c.w+=s.y;c.r+=s.r});
  setStat(`Trainiere finales Modell auf allen ${n.toLocaleString('de-CH')} Signalen…`,'');await tick();
  const fin=fit(X,Y,n);
  const allP=[];for(let i=0;i<n;i+=Math.max(1,Math.floor(n/4000)))allP.push(predict(fin,S[i].x));allP.sort((a,b)=>a-b);
  const from=new Date(S[0].ts),to=new Date(S[n-1].ts);
  model={...fin,buckets,allP,baseWin,baseR,coin,n,ntest:test.length,from,to,tf:TF,trained:Date.now(),
    top:buckets[nb-1],top2:{win:(buckets[nb-1].win+buckets[nb-2].win)/2,r:(buckets[nb-1].r+buckets[nb-2].r)/2}};
  lastTrain=Date.now();
}
// Live-Wahrscheinlichkeit → Perzentil → erwarteter Gewinn aus dem Out-of-Sample-Test
function calib(p){const a=model.allP;let lo=0,hi=a.length;while(lo<hi){const m=(lo+hi)>>1;a[m]<p?lo=m+1:hi=m}const q=Math.min(9,Math.floor(lo/a.length*10));return{q,...model.buckets[q]}}

/* ---------- Analyse eines Markts ---------- */
function analyze(m,d){
  const N=d.c.length-1,last=d.c[N],x=feat(d,N),p=predict(model,x),cal=calib(p),ev=cal.r;
  const ct=contrib(model,x),reasons=[];
  ACTIVE.forEach((F,k)=>{if(x[k]!==x[k])return;const active=F.num?Math.abs(ct[k])>.04:x[k]!==0;if(active)reasons.push([ct[k],F.t(x[k],d,N)])});
  reasons.sort((a,b)=>Math.abs(b[0])-Math.abs(a[0]));
  const lb=SRBARS[TF],sup=Math.min(...d.l.slice(-lb)),res=Math.max(...d.h.slice(-lb)),a=d.A[N];
  const R=riskOf(last,a),stop=last-R,t1=last+GEO.tp*R,t2=Math.max(res,last+(GEO.tp+1)*R);
  const sig=ev>=.25?[2,'Starker Kauf']:ev>=.08?[1,'Kauf']:ev>-.08?[0,'Neutral']:ev>-.25?[-1,'Meiden']:[-2,'Stark meiden'];
  return{p,cal,ev,score:Math.round(clip(ev*100,-100,100)),sig,reasons,rsi:d.R[N],atrPct:a/last*100,volR:d.vr[N],sup,res,stop,t1,t2,
    trend:last>d.e50[N]?(d.e20[N]>d.e50[N]?'aufwärts':'erholt'):(d.e20[N]<d.e50[N]?'abwärts':'schwach'),d};
}


let TF=process.env.TF||'1h', markets=[], autoMaerkte=[], data={}, results={}, model=null, lastTrain=0, BOOK={};
const setStat=t=>console.log(t), tick=async()=>{};

const TOPIC=(process.env.NTFY_TOPIC||'').trim();
const CMD=TOPIC?TOPIC+'-cmd':'';                         // Kanal für Kauf/Verkauf-Eingaben aus der App
const LEVEL=+(process.env.MIN_LEVEL||2);                 // 2 = nur Starker Kauf, 1 = ab Kauf
const LOG=process.env.LOG_DIR||'logdata', T0=Date.now();
const DAY_MS=864e5;

/* ---------- Zustand: verschlüsselt im Logbuch (nur mit deinem ntfy-Kanal lesbar) ---------- */
const STATE_FILE=LOG+'/zustand.enc';
const KEY=TOPIC?crypto.scryptSync(TOPIC,'bitvavo-ag-push',32):null;
let st={notified:{},pos:{},ok:true,cmdSince:null,last3m:{},closed:[]};
function loadState(){
  if(!KEY||!fs.existsSync(STATE_FILE))return console.log('Kein gespeicherter Zustand, erster Lauf.');
  try{const b=Buffer.from(fs.readFileSync(STATE_FILE,'utf8'),'base64'),iv=b.subarray(0,12),tag=b.subarray(12,28);
    const dc=crypto.createDecipheriv('aes-256-gcm',KEY,iv);dc.setAuthTag(tag);
    st={...st,...JSON.parse(Buffer.concat([dc.update(b.subarray(28)),dc.final()]).toString('utf8'))}}
  catch(e){console.warn('Zustand nicht lesbar (anderer ntfy-Kanal?), starte neu:',e.message)}
}
function saveState(){
  if(!KEY)return;fs.mkdirSync(LOG,{recursive:true});
  const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',KEY,iv),ct=Buffer.concat([c.update(JSON.stringify(st),'utf8'),c.final()]);
  fs.writeFileSync(STATE_FILE,Buffer.concat([iv,c.getAuthTag(),ct]).toString('base64'));
}

// Bitvavo erlaubt 1000 Abfragen pro Minute; der Bot hält Abstand und bremst, wenn das Limit naht
const BV_GAP=+(process.env.BV_GAP_MS||110), sleep=ms=>new Promise(r=>setTimeout(r,ms));let bvNext=0,bvCount=0;
async function j(url,tries=4){
  for(let t=0;t<tries;t++){
    if(url.startsWith(API)){const now=Date.now(),at=Math.max(now,bvNext);bvNext=at+BV_GAP;bvCount++;if(at>now)await sleep(at-now)}
    try{const r=await fetch(url);
      const rem=+(r.headers?.get?.('bitvavo-ratelimit-remaining')??NaN),reset=+(r.headers?.get?.('bitvavo-ratelimit-resetat')??NaN);
      if(Number.isFinite(rem)&&rem<150){const w=Math.min(65e3,Math.max(1e3,(Number.isFinite(reset)?reset-Date.now():30e3)+500));console.log(`Bitvavo-Limit fast erreicht (${rem} übrig), pausiere ${(w/1e3).toFixed(0)} s`);bvNext=Math.max(bvNext,Date.now()+w)}
      if(r.ok)return r.json();
      if(r.status===429){if(url.startsWith(API))bvNext=Math.max(bvNext,Date.now()+20e3);else await sleep(5e3);continue}
      if(r.status<500){const e=new Error(url.split('?')[0]+' → '+r.status);e.fatal=true;throw e}}
    catch(e){if(e.fatal||t===tries-1)throw e}
    await sleep(1500*(t+1))}
  throw new Error(url.split('?')[0]+' nicht erreichbar')}
async function pool(items,n,fn){let i=0;await Promise.all(Array.from({length:n},async()=>{while(i<items.length){const it=items[i++];try{await fn(it)}catch(e){console.warn(it.market,e.message)}}}))}
async function push(title,message,prio=4,tag='chart_with_upwards_trend'){
  console.log('PUSH',title,'|',message);
  if(!TOPIC)return;
  const r=await fetch('https://ntfy.sh/',{method:'POST',body:JSON.stringify({topic:TOPIC,title,message,priority:prio,tags:[tag]})});
  if(!r.ok)console.warn('ntfy',r.status,await r.text());
}

/* ---------- Kauf/Verkauf-Eingaben: aus der Radar-App oder per Text in ntfy ---------- */
const num=s=>parseFloat(String(s).replace(/['’\s]/g,'').replace(',','.'));
const confirmations=[];
async function readCommands(){
  if(!CMD)return;
  const since=st.cmdSince||'12h';
  const r=await fetch(`https://ntfy.sh/${CMD}/json?poll=1&since=${encodeURIComponent(since)}`);
  if(!r.ok)return console.warn('ntfy-Befehle',r.status);
  const msgs=(await r.text()).split('\n').filter(Boolean).map(l=>{try{return JSON.parse(l)}catch(e){return null}}).filter(m=>m&&m.event==='message');
  for(const m of msgs){
    st.cmdSince=m.id;const t=(m.message||'').trim();let x;
    if(x=t.match(/^(kauf|kaufen|gekauft|buy)\s+([a-z0-9]+)(?:-(eur|usdc))?\s+([\d'.,]+)(?:\s+([\d'.,]+))?/i)){const q_=(x[3]||'eur').toUpperCase();x=[x[0],x[1],x[2],x[4],x[5]];
      const mk=x[2].toUpperCase()+'-'+q_,FEE=feeOf(mk),buy=num(x[3]),qty=x[4]?num(x[4]):null;
      if(buy>0){const ex=st.pos[mk];
        if(ex&&ex.qty&&qty){const q=ex.qty+qty;st.pos[mk]={buy:(ex.buy*ex.qty+buy*qty)/q,qty:q,cost:(ex.cost??ex.buy*ex.qty*(1+FEE))+buy*qty*(1+FEE),t:ex.t};const n=st.pos[mk];confirmations.push({kind:'add',mk,nach:qty,preis:buy,snap:{buy:n.buy,qty:n.qty,cost:n.cost}})}   // Nachkauf: Durchschnittspreis
        else{st.pos[mk]={buy,qty,cost:qty?buy*qty*(1+FEE):null,t:m.time*1000};confirmations.push({kind:'add',mk,snap:{buy,qty,cost:st.pos[mk].cost}})}
        delete st.notified['s:'+mk]}
    }else if(x=t.match(/^(verkauf|verkaufen|verkauft|sell)\s+([a-z0-9]+)(?:-(eur|usdc))?(?:\s+([\d'.,]+)(?:\s+([\d'.,]+))?)?/i)){const q_=x[3]?x[3].toUpperCase():(st.pos[x[2].toUpperCase()+'-EUR']?'EUR':'USDC');x=[x[0],x[1],x[2],x[4],x[5]];
      const mk=x[2].toUpperCase()+'-'+q_,p=st.pos[mk],FEE=feeOf(mk);
      if(p){const sell=x[3]?num(x[3]):null,qq=x[4]?num(x[4]):null,part=!!(qq&&p.qty&&qq<p.qty*0.9999);
        const cost=p.qty?(p.cost??p.buy*p.qty*(1+FEE)):null,qs=part?qq:p.qty,cs=cost&&qs?cost*qs/p.qty:null,net=sell&&qs?qs*sell*(1-FEE):null,eur=cs!=null&&net!=null?net-cs:null;
        st.closed.push({m:mk,buy:p.buy,sell,qty:qs,t:p.t,end:m.time*1000,eur,teil:part});st.closed=st.closed.slice(-200);
        if(part){p.qty-=qq;p.cost=cost-cs;confirmations.push({kind:'part',mk,q:qq,rest:p.qty,sell,eur,net})}
        else{delete st.pos[mk];delete st.notified['s:'+mk];confirmations.push({kind:'del',mk,sell,buy:p.buy,eur,net})}}
      else confirmations.push({kind:'unknown',mk});
    }else if(/^auto\s+demo\s+(konto|kontowert)\b/i.test(t)){autoCmds.push('demo-konto');
    }else if(x=t.match(/^auto\s+(status|start|stopp?|verkaufen|papier|demo|test|ja|best(?:ä|ae)tigen\s+(?:ein|aus))\b/i))autoCmds.push(x[1].toLowerCase()==='demo'?'papier':/^best/i.test(x[1])?'bestaetigen-'+(/ein$/i.test(x[1])?'ein':'aus'):x[1].toLowerCase());
    else if(/^(liste|status|positionen)$/i.test(t))confirmations.push({kind:'list'});
    else confirmations.push({kind:'help',t});
  }
}

function advice(mk,p,last){
  const r=results[mk],a=r?r.d.A[r.d.c.length-1]:last*0.02;
  // Ergebnis nach Gebühren für Kauf und Verkauf
  const FEE=feeOf(mk),C=cy(mk),cost=p.qty?(p.cost??p.buy*p.qty*(1+FEE)):null,eur=p.qty?p.qty*last*(1-FEE)-cost:null,pnl=cost?eur/cost*100:((last*(1-FEE))/(p.buy*(1+FEE))-1)*100;
  const R=riskOf(p.buy,a),trail=p.high>=p.buy+R?p.high-R:-Infinity,eff=Math.max(p.tpHit?Math.max(p.stop,p.buy):p.stop,trail),o={pnl,eur,eff,last};
  if(last<=eff)return{...o,act:'stop',label:'Verkaufen',why:eff>=p.buy?`Nachlaufender Stop bei ${fmtP(eff)} ${C} unterschritten, Gewinn sichern`:`Stop-Loss bei ${fmtP(eff)} ${C} erreicht, Verlust begrenzen`};
  if(last>=p.tp)return{...o,act:'take',label:'Gewinn mitnehmen',why:`Ziel ${fmtP(p.tp)} ${C} erreicht: etwa die Hälfte verkaufen, Stop für den Rest auf Einstand ${fmtP(p.buy)} ${C}`};
  if(r&&r.cal.q<=1)return{...o,act:'signal',label:'Verkaufen',why:`Modell zählt ${mk.split('-')[0]} jetzt zu den schwächsten 20 % aller Coins`};
  if(r&&pnl>0&&r.rsi>75)return{...o,act:'secure',label:'Teilgewinn sichern',why:`RSI ${r.rsi.toFixed(0)} stark überkauft`};
  return{...o,act:'hold',label:'Halten',why:`Stop ${fmtP(eff)} ${C}, Ziel ${fmtP(p.tp)} ${C}`};
}

/* ---------- Logbuch ----------
   Kurse:   1 Min bis 30 Tage → 5 Min bis 3 Monate → 30 Min bis 6 Monate → 1 h bis 1 Jahr → 24 h bis 3 Jahre → gelöscht
   Signale: jeder Lauf bis 30 Tage → 1 h bis 1 Jahr → 24 h bis 3 Jahre → gelöscht
   Alter = Alter der Daten. Die jeweils neueste Stufe liegt in Stundendateien, ältere in gepackten Tagesdateien. */
const TIERS={
  kurse:[{res:1,dir:'kurse/1m',days:30},{res:5,dir:'kurse/5m',days:91},{res:30,dir:'kurse/30m',days:182},{res:60,dir:'kurse/1h',days:365},{res:1440,dir:'kurse/24h',days:1095}],
  signale:[{res:0,dir:'signale/lauf',days:30},{res:60,dir:'signale/1h',days:365},{res:1440,dir:'signale/24h',days:1095}],
  orderbuch:[{res:0,dir:'orderbuch/lauf',days:30},{res:60,dir:'orderbuch/1h',days:365},{res:1440,dir:'orderbuch/24h',days:1095}],
  stimmung:[{res:0,dir:'stimmung/lauf',days:30},{res:60,dir:'stimmung/1h',days:365},{res:1440,dir:'stimmung/24h',days:1095}],
};
const iso=ts=>new Date(ts).toISOString().slice(0,16).replace('T',' ');
const dayOf=ts=>new Date(ts).toISOString().slice(0,10);
const csvq=v=>{v=v==null?'':String(v);return /[",\n;]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v};
function appendCsv(rel,header,rows){
  if(!rows.length)return;const f=LOG+'/'+rel;fs.mkdirSync(path.dirname(f),{recursive:true});
  if(!fs.existsSync(f))fs.writeFileSync(f,header.join(',')+'\n');
  fs.appendFileSync(f,rows.map(r=>r.map(csvq).join(',')).join('\n')+'\n');
}
// Zeilen in eine gepackte Datei einfügen, ohne Vorhandenes zu verlieren (gleiche Zeit + gleicher Markt nur einmal)
function mergeGz(f,header,lines){
  let old=[];if(fs.existsSync(f)){const t=zlib.gunzipSync(fs.readFileSync(f)).toString('utf8').trim().split('\n');header=t[0]||header;old=t.slice(1)}
  const m=new Map();for(const l of [...old,...lines]){if(!l)continue;const c=l.split(',');m.set(c[0]+'|'+c[1],l)}
  fs.mkdirSync(path.dirname(f),{recursive:true});
  fs.writeFileSync(f,zlib.gzipSync([header,...[...m.values()].sort()].join('\n')+'\n',{level:9}));
}
const hourFile=(dir,ts)=>{const t=iso(ts);return `${dir}/${t.slice(0,7)}/${t.slice(0,10)}-${t.slice(11,13)}.csv`};
const HK=['zeit_utc','markt','open','high','low','close','volumen'];
const HS=['zeit_utc','markt','preis_eur','volumen_24h_eur','volumen_3t_eur','veraenderung_24h_pct','rsi','treffer_wahrsch','erwartung_r','signal'];
// 1-Minuten-Kerzen aller Märkte der Beobachtungsliste seit dem letzten Lauf
async function log1m(){
  const now=Date.now(),byFile={};st.last1m=st.last1m||{};
  await pool(markets.filter(eligible),5,async m=>{
    const last=st.last1m[m.market]||st.last3m?.[m.market]||now-60*60e3;
    const lim=Math.round(clip((now-last)/60e3+5,5,1440));
    const c=(await j(`${API}/${m.market}/candles?interval=1m&limit=${lim}`)).slice().reverse();
    for(const k of c){const ts=+k[0];if(ts<=last||ts+60e3>now-5e3)continue;
      (byFile[hourFile(TIERS.kurse[0].dir,ts)]||(byFile[hourFile(TIERS.kurse[0].dir,ts)]=[])).push([iso(ts),m.market,k[1],k[2],k[3],k[4],k[5]]);
      st.last1m[m.market]=Math.max(st.last1m[m.market]||0,ts)}
  });
  let n=0;for(const f of Object.keys(byFile).sort()){byFile[f].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);n+=byFile[f].length;
    const gz=LOG+'/'+f+'.gz';if(fs.existsSync(gz))mergeGz(gz,HK.join(','),byFile[f].map(r=>r.map(csvq).join(',')));else appendCsv(f,HK,byFile[f])}
  console.log(`${n} neue 1-Minuten-Werte geloggt.`);
}
/* ---------- Zusätzliche Daten erfassen, die man später nicht mehr abrufen kann ---------- */
const HO=['zeit_utc','markt','bid','ask','spread_pct','tiefe_1pct_kauf_eur','tiefe_1pct_verkauf_eur','tiefe_2pct_kauf_eur','tiefe_2pct_verkauf_eur','ungleichgewicht_1pct'];
const HST=['zeit_utc','markt','fear_greed','fear_greed_text','marktkap_eur','marktkap_24h_pct','btc_dominanz','eth_dominanz','trending'];
const hourKey=t=>Math.floor(t/HOUR)*HOUR;
/* Fear & Greed der drei Anbieter einmal pro Tag (UTC) festhalten: Alternative.me, CoinMarketCap, CoinGecko.
   Nur Beobachtung, kein Einfluss auf den Handel. Datei: stimmung/fng-taeglich.csv im Logbuch.
   Geschrieben wird, sobald alle drei da sind, spätestens ab 06 UTC mit dem, was vorhanden ist. */
const FNGK=['datum_utc','zeit_utc','alternative_me','alternative_me_text','coinmarketcap','coinmarketcap_text','coingecko','coingecko_text'];
const FNG_DATEI='stimmung/fng-taeglich.csv';
async function fngTaeglich(now,fg,fgTxt,g){
  const tag=new Date(now).toISOString().slice(0,10),f=LOG+'/'+FNG_DATEI;
  if(fs.existsSync(f)&&fs.readFileSync(f,'utf8').includes('\n'+tag+','))return;   // heute schon eingetragen
  let cmc=null,cgk=findeFng(g);
  try{cmc=findeFng(await j('https://pro-api.coinmarketcap.com/public-api/v3/fear-and-greed/latest',2))}catch(e){console.warn('CoinMarketCap Fear & Greed:',e.message)}
  if(!cgk&&g)console.log('CoinGecko global ohne Fear & Greed, Felder:',Object.keys(g).join(' '));
  const alle=fg!=null&&cmc&&cgk;
  if(!alle&&new Date(now).getUTCHours()<6){console.log(`Fear & Greed täglich: noch unvollständig (AM ${fg??'–'}, CMC ${cmc?.wert??'–'}, CG ${cgk?.wert??'–'}), später nochmals`);return}
  appendCsv(FNG_DATEI,FNGK,[[tag,iso(now),fg??'',fgTxt||'',cmc?.wert??'',cmc?.text||'',cgk?.wert??'',cgk?.text||'']]);
  console.log(`Fear & Greed ${tag}: Alternative.me ${fg??'–'}, CoinMarketCap ${cmc?.wert??'–'}, CoinGecko ${cgk?.wert??'–'}`);
}
async function logExt(){
  const now=Date.now(),t=iso(now),h=hourKey(now),live={zeit:new Date(now).toISOString(),stunde:h,orderbuch:{},stimmung:null,trending:[]};
  // Stimmung: Fear & Greed (mit Verlauf der letzten 60 Tage), CoinGecko global und Trending
  let fg=null,fgTxt='',g=null,tr=null;
  try{const f=await j('https://api.alternative.me/fng/?limit=60',2);for(const x of f.data)EXT.fg.set(Math.floor(+x.timestamp*1000/DAYMS)*DAYMS,+x.value);fg=+f.data[0].value;fgTxt=f.data[0].value_classification}catch(e){console.warn('Fear & Greed:',e.message)}
  try{g=(await j(CG+'/global',2)).data}catch(e){console.warn('CoinGecko global:',e.message)}
  try{tr=(await j(CG+'/search/trending',2)).coins.map(c=>String(c.item.symbol).toUpperCase())}catch(e){console.warn('CoinGecko Trending:',e.message)}
  const chg=g?.market_cap_change_percentage_24h_usd,dom=g?.market_cap_percentage?.btc;
  await fngTaeglich(now,fg,fgTxt,g).catch(e=>console.warn('Fear & Greed täglich:',e.message));
  if(g||tr||fg!=null){
    appendCsv(hourFile(TIERS.stimmung[0].dir,now),HST,[[t,'GESAMT',fg??'',fgTxt,g?Math.round(g.total_market_cap?.eur||0):'',chg!=null?chg.toFixed(3):'',dom!=null?dom.toFixed(3):'',g?.market_cap_percentage?.eth!=null?g.market_cap_percentage.eth.toFixed(3):'',(tr||[]).join(' ')]]);
    loadExtLog(['stimmung'],now-26*HOUR);                                   // für die 24h-Änderung der Dominanz
    EXT.cg.set(h,{chg:chg??null,dom:dom??null,tr:tr?new Set(tr):null});
    const d24=cgAt(now-DAYMS);live.stimmung={fng:fg,chg:chg??null,dom:dom??null,dom24:d24?.dom??null};live.trending=tr||[];
  }
  // Orderbuch je Markt: Spread, Markttiefe ±1 % und ±2 %, Ungleichgewicht
  const rows=[];
  await pool(markets.filter(eligible),5,async m=>{
    const b=await j(`${API}/${m.market}/book?depth=200`);
    const bids=(b.bids||[]).map(x=>[+x[0],+x[1]]),asks=(b.asks||[]).map(x=>[+x[0],+x[1]]);if(!bids.length||!asks.length)return;
    const bid=bids[0][0],ask=asks[0][0],mid=(bid+ask)/2,dep=(arr,lo,hi)=>arr.reduce((s,[p,a])=>p>=lo&&p<=hi?s+p*a:s,0);
    const b1=dep(bids,mid*.99,Infinity),a1=dep(asks,0,mid*1.01),b2=dep(bids,mid*.98,Infinity),a2=dep(asks,0,mid*1.02);
    const o={spread:(ask-bid)/mid*100,b1,a1,b2,a2,imb:b1+a1>0?(b1-a1)/(b1+a1):0};
    EXT.ob.set(m.market,new Map([[h,o]]));BOOK[m.market]={bid,ask};live.orderbuch[m.market]={spread:+o.spread.toFixed(4),b2:Math.round(b2),a2:Math.round(a2),imb:+o.imb.toFixed(3)};
    rows.push([t,m.market,bid,ask,o.spread.toFixed(4),Math.round(b1),Math.round(a1),Math.round(b2),Math.round(a2),o.imb.toFixed(3)]);
  });
  rows.sort((a,b)=>a[1]<b[1]?-1:1);appendCsv(hourFile(TIERS.orderbuch[0].dir,now),HO,rows);
  fs.mkdirSync(LOG+'/analyse',{recursive:true});fs.writeFileSync(LOG+'/analyse/live.json',JSON.stringify(live));
  console.log(`Zusatzdaten: Orderbuch ${rows.length} Märkte, Fear & Greed ${fg??'–'}, CoinGecko ${g?'ok':'–'}/${tr?'ok':'–'}`);
}
// Gesammelte Orderbuch- und Stimmungsdaten aus dem Logbuch einlesen (ein Wert je Stunde; ältere Tageswerte gelten für den ganzen Tag)
function loadExtLog(kinds=['orderbuch','stimmung'],since=0){
  for(const kind of kinds)for(const tier of TIERS[kind])for(const f of files(`${LOG}/${tier.dir}`)){
    const day=(path.basename(f).match(/^(\d{4}-\d{2}-\d{2})/)||[])[1];if(!day||Date.parse(day+'T00:00:00Z')+2*DAYMS<since)continue;
    const {rows}=readCsv(f);
    for(const l of rows){const c=l.split(',');const t0=Date.parse(c[0].replace(' ','T')+':00Z');if(!(t0>=since))continue;
      const hs=tier.res>=1440?Array.from({length:24},(_,k)=>hourKey(t0)+k*HOUR):[hourKey(t0)];
      if(kind==='orderbuch'){let m=EXT.ob.get(c[1]);if(!m)EXT.ob.set(c[1],m=new Map());const o={spread:+c[4],b1:+c[5],a1:+c[6],b2:+c[7],a2:+c[8],imb:+c[9]};for(const x of hs)if(!m.has(x))m.set(x,o)}
      else{const o={chg:c[5]===''?null:+c[5],dom:c[6]===''?null:+c[6],tr:c.length>8&&c[8]!==''?new Set(c[8].split(' ')):null};for(const x of hs)if(!EXT.cg.has(x))EXT.cg.set(x,o)}}
  }
}
// Fear & Greed seit 2018 (für Training und Vergleich)
async function loadFgHistory(){try{const f=await j('https://api.alternative.me/fng/?limit=0',3);for(const x of f.data)EXT.fg.set(Math.floor(+x.timestamp*1000/DAYMS)*DAYMS,+x.value);console.log(`Fear & Greed: ${f.data.length} Tage Verlauf`)}catch(e){console.warn('Fear-&-Greed-Verlauf:',e.message)}}

function logRun(buys){
  const now=Date.now(),t=iso(now),mon=t.slice(0,7),all=Object.values(results);
  appendCsv(hourFile(TIERS.signale[0].dir,now),HS,markets.filter(m=>results[m.market]&&eligible(m)).map(m=>{const r=results[m.market];return[t,m.market,m.last,Math.round(m.vol),Math.round(m.vol3d),m.chg.toFixed(2),r.rsi.toFixed(1),r.p.toFixed(3),r.ev.toFixed(3),r.sig[1]]}));
  appendCsv(`laeufe/${mon}.csv`,['zeit_utc','zeiteinheit','maerkte','kauf_signale','meiden','modell_signale','basis_trefferquote','top10_trefferquote','top10_ergebnis_r','btc_eur','dauer_s'],
    [[t,TF,markets.filter(eligible).length,all.filter(r=>r.sig[0]>0).length,all.filter(r=>r.sig[0]<0).length,model.n,model.baseWin.toFixed(3),model.top.win.toFixed(3),model.top.r.toFixed(3),markets.find(m=>m.market==='BTC'+QS)?.last??'',((now-T0)/1000).toFixed(0)]]);
  appendCsv(`meldungen/${mon}.csv`,['zeit_utc','titel','text'],buys.map(b=>[t,b.t,b.b]));
}

/* ---------- Aufräumen und Verdichten ---------- */
function files(dir){const out=[];if(!fs.existsSync(dir))return out;for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(e.name==='.git')continue;const p=dir+'/'+e.name;if(e.isDirectory())out.push(...files(p));else out.push(p)}return out}
function readCsv(p){const t=p.endsWith('.gz')?zlib.gunzipSync(fs.readFileSync(p)).toString('utf8'):fs.readFileSync(p,'utf8');const [h,...r]=t.trim().split('\n');return{h,rows:r.filter(Boolean)}}
const bucket=(t,res)=>{if(res>=1440)return t.slice(0,10)+' 00:00';const mins=+t.slice(11,13)*60+ +t.slice(14,16),b=Math.floor(mins/res)*res;return t.slice(0,11)+String(Math.floor(b/60)).padStart(2,'0')+':'+String(b%60).padStart(2,'0')};
const nfmt=v=>String(+(+v).toPrecision(10));
function aggregate(kind,rows,res){
  const out=new Map();
  for(const r of rows.slice().sort()){const c=r.split(','),k=bucket(c[0],res)+'|'+c[1],x=out.get(k);
    if(kind!=='kurse'){if(!x)out.set(k,[bucket(c[0],res),...c.slice(1)]);continue}
    if(!x)out.set(k,[bucket(c[0],res),c[1],+c[2],+c[3],+c[4],+c[5],+c[6]]);
    else{x[3]=Math.max(x[3],+c[3]);x[4]=Math.min(x[4],+c[4]);x[5]=+c[5];x[6]+=+c[6]}}
  return [...out.values()].map(x=>kind!=='kurse'?x.join(','):[x[0],x[1],...x.slice(2).map(nfmt)].join(','));
}
function writeDay(dir,day,h,rows){
  const f=`${LOG}/${dir}/${day.slice(0,4)}/${day}.csv.gz`;fs.mkdirSync(path.dirname(f),{recursive:true});
  if(fs.existsSync(f)){const old=readCsv(f);rows=[...old.rows,...rows]}
  fs.writeFileSync(f,zlib.gzipSync([h,...rows].join('\n')+'\n',{level:9}));
}
function housekeeping(){
  const now=Date.now(),curHour=hourFile('',now).slice(-17,-4);let packed=0,thinned=0,deleted=0;
  // Abgeschlossene Stundendateien packen
  for(const p of files(LOG)){const m=path.basename(p).match(/^(\d{4}-\d{2}-\d{2}-\d{2})\.csv$/);if(m&&m[1]<curHour){const x=readCsv(p);mergeGz(p+'.gz',x.h,x.rows);fs.unlinkSync(p);packed++}}
  // Ältere Stufen verdichten bzw. löschen
  for(const [kind,tiers] of Object.entries(TIERS)){
    tiers.forEach((tier,i)=>{
      const cut=dayOf(now-tier.days*DAY_MS),byDay={};
      for(const p of files(`${LOG}/${tier.dir}`)){const m=path.basename(p).match(/^(\d{4}-\d{2}-\d{2})/);if(m&&m[1]<cut)(byDay[m[1]]||(byDay[m[1]]=[])).push(p)}
      for(const [day,ps] of Object.entries(byDay)){
        const next=tiers[i+1];
        if(next){let h='',rows=[];for(const p of ps){const x=readCsv(p);h=x.h;rows.push(...x.rows)}writeDay(next.dir,day,h,aggregate(kind,rows,next.res));thinned++}
        else deleted++;
        ps.forEach(p=>fs.unlinkSync(p));
      }
    });
  }
  // Übernahme aus älteren Versionen des Bots
  for(const p of files(`${LOG}/kurse/3min`)){const x=readCsv(p),day=path.basename(p).slice(0,10);writeDay('kurse/5m',day,x.h,aggregate('kurse',x.rows,5));fs.unlinkSync(p);thinned++}
  for(const p of files(`${LOG}/signale`).filter(p=>/signale\/\d{4}\//.test(p))){const x=readCsv(p),day=path.basename(p).slice(0,10);writeDay('signale/1h',day,x.h,aggregate('signale',x.rows,60));fs.unlinkSync(p);thinned++}
  for(const p of files(`${LOG}/markt`)){fs.unlinkSync(p);deleted++}
  // Monatsdateien (Läufe, Meldungen) nach 3 Jahren löschen
  const cutMon=dayOf(now-1095*DAY_MS).slice(0,7);
  for(const p of [...files(`${LOG}/laeufe`),...files(`${LOG}/meldungen`),...files(`${LOG}/papier`)]){const m=path.basename(p).match(/^(\d{4}-\d{2})\.csv/);if(m&&m[1]<cutMon){fs.unlinkSync(p);deleted++}}
  const prune=d=>{if(!fs.existsSync(d))return;for(const e of fs.readdirSync(d,{withFileTypes:true}))if(e.isDirectory()&&e.name!=='.git'){prune(d+'/'+e.name);if(!fs.readdirSync(d+'/'+e.name).length)fs.rmdirSync(d+'/'+e.name)}};prune(LOG);
  if(packed||thinned||deleted)console.log(`Aufgeräumt: ${packed} Stunden gepackt, ${thinned} Tage verdichtet, ${deleted} gelöscht.`);
}

/* ---------- Langzeitverlauf: bis 24 Monate Kerzen je Markt, zwischengespeichert im Runner ---------- */
// Geladen werden 24 Monate; trainiert wird auf 12 oder 24 Monaten, je nach wöchentlichem Vergleich (st.histDays)
const HIST_MAX=+(process.env.HIST_MAX||730), CACHE=process.env.CACHE_DIR||'verlauf', LONG_V=2;   // 2: Umstellung auf USDC-Märkte
const winDays=()=>Math.min(HIST_MAX,st.histDays||365);
// Lädt [start,end] in Fenstern zu höchstens 1440 Kerzen (unabhängig von der Sortierung der Antwort)
async function fetchRange(mk,start,end,map){
  const step=TFH[TF]*36e5,W=1440*step;let n=0;
  for(let s=Math.floor(start);s<end;s+=W){const e=Math.min(Math.floor(end),s+W-1);
    const rows=await j(`${API}/${mk}/candles?interval=${TF}&limit=1440&start=${s}&end=${e}`);
    if(Array.isArray(rows))for(const r of rows){const t=+r[0];if(t>=start&&t<=end){map.set(t,[t,+r[1],+r[2],+r[3],+r[4],+r[5]]);n++}}}
  return n;
}
async function history(mk,days=HIST_MAX){
  const now=Date.now(),from=now-days*DAY_MS,f=`${CACHE}/${TF}/${mk}.json.gz`;
  let c={full:false,days:0,rows:[]};try{c=JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8'))}catch(e){}
  if(c.full&&!c.days)c.days=365;                                           // Zwischenspeicher der Vorversion
  const map=new Map();for(const r of c.rows)if(r[0]>=from)map.set(r[0],r);
  if(!c.full||!map.size)await fetchRange(mk,from,now,map);                 // erstmals: ganzer Zeitraum
  else{let lo=Infinity,hi=0;for(const t of map.keys()){if(t<lo)lo=t;if(t>hi)hi=t}
    if(c.days<days)await fetchRange(mk,from,lo-1,map);                     // Zeitraum verlängert: Älteres ergänzen
    await fetchRange(mk,hi,now,map)}                                       // danach: nur Neues
  const rows=[...map.values()].sort((a,b)=>a[0]-b[0]);
  fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,zlib.gzipSync(JSON.stringify({full:true,days,rows})));
  return rows;
}
function packModel(m){
  const q=m.allP,N=Math.min(1000,q.length),allP=Array.from({length:N},(_,i)=>+q[Math.round(i*(q.length-1)/Math.max(1,N-1))].toFixed(6));
  return{w:m.w,b:m.b,mu:m.mu,sd:m.sd,base:m.base,buckets:m.buckets,allP,baseWin:m.baseWin,baseR:m.baseR,coin:m.coin,n:m.n,ntest:m.ntest,
    from:new Date(m.from).toISOString(),to:new Date(m.to).toISOString(),tf:m.tf,trained:m.trained,top:m.top,top2:m.top2,merkmale:FEATSET,tage:winDays()};
}
// Einmal täglich: 24 Monate laden, wöchentliche Analysen, Modell trainieren und veröffentlichen
// Kalibrierung des Kurzfrist-Modells mit den live geloggten Wahrscheinlichkeiten (nicht mit Trainingsdaten):
// je Markt und Stunde die genannte Trefferwahrscheinlichkeit gegen das, was in den 48 h danach passiert ist (Ziel vor Stop?)
function kalibrierungSchreiben(hist){
  const H=36e5,cut=Date.now()-GEO.h*H-H,pred=new Map();
  for(const p of [...files(LOG+'/signale/1h'),...files(LOG+'/signale/lauf')]){if(!/\.csv(\.gz)?$/.test(p))continue;
    let x;try{x=readCsv(p)}catch(e){continue}
    const h=x.h.split(','),it=h.indexOf('zeit_utc'),im=h.indexOf('markt'),ip=h.indexOf('treffer_wahrsch'),is=h.indexOf('signal');if(ip<0||im<0)continue;
    for(const r of x.rows){const c=r.split(','),mk=c[im];if(!hist[mk])continue;
      const t=Date.parse(c[it].replace(' ','T')+':00Z'),pv=+c[ip];if(!(t<=cut)||!(pv>=0&&pv<=1))continue;
      pred.set(mk+'|'+Math.floor(t/H)*H,{p:pv,signal:c[is]||''})}}
  const paare=[];
  for(const [k,v] of pred){const [mk,hk]=k.split('|'),d=hist[mk];
    let lo=0,hi=d.ts.length-1;while(lo<hi){const m=(lo+hi+1)>>1;d.ts[m]<=+hk?lo=m:hi=m-1}
    if(d.ts[lo]>+hk||lo+1>=d.c.length)continue;const o=outcomeG(d,lo,GEO);paare.push({p:v.p,y:o.y,r:o.r,signal:v.signal})}
  const k=kalibrierung(paare),stark=paare.filter(x=>/Starker Kauf/i.test(x.signal));
  const out={erstellt:new Date().toISOString(),zeitraum_bis:new Date(cut).toISOString(),handelsaufbau:GEO,...k,
    starker_kauf:{n:stark.length,trefferquote_pct:stark.length?+(stark.reduce((s,x)=>s+x.y,0)/stark.length*100).toFixed(1):null,erwartung_r:stark.length?+(stark.reduce((s,x)=>s+x.r,0)/stark.length).toFixed(3):null}};
  fs.mkdirSync(LOG+'/analyse',{recursive:true});fs.writeFileSync(LOG+'/analyse/kalibrierung.json',JSON.stringify(out,null,1));
  console.log(`Kalibrierung: ${k.n} Vorhersagen, Brier ${k.brier} (Basis ${k.brier_basis}), Skill ${k.skill}`);
}
async function longTrain(){
  const t0=Date.now(),c0=bvCount;st.longTryAt=t0;
  const list=markets.filter(eligible).map(m=>m.market);if(!list.includes('BTC'+QS))list.push('BTC'+QS);
  const hist={};let bars=0;
  await pool(list,3,async mk=>{const rows=await history(mk);if(rows.length>=300){hist[mk]=prep(rows,mk);bars+=rows.length}});
  const mk=Object.keys(hist).length;
  console.log(`Langzeitverlauf: ${mk} Märkte, ${bars.toLocaleString('de-CH')} Kerzen (bis ${HIST_MAX} Tage), ${bvCount-c0} Abfragen, ${((Date.now()-t0)/1e3).toFixed(0)} s.`);
  if(!hist['BTC'+QS]||mk<3)throw new Error('Langzeitverlauf unvollständig');
  setBtc(hist);await loadFgHistory();loadExtLog();
  try{kalibrierungSchreiben(hist)}catch(e){console.warn('Kalibrierung',e.message)}
  if(!st.winAt||Date.now()-st.winAt>7*DAY_MS)await windowAB(hist);
  const minTs=Date.now()-winDays()*DAY_MS;let inWin=0;for(const d of Object.values(hist))for(const t of d.ts)if(t>=minTs)inWin++;
  if(!st.geoAt||Date.now()-st.geoAt>7*DAY_MS)await geoAnalysis(hist,minTs);
  if(!st.featAt||Date.now()-st.featAt>7*DAY_MS)await featureAB(hist,minTs);
  setFeatSet(st.featSet||'v1');
  const t1=Date.now();
  await trainModel(hist,Math.max(1,Math.round(inWin/450000)),minTs);
  st.model=packModel(model);st.modelAt=Date.now();st.longTryAt=0;   // Sperre nur nach Fehlschlägen
  fs.mkdirSync(LOG+'/analyse',{recursive:true});
  fs.writeFileSync(LOG+'/analyse/modell.json',JSON.stringify({...st.model,merkmal_namen:ACTIVE.map(F=>F.n),gebuehr_pro_seite:FEE}));
  console.log(`Langzeitmodell (${winDays()} Tage): ${model.n.toLocaleString('de-CH')} Signale, ${model.from.toISOString().slice(0,10)} bis ${model.to.toISOString().slice(0,10)}, Basis ${(model.baseWin*100).toFixed(0)} %, Top-10 % ${(model.top.win*100).toFixed(0)} % / ${fmtR(model.top.r)} (${((Date.now()-t1)/1e3).toFixed(0)} s)`);
  setBtc();
}

/* ---------- 12 gegen 24 Monate Lerndaten: wöchentlicher Vergleich auf denselben 3 Testmonaten ---------- */
async function windowAB(src){
  const t0=Date.now(),now=t0,testFrom=now-91*DAY_MS,hb=horBars(),gap=hb*TFH[TF]*36e5,D=Object.values(src);
  const stride=Math.max(1,Math.round(D.reduce((s,d)=>s+d.c.length,0)/500000)),S=[];let oldest=Infinity;
  for(const d of D)for(let i=210;i<d.c.length-hb;i+=stride)if(d.A[i]){const o=outcome(d,i);S.push({ts:d.ts[i],x:feat(d,i),y:o.y,r:o.r});if(d.ts[i]<oldest)oldest=d.ts[i]}
  const test=S.filter(s=>s.ts>=testFrom);if(test.length<2000)return console.log('Zu wenig Daten für den Lernfenster-Vergleich.');
  const res={};
  for(const W of [365,730]){
    // Trainiert wird nur auf Daten vor dem Testzeitraum (mit Abstand, damit kein Ergebnis in den Test hineinreicht)
    const tr=S.filter(s=>s.ts<testFrom-gap&&s.ts>=now-W*DAY_MS),n=tr.length;if(n<2000){res[W]=null;continue}
    const X=new Float64Array(n*K),Y=new Float64Array(n);tr.forEach((s,i)=>{for(let k=0;k<K;k++)X[i*K+k]=s.x[k];Y[i]=s.y});
    const m=fit(X,Y,n,120),t=test.map(s=>[predict(m,s.x),s.r,s.y]).sort((a,b)=>b[0]-a[0]);
    const top=f=>{const q=t.slice(0,Math.max(1,Math.floor(t.length*f)));return{r:q.reduce((s,x)=>s+x[1],0)/q.length,w:q.reduce((s,x)=>s+x[2],0)/q.length}};
    const a=top(.1),b=top(.2);res[W]={n,top10_r:a.r,top10_win:a.w,top20_r:b.r,score:(a.r+b.r)/2};
  }
  const win=res[730]&&res[365]&&res[730].score>res[365].score+0.01?730:365;st.histDays=win;st.winAt=now;
  const days=Math.round((testFrom-oldest)/DAY_MS),d=iso(now);
  fs.mkdirSync(LOG+'/analyse',{recursive:true});
  const f=LOG+'/analyse/lernfenster.csv',head='datum_utc,lerndaten_monate,trainings_beispiele,erwartung_top10_r,trefferquote_top10,erwartung_top20_r,gewaehlt';
  const old=fs.existsSync(f)?fs.readFileSync(f,'utf8').trim().split('\n').slice(1):[];
  const line=W=>{const x=res[W];return x?[d,W/365*12,x.n,x.top10_r.toFixed(3),x.top10_win.toFixed(3),x.top20_r.toFixed(3),win===W?'ja':'nein'].join(','):[d,W/365*12,0,'','','','nein'].join(',')};
  fs.writeFileSync(f,[head,...old,line(365),line(730)].join('\n')+'\n');
  const af=LOG+'/analyse/aktuell.json';let ak={};try{ak=JSON.parse(fs.readFileSync(af,'utf8'))}catch(e){}
  fs.writeFileSync(af,JSON.stringify({...ak,lernfenster_monate:win/365*12,lernfenster_vergleich:{m12:res[365]&&+res[365].score.toFixed(3),m24:res[730]&&+res[730].score.toFixed(3),test_monate:3,verfuegbare_tage_vor_test:days,gemessen:new Date(now).toISOString()}},null,1));
  console.log(`Lernfenster-Vergleich (${((Date.now()-t0)/1e3).toFixed(0)} s, Test ${test.length} Beispiele): 12 Monate ${res[365]?fmtR(res[365].score):'–'}, 24 Monate ${res[730]?fmtR(res[730].score):'–'} → ${win/365*12} Monate`);
}

/* ---------- Welcher Trade-Aufbau lohnt sich nach Gebühren? (einmal pro Woche) ---------- */
async function geoAnalysis(src=data,minTs=0){
  const t0=Date.now(),S=[],tail=Math.round(48/TFH[TF]),D=Object.values(src);let cnt=0;for(const d of D)for(const t of d.ts)if(t>=minTs)cnt++;
  const stride=Math.max(1,Math.round(cnt/150000));
  for(const d of D)for(let i=210;i<d.c.length-tail;i+=stride)if(d.A[i]&&d.ts[i]>=minTs)S.push({d,i,ts:d.ts[i],x:feat(d,i)});
  if(S.length<2000)return console.log('Zu wenig Daten für die Aufbau-Analyse.');
  S.sort((a,b)=>a.ts-b.ts);const n=S.length,cut=Math.floor(n*.75),X=new Float64Array(n*K);
  S.forEach((s,i)=>{for(let k=0;k<K;k++)X[i*K+k]=s.x[k]});
  const res=[];
  for(const sl of [1,1.5,2,3])for(const minRisk of [0,0.015,0.025])for(const tp of [1.5,2,3])for(const h of [8,24,48]){
    const g={sl,minRisk,tp,h},Y=new Float64Array(n),Rr=new Float64Array(n);
    S.forEach((s,i)=>{const o=outcomeG(s.d,s.i,g);Y[i]=o.y;Rr[i]=o.r});
    const m=fit(X,Y,cut,60),test=[];for(let i=cut;i<n;i++)test.push([predict(m,S[i].x),Rr[i],Y[i]]);
    test.sort((a,b)=>b[0]-a[0]);
    const top=f=>{const t=test.slice(0,Math.max(1,Math.floor(test.length*f)));return{r:t.reduce((s,x)=>s+x[1],0)/t.length,w:t.reduce((s,x)=>s+x[2],0)/t.length,n:t.length}};
    const t10=top(.1),t20=top(.2),all=top(1);
    res.push({...g,base_r:all.r,top10_r:t10.r,top10_win:t10.w,top20_r:t20.r,top10_n:t10.n,score:(t10.r+t20.r)/2});
  }
  res.sort((a,b)=>b.score-a.score);
  const best=res[0];st.geo={sl:best.sl,minRisk:best.minRisk,tp:best.tp,h:best.h};st.geoAt=Date.now();GEO={...GEO,...st.geo};
  const days=Math.round((S[n-1].ts-S[0].ts)/DAY_MS);
  fs.mkdirSync(LOG+'/analyse',{recursive:true});
  fs.writeFileSync(LOG+'/analyse/geometrie.csv',['stop_atr,min_risiko_pct,ziel_r,haltedauer_h,erwartung_alle_r,erwartung_top10_r,trefferquote_top10,erwartung_top20_r,anzahl_top10',
    ...res.map(r=>[r.sl,r.minRisk*100,r.tp,r.h,r.base_r.toFixed(3),r.top10_r.toFixed(3),r.top10_win.toFixed(3),r.top20_r.toFixed(3),r.top10_n].join(','))].join('\n')+'\n');
  const af=LOG+'/analyse/aktuell.json';let ak={};try{ak=JSON.parse(fs.readFileSync(af,'utf8'))}catch(e){}
  fs.writeFileSync(af,JSON.stringify({...ak,merkmale:st.featSet||'v1',geo:st.geo,gemessen:new Date().toISOString(),zeiteinheit:TF,tage_daten:days,beispiele:n,
    erwartung_top10_r:+best.top10_r.toFixed(3),trefferquote_top10:+best.top10_win.toFixed(3),gebuehr_pro_seite:FEE},null,1));
  console.log(`Aufbau-Analyse (${res.length} Varianten, ${((Date.now()-t0)/1000).toFixed(0)} s): bester Aufbau Stop ${best.sl} ATR / min ${best.minRisk*100}%, Ziel ${best.tp} R, ${best.h} h → Top-10 % ${fmtR(best.top10_r)}`);
  // Nur bei einem Wechsel melden: Vorteil verloren oder wiedergewonnen
  const edge=best.top10_r>0;
  if(edge!==st.edge){
    if(!edge)await push('Kein Vorteil nach Gebühren','Auch der beste getestete Trade-Aufbau verliert nach Gebühren im Schnitt. Bis sich das ändert, kommen kaum Kauf-Signale.',3,'warning');
    else if(st.edge===false)await push('Wieder ein Vorteil nach Gebühren',`Die besten 10 % der Signale brachten zuletzt im Schnitt ${fmtR(best.top10_r)} pro Trade nach Gebühren. Kauf-Signale sind wieder möglich.`,3,'chart_with_upwards_trend');
    st.edge=edge}
}

/* ---------- Rückblick: Hätte das Modell die Gewinner der letzten 24h erkannt? (stündlich) ---------- */
function retro(){
  const now=Date.now(),hour=new Date(now).toISOString().slice(0,13);
  if(st.lastRetro===hour)return;st.lastRetro=hour;
  const H=Math.round(24/TFH[TF]),cut=now-26*36e5,hb=horBars();
  const movers=markets.filter(m=>eligible(m)&&data[m.market]&&Math.abs(m.chg)>=10);
  if(!movers.length)return;
  // Modell nur mit Daten trainieren, die VOR dem Rückblick-Zeitraum lagen
  const S=[];for(const d of Object.values(data))for(let i=210;i<d.c.length-hb;i++)if(d.A[i]&&d.ts[i]+hb*TFH[TF]*36e5<cut)S.push({x:feat(d,i),y:outcome(d,i).y});
  if(S.length<2000)return;
  const n=S.length,X=new Float64Array(n*K),Y=new Float64Array(n);S.forEach((s,i)=>{for(let k=0;k<K;k++)X[i*K+k]=s.x[k];Y[i]=s.y});
  const mp=fit(X,Y,n,120),allP=[];for(let i=0;i<n;i+=Math.max(1,Math.floor(n/3000)))allP.push(predict(mp,S[i].x));allP.sort((a,b)=>a-b);
  const evOf=p=>{let lo=0,hi=allP.length;while(lo<hi){const m=(lo+hi)>>1;allP[m]<p?lo=m+1:hi=m}return model.buckets[Math.min(9,Math.floor(lo/allP.length*10))].r};
  const rows=[];
  for(const m of movers){const d=data[m.market],N=d.c.length-1;let best=null;
    for(let i=N-H;i<N;i++){const p=predict(mp,feat(d,i)),ev=evOf(p);if(!best||ev>best.ev||(ev===best.ev&&p>best.p))best={i,p,ev}}
    const sig=best.ev>=.25?'Starker Kauf':best.ev>=.08?'Kauf':best.ev>-.08?'Neutral':'Meiden';
    rows.push([hour,m.market,m.chg.toFixed(1),iso(d.ts[best.i]),best.p.toFixed(3),best.ev.toFixed(3),sig,d.c[best.i],d.c[N],((d.c[N]/d.c[best.i]-1)*100).toFixed(1)]);}
  fs.mkdirSync(LOG+'/analyse',{recursive:true});
  const f=LOG+'/analyse/rueckblick.csv',head='erstellt_utc,markt,veraenderung_24h_pct,beste_stunde_utc,treffer_wahrsch,erwartung_r,signal_damals,kurs_damals,kurs_jetzt,seither_pct';
  const old=fs.existsSync(f)?fs.readFileSync(f,'utf8').trim().split('\n').slice(1).filter(l=>l.slice(0,10)>=new Date(now-30*864e5).toISOString().slice(0,10)):[];
  fs.writeFileSync(f,[head,...old,...rows.map(r=>r.join(','))].join('\n')+'\n');
  console.log(`Rückblick: ${rows.length} Coins mit ±10 % in 24h ausgewertet.`);
}

/* ---------- Merkmalgruppen: wöchentlich prüfen, ob sie die Vorhersage verbessern ---------- */
// Jede Gruppe wird mit und ohne getestet (übrige Auswahl gleich). Gesammelte Daten (Orderbuch, CoinGecko) erst ab 90 Tagen.
function coverageDays(g,now){
  if(g==='v2')return Infinity;let lo=Infinity;
  if(g==='fg')for(const t of EXT.fg.keys())lo=Math.min(lo,t);
  if(g==='ob')for(const m of EXT.ob.values())for(const t of m.keys())lo=Math.min(lo,t);
  if(g==='cg')for(const t of EXT.cg.keys())lo=Math.min(lo,t);
  return lo===Infinity?0:(now-lo)/DAY_MS;
}
async function featureAB(src=data,minTs=0){
  const t0=Date.now(),now=t0,hb=horBars(),gap=hb*TFH[TF]*36e5,D=Object.values(src);
  const cur=new Set(String(st.featSet||'v1').split('+').filter(x=>GROUP_NAMES[x]));
  setFeatSet('v2+fg+ob+cg');const ALL=ACTIVE.slice();
  let cnt=0;for(const d of D)for(const t of d.ts)if(t>=minTs)cnt++;
  const stride=Math.max(1,Math.round(cnt/400000)),S=[];
  for(const d of D)for(let i=210;i<d.c.length-hb;i+=stride)if(d.A[i]&&d.ts[i]>=minTs){const o=outcome(d,i);S.push({ts:d.ts[i],x:feat(d,i),y:o.y,r:o.r})}
  if(S.length<2000){setFeatSet(st.featSet||'v1');return console.log('Zu wenig Daten für den Merkmal-Vergleich.')}
  const score=(cols,testFrom)=>{const tr=S.filter(s=>s.ts<testFrom-gap),te=S.filter(s=>s.ts>=testFrom),k=cols.length,n=tr.length;
    const X=new Float64Array(n*k),Y=new Float64Array(n);tr.forEach((s,i)=>{cols.forEach((c,j)=>X[i*k+j]=s.x[c]);Y[i]=s.y});
    const m=fit(X,Y,n,120,k),t=te.map(s=>[predict(m,cols.map(c=>s.x[c])),s.r,s.y]).sort((a,b)=>b[0]-a[0]);
    const top=f=>{const q=t.slice(0,Math.max(1,Math.floor(t.length*f)));return{r:q.reduce((s,x)=>s+x[1],0)/q.length,w:q.reduce((s,x)=>s+x[2],0)/q.length}};
    const a=top(.1),b=top(.2);return{k,top10_r:a.r,top10_win:a.w,top20_r:b.r,score:(a.r+b.r)/2}};
  const d=iso(now),lines=[],vgl={};
  for(const g of Object.keys(GROUP_NAMES)){
    const cov=coverageDays(g,now),name=GROUP_NAMES[g];
    if(cov<90){cur.delete(g);vgl[g]={wartet:`${Math.floor(cov)} von 90 Tagen gesammelt`};lines.push([d,'mit '+name,'','','','',`wartet (${Math.floor(cov)}/90 Tage)`].join(','));console.log(`Merkmale ${name}: ${Math.floor(cov)} von 90 Tagen gesammelt, Test folgt`);continue}
    const testFrom=now-(cov>=winDays()?91:30)*DAY_MS;
    const colsA=ALL.map((F,k)=>(!F.g||(cur.has(F.g)&&F.g!==g))?k:-1).filter(k=>k>=0),colsB=ALL.map((F,k)=>(!F.g||(cur.has(F.g)&&F.g!==g)||F.g===g)?k:-1).filter(k=>k>=0);
    const A=score(colsA,testFrom),B=score(colsB,testFrom),use=B.score>A.score+0.01;
    if(use)cur.add(g);else cur.delete(g);vgl[g]={ohne:+A.score.toFixed(3),mit:+B.score.toFixed(3),genutzt:use};
    lines.push([d,'ohne '+name,A.k,A.top10_r.toFixed(3),A.top10_win.toFixed(3),A.top20_r.toFixed(3),use?'nein':'ja'].join(','),[d,'mit '+name,B.k,B.top10_r.toFixed(3),B.top10_win.toFixed(3),B.top20_r.toFixed(3),use?'ja':'nein'].join(','));
    console.log(`Merkmale ${name}: ohne ${fmtR(A.score)}, mit ${fmtR(B.score)} → ${use?'nutzen':'weglassen'}`);
  }
  setFeatSet(['v1',...cur].join('+'));st.featSet=FEATSET;st.featAt=now;
  fs.mkdirSync(LOG+'/analyse',{recursive:true});
  const f=LOG+'/analyse/merkmale.csv',head='datum_utc,variante,anzahl_merkmale,erwartung_top10_r,trefferquote_top10,erwartung_top20_r,gewaehlt';
  const old=fs.existsSync(f)?fs.readFileSync(f,'utf8').trim().split('\n').slice(1):[];
  fs.writeFileSync(f,[head,...old,...lines].join('\n')+'\n');
  const af=LOG+'/analyse/aktuell.json';let ak={};try{ak=JSON.parse(fs.readFileSync(af,'utf8'))}catch(e){}
  fs.writeFileSync(af,JSON.stringify({...ak,geo:st.geo||ak.geo,merkmale:FEATSET,merkmale_vergleich:{...vgl,gemessen:new Date(now).toISOString()}},null,1));
  console.log(`Merkmal-Vergleich (${((Date.now()-t0)/1e3).toFixed(0)} s, ${S.length} Beispiele): gewählt ${featLabel()}`);
}

/* ---------- Papierhandel: so würde der Bot über die Bitvavo-API handeln (simuliert, ohne echtes Geld) ---------- */
// Zwei Varianten mit denselben Signalen: «limit» kauft mit Limit-Order zum Geldkurs (0,15 %, verfällt nach 15 Min)
// und verkauft am Ziel per Limit; «markt» kauft und verkauft sofort zum Marktpreis (0,25 %). Stop-Loss immer als Marktorder.
const PAPER={kapital:1000,betrag:100,maxPos:10,maker:0.0005,taker:0.0005,limitMin:15,waehrung:'USDC'};   // Beträge in $, Gebühren der USDC-Märkte
const VARIANTS={limit:'Limit-Orders',markt:'Marktorders'};
const HP=['variante','markt','kauf_utc','kaufpreis','menge','verkauf_utc','verkaufspreis','grund','gebuehren_usd','ergebnis_usd','ergebnis_pct'];
async function paperStep(){
  const now=Date.now();
  if(st.paperQ!=='USDC'){if(st.paper)console.log('Papierhandel: Neustart in USDC (der EUR-Papierhandel vom '+new Date(st.paper.start).toISOString().slice(0,10)+' wird beendet).');st.paper=null;st.paperQ='USDC'}
  if(!st.paper)st.paper={start:now,prevOn:{},lastCheck:now-5*6e4,curve:[]};
  const P=st.paper;for(const k of Object.keys(VARIANTS))if(!P[k])P[k]={cash:PAPER.kapital,pos:{},orders:{},fees:0,closed:0,wins:0,pnl:0,storniert:0};
  // 1-Minuten-Kerzen seit der letzten Prüfung für alle offenen Positionen und Orders
  const need=new Set();for(const k of Object.keys(VARIANTS)){Object.keys(P[k].pos).forEach(m=>need.add(m));Object.keys(P[k].orders).forEach(m=>need.add(m))}
  const bars={},from=Math.max(P.lastCheck-6e4,now-6*36e5);
  await pool([...need],5,async mk=>{const r=await j(`${API}/${mk}/candles?interval=1m&limit=1440&start=${from}&end=${now}`);bars[mk]=(r||[]).map(k=>({t:+k[0],o:+k[1],h:+k[2],l:+k[3],c:+k[4]})).filter(b=>b.t+6e4<=now).sort((a,b)=>a.t-b.t)});
  const lastPx=mk=>BOOK[mk]?.bid??results[mk]?.d.c.at(-1)??bars[mk]?.at(-1)?.c;
  const rows=[];
  const close=(k,mk,price,fee,why,t)=>{const V=P[k],x=V.pos[mk],net=x.qty*price*(1-fee),res=net-x.cost;V.cash+=net;V.fees+=x.qty*price*fee;V.closed++;if(res>0)V.wins++;V.pnl+=res;
    rows.push([k,mk,iso(x.t),x.entry,+x.qty.toPrecision(10),iso(t),+price.toPrecision(8),why,(x.fee+x.qty*price*fee).toFixed(3),res.toFixed(3),(res/x.cost*100).toFixed(2)]);delete V.pos[mk]};
  const open=(k,mk,entry,qty,fee,t)=>{const a=results[mk]?.d?.A.at(-1)??entry*0.02,R=riskOf(entry,a),cost=entry*qty*(1+fee);
    P[k].pos[mk]={entry,qty,cost,fee:entry*qty*fee,t,R,stop:entry-R,tp:entry+GEO.tp*R,high:entry};P[k].fees+=entry*qty*fee};
  for(const k of Object.keys(VARIANTS)){const V=P[k];
    // Limit-Kauforders: ausgeführt, sobald der Kurs den Limitpreis erreicht; sonst nach 15 Min storniert
    for(const [mk,o] of Object.entries(V.orders)){const hit=(bars[mk]||[]).find(b=>b.t>=o.t-6e4&&b.l<=o.limit);
      if(hit){delete V.orders[mk];V.cash+=o.reserve;V.cash-=o.limit*o.qty*(1+PAPER.maker);open(k,mk,o.limit,o.qty,PAPER.maker,Math.max(hit.t,o.t))}
      else if(now-o.t>PAPER.limitMin*6e4){V.cash+=o.reserve;delete V.orders[mk];V.storniert++}}
    // Offene Positionen Minute für Minute: Stop-Loss (Marktorder), Ziel (Limit bzw. Markt), nachziehender Stop
    for(const [mk,x] of Object.entries(V.pos)){
      for(const b of bars[mk]||[]){if(b.t<x.t||!V.pos[mk])continue;
        if(b.l<=x.stop){close(k,mk,Math.min(x.stop,b.o),PAPER.taker,x.stop>x.entry?'Nachziehender Stop':'Stop-Loss',b.t);break}
        if(b.h>=x.tp){close(k,mk,k==='limit'?x.tp:Math.max(x.tp,b.o)*0.9995,k==='limit'?PAPER.maker:PAPER.taker,'Ziel',b.t);break}
        x.high=Math.max(x.high,b.h);if(x.high>=x.entry+x.R)x.stop=Math.max(x.stop,x.high-x.R)}
      if(!V.pos[mk])continue;const px=lastPx(mk);if(px==null)continue;
      if(now-x.t>=GEO.h*36e5)close(k,mk,px,PAPER.taker,'Haltedauer',now);
      else if(results[mk]&&results[mk].cal.q<=1)close(k,mk,px,PAPER.taker,'Verkaufssignal',now)}
  }
  // Neue Käufe: dieselben Signale, die du als Push bekommst
  for(const m of markets){const r=results[m.market];if(!r||!eligible(m))continue;const on=r.sig[0]>=LEVEL,prev=P.prevOn[m.market];P.prevOn[m.market]=on;if(!on||prev)continue;
    const bk=BOOK[m.market]||{bid:m.last,ask:m.last};
    for(const k of Object.keys(VARIANTS)){const V=P[k];if(V.pos[m.market]||V.orders[m.market])continue;
      if(Object.keys(V.pos).length+Object.keys(V.orders).length>=PAPER.maxPos||V.cash<PAPER.betrag)continue;
      if(k==='markt'){const q=PAPER.betrag/(bk.ask*(1+PAPER.taker));V.cash-=PAPER.betrag;open(k,m.market,bk.ask,q,PAPER.taker,now)}
      else{const q=PAPER.betrag/(bk.bid*(1+PAPER.maker));V.cash-=PAPER.betrag;V.orders[m.market]={limit:bk.bid,qty:q,reserve:PAPER.betrag,t:now}}}}
  P.lastCheck=now;
  rows.sort((a,b)=>a[5]<b[5]?-1:1);appendCsv(`papier/usdc-${iso(now).slice(0,7)}.csv`,HP,rows);
  // Übersicht für die App
  const sum={start:new Date(P.start).toISOString(),stand:new Date(now).toISOString(),betrag:PAPER.betrag,kapital:PAPER.kapital,waehrung:'USDC',varianten:{}};
  for(const [k,name] of Object.entries(VARIANTS)){const V=P[k];let val=V.cash;const pos=[];
    for(const [mk,x] of Object.entries(V.pos)){const px=lastPx(mk)??x.entry,v=x.qty*px*(1-PAPER.taker);val+=v;pos.push({markt:mk,kauf:x.entry,seit:new Date(x.t).toISOString(),kurs:px,ergebnis:+(v-x.cost).toFixed(2),stop:+x.stop.toPrecision(6),ziel:+x.tp.toPrecision(6)})}
    for(const o of Object.values(V.orders))val+=o.reserve;
    sum.varianten[k]={name,wert:+val.toFixed(2),ergebnis:+(val-PAPER.kapital).toFixed(2),ergebnis_pct:+((val/PAPER.kapital-1)*100).toFixed(2),realisiert:+V.pnl.toFixed(2),gebuehren:+V.fees.toFixed(2),
      trades:V.closed,gewinner:V.wins,offen:pos,orders:Object.keys(V.orders),storniert:V.storniert}}
  const day=iso(now).slice(0,13);if(!P.curve.length||P.curve.at(-1).t!==day)P.curve.push({t:day,limit:sum.varianten.limit.wert,markt:sum.varianten.markt.wert});else Object.assign(P.curve.at(-1),{limit:sum.varianten.limit.wert,markt:sum.varianten.markt.wert});
  P.curve=P.curve.slice(-24*60);sum.verlauf=P.curve;
  fs.mkdirSync(LOG+'/analyse',{recursive:true});fs.writeFileSync(LOG+'/analyse/papier.json',JSON.stringify(sum));
  console.log(`Papierhandel: Limit ${fmtEur(sum.varianten.limit.ergebnis)} (${Object.keys(P.limit.pos).length} offen, ${Object.keys(P.limit.orders).length} Orders), Markt ${fmtEur(sum.varianten.markt.ergebnis)} (${Object.keys(P.markt.pos).length} offen), ${rows.length} Verkäufe in diesem Lauf`);
}
const fmtEur=v=>(v>=0?'+':'')+v.toFixed(2)+' $';

/* ---------- Automatik: Top 5 mit Trendfilter 50 Tage gegen USDC ---------- */
// Startkapital 1000 € → USDC. 5 % bleiben als Reserve in USDC, je 19 % (bei nur 4 handelbaren Coins je 23,75 %) für die 5 grössten Coins (Marktkapitalisierung laut
// CoinGecko) mit liquidem USDC-Markt auf Bitvavo, solange der letzte Tagesschluss über dem 50-Tage-Durchschnitt liegt.
// Einmal pro Tag nach Tagesschluss (UTC): verkaufen, was das Kriterium nicht mehr erfüllt, kaufen, was neu dazukommt,
// Gewichte nachziehen, wenn ein Coin mehr als 5 Prozentpunkte vom Ziel abweicht. Nur Marktorders, Gebühr 0,05 %.
// Der Bot führt ein eigenes Kassenbuch und handelt nur damit: andere Guthaben auf dem Konto bleiben unberührt.
// Modus: «papier» (Standard, simuliert), «live» (echte Orders, nur mit API-Schlüssel), «pausiert».
// Steuerung per ntfy-Befehlskanal: «auto status», «auto start», «auto stopp», «auto verkaufen», «auto papier»,
// «auto test», «auto bestätigen ein|aus», «auto ja».
// Ablauf pro Tag: Rangliste → Signale → Plan (auto-logik.mjs) → Risikoprüfung jeder Order (pruefeOrder, Grenzen in RISK)
// → Plan nach analyse/auto-plan.json → Ausführung (mit erneuter Prüfung) oder Warten auf «auto ja».
// AUTO (Strategie) und RISK (Risikoprüfung) stehen in auto-logik.mjs
const BV_KEY=process.env.BITVAVO_KEY||'',BV_SECRET=process.env.BITVAVO_SECRET||'';
const autoCmds=[];
// Verschlüsselung für Daten im öffentlichen Logbuch (AES-256-GCM, Schlüssel per PBKDF2 aus dem ntfy-Kanal)
function verschluesseln(obj){const salt=crypto.randomBytes(16),iv=crypto.randomBytes(12),key=crypto.pbkdf2Sync(TOPIC,salt,150000,32,'sha256'),c=crypto.createCipheriv('aes-256-gcm',key,iv);
  const enc=Buffer.concat([c.update(JSON.stringify(obj),'utf8'),c.final(),c.getAuthTag()]);
  return{v:1,kdf:'pbkdf2-sha256-150000',salt:salt.toString('base64'),iv:iv.toString('base64'),data:enc.toString('base64')}}
function entschluesseln(e){const b=x=>Buffer.from(x,'base64'),d=b(e.data),key=crypto.pbkdf2Sync(TOPIC,b(e.salt),150000,32,'sha256'),de=crypto.createDecipheriv('aes-256-gcm',key,b(e.iv));
  de.setAuthTag(d.subarray(d.length-16));return JSON.parse(Buffer.concat([de.update(d.subarray(0,d.length-16)),de.final()]).toString('utf8'))}
// Analyse-Datei schreiben: im Live-Betrieb verschlüsselt (name.enc) und öffentlich nur ein Hinweis (name.json)
function schreibeAnalyse(name,obj,geheim){fs.mkdirSync(LOG+'/analyse',{recursive:true});const f=LOG+'/analyse/'+name;
  if(geheim){fs.writeFileSync(f+'.enc',JSON.stringify(verschluesseln(obj)));fs.writeFileSync(f+'.json',JSON.stringify({stand:new Date().toISOString(),modus:obj.modus??null,verschluesselt:true}))}
  else{fs.writeFileSync(f+'.json',JSON.stringify(obj,null,1));if(fs.existsSync(f+'.enc'))fs.unlinkSync(f+'.enc')}}
// Orders im Live-Betrieb: verschlüsselte Monatsdatei statt öffentlicher CSV
function appendEnc(rel,zeilen){const f=LOG+'/'+rel;fs.mkdirSync(path.dirname(f),{recursive:true});let alt=[];
  try{if(fs.existsSync(f))alt=entschluesseln(JSON.parse(fs.readFileSync(f,'utf8')))}catch(e){console.warn('Orderbuch entschlüsseln',e.message)}
  fs.writeFileSync(f,JSON.stringify(verschluesseln([...alt,...zeilen])))}
async function priv(method,pathQ,body){
  const ts=Date.now(),b=body?JSON.stringify(body):'';
  const sig=crypto.createHmac('sha256',BV_SECRET).update(ts+method+'/v2'+pathQ+b).digest('hex');
  const r=await fetch(API+pathQ,{method,headers:{'Bitvavo-Access-Key':BV_KEY,'Bitvavo-Access-Signature':sig,'Bitvavo-Access-Timestamp':String(ts),'Bitvavo-Access-Window':'10000','Content-Type':'application/json'},body:b||undefined});
  const t=await r.text();let o;try{o=JSON.parse(t)}catch(e){o={raw:t}}
  if(!r.ok)throw new Error(`${method} ${pathQ.split('?')[0]} → ${r.status} ${o.errorCode??''} ${o.error??t.slice(0,120)}`);return o}
function ordersHeute(A){return A.ordersHeute&&A.ordersHeute.tag===tagUTC(Date.now())?A.ordersHeute.n:0}
function zaehleOrder(A){const t=tagUTC(Date.now());A.ordersHeute={tag:t,n:(A.ordersHeute?.tag===t?A.ordersHeute.n:0)+1}}
function autoNew(modus,cash,start_eur=null){return{modus,start:Date.now(),start_usdc:cash,start_eur,cash,pos:{},tag:null,trades:0,fees:0,kurve:[],log:[]}}
async function autoBalance(){const b=await priv('GET','/balance');return Object.fromEntries(b.map(x=>[x.symbol,+x.available]))}
// Live-Order ausführen und Kassenbuch nachführen; gibt die Zeile fürs Protokoll zurück
async function autoOrder(A,c,side,{amount,amountQuote},px,erw=null){
  const mk=c+'-USDC';
  if(A.modus!=='live'){   // Papier: zum Brief-/Geldkurs plus Gebühr
    if(side==='buy'){const q=amountQuote*(1-AUTO.fee)/px;A.pos[c]=(A.pos[c]||0)+q;A.cash-=amountQuote;A.fees+=amountQuote*AUTO.fee;return{side,c,menge:q,usdc:amountQuote,preis:px}}
    const v=amount*px,f=v*AUTO.fee;A.pos[c]-=amount;if(A.pos[c]<1e-12)delete A.pos[c];A.cash+=v-f;A.fees+=f;return{side,c,menge:amount,usdc:v-f,preis:px}}
  const body={market:mk,side,orderType:'market',operatorId:AUTO.operatorId,...(amount!=null?{amount:String(amount)}:{amountQuote:amountQuote.toFixed(2)})};
  const o=await priv('POST','/order',body);
  const fa=+o.filledAmount||0,fq=+o.filledAmountQuote||0,fee=+o.feePaid||0,fc=o.feeCurrency;
  if(side==='buy'){A.pos[c]=(A.pos[c]||0)+fa-(fc===c?fee:0);A.cash-=fq+(fc==='USDC'?fee:0)}
  else{A.pos[c]=(A.pos[c]||0)-fa;if(A.pos[c]<1e-12)delete A.pos[c];A.cash+=fq-(fc==='USDC'?fee:0)}
  A.fees+=fc==='USDC'?fee:fee*px;saveState();   // sofort sichern, damit ein Abbruch keine Doppel-Order auslöst
  // Antwort von Bitvavo prüfen: Kurs, Gebühr, Füllung. Auffällig → Fehler, die Automatik pausiert (Kassenbuch ist bereits nachgeführt)
  const pa=pruefeAusfuehrung(erw||{seite:side==='buy'?'kauf':'verkauf',menge:amount,betrag_usdc:amountQuote,kurs:px},o);
  (A.ausfuehrungen||(A.ausfuehrungen=[])).push({t:new Date().toISOString(),c,side,ok:pa.ok,grund:pa.grund||null,status:o.status,menge:fa,usdc:fq,gebuehr:fee,gebuehr_waehrung:fc});A.ausfuehrungen=A.ausfuehrungen.slice(-50);
  return{side,c,menge:fa,usdc:fq,preis:fa?fq/fa:px,status:o.status,orderId:o.orderId,auffaellig:pa.ok?null:pa.grund}}
async function autoStep(tick24){
  if(!st.auto)st.auto=autoNew('papier',AUTO.start_eur/(+tick24['USDC-EUR']?.last||0.9)*(1-AUTO.umtausch));
  const MKD={};try{for(const x of await j(API+'/markets'))MKD[x.market]=x.quantityDecimals!=null?+x.quantityDecimals:6}catch(e){}
  const A=st.auto,msgs=[],usdcEur=+tick24['USDC-EUR']?.last||0.9,hasKey=!!(BV_KEY&&BV_SECRET);
  // Befehle
  for(const cmd of autoCmds){
    try{
      if(cmd==='start'){
        if(!hasKey){msgs.push(['Automatik: kein API-Schlüssel','Lege BITVAVO_KEY und BITVAVO_SECRET als GitHub-Secrets an (nur «Anzeigen» und «Handeln», ohne Auszahlung). Bis dahin bleibt die Automatik im Demo-Modus.']);continue}
        if(A.modus==='live'){A.modus='live';msgs.push(['Automatik läuft bereits','Modus live.']);continue}
        if(A.modus==='pausiert'&&A.live){A.modus='live';A.tag=null;msgs.push(['Automatik wieder live','Handel ab dem nächsten Lauf.']);continue}
        const bal=await autoBalance(),eur=bal.EUR||0;
        if(eur<AUTO.start_eur){msgs.push(['Automatik: zu wenig EUR',`Verfügbar ${eur.toFixed(2)} €, nötig ${AUTO.start_eur} €. Bitte einzahlen und «auto start» erneut senden.`]);continue}
        const o=await priv('POST','/order',{market:'USDC-EUR',side:'buy',orderType:'market',amountQuote:String(AUTO.start_eur),operatorId:AUTO.operatorId});
        const got=(+o.filledAmount||0)-(o.feeCurrency==='USDC'?+o.feePaid||0:0);
        const pu=pruefeAusfuehrung({seite:'kauf',betrag_usdc:AUTO.start_eur,kurs:usdcEur},{...o,filledAmountQuote:o.filledAmountQuote});
        if(!pu.ok){msgs.push(['Automatik: Umtausch auffällig',`${pu.grund}. Die Automatik bleibt im Demo-Modus. Bitte im Bitvavo-Konto prüfen.`]);continue}
        st.auto=autoNew('live',got);st.auto.live=true;st.auto.bestaetigen=true;st.auto.umtausch={eur:+o.filledAmountQuote||AUTO.start_eur,usdc:got,gebuehr:+o.feePaid||0,waehrung:o.feeCurrency};saveState();
        msgs.push(['Automatik gestartet (live)',`${AUTO.start_eur} € in ${got.toFixed(2)} USDC umgetauscht. Für den Anfang ist der Bestätigungsmodus eingeschaltet: Der Bot schickt den Plan und kauft erst nach «auto ja» (oder Knopf «Plan ausführen» in der App). Jede echte Ausführung wird geprüft; ist etwas auffällig, pausiert die Automatik.`]);
      }else if(cmd==='stopp'||cmd==='stop'){A.modus='pausiert';msgs.push(['Automatik pausiert','Keine neuen Orders. Bestände bleiben liegen. «auto start» setzt fort, «auto verkaufen» verkauft alles in USDC.'])}
      else if(cmd==='verkaufen'){const sold=[],rest=[];if(A.live)A.modus='live';
        for(const [c,q] of Object.entries({...A.pos})){const bk=await j(`${API}/ticker/book?market=${c}-USDC`);const d=MKD[c+'-USDC']??6;
          let amt=floorDec(q,d);if(A.live){const bal=await autoBalance();amt=floorDec(Math.min(q,bal[c]||0),d)}
          if(amt*(+bk.bid)<AUTO.minOrder){rest.push(`${c} (${A.live&&amt<floorDec(q,d)?'auf dem Konto nur '+amt:'unter der Mindestorder'})`);continue}
          {const o={seite:'verkauf',coin:c,markt:c+'-USDC',menge:amt,kurs:+bk.bid,betrag_usdc:amt*+bk.bid};
            const pr=pruefeOrder(o,{pos:A.pos,bal:A.live?await autoBalance():null,books:{[c]:{bid:+bk.bid,ask:+bk.ask}},manuell:true});
            if(!pr.ok){msgs.push(['Automatik: Verkauf blockiert',`${c}: ${pr.grund}`]);continue}
            if(pr.warnung)msgs.push(['Automatik: Warnung',`${c}: ${pr.warnung}`]);
            const r=await autoOrder(A,c,'sell',{amount:amt},+bk.bid);zaehleOrder(A);sold.push(`${c} ${r.usdc.toFixed(2)} USDC`);if(r.auffaellig)msgs.push(['Automatik: Ausführung auffällig',`${c}: ${r.auffaellig}`])}}
        A.modus='pausiert';msgs.push([rest.length?'Automatik: nicht alles verkauft':'Automatik: alles verkauft',(sold.length?'Verkauft: '+sold.join(', '):'Nichts verkauft')+(rest.length?'. Nicht verkauft: '+rest.join(', '):'')+`. Bestand ${A.cash.toFixed(2)} USDC, pausiert.`])}
      else if(cmd==='papier'){if(A.live&&Object.keys(A.pos).length){msgs.push(['Automatik: erst verkaufen','Es gibt noch echte Positionen. Zuerst «auto verkaufen».']);continue}
        const warLive=!!A.live;st.auto=autoNew('papier',AUTO.start_eur/usdcEur*(1-AUTO.umtausch));msgs.push(['Automatik im Demo-Modus',(warLive?`Live beendet. Die ${A.cash.toFixed(2)} USDC bleiben auf deinem Bitvavo-Konto. `:'')+'Ab jetzt wird nur simuliert (Start mit 1000 €). Die API wird nicht mehr benutzt.'])}
      else if(cmd==='demo-konto'){                                   // Demo mit dem aktuellen Gesamtwert des Bitvavo-Kontos (nur lesen)
        if(A.live){msgs.push(['Automatik: läuft live','Das Demo-Konto kann nur ausserhalb des Live-Betriebs neu gesetzt werden.']);continue}
        if(!hasKey){msgs.push(['Automatik: kein API-Schlüssel','Ohne Schlüssel kann der Kontowert nicht gelesen werden.']);continue}
        const bal=await priv('GET','/balance');
        const eurOf=(sym,q)=>sym==='EUR'?q:sym==='USDC'?q*usdcEur:(+tick24[sym+'-EUR']?.last||0)*q||(+tick24[sym+'-USDC']?.last||0)*q*usdcEur;
        const eur=bal.reduce((s,x)=>s+eurOf(x.symbol,+x.available+ +(x.inOrder||0)),0);
        if(!(eur>=AUTO.minOrder*10)){msgs.push(['Automatik: Kontowert zu klein',`Gesamtwert ${eur.toFixed(2)} €, das Demo-Konto bleibt unverändert.`]);continue}
        const usdc=eur/usdcEur*(1-AUTO.umtausch);
        st.auto=autoNew('papier',usdc,+eur.toFixed(2));st.auto.privat=true;
        msgs.push(['Automatik: Demo mit Kontowert',`Das Demo-Konto startet neu mit dem aktuellen Gesamtwert deines Bitvavo-Kontos: ${eur.toFixed(2)} € = ${usdc.toFixed(2)} USDC (nach ${(AUTO.umtausch*100).toFixed(2)} % Umtausch). Es wird nur simuliert. Weil der Betrag echt ist, liegen die Demo-Daten ab jetzt verschlüsselt im Logbuch.`])}
      else if(cmd==='status')A.statusPush=true;
      else if(cmd==='bestaetigen-ein'){A.bestaetigen=true;msgs.push(['Automatik: Bestätigung ein','Ab jetzt schickt der Bot den Plan des Tages und führt ihn erst nach «auto ja» aus (gültig bis 23:59 UTC).'])}
      else if(cmd==='bestaetigen-aus'){A.bestaetigen=false;msgs.push(['Automatik: Bestätigung aus','Der Plan wird wieder direkt ausgeführt (nach der Risikoprüfung).'])}
      else if(cmd==='ja'&&!(A.plan&&A.plan.status==='wartet'))msgs.push(['Automatik: kein Plan wartet','Es gibt gerade keinen Plan, der auf Bestätigung wartet.']);
    }catch(e){msgs.push(['Automatik: Fehler bei «auto '+cmd+'»',String(e.message).slice(0,200)])}
  }
  // Lesetest des API-Schlüssels (nur Kontostand abfragen, kein Handel): beim ersten Erkennen, auf «auto test» und einmal täglich.
  // Beträge gehen nur per Push an dich, ins öffentliche Logbuch kommt nur «ok» oder der Fehler.
  if(hasKey&&(autoCmds.includes('test')||!st.auto.kontoTest||Date.now()-st.auto.kontoTest.t>DAY_MS)){
    try{const bal=await priv('GET','/balance');const pos=bal.filter(x=>+x.available+ +(x.inOrder||0)>0);
      st.auto.kontoTest={t:Date.now(),ok:true,waehrungen:pos.length};
      msgs.push(['API-Schlüssel funktioniert ✓','Kontostand abgefragt (nur gelesen, nichts gehandelt): '+(pos.map(x=>`${x.symbol} ${(+x.available+ +(x.inOrder||0)).toLocaleString('de-CH',{maximumFractionDigits:x.symbol==='EUR'||x.symbol==='USDC'?2:6})}`).join(', ')||'kein Guthaben')+(st.auto.live?'. Die Automatik läuft mit echtem Geld (Modus '+st.auto.modus+').':'. Die Automatik bleibt im Demo-Modus.')])}
    catch(e){st.auto.kontoTest={t:Date.now(),ok:false,fehler:String(e.message).slice(0,160)};msgs.push(['API-Schlüssel: Fehler',String(e.message).slice(0,200)+'. Bitte Schlüssel und Rechte bei Bitvavo prüfen.'])}
  }
  // Kontostand für die App (nur lesen). Verschlüsselt mit dem ntfy-Kanal als Schlüssel: Das Logbuch ist öffentlich,
  // lesen kann es nur, wer den Kanal kennt (die App auf deinem Handy). Alle 15 Minuten.
  if(hasKey&&(!st.auto.kontoT||Date.now()-st.auto.kontoT>14*60e3)){
    try{const bal=await priv('GET','/balance');st.auto.kontoT=Date.now();
      const eurOf=(sym,q)=>sym==='EUR'?q:sym==='USDC'?q*usdcEur:(+tick24[sym+'-EUR']?.last||0)*q||(+tick24[sym+'-USDC']?.last||0)*q*usdcEur;
      const rows=bal.map(x=>{const q=+x.available+ +(x.inOrder||0);return{symbol:x.symbol,menge:q,in_order:+(x.inOrder||0),wert_eur:+eurOf(x.symbol,q).toFixed(2)}}).filter(x=>x.menge>0).sort((a,b)=>b.wert_eur-a.wert_eur);
      const plain=JSON.stringify({stand:new Date().toISOString(),usdc_eur:usdcEur,gesamt_eur:+rows.reduce((s,x)=>s+x.wert_eur,0).toFixed(2),guthaben:rows});
      fs.mkdirSync(LOG+'/analyse',{recursive:true});fs.writeFileSync(LOG+'/analyse/konto.enc',JSON.stringify(verschluesseln(JSON.parse(plain))));
    }catch(e){console.warn('Kontostand',e.message)}
  }
  const B=st.auto;
  const jetzt=Date.now(),today=Math.floor(jetzt/DAY_MS)*DAY_MS,dayKey=tagUTC(today-DAY_MS),rows=[];
  const testsOk=process.env.TESTS_OK!=='0';
  const canTrade=(B.modus==='papier'||(B.modus==='live'&&hasKey))&&testsOk;
  if(!testsOk&&B.testWarnTag!==tagUTC(jetzt)){B.testWarnTag=tagUTC(jetzt);msgs.push(['Automatik: Tests fehlgeschlagen','Die automatischen Tests der neuesten Bot-Version sind fehlgeschlagen. Die Automatik handelt nicht, bis sie wieder bestehen. Notausstieg («auto verkaufen») geht weiterhin.'])}
  const wartet=B.plan&&B.plan.status==='wartet';
  // Rangliste: Marktkapitalisierung (CoinGecko), nur Coins mit liquidem USDC-Markt auf Bitvavo.
  // CoinGecko nur abfragen, wenn ein Handelsentscheid ansteht, sonst höchstens stündlich.
  const liquid=liquideFuerAuto({maerkte:autoMaerkte,vorher:[...(B.top5?.liste||[]),...Object.keys(B.pos)],minVol:MIN_VOL,minVol30:MIN_VOL30});
  const vol30=Object.fromEntries(markets.map(m=>[m.base,m.vol30d||0]));
  const entscheid=canTrade&&B.tag!==dayKey&&!wartet;
  let rang;
  if(entscheid||!B.top5||jetzt-(B.top5.abgefragt||0)>3600e3){
    let mcap={},cgOk=false;
    try{const cg=await j(CG+'/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1');
      if(Array.isArray(cg)&&cg.length){for(const x of cg){const s=String(x.symbol||'').toUpperCase();if(!(mcap[s]>=x.market_cap))mcap[s]=x.market_cap}cgOk=true}}
    catch(e){console.warn('CoinGecko Marktkapitalisierung',e.message)}
    let quelle='coingecko';
    if(!cgOk){try{const pp=await j('https://api.coinpaprika.com/v1/tickers?quotes=USD');   // Ersatz: CoinPaprika (gratis, ohne Schlüssel)
      if(Array.isArray(pp)&&pp.length){for(const x of pp){const s=String(x.symbol||'').toUpperCase(),v=+x.quotes?.USD?.market_cap||0;if(v>0&&!(mcap[s]>=v))mcap[s]=v}cgOk=Object.keys(mcap).length>50;quelle='coinpaprika'}}
      catch(e){console.warn('CoinPaprika Marktkapitalisierung',e.message)}}
    rang=rangliste({liquid,stable:STABLE,mcap,cgOk,vol30,gespeichert:B.top5,jetzt,quelle});
    if(rang.speichern)B.top5={...rang.speichern,abgefragt:jetzt};
  }else rang={top:B.top5.liste.filter(c=>liquid.includes(c)),quelle:B.top5.quelle||'coingecko',zwischengespeichert:true,alter_std:Math.round((jetzt-B.top5.t)/36e5)};
  const top=rang.top;
  // Tagesschlüsse (USDC) und 50-Tage-Durchschnitt, nur abgeschlossene Tage
  const sig={};
  for(const c of new Set([...top,...Object.keys(B.pos)])){try{const k=(await j(`${API}/${c}-USDC/candles?interval=1d&limit=${AUTO.sma+5}`)).map(k=>[+k[0],+k[4]]);sig[c]=signal(k,today,top.includes(c))}catch(e){console.warn('Automatik Kerzen',c,e.message)}}
  // Marktampel: BTC über seinem 100-Tage-Durchschnitt (USDC; falls dort zu wenig Historie: EUR)
  let ampel={gruen:null,quelle:null};
  for(const m of ['BTC-USDC','BTC-EUR']){try{const k=(await j(`${API}/${m}/candles?interval=1d&limit=${AUTO.btcSma+10}`)).map(k=>[+k[0],+k[4]]);const a=marktAmpel(k,today);if(a.gruen!==null){ampel={...a,quelle:m};break}}catch(e){console.warn('Marktampel',m,e.message)}}
  const books={};for(const c of new Set([...top,...Object.keys(B.pos),...(B.plan?.orders||[]).map(o=>o.coin)])){try{const b=await j(`${API}/ticker/book?market=${c}-USDC`);books[c]={bid:+b.bid,ask:+b.ask}}catch(e){}}
  const value=()=>wertKassenbuch(B.pos,B.cash,books,sig);
  // Abgleich mit dem echten Konto vor dem Handel (nur live): stimmt er nicht, keine Käufe
  let bal=null,abg=null;
  if(B.modus==='live'||B.live){try{bal=await autoBalance();abg=abgleichen(B.pos,B.cash,bal);
    if(!abg.ok&&B.abgleichWarnTag!==tagUTC(jetzt)){B.abgleichWarnTag=tagUTC(jetzt);msgs.push(['Automatik: Bestand weicht ab','Auf dem Konto ist weniger vorhanden als im Kassenbuch (manuell verkauft?). Bis das wieder stimmt, kauft die Automatik nichts. Verkäufe gehen weiter.'])}}
    catch(e){console.warn('Abgleich',e.message)}}
  const kontext=()=>({top,pos:B.pos,cash:B.cash,wert:value(),books,sig,bal:B.modus==='live'?bal:null,ordersHeute:ordersHeute(B),abgleichOk:abg?abg.ok:true});
  const geheim=!!(B.live||B.privat);
  const schreibePlan=p=>schreibeAnalyse('auto-plan',p,geheim);
  // Plan ausführen: jede Order vor der Ausführung nochmals prüfen (aktuelle Kurse, Bestand, Tageslimit)
  async function fuehreAus(plan){
    const blockiert=[],warnungen=[];
    if(B.modus==='live')bal=await autoBalance();
    try{
      for(const o of plan.orders){
        if(o.pruefung&&!o.pruefung.ok){o.status='blockiert';blockiert.push(o);continue}
        const bk=books[o.coin];if(!bk){o.status='blockiert';o.pruefung={ok:false,grund:'kein Kurs im Orderbuch'};blockiert.push(o);continue}
        const x={...o};
        if(o.seite==='verkauf'){let amt=Math.min(o.menge,B.pos[o.coin]||0);if(B.modus==='live')amt=Math.min(amt,bal[o.coin]||0);x.menge=floorDec(amt,MKD[o.markt]??6);x.kurs=bk.bid;x.betrag_usdc=+(x.menge*bk.bid).toFixed(2)}
        else{const V=value();let amt=Math.min(o.betrag_usdc,B.cash-V*AUTO.reserve);if(B.modus==='live')amt=Math.min(amt,(bal.USDC||0)-0.01);x.betrag_usdc=floor2(amt);x.kurs=bk.ask}
        if(x.betrag_usdc<AUTO.minOrder){o.status='übersprungen';o.pruefung={ok:false,grund:'Betrag unter der Mindestorder'};continue}
        const pr=pruefeOrder(x,kontext());o.pruefung=pr;
        if(!pr.ok){o.status='blockiert';blockiert.push(o);continue}
        if(pr.warnung)warnungen.push(`${o.coin}: ${pr.warnung}`);
        const r=x.seite==='verkauf'?await autoOrder(B,o.coin,'sell',{amount:x.menge},bk.bid,x):await autoOrder(B,o.coin,'buy',{amountQuote:x.betrag_usdc},bk.ask,x);
        zaehleOrder(B);rows.push(r);o.status='ausgeführt';o.ausgefuehrt={menge:+r.menge.toFixed(8),usdc:+r.usdc.toFixed(2),preis:+r.preis.toFixed(6),orderId:r.orderId||null};
        if(r.auffaellig){o.status='ausgeführt, aber auffällig';B.modus='pausiert';msgs.push(['Automatik: Ausführung auffällig – pausiert',`${o.seite==='kauf'?'Kauf':'Verkauf'} ${o.coin}: ${r.auffaellig}. Das Kassenbuch ist nachgeführt. Bitte im Bitvavo-Konto prüfen und dann «auto start» senden.`]);for(const q of plan.orders)if(!q.status)q.status='nicht ausgeführt (pausiert)';break}
        if(B.modus==='live')bal=await autoBalance();
      }
    }catch(e){msgs.push(['Automatik: Order-Fehler',String(e.message).slice(0,200)+'. Die Automatik ist pausiert.']);B.modus='pausiert';
      for(const o of plan.orders)if(!o.status)o.status='nicht ausgeführt (Fehler)'}
    if(blockiert.length)msgs.push([`Automatik: ${blockiert.length} Order${blockiert.length>1?'s':''} blockiert`,blockiert.map(o=>`${o.seite==='kauf'?'Kauf':'Verkauf'} ${o.coin}: ${o.pruefung.grund}`).join(' · ')]);
    if(warnungen.length)msgs.push(['Automatik: Warnung',warnungen.join(' · ')]);
    plan.status=B.modus==='pausiert'&&plan.orders.some(o=>/^nicht ausgeführt|auffällig/.test(o.status||''))?'abgebrochen':'ausgeführt';plan.ausgefuehrt=new Date().toISOString();
  }
  if(canTrade){
    const ps=planStatus(B.plan,jetzt,autoCmds.includes('ja'));
    if(ps==='verfallen'){B.plan.status='verfallen';B.tag=B.plan.tag;schreibePlan(B.plan);msgs.push(['Automatik: Plan verfallen',`Der Plan vom ${B.plan.tag} wurde bis 23:59 UTC nicht bestätigt und nicht ausgeführt. Morgen gibt es einen neuen.`])}
    else if(ps==='ausfuehren'){B.tag=B.plan.tag;saveState();await fuehreAus(B.plan);schreibePlan(B.plan)}
    else if(ps==='kein'&&B.tag!==dayKey){
      if(ampel.gruen===null){                                         // ohne Marktampel nicht handeln, später nochmals versuchen
        if(B.ampelWarnTag!==dayKey){B.ampelWarnTag=dayKey;msgs.push(['Automatik: heute noch kein Handel','Die Marktampel (BTC-Tageskurse) konnte nicht berechnet werden. Der Bot versucht es bei den nächsten Läufen wieder.'])}
      }else if(rang.quelle==='keine'){                                     // ohne gültige Rangliste nicht handeln, später nochmals versuchen
        if(B.cgWarnTag!==dayKey){B.cgWarnTag=dayKey;msgs.push(['Automatik: heute noch kein Handel',rang.fehler+'. Der Bot versucht es bei den nächsten Läufen wieder.'])}
      }else if(Object.keys(sig).length){
        const orders=planeOrders({pos:B.pos,cash:B.cash,top,sig,books,dec:Object.fromEntries(Object.keys(sig).map(c=>[c,MKD[c+'-USDC']??6])),bal:B.modus==='live'?bal:null,ampel:ampel.gruen});
        // Prüfung im Ablauf des Plans: jede Order mit dem Kassenbuch, wie es nach den vorherigen Orders aussähe
        const S={pos:{...B.pos},cash:B.cash};let n=ordersHeute(B);
        for(const o of orders){o.pruefung=pruefeOrder(o,{top,pos:S.pos,cash:S.cash,wert:wertKassenbuch(S.pos,S.cash,books,sig),books,sig,bal:B.modus==='live'?bal:null,ordersHeute:n,abgleichOk:abg?abg.ok:true});
          if(o.pruefung.ok){n++;if(o.seite==='verkauf'){S.pos[o.coin]-=o.menge;if(S.pos[o.coin]<1e-12)delete S.pos[o.coin];S.cash+=o.betrag_usdc*(1-AUTO.fee)}else{S.pos[o.coin]=(S.pos[o.coin]||0)+o.menge;S.cash-=o.betrag_usdc}}}
        const plan={tag:dayKey,erstellt:new Date().toISOString(),modus:B.modus,rangliste:rang.quelle,marktampel:{gruen:ampel.gruen,abstand_pct:ampel.abstand_pct,tage:ampel.tage,quelle:ampel.quelle},top5:top,signale:Object.fromEntries(Object.entries(sig).map(([c,x])=>[c,{ueber:x.ueber,abstand_pct:x.abstand_pct}])),orders,status:'geplant'};
        if(!orders.length){plan.status='nichts zu tun';B.tag=dayKey;B.plan=plan;schreibePlan(plan)}
        else if(B.bestaetigen&&orders.some(o=>o.pruefung.ok)){plan.status='wartet';plan.gueltig_bis=endeTagUTC(jetzt);B.plan=plan;schreibePlan(plan);
          msgs.push([`Automatik: Plan wartet auf «auto ja»`,planText(orders)+'. Gültig bis 23:59 UTC.'])}
        else{B.tag=dayKey;B.plan=plan;schreibePlan(plan);saveState();await fuehreAus(plan);schreibePlan(plan)}
      }
    }
  }
  if(rows.length){B.trades+=rows.length;
    for(const r of rows)B.log.push({t:new Date().toISOString(),...r});B.log=B.log.slice(-300);
    {const kopf=['zeit_utc','modus','seite','coin','menge','preis_usdc','betrag_usdc','status'],z=rows.map(r=>[iso(Date.now()),B.modus,r.side==='buy'?'kauf':'verkauf',r.c,+r.menge.toFixed(8),+r.preis.toFixed(6),+r.usdc.toFixed(2),r.status||'']);
     if(B.live||B.privat)appendEnc(`handel/auto-${iso(Date.now()).slice(0,7)}.enc`,z.map(x=>Object.fromEntries(kopf.map((k,n)=>[k,x[n]]))));else appendCsv(`handel/auto-${iso(Date.now()).slice(0,7)}.csv`,kopf,z)}
    msgs.push([`Automatik (${B.live?'live':'Demo'}): ${rows.length} Order${rows.length>1?'s':''}`,rows.map(r=>`${r.side==='buy'?'Kauf':'Verkauf'} ${r.c} ${r.usdc.toFixed(2)} USDC`).join(' · ')+` · Wert ${value().toFixed(2)} USDC`])}
  // Abgleich nach dem Handel für die Anzeige
  let abgleich=abg?abg.zeilen:null;
  if(rows.length&&B.modus==='live'){try{abgleich=abgleichen(B.pos,B.cash,await autoBalance()).zeilen}catch(e){}}
  if(ampel.gruen!==null&&B.ampel!==undefined&&B.ampel!==ampel.gruen)msgs.push([`Automatik: Marktampel ${ampel.gruen?'grün':'rot'}`,ampel.gruen?`BTC schliesst über seinem ${ampel.tage}-Tage-Durchschnitt (${ampel.abstand_pct>0?'+':''}${ampel.abstand_pct} %). Coins über ihrem 50-Tage-Durchschnitt werden wieder gekauft.`:`BTC schliesst unter seinem ${ampel.tage}-Tage-Durchschnitt (${ampel.abstand_pct} %). Die Automatik hält keine Coins, alles bleibt in USDC.`]);
  if(ampel.gruen!==null)B.ampel=ampel.gruen;
  const V=value(),startEur=B.start_eur??AUTO.start_eur;
  // Warnung bei grösserem Rückgang vom Höchststand (kein Stopp)
  const rw=rueckgangWarnung({hoch:B.hoch,wert:V,stufe:B.rueckgangStufe||0});B.hoch=rw.hoch;B.rueckgangStufe=rw.stufe;
  if(rw.warnen)msgs.push([`Automatik: −${rw.stufe} % vom Höchststand`,`Wert ${V.toFixed(2)} USDC, Höchststand ${rw.hoch.toFixed(2)} USDC (${(rw.rueckgang*100).toFixed(1)} %). Das ist nur eine Warnung: Die Automatik handelt weiter nach ihren Regeln. Aussteigen kannst du mit «Alles verkaufen» in der App.`]);
  const h=new Date().toISOString().slice(0,13).replace('T',' ');if(!B.kurve.length||B.kurve.at(-1).t!==h)B.kurve.push({t:h,usdc:+V.toFixed(2)});if(B.kurve.length>2000)B.kurve=B.kurve.filter((_,i)=>i%2===0);
  const out={stand:new Date().toISOString(),modus:B.modus,schluessel:hasKey,live_konto:!!B.live,konto_test:B.kontoTest?{zeit:new Date(B.kontoTest.t).toISOString(),ok:B.kontoTest.ok,fehler:B.kontoTest.fehler||null}:null,start:new Date(B.start).toISOString(),start_eur:startEur,start_usdc:+B.start_usdc.toFixed(2),
    wert_usdc:+V.toFixed(2),wert_eur:+(V*usdcEur).toFixed(2),ergebnis_eur:+(V*usdcEur-startEur).toFixed(2),ergebnis_pct:+((V/B.start_usdc-1)*100).toFixed(2),
    hoechststand_usdc:+rw.hoch.toFixed(2),rueckgang_pct:+(rw.rueckgang*100).toFixed(1),
    usdc:+B.cash.toFixed(2),reserve_pct:+(B.cash/V*100).toFixed(1),trades:B.trades,gebuehren_usdc:+B.fees.toFixed(2),letzter_handelstag:B.tag,
    marktampel:{gruen:ampel.gruen,schluss:ampel.schluss,sma:ampel.sma,tage:ampel.tage,abstand_pct:ampel.abstand_pct,quelle:ampel.quelle},
    top5:top,rangliste:rang.quelle,rangliste_ausfall:!!rang.ausfall,rangliste_alter_std:rang.alter_std??0,ausfuehrungen:(B.ausfuehrungen||[]).slice(-10).reverse(),bestaetigen:!!B.bestaetigen,plan_status:B.plan?.status||null,tests_ok:testsOk,
    positionen:Object.entries(B.pos).map(([c,q])=>({coin:c,menge:+q.toFixed(8),kurs:books[c]?.bid??null,wert_usdc:+(q*(books[c]?.bid||0)).toFixed(2),anteil_pct:+(q*(books[c]?.bid||0)/V*100).toFixed(1)})),
    signale:sig,abgleich,regeln:{reserve_pct:AUTO.reserve*100,je_coin_pct:+(gewichtJeCoin(top.length)*100).toFixed(2),sma_tage:AUTO.sma,btc_sma_tage:AUTO.btcSma,band_pp:AUTO.band*100,gebuehr_pct:AUTO.fee*100},
    letzte_orders:B.log.slice(-20).reverse(),kurve:B.kurve.slice(-500)};
  schreibeAnalyse('auto',out,geheim);
  if(B.statusPush){delete B.statusPush;msgs.push([`Automatik: ${B.modus}`,`Wert ${V.toFixed(2)} USDC (${(V*usdcEur).toFixed(2)} €, ${out.ergebnis_pct>=0?'+':''}${out.ergebnis_pct}%). Top 5: ${top.map(c=>`${c}${sig[c]?.ueber?' ↑':' ↓'}`).join(', ')}. USDC ${B.cash.toFixed(2)}.`])}
  for(const [t,b] of msgs)await push(t,b,4,'robot');
  console.log(geheim?`Automatik (${B.modus}): Top 5 ${top.map(c=>c+(sig[c]?.ueber?'↑':'↓')).join(' ')}, ${rows.length} Orders (Beträge nur verschlüsselt)`:`Automatik (${B.modus==='papier'?'Demo':B.modus}): Wert ${V.toFixed(2)} USDC, Top 5 ${top.map(c=>c+(sig[c]?.ueber?'↑':'↓')).join(' ')}, ${rows.length} Orders`);
}

/* ---------- Hauptlauf ---------- */
async function main(){
  await readCommands().catch(e=>console.warn('Befehle',e.message));
  const t=await j(API+'/ticker/24h');
  const tick24=Object.fromEntries(t.map(x=>[x.market,x]));
  const autoVorher=new Set([...(st.auto?.top5?.liste||[]),...Object.keys(st.auto?.pos||{})].map(c=>c+QS));
  markets=t.filter(x=>x.market&&(x.market.endsWith(QS)||st.pos[x.market])&&!STABLE.has(x.market.split('-')[0])&&+x.last>0&&(+x.volumeQuote>=MIN_VOL||st.pos[x.market]||autoVorher.has(x.market)))
    .map(x=>({market:x.market,base:x.market.split('-')[0],last:+x.last,vol:+x.volumeQuote,chg:x.open>0?(x.last-x.open)/x.open*100:0}));
  console.log(`${markets.length} USDC-Märkte über 50k $ in 24h, Zeiteinheit ${TF}, ${Object.keys(st.pos).length} eigene Positionen`);
  await pool(markets,5,async m=>{const rows=(await j(`${API}/${m.market}/candles?interval=${TF}&limit=${HIST}`)).slice().reverse();if(rows.length>=220)data[m.market]=prep(rows,m.market)});
  markets.forEach(m=>{const d=data[m.market];if(d){m.vol3d=vol3d(d);m.vol30d=volSum(d,720)??vol3d(d)*10}});
  autoMaerkte=markets.filter(m=>data[m.market]&&!isEur(m.market));         // für die Automatik (mit Halte-Regel), vor dem Radar-Filter
  markets=markets.filter(m=>data[m.market]&&(eligible(m)||st.pos[m.market]));
  for(const k of Object.keys(data))if(!markets.find(m=>m.market===k))delete data[k];
  console.log(`${markets.filter(eligible).length} Märkte erfüllen den Filter (>50k $/24h, >1 Mio. $/30 Tage).`);
  await log1m().catch(e=>console.warn('1-Minuten-Log',e.message));
  await logExt().catch(e=>console.warn('Zusatzdaten',e.message));
  // Umstellung auf 12 Monate: Analysen und Modell einmalig neu berechnen (die bekannte Warnung nicht erneut senden)
  if(st.featV!==2){st.featV=2;st.featAt=0}                                   // neue Merkmalgruppen gleich prüfen
  if(st.longV!==LONG_V){st.longV=LONG_V;st.geoAt=0;st.featAt=0;st.model=null;if(st.edge===undefined&&st.geo)st.edge=false}
  if(st.geo)GEO={...GEO,...st.geo};
  setFeatSet(st.featSet||'v1');
  const due=!st.winAt||!st.featAt||!st.model||st.model.tf!==TF||st.model.merkmale!==(st.featSet||'v1')||Date.now()-(st.modelAt||0)>DAY_MS;
  if(due&&Date.now()-(st.longTryAt||0)>36e5){try{await longTrain()}catch(e){console.warn('Langzeit-Training fehlgeschlagen, nächster Versuch in 1 h:',e.message)}}
  if(st.geo)GEO={...GEO,...st.geo};
  setFeatSet(st.featSet||'v1');setBtc();
  if(st.model&&st.model.tf===TF&&st.model.merkmale===FEATSET&&st.model.w.length===K)model=st.model;
  else{console.log('Kein Langzeitmodell vorhanden, lerne vorerst aus den letzten Wochen.');await trainModel()}
  console.log(`Modell: ${model.n} Signale (${model.tage?model.tage+' Tage':'letzte Wochen'}), Basis ${(model.baseWin*100).toFixed(0)}%, Top-10% ${(model.top.win*100).toFixed(0)}%`);
  markets.forEach(m=>{if(data[m.market])results[m.market]=analyze(m,data[m.market])});

  const now=Date.now(),buys=[],sells=[];
  for(const m of markets){const r=results[m.market];if(!r||!eligible(m))continue;
    const key='b:'+m.market+':'+TF,on=r.sig[0]>=LEVEL,prev=st.notified[key];
    if(on&&!(prev&&prev.s))buys.push({t:`${r.sig[1]}: ${m.base} (${TF})`,b:`Kurs ${fmtP(m.last)} ${cy(m.market)} · Treffer-W. ${(r.cal.win*100).toFixed(0)}% · Stop ${fmtP(r.stop)} ${cy(m.market)} · Ziel ${fmtP(r.t1)} ${cy(m.market)}`,ev:r.ev});
    st.notified[key]={s:on,t:now}}
  for(const [mk,p] of Object.entries(st.pos)){const tk=tick24[mk];if(!tk){console.warn('Kein Kurs für',mk);continue}
    const last=+tk.last,a=results[mk]?results[mk].d.A.at(-1):last*0.02;
    if(p.stop==null){const R=riskOf(p.buy,a);p.stop=p.buy-R;p.tp=p.buy+GEO.tp*R;p.high=Math.max(p.buy,last);p.tpHit=false}
    p.high=Math.max(p.high,last);
    const adv=advice(mk,p,last);if(last>=p.tp)p.tpHit=true;
    const key='s:'+mk,prev=st.notified[key];
    console.log(`Position ${mk}: ${adv.label} (${pct(adv.pnl)})`);
    if(adv.act!=='hold'&&!(prev&&prev.s===adv.act))sells.push({t:`${adv.label}: ${mk.split('-')[0]}`,b:`${adv.why}. ${pct(adv.pnl)} seit Kauf${adv.eur!=null?` (${adv.eur>=0?'+':''}${adv.eur.toFixed(2)} ${cy(mk)})`:''}, Kurs ${fmtP(last)} ${cy(mk)}`});
    st.notified[key]={s:adv.act,t:now}}

  for(const c of confirmations){const b=c.mk?.split('-')[0],C=cy(c.mk),FEE=feeOf(c.mk);
    if(c.kind==='add'){const s=c.snap,p=st.pos[c.mk];await push(c.nach?`Nachkauf eingetragen: ${b}`:`Kauf eingetragen: ${b}`,(c.nach?`+${c.nach} zu ${fmtP(c.preis)} ${C}. Neuer Durchschnittspreis ${fmtP(s.buy)} ${C}, Bestand ${+s.qty.toFixed(8)}`:`Kaufpreis ${fmtP(s.buy)} ${C}${s.qty?`, Menge ${s.qty}`:''}`)+`${s.cost?`, Einsatz inkl. Gebühr ${s.cost.toFixed(2)} ${C}`:''}.`+(p&&p.stop!=null?` Stop ${fmtP(p.stop)} ${C}, Ziel ${fmtP(p.tp)} ${C}. Ich melde mich, sobald du verkaufen solltest.`:''),3,'white_check_mark')}
    else if(c.kind==='part')await push(`Teilverkauf eingetragen: ${b}`,`${+c.q.toFixed(8)} verkauft${c.sell?` zu ${fmtP(c.sell)} ${C}`:''}${c.net!=null?`, Erlös nach Gebühr ${c.net.toFixed(2)} ${C}`:''}${c.eur!=null?`, Ergebnis ${c.eur>=0?'+':''}${c.eur.toFixed(2)} ${C}`:''}. Restbestand ${+c.rest.toFixed(8)}, wird weiter überwacht.`,3,'white_check_mark');
    else if(c.kind==='del')await push(`Verkauf eingetragen: ${b}`,c.sell?`Ergebnis ${c.eur!=null?`${c.eur>=0?'+':''}${c.eur.toFixed(2)} ${C} nach Gebühren`:pct(((c.sell*(1-FEE))/(c.buy*(1+FEE))-1)*100)+' nach Gebühren'} (Kauf ${fmtP(c.buy)} ${C}, Verkauf ${fmtP(c.sell)} ${C}).`:'Position entfernt.',3,'white_check_mark');
    else if(c.kind==='unknown')await push(`${b} nicht im Bestand`,'Zu diesem Coin ist kein Kauf eingetragen.',2,'grey_question');
    else if(c.kind==='list'){const L=Object.entries(st.pos);await push('Deine Positionen',L.length?L.map(([mk,p])=>{const last=+(tick24[mk]?.last||0);const a=advice(mk,p,last);return `${mk.split('-')[0]}: ${pct(a.pnl)}${a.eur!=null?` (${a.eur>=0?'+':''}${a.eur.toFixed(2)} ${cy(mk)})`:''} · ${a.label}`}).join('\n'):'Keine Positionen eingetragen.',2,'clipboard')}
    else await push('Befehl nicht verstanden',`«${c.t.slice(0,60)}». Beispiele: «kauf BTC-USDC 71500 0.02», «verkauf BTC-USDC 73000» (alles), «verkauf BTC-USDC 73000 0.01» (Teil), «liste». Ohne -USDC gilt der EUR-Markt.`,2,'grey_question');
  }
  for(const s of sells)await push(s.t,s.b,5,'warning');
  buys.sort((a,b)=>b.ev-a.ev);
  for(const b of buys.slice(0,4))await push(b.t,b.b,4);
  if(buys.length>4)await push(`${buys.length-4} weitere Kauf-Signale`,buys.slice(4).map(b=>b.t.split(': ')[1]).join(', '),3);
  if(!st.ok)await push('Bitvavo-Bot läuft wieder','Daten werden wieder normal abgerufen.',2,'white_check_mark');
  st.ok=true;
  try{retro()}catch(e){console.warn('Rückblick',e.message)}
  await paperStep().catch(e=>console.warn('Papierhandel',e.message));
  try{const f=new URL('./befehle/einmalig.json',import.meta.url);if(fs.existsSync(f)){const e=JSON.parse(fs.readFileSync(f,'utf8'));
    if(e.id&&['demo-konto','status','test'].includes(e.befehl)&&st.einmalig!==e.id){st.einmalig=e.id;autoCmds.push(e.befehl);console.log('Einmaliger Befehl',e.id,e.befehl)}}}catch(e){console.warn('Einmaliger Befehl',e.message)}
  await autoStep(tick24).catch(e=>console.warn('Automatik',e.stack||e.message));
  logRun(buys);
  console.log(`Fertig: ${buys.length} neue Kauf-Signale, ${sells.length} Verkaufsmeldungen, ${confirmations.length} Eingaben.`);
}

loadState();
try{await main()}
catch(e){console.error(e);if(st.ok)await push('Bitvavo-Bot: Fehler',String(e.message||e).slice(0,200),3,'x');st.ok=false;process.exitCode=1}
finally{try{housekeeping()}catch(e){console.warn('Aufräumen',e.message)}saveState()}
