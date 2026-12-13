// Rückwärtstest «Top 5 mit Trendfilter 50 Tage» auf USD-Basis, ohne Rückschau-Effekt.
// Rangliste: CoinMarketCap-Monatsliste (erster Sonntag im Monat, Marktkapitalisierung), ohne Stablecoins und verpackte Token.
// Kurse: Tageskerzen gegen USDT (Binance) bzw. USD (Bitfinex); Lücken aus Bitvavo (EUR × EZB-Kurs).
// Regeln wie im Tool: 1000 € → USDC (0,10 %), 5 % Reserve in USDC, 19 % je Coin der Top 5, solange der Tagesschluss über
// dem 50-Tage-Durchschnitt liegt, sonst bleibt der Anteil in USDC. Entscheid am Tagesschluss, Ausführung zum Eröffnungskurs
// des Folgetags. Gewichte werden nachgezogen, wenn ein Coin mehr als 5 Prozentpunkte vom Ziel abweicht.
import fs from 'node:fs';
const D=864e5, START_FETCH=Date.UTC(2018,8,1), TODAY=Math.floor(Date.now()/D)*D;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function get(url,type='json',tries=4){for(let t=0;t<tries;t++){try{const r=await fetch(url);if(r.ok)return type==='json'?r.json():r.text();
  if(r.status===429){await sleep(5000*(t+1));continue}if(r.status<500)return null}catch(e){}await sleep(1500*(t+1))}return null}
const STABLE=new Set(['USDT','USDC','BUSD','DAI','UST','TUSD','USDE','FDUSD','PYUSD','USDS','WBTC','STETH','WETH','WSTETH','LEO','TAGZ5']);

// --- Rangliste
const ranks=fs.readFileSync(new URL('./cmc_top_monatlich.csv',import.meta.url),'utf8').trim().split('\n').slice(1).map(l=>{const [d,s]=l.split(',');
  return{t:Date.parse(d+'T00:00:00Z'),list:s.trim().split(/\s+/).filter(x=>!STABLE.has(x))}});
const coins=[...new Set(ranks.flatMap(r=>r.list.slice(0,6)))];
const topAt=t=>{let r=null;for(const x of ranks)if(x.t<=t)r=x;return r?r.list:[]};

// --- Kurse
const BIN={BCH:['BCHUSDT','BCHABCUSDT'],BSV:['BCHSVUSDT','BSVUSDT'],LUNA:['LUNAUSDT','LUNCUSDT'],MATIC:['MATICUSDT','POLUSDT']};
const BFX={BTC:['tBTCUSD'],ETH:['tETHUSD'],XRP:['tXRPUSD'],BCH:['tBCHN:USD','tBABUSD','tBCHUSD'],EOS:['tEOSUSD'],LTC:['tLTCUSD'],XLM:['tXLMUSD'],BSV:['tBSVUSD'],
  BNB:['tBNBUSD'],LINK:['tLINK:USD'],DOT:['tDOTUSD'],ADA:['tADAUSD'],DOGE:['tDOGE:USD'],SOL:['tSOLUSD'],LUNA:['tLUNA:USD'],TRX:['tTRXUSD'],TON:['tTONUSD'],AVAX:['tAVAX:USD']};
async function binance(sym){const m=new Map();let s=START_FETCH;for(let k=0;k<12&&s<TODAY;k++){const r=await get(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1d&startTime=${s}&limit=1000`);
  if(!Array.isArray(r)||!r.length)break;for(const x of r)if(+x[0]<TODAY)m.set(+x[0],{o:+x[1],c:+x[4]});s=+r.at(-1)[0]+D;await sleep(150)}return m}
async function bitfinex(sym){const m=new Map();let s=START_FETCH;for(let k=0;k<6&&s<TODAY;k++){const r=await get(`https://api-pub.bitfinex.com/v2/candles/trade:1D:${sym}/hist?start=${s}&end=${TODAY}&limit=10000&sort=1`);
  if(!Array.isArray(r)||!r.length)break;for(const x of r){const t=Math.floor(+x[0]/D)*D;if(t<TODAY)m.set(t,{o:+x[1],c:+x[2]})}s=+r.at(-1)[0]+D;await sleep(1200)}return m}
async function bitvavoEur(base){const m=new Map();for(let s=START_FETCH;s<TODAY;s+=1440*D){const r=await get(`https://api.bitvavo.com/v2/${base}-EUR/candles?interval=1d&limit=1440&start=${s}&end=${Math.min(TODAY-1,s+1440*D-1)}`);
  for(const x of r||[]){const t=+x[0];if(t<TODAY)m.set(t,{o:+x[1],c:+x[4]})}await sleep(200)}return m}
// EZB: USD und CHF je EUR
const fx={USD:new Map(),CHF:new Map()};{const txt=await get('https://data-api.ecb.europa.eu/service/data/EXR/D.USD+CHF.EUR.SP00.A?format=csvdata&startPeriod=2018-08-01','text');
  const L=txt.trim().split(/\r?\n/),h=L[0].split(','),ic=h.indexOf('CURRENCY'),it=h.indexOf('TIME_PERIOD'),iv=h.indexOf('OBS_VALUE');
  for(const l of L.slice(1)){const c=l.split(',');if(+c[iv]>0)fx[c[ic]].set(Date.parse(c[it]+'T00:00:00Z'),+c[iv])}}
const days=[];for(let t=START_FETCH;t<TODAY;t+=D)days.push(t);
const ffill=m=>{const a=[];let last=NaN;for(const t of days){if(m.has(t))last=m.get(t);a.push(last)}const f=a.find(x=>x===x);return a.map(x=>x===x?x:f)};
const usd=ffill(fx.USD),chf=ffill(fx.CHF);

const P={},quelle={},kontrolle={};
for(const c of coins){
  const src=[];let b=new Map();for(const s of (BIN[c]||[c+'USDT'])){const m=await binance(s);if(m.size){src.push(['Binance '+s,m]);b=m;break}}
  let f=new Map();for(const s of (BFX[c]||[])){const m=await bitfinex(s);if(m.size>f.size)f=m}if(f.size)src.push(['Bitfinex',f]);
  let v=new Map();try{v=await bitvavoEur(c)}catch(e){}if(v.size){const vu=new Map();for(const [t,x] of v){const i=Math.round((t-START_FETCH)/D);if(i>=0&&i<days.length)vu.set(t,{o:x.o*usd[i],c:x.c*usd[i]})}src.push(['Bitvavo EUR×EZB',vu])}
  // zusammenführen: erste Quelle hat Vorrang, Lücken aus den nächsten
  const m=new Map(),used={};for(const [n,s] of src)for(const [t,x] of s)if(!m.has(t)&&x.c>0){m.set(t,x);used[n]=(used[n]||0)+1}
  // Kontrolle: Abweichung zwischen den Quellen an gemeinsamen Tagen
  const k={};for(let a=0;a<src.length;a++)for(let z=a+1;z<src.length;z++){const d=[];for(const [t,x] of src[a][1]){const y=src[z][1].get(t);if(y&&x.c>0&&y.c>0)d.push(Math.abs(y.c/x.c-1))}
    d.sort((p,q)=>p-q);if(d.length)k[src[a][0]+' / '+src[z][0]]={tage:d.length,median_pct:+(d[d.length>>1]*100).toFixed(2)}}
  P[c]=m;quelle[c]=used;kontrolle[c]=k;console.log(c,JSON.stringify(used))}

// Reihen je Coin
const A={};for(const c of coins){const m=P[c],o=[],cl=[];for(const t of days){const x=m.get(t);o.push(x?x.o:NaN);cl.push(x?x.c:NaN)}
  const sma=N=>{const a=new Array(days.length).fill(NaN);for(let i=N-1;i<days.length;i++){let s=0,ok=true;for(let j=i-N+1;j<=i;j++){if(!(cl[j]>0)){ok=false;break}s+=cl[j]}if(ok)a[i]=s/N}return a};
  const rsi=new Array(days.length).fill(NaN);{let ag=0,al=0,n=0;for(let i=1;i<days.length;i++){if(!(cl[i]>0&&cl[i-1]>0)){n=0;ag=al=0;continue}const d=cl[i]-cl[i-1],g=Math.max(d,0),l=Math.max(-d,0);
    if(n<14){ag+=g/14;al+=l/14;n++;if(n===14)rsi[i]=al===0?100:100-100/(1+ag/al)}else{ag=(ag*13+g)/14;al=(al*13+l)/14;rsi[i]=al===0?100:100-100/(1+ag/al)}}}
  A[c]={o,c:cl,sma:{40:sma(40),50:sma(50),60:sma(60)},rsi}}

const BITVAVO_USDC=new Set(['BTC','ETH','XRP','SOL','ADA']);   // heute gegen USDC mit > 50k $/Tag handelbar
// risk=true: Risikoprüfung wie im Bot (auto-logik.mjs, RISK) – soweit mit Tageskerzen nachbildbar (kein Spread, kein Kontoabgleich)
// regel(c,j): Zielanteil 0..1 je Coin (Standard: 1 über dem Durchschnitt, sonst 0)
function sim({name,N=50,freq='taeglich',wd=1,cost=0.001,reserve=0.05,band=0.05,filter=true,universe=null,start,w=null,risk=false,regel=null}){
  const cst=c=>typeof cost==='function'?cost(c):cost;
  const rz={blockiert_tageslimit:0,blockiert_25pct:0,blockiert_kursabweichung:0,kauf_durch_reserve_begrenzt:0,warnung_verkauf_kursabweichung:0,max_orders_an_einem_tag:0,beispiele:[]};
  const i0=days.findIndex(t=>t>=start);w=w??(1-reserve)/5;
  let cash=1000*usd[i0]*(1-0.001),fees=1000*usd[i0]*0.001,trades=0,hold={},lueckeTage=0;const eq=[];
  for(let i=i0;i<days.length;i++){
    const decide=i>i0&&(freq==='taeglich'||new Date(days[i-1]).getUTCDay()===wd||i-1===i0);
    if(decide){const j=i-1;let top=topAt(days[j]);if(universe)top=top.filter(c=>universe.has(c));top=top.slice(0,5);
      const ueber=c=>A[c].c[j]>A[c].sma[N][j],fak={};for(const c of top)if(A[c]&&A[c].c[j]>0)fak[c]=regel?regel(c,j,ueber(c)):(!filter||ueber(c))?1:0;
      const want=new Set(top.filter(c=>fak[c]>0));
      lueckeTage+=top.filter(c=>!(A[c]&&A[c].c[j]>0)).length;
      const px=c=>A[c].o[i]>0?A[c].o[i]:A[c].c[i-1];
      let val=cash;for(const [c,q] of Object.entries(hold))val+=q*px(c);
      let nTag=0;const abw=c=>A[c].c[j]>0?Math.abs(px(c)/A[c].c[j]-1):0;
      for(const c of Object.keys(hold))if(!want.has(c)){if(risk&&abw(c)>0.10)rz.warnung_verkauf_kursabweichung++;const v=hold[c]*px(c),f=v*cst(c);cash+=v-f;fees+=f;trades++;nTag++;delete hold[c]}
      for(const c of want){const cur=(hold[c]||0)*px(c),tgt=val*w*fak[c],diff=tgt-cur;if(!(px(c)>0))continue;
        if(!hold[c]||Math.abs(diff)/val>band){if(diff>0){let amt=Math.min(diff,cash);
          if(risk){const cap=cash-val*reserve;if(amt>cap){amt=cap;rz.kauf_durch_reserve_begrenzt++}if(amt<5)continue;
            const grund=nTag>=12?'tageslimit':amt>val*0.25?'25pct':abw(c)>0.10?'kursabweichung':null;
            if(grund){rz['blockiert_'+grund]++;if(rz.beispiele.length<15)rz.beispiele.push([new Date(days[i]).toISOString().slice(0,10),c,grund,+(abw(c)*100).toFixed(1)]);continue}}
          if(amt<5)continue;nTag++;const f=amt*cst(c);hold[c]=(hold[c]||0)+(amt-f)/px(c);cash-=amt;fees+=f;trades++}
          else{if(risk&&abw(c)>0.10)rz.warnung_verkauf_kursabweichung++;const q=-diff/px(c),f=-diff*cst(c);hold[c]-=q;cash+=-diff-f;fees+=f;trades++;nTag++}}}
      rz.max_orders_an_einem_tag=Math.max(rz.max_orders_an_einem_tag,nTag)}
    let v=cash;for(const [c,q] of Object.entries(hold)){const p=A[c].c[i]>0?A[c].c[i]:(A[c].o[i]>0?A[c].o[i]:NaN);v+=q*(p===p?p:0)}
    eq.push(v)}
  const yrs=(days.length-1-i0)/365;
  const kenn=(e,s0)=>{let pk=e[0],dd=0;for(const v of e){pk=Math.max(pk,v);dd=Math.min(dd,v/pk-1)}const jahr={};
    for(let k=0;k<e.length;k++){const y=new Date(days[i0+k]).getUTCFullYear();(jahr[y]||(jahr[y]={a:k?e[k-1]:s0})).e=e[k]}
    return{ende:+e.at(-1).toFixed(0),pro_jahr_pct:+((Math.pow(e.at(-1)/s0,1/yrs)-1)*100).toFixed(1),max_rueckgang_pct:+(dd*100).toFixed(1),
      letzte_12_monate_pct:+((e.at(-1)/e[e.length-366]-1)*100).toFixed(1),jahre:Object.fromEntries(Object.entries(jahr).map(([y,x])=>[y,+((x.e/x.a-1)*100).toFixed(1)]))}};
  const eE=eq.map((v,k)=>v/usd[i0+k]),eC=eE.map((v,k)=>v*chf[i0+k]);
  return{name,risiko:risk?rz:undefined,start:new Date(days[i0]).toISOString().slice(0,10),trades,gebuehren_usd:+fees.toFixed(0),luecken_tage:lueckeTage,
    usd:kenn(eq,1000*usd[i0]),eur:kenn(eE,1000),chf:kenn(eC,1000*chf[i0]),verlauf:eq.map((v,k)=>[new Date(days[i0+k]).toISOString().slice(0,10),+v.toFixed(0)]).filter((_,k)=>k%7===0)}}

const out={erstellt:new Date().toISOString(),regeln:'1000 € → USDC (0,10 %), 5 % Reserve, 19 % je Top-5-Coin über dem 50-Tage-Durchschnitt, Kosten 0,10 % je Trade (0,05 % Gebühr + 0,05 % Spread/Schlupf), Ausführung Eröffnungskurs Folgetag, Gewichtsband ±5 Prozentpunkte',
  coins,quelle,kontrolle,ranglisten:ranks.length,ergebnisse:{}};
if(process.env.FNG_TEST){
  // Fear & Greed (Alternative.me, täglich seit Feb. 2018), Wert des Tages j gilt für den Entscheid am Tagesschluss j
  const fr=await get('https://api.alternative.me/fng/?limit=0&format=json');const fm=new Map();
  for(const x of fr?.data||[])fm.set(Math.floor(+x.timestamp*1000/D)*D,+x.value);
  const fg=[];{let last=NaN;for(const t of days){if(fm.has(t))last=fm.get(t);fg.push(last)}}
  const min14=j=>{let m=Infinity;for(let k=Math.max(0,j-13);k<=j;k++)if(fg[k]<m)m=fg[k];return m};
  const R={basis:()=>null,
    angst_10:(c,j,u)=>u||fg[j]<=10?1:0, angst_15:(c,j,u)=>u||fg[j]<=15?1:0, angst_20:(c,j,u)=>u||fg[j]<=20?1:0, angst_25:(c,j,u)=>u||fg[j]<=25?1:0,
    halb_bei_angst_20:(c,j,u)=>u?1:fg[j]<=20?0.5:0,
    erholung_20_35:(c,j,u)=>u||(min14(j)<=20&&fg[j]>=35)?1:0,
    gier_ausstieg_75:(c,j,u)=>u&&fg[j]<75?1:0, gier_ausstieg_80:(c,j,u)=>u&&fg[j]<80?1:0,
    nur_ueber_und_keine_angst_25:(c,j,u)=>u&&fg[j]>25?1:0,
    nur_ueber_und_keine_angst_15:(c,j,u)=>u&&fg[j]>15?1:0, nur_ueber_und_keine_angst_20:(c,j,u)=>u&&fg[j]>20?1:0, nur_ueber_und_keine_angst_30:(c,j,u)=>u&&fg[j]>30?1:0};
  const k=x=>({ende_eur:x.eur.ende,pro_jahr_eur:x.eur.pro_jahr_pct,pro_jahr_chf:x.chf.pro_jahr_pct,rueckgang:x.eur.max_rueckgang_pct,l12:x.eur.letzte_12_monate_pct,trades:x.trades,jahre_eur:x.eur.jahre});
  const out={fng_tage:fm.size,fng_von:new Date(Math.min(...fm.keys())).toISOString().slice(0,10),varianten:{},zufall:{}};
  for(const [lab,start] of [['ab_2019',Date.UTC(2019,0,1)],['ab_2020',Date.UTC(2020,0,1)],['ab_2022',Date.UTC(2022,0,1)]]){out.varianten[lab]={};
    for(const [n,f] of Object.entries(R))out.varianten[lab][n]=k(sim({name:n,start,risk:true,regel:n==='basis'?null:f}))}
  // Zufallstest: Index zeitlich verschieben (zyklisch, 120 bis 2400 Tage), Rest gleich. Passt das echte Ergebnis besser als fast alle verschobenen?
  const orig=fg.slice();let seed=11;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;
  for(const n of (process.env.FNG_ZUFALL||'angst_20,halb_bei_angst_20,erholung_20_35,gier_ausstieg_80').split(',')){const werte=[];
    for(let r=0;r<150;r++){const sh=120+Math.floor(rnd()*2280);for(let q=0;q<fg.length;q++)fg[q]=orig[(q+sh)%orig.length];
      werte.push(sim({name:'z',start:Date.UTC(2019,0,1),risk:true,regel:R[n]}).eur.pro_jahr_pct)}
    for(let q=0;q<fg.length;q++)fg[q]=orig[q];
    werte.sort((a,b)=>a-b);const echt=out.varianten.ab_2019[n].pro_jahr_eur;
    out.zufall[n]={echt,median_zufall:werte[75],p10:werte[15],p90:werte[135],anteil_zufall_besser_pct:+(werte.filter(x=>x>=echt).length/werte.length*100).toFixed(1)}}
  console.log('JSON-START');console.log(JSON.stringify(out));console.log('JSON-ENDE');process.exit(0)}
if(process.env.EUR_TEST){
  // Fehlt ein USDC-Markt, über EUR handeln: Kosten je Weg 0,25 % Gebühr + 0,05 % Spread + 0,10 % Umtausch USDC↔EUR = 0,40 %.
  // Universum: Coins, die heute auf Bitvavo gegen USDC oder EUR handelbar sind. Alle mit Marktampel (BTC über 100 Tagen).
  const b100=(()=>{const c=A.BTC.c,a=new Array(c.length).fill(NaN);for(let i=99;i<c.length;i++){let s=0;for(let k=i-99;k<=i;k++)s+=c[k];a[i]=s/100}return a})();
  const amp=(c,j,u)=>u&&A.BTC.c[j]>b100[j]?1:0;
  const USDC=new Set(['BTC','ETH','XRP','SOL']);const NICHT_BITVAVO=new Set(['BSV','LUNA','EOS','LEO','XMR','ZEC','WBT','FIGR_HELOC','CRO','OKB','HT','FTT','MIOTA','XEM','NEO','TRX_ALT']);
  const bitvavo=new Set(coins.filter(c=>!NICHT_BITVAVO.has(c)));
  const k=x=>({pro_jahr_eur:x.eur.pro_jahr_pct,rueckgang:x.eur.max_rueckgang_pct,trades:x.trades,gebuehren_usd:x.gebuehren_usd,jahre_eur:x.eur.jahre});
  const V={
    nur_usdc_je_23_75:{universe:USDC,w:0.95/4},
    usdc_plus_eur_ausweich_040:{universe:bitvavo,cost:c=>USDC.has(c)?0.001:0.004},
    usdc_plus_eur_ausweich_060:{universe:bitvavo,cost:c=>USDC.has(c)?0.001:0.006},
    alle_top5_ideal_001:{},
  };
  const out={bitvavo_universum:[...bitvavo]};
  for(const [lab,start] of [['ab_2019',Date.UTC(2019,0,1)],['ab_2020',Date.UTC(2020,0,1)],['ab_2022',Date.UTC(2022,0,1)],['ab_2024',Date.UTC(2024,0,1)]]){out[lab]={};
    for(const [n,o] of Object.entries(V))out[lab][n]=k(sim({name:n,start,risk:true,regel:amp,universe:o.universe||null,w:o.w??null,cost:o.cost??0.001}))}
  console.log('JSON-START');console.log(JSON.stringify(out));console.log('JSON-ENDE');process.exit(0)}
if(process.env.UNIVERSUM_TEST){
  // Kostet die Beschränkung auf Coins mit liquidem Bitvavo-USDC-Markt Rendite? Alle Varianten mit Marktampel (BTC über 100 Tagen).
  const b100=(()=>{const c=A.BTC.c,a=new Array(c.length).fill(NaN);for(let i=99;i<c.length;i++){let s=0;for(let k=i-99;k<=i;k++)s+=c[k];a[i]=s/100}return a})();
  const amp=(c,j,u)=>u&&A.BTC.c[j]>b100[j]?1:0;
  const k=x=>({pro_jahr_eur:x.eur.pro_jahr_pct,rueckgang:x.eur.max_rueckgang_pct,l12:x.eur.letzte_12_monate_pct,trades:x.trades,jahre_eur:x.eur.jahre});
  const V={alle_top5:{},nur_4_usdc_5ter_platz_usdc:{universe:new Set(['BTC','ETH','XRP','SOL'])},nur_4_usdc_je_23_75:{universe:new Set(['BTC','ETH','XRP','SOL']),w:0.95/4},
    top5_aus_5_usdc_mit_ada:{universe:new Set(['BTC','ETH','XRP','SOL','ADA'])},nur_btc_eth_je_47_5:{universe:new Set(['BTC','ETH']),w:0.475},
    alle_top5_ohne_ampel:{ohne:true}};
  const out={};
  for(const [lab,start] of [['ab_2019',Date.UTC(2019,0,1)],['ab_2022',Date.UTC(2022,0,1)],['ab_2024',Date.UTC(2024,0,1)]]){out[lab]={};
    for(const [n,o] of Object.entries(V))out[lab][n]=k(sim({name:n,start,risk:true,regel:o.ohne?null:amp,universe:o.universe||null,w:o.w??null}))}
  // Welche Coins waren in den Top 5 (Monatslisten), die heute keinen liquiden USDC-Markt haben?
  const seit=Date.UTC(2019,0,1),zaehl={};for(const r of ranks)if(r.t>=seit)for(const c of r.list.slice(0,5))zaehl[c]=(zaehl[c]||0)+1;
  out.top5_monate=zaehl;
  console.log('JSON-START');console.log(JSON.stringify(out));console.log('JSON-ENDE');process.exit(0)}
if(process.env.CMC_TEST){
  // Faktoren aus der CMC-Übersicht, soweit mit freier Historie nachbildbar:
  //  MACD und RSI je Coin, Marktfilter (BTC bzw. Top-5-Korb als Ersatz für CMC20 / Gesamt-Marktkapitalisierung),
  //  Marktkap.-Momentum, Dominanz / Altcoin-Saison (Stärke gegen BTC), Konzentration auf die stärksten.
  const ema=(x,n)=>{const a=new Array(x.length).fill(NaN),k=2/(n+1);let e=NaN,c=0;for(let i=0;i<x.length;i++){if(!(x[i]>0)){e=NaN;c=0;continue}e=c?x[i]*k+e*(1-k):x[i];c++;if(c>=n)a[i]=e}return a};
  for(const c of coins){const cl=A[c].c,e12=ema(cl,12),e26=ema(cl,26),m=cl.map((_,i)=>e12[i]-e26[i]),sig=ema(m.map(v=>v===v?v+1e9:NaN),9).map(v=>v-1e9);A[c].macd=m;A[c].macdSig=sig}
  // Top-5-Korb gleichgewichtet (Tagesrendite der jeweiligen Top 5) als Markt-Ersatz
  const korb=[1];for(let i=1;i<days.length;i++){const t=topAt(days[i-1]).slice(0,5);const r=t.map(c=>A[c]&&A[c].c[i]>0&&A[c].c[i-1]>0?A[c].c[i]/A[c].c[i-1]-1:null).filter(x=>x!==null);korb.push(korb[i-1]*(1+(r.length?r.reduce((a,b)=>a+b,0)/r.length:0)))}
  const smaX=(x,N)=>x.map((_,i)=>{if(i<N-1)return NaN;let s=0;for(let k=i-N+1;k<=i;k++){if(!(x[k]>0))return NaN;s+=x[k]}return s/N});
  const kS={20:smaX(korb,20),50:smaX(korb,50),100:smaX(korb,100),200:smaX(korb,200)};const B=A.BTC;const bS={100:smaX(B.c,100),200:smaX(B.c,200)};
  const ret=(x,j,n)=>x[j]>0&&x[j-n]>0?x[j]/x[j-n]-1:NaN;
  const rel=c=>{if(A[c].rel)return A[c].rel;const r=A[c].c.map((v,i)=>v>0&&B.c[i]>0?v/B.c[i]:NaN);A[c].rel={r,s:smaX(r,50)};return A[c].rel};
  const relUeber=(c,j)=>c==='BTC'||rel(c).r[j]>rel(c).s[j];
  const saison=j=>{const t=topAt(days[j]).slice(0,10).filter(c=>c!=='BTC'&&A[c]);const b=ret(B.c,j,90);const ok=t.filter(c=>ret(A[c].c,j,90)>b).length;return t.length?ok/t.length:NaN};
  const V={
    macd_ueber_0:(c,j)=>A[c].macd[j]>0?1:0,
    macd_ueber_signal:(c,j)=>A[c].macd[j]>A[c].macdSig[j]?1:0,
    trend_und_macd_ueber_0:(c,j,u)=>u&&A[c].macd[j]>0?1:0,
    trend_oder_macd_kreuz:(c,j,u)=>u||A[c].macd[j]>A[c].macdSig[j]&&A[c].macd[j]>0?1:0,
    rsi_ueber_50:(c,j)=>A[c].rsi[j]>50?1:0,
    trend_und_rsi_ueber_50:(c,j,u)=>u&&A[c].rsi[j]>50?1:0,
    trend_und_btc_trend:(c,j,u)=>u&&B.c[j]>B.sma[50][j]?1:0,
    trend_und_btc_200:(c,j,u)=>u&&B.c[j]>bS[200][j]?1:0,
    trend_und_korb_50:(c,j,u)=>u&&korb[j]>kS[50][j]?1:0,
    trend_und_korb_100:(c,j,u)=>u&&korb[j]>kS[100][j]?1:0,
    nur_korb_50:(c,j)=>korb[j]>kS[50][j]?1:0,
    nur_korb_20:(c,j)=>korb[j]>kS[20][j]?1:0,
    trend_und_marktkap_30t_pos:(c,j,u)=>u&&korb[j]/korb[j-30]>1?1:0,
    trend_oder_korb_50:(c,j,u)=>u||korb[j]>kS[50][j]?1:0,
    trend_und_stark_gegen_btc:(c,j,u)=>u&&relUeber(c,j)?1:0,
    trend_altsaison_sonst_nur_btc:(c,j,u)=>u&&(c==='BTC'||saison(j)>=0.5)?1:0,
    trend_nur_top3_90t:(c,j,u)=>{if(!u)return 0;const t=topAt(days[j]).slice(0,5).filter(x=>A[x]&&A[x].c[j]>A[x].sma[50][j]).sort((a,b)=>(ret(A[b].c,j,90)||-9)-(ret(A[a].c,j,90)||-9));return t.indexOf(c)<3?1:0},
    trend_halb_unter_btc200:(c,j,u)=>u?(B.c[j]>bS[200][j]?1:0.5):0,
  };
  const k=x=>({pro_jahr_eur:x.eur.pro_jahr_pct,rueckgang:x.eur.max_rueckgang_pct,l12:x.eur.letzte_12_monate_pct,trades:x.trades,jahre_eur:x.eur.jahre});
  const out={varianten:{}};
  for(const [lab,start] of [['ab_2019',Date.UTC(2019,0,1)],['ab_2020',Date.UTC(2020,0,1)],['ab_2022',Date.UTC(2022,0,1)],['ab_2024',Date.UTC(2024,0,1)]]){out.varianten[lab]={basis:k(sim({name:'b',start,risk:true})),top5_halten:k(sim({name:'h',start,risk:true,filter:false}))};
    for(const [n,f] of Object.entries(V))out.varianten[lab][n]=k(sim({name:n,start,risk:true,regel:f}))}
  // Empfindlichkeit der Basis: andere Durchschnitte (zum Vergleich der Streuung)
  out.basis_N={};for(const N of [40,50,60])out.basis_N[N]=k(sim({name:'n',N,start:Date.UTC(2019,0,1),risk:true}));
  if(process.env.CMC_ROBUST){const r={};const bs={};for(const L of [30,40,50,60,75,100,150,200])bs[L]=smaX(B.c,L);
    for(const N of [40,50,60])for(const L of [30,40,50,60,75,100,150,200])for(const [m,f] of [['aus',(c,j,u)=>u&&B.c[j]>bs[L][j]?1:0],['halb',(c,j,u)=>u?(B.c[j]>bs[L][j]?1:0.5):0]]){
      const x={};for(const [lab,start] of [['ab_2019',Date.UTC(2019,0,1)],['ab_2022',Date.UTC(2022,0,1)],['ab_2024',Date.UTC(2024,0,1)]])x[lab]=k(sim({name:'r',N,start,risk:true,regel:f}));
      r[`N${N}_btc${L}_${m}`]={p19:x.ab_2019.pro_jahr_eur,dd:x.ab_2019.rueckgang,p22:x.ab_2022.pro_jahr_eur,p24:x.ab_2024.pro_jahr_eur,jahre:x.ab_2019.jahre_eur}}
    for(const N of [40,50,60]){const x={};for(const [lab,start] of [['ab_2019',Date.UTC(2019,0,1)],['ab_2022',Date.UTC(2022,0,1)],['ab_2024',Date.UTC(2024,0,1)]])x[lab]=k(sim({name:'r',N,start,risk:true}));
      r[`N${N}_ohne`]={p19:x.ab_2019.pro_jahr_eur,dd:x.ab_2019.rueckgang,p22:x.ab_2022.pro_jahr_eur,p24:x.ab_2024.pro_jahr_eur,jahre:x.ab_2019.jahre_eur}}
    out.robust=r}
  console.log('JSON-START');console.log(JSON.stringify(out));console.log('JSON-ENDE');process.exit(0)}
if(process.env.CONTRA_TEST){
  // Antizyklisch: kaufen bei Angst (+ RSI überverkauft), verkaufen bei Gier (+ RSI überkauft). Nur Long, kein Hebel.
  // Regeln mit Zustand je Coin (gehalten bis zum Verkaufssignal); für jeden Lauf neu erzeugt.
  const fr=await get('https://api.alternative.me/fng/?limit=0&format=json');const fm=new Map();
  for(const x of fr?.data||[])fm.set(Math.floor(+x.timestamp*1000/D)*D,+x.value);
  const fg=[];{let last=NaN;for(const t of days){if(fm.has(t))last=fm.get(t);fg.push(last)}}
  const R=c=>A[c].rsi;
  // kauf(c,j) / verkauf(c,j,tageSeitKauf,einstieg) → true/false
  const zust=(kauf,verkauf)=>()=>{const h=new Map();return(c,j)=>{const z=h.get(c);
    if(z){if(verkauf(c,j,j-z.j,z.p)){h.delete(c);return 0}return 1}
    if(kauf(c,j)){h.set(c,{j,p:A[c].c[j]});return 1}return 0}};
  // Mischung: Trendregel plus antizyklischer Zukauf, der bis zum Ausstieg gehalten wird
  const misch=(kauf,verkauf)=>()=>{const f=zust(kauf,verkauf)();return(c,j,u)=>{const k=f(c,j);return u||k?1:0}};
  const V={
    rsi_30_70:zust((c,j)=>R(c)[j]<30,(c,j)=>R(c)[j]>70),
    fg_25_75:zust((c,j)=>fg[j]<=25,(c,j)=>fg[j]>=75),
    fg_45_75:zust((c,j)=>fg[j]<45,(c,j)=>fg[j]>=75),
    fg25_rsi30__fg75_oder_rsi70:zust((c,j)=>fg[j]<=25&&R(c)[j]<30,(c,j)=>fg[j]>=75||R(c)[j]>70),
    fg25_rsi30__fg75_und_rsi70:zust((c,j)=>fg[j]<=25&&R(c)[j]<30,(c,j)=>fg[j]>=75&&R(c)[j]>70),
    fg25_rsi35__fg75_oder_rsi70:zust((c,j)=>fg[j]<=25&&R(c)[j]<35,(c,j)=>fg[j]>=75||R(c)[j]>70),
    fg20_rsi30__fg80_oder_rsi75:zust((c,j)=>fg[j]<=20&&R(c)[j]<30,(c,j)=>fg[j]>=80||R(c)[j]>75),
    fg45_rsi35__fg75_oder_rsi70:zust((c,j)=>fg[j]<45&&R(c)[j]<35,(c,j)=>fg[j]>=75||R(c)[j]>70),
    fg25_rsi30__fg75_oder_rsi70_stop20:zust((c,j)=>fg[j]<=25&&R(c)[j]<30,(c,j,t,p)=>fg[j]>=75||R(c)[j]>70||A[c].c[j]<p*0.8),
    trend_plus_kontra_rsi55_20t:misch((c,j)=>fg[j]<=25&&R(c)[j]<30,(c,j,t)=>R(c)[j]>55||t>=20),
    trend_plus_kontra_bis_trend:misch((c,j)=>fg[j]<=25&&R(c)[j]<30,(c,j,t)=>A[c].c[j]>A[c].sma[50][j]||t>=60),
  };
  const k=x=>({pro_jahr_eur:x.eur.pro_jahr_pct,rueckgang:x.eur.max_rueckgang_pct,l12:x.eur.letzte_12_monate_pct,trades:x.trades,ende_eur:x.eur.ende,jahre_eur:x.eur.jahre});
  const out={fng_von:new Date(Math.min(...fm.keys())).toISOString().slice(0,10),varianten:{},zufall:{}};
  for(const [lab,start] of [['ab_2019',Date.UTC(2019,0,1)],['ab_2020',Date.UTC(2020,0,1)],['ab_2022',Date.UTC(2022,0,1)]]){out.varianten[lab]={
      basis:k(sim({name:'b',start,risk:true})),top5_halten:k(sim({name:'h',start,risk:true,filter:false}))};
    for(const [n,f] of Object.entries(V))out.varianten[lab][n]=k(sim({name:n,start,risk:true,regel:f()}))}
  // Zufallstest: Fear & Greed zeitlich verschieben (RSI bleibt echt)
  const orig=fg.slice();let seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;
  for(const n of ['fg_25_75','fg25_rsi30__fg75_oder_rsi70','fg25_rsi30__fg75_und_rsi70','trend_plus_kontra_rsi55_20t']){const werte=[];
    for(let r=0;r<100;r++){const sh=120+Math.floor(rnd()*2280);for(let q=0;q<fg.length;q++)fg[q]=orig[(q+sh)%orig.length];
      werte.push(sim({name:'z',start:Date.UTC(2019,0,1),risk:true,regel:V[n]()}).eur.pro_jahr_pct)}
    for(let q=0;q<fg.length;q++)fg[q]=orig[q];werte.sort((a,b)=>a-b);const echt=out.varianten.ab_2019[n].pro_jahr_eur;
    out.zufall[n]={echt,median_zufall:werte[50],p10:werte[10],p90:werte[90],anteil_zufall_besser_pct:+(werte.filter(x=>x>=echt).length).toFixed(0)}}
  console.log('JSON-START');console.log(JSON.stringify(out));console.log('JSON-ENDE');process.exit(0)}
if(process.env.RISK_VERGLEICH){const v={};for(const [lab,start] of [['ab_2019',Date.UTC(2019,0,1)],['ab_2020',Date.UTC(2020,0,1)]]){
  const ohne=sim({name:'ohne Risikoprüfung',start}),mit=sim({name:'mit Risikoprüfung',start,risk:true});
  const k=x=>({trades:x.trades,gebuehren_usd:x.gebuehren_usd,eur:{ende:x.eur.ende,pro_jahr:x.eur.pro_jahr_pct,rueckgang:x.eur.max_rueckgang_pct,l12:x.eur.letzte_12_monate_pct},chf:{pro_jahr:x.chf.pro_jahr_pct,rueckgang:x.chf.max_rueckgang_pct}});
  v[lab]={ohne:k(ohne),mit:{...k(mit),risiko:mit.risiko}}}
  console.log('JSON-START');console.log(JSON.stringify(v));console.log('JSON-ENDE');process.exit(0)}
for(const [lab,start] of [['ab_2019',Date.UTC(2019,0,1)],['ab_2020',Date.UTC(2020,0,1)]]){
  const R=[];
  R.push(sim({name:'Top 5, 50 Tage, täglich (Tool-Regel)',start}));
  R.push(sim({name:'Top 5, 50 Tage, wöchentlich (Montag)',freq:'woechentlich',start}));
  R.push(sim({name:'Top 5 ohne Filter (halten, Gewichte nachziehen)',filter:false,start}));
  R.push(sim({name:'Bitcoin halten',reserve:0,w:1,filter:false,universe:new Set(['BTC']),start,band:1}));
  R.push(sim({name:'Top 5, 50 Tage, täglich, nur heutige Bitvavo-USDC-Coins (Rückschau)',universe:BITVAVO_USDC,start}));
  R.push(sim({name:'Top 5, 50 Tage, täglich, Kosten wie EUR-Markt (0,30 %)',cost:0.003,start}));
  const emp=[];for(const N of [40,50,60]){emp.push({tage:N,frequenz:'täglich',...pick(sim({name:'',N,start}))});for(let wd=0;wd<7;wd++)emp.push({tage:N,frequenz:'wöchentlich '+['So','Mo','Di','Mi','Do','Fr','Sa'][wd],...pick(sim({name:'',N,freq:'w',wd,start}))})}
  out.ergebnisse[lab]={strategien:R,empfindlichkeit:emp}}
function pick(s){return{pro_jahr_chf:s.chf.pro_jahr_pct,rueckgang_chf:s.chf.max_rueckgang_pct,letzte_12m_chf:s.chf.letzte_12_monate_pct,trades:s.trades}}
fs.mkdirSync('ergebnis',{recursive:true});fs.writeFileSync('ergebnis/top5_backtest.json',JSON.stringify(out,null,1));
for(const [lab,e] of Object.entries(out.ergebnisse)){console.log('==',lab);for(const s of e.strategien)console.log(s.name.padEnd(70),'CHF',s.chf.ende,s.chf.pro_jahr_pct+'%/J','DD',s.chf.max_rueckgang_pct,'12M',s.chf.letzte_12_monate_pct,'Trades',s.trades,'Luecken',s.luecken_tage)}
// Für das Protokoll: alle Kennzahlen ohne Verlauf (Download-Pakete sind nicht überall abrufbar)
console.log('JSON-START');console.log(JSON.stringify({...out,ergebnisse:Object.fromEntries(Object.entries(out.ergebnisse).map(([k,e])=>[k,{...e,strategien:e.strategien.map(({verlauf,...s})=>({...s,verlauf_monatlich:verlauf.filter((_,i)=>i%4===0)}))}]))}));console.log('JSON-ENDE');
