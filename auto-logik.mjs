// Rechenlogik der Automatik «Top 5 mit Trendfilter 50 Tage» – ohne Netzwerk und ohne Dateien, damit sie testbar ist.
// bot.mjs holt die Daten (Kurse, Kerzen, Kontostand, CoinGecko) und ruft diese Funktionen auf.

// Strategie (unverändert)
export const AUTO={start_eur:1000,reserve:0.05,n:5,sma:50,btcSma:100,band:0.05,minOrder:5,fee:0.0005,umtausch:0.001,operatorId:20261104};

// Unabhängige Risikoprüfung: jede Order muss diese Grenzen einhalten, sonst wird sie nicht ausgeführt
export const RISK={
  maxAnteilKauf:0.25,    // ein Kauf höchstens 25 % des Kassenbuchwerts (Verkäufe sind durch den Bestand begrenzt)
  maxOrdersTag:12,       // höchstens 12 Orders pro Tag (UTC)
  maxSpread:0.005,       // Brief/Geld − 1 höchstens 0,5 %
  maxAbweichung:0.10,    // Kurs höchstens 10 % vom letzten Tagesschluss (Kauf: blockieren; Verkauf: warnen)
  topMaxAlterTage:3,     // gespeicherte Top-5-Liste bei CoinGecko-Ausfall höchstens 3 Tage alt
};

const DAY=864e5;
export const floorDec=(q,d)=>{const f=10**d;return Math.floor(q*f*(1+1e-12))/f};
export const floor2=x=>Math.floor(x*100)/100;
export const tagUTC=t=>new Date(t).toISOString().slice(0,10);

// Rangliste: die 5 grössten Coins nach Marktkapitalisierung (CoinGecko) mit liquidem USDC-Markt.
// cgOk=false heisst: CoinGecko nicht erreichbar → gespeicherte Liste (höchstens 3 Tage alt) oder gar keine.
// quelle: woher die Marktkapitalisierung stammt (coingecko oder als Ersatz coinpaprika)
export function rangliste({liquid,stable=new Set(),mcap={},cgOk,vol30={},gespeichert=null,jetzt,quelle='coingecko'}){
  const cands=liquid.filter(b=>!stable.has(b));
  if(cgOk){
    const top=[...cands].sort((a,b)=>(mcap[b]||0)-(mcap[a]||0)||(vol30[b]||0)-(vol30[a]||0)).slice(0,AUTO.n);
    return{top,quelle,speichern:{liste:top,t:jetzt,quelle}};
  }
  if(gespeichert&&jetzt-gespeichert.t<=RISK.topMaxAlterTage*DAY){
    return{top:gespeichert.liste.filter(c=>cands.includes(c)),quelle:'gespeichert',ausfall:true,alter_std:Math.round((jetzt-gespeichert.t)/36e5)};
  }
  return{top:[],quelle:'keine',ausfall:true,fehler:'CoinGecko und CoinPaprika nicht erreichbar und keine gespeicherte Top-5-Liste der letzten 3 Tage'};
}

// Signal je Coin: letzter abgeschlossener Tagesschluss gegenüber dem 50-Tage-Durchschnitt. kerzen = [[zeit_ms, schluss], …]
export function signal(kerzen,heute,top5=false){
  const r=kerzen.filter(k=>k[0]<heute).sort((a,b)=>a[0]-b[0]);
  const cl=r.map(k=>k[1]),last=cl.at(-1),sma=cl.length>=AUTO.sma?cl.slice(-AUTO.sma).reduce((s,v)=>s+v,0)/AUTO.sma:NaN;
  return{schluss:last,sma50:sma,ueber:last>sma,abstand_pct:sma?+((last/sma-1)*100).toFixed(2):null,tag:r.length?tagUTC(r.at(-1)[0]):null,top5};
}

// Marktampel (seit 13.12.2026): BTC-Tagesschluss über seinem 100-Tage-Durchschnitt = grün.
// Bei Rot hält die Automatik keinen Coin, alles bleibt in USDC. Zu wenige Daten: gruen=null (dann wird nicht gehandelt).
export function marktAmpel(kerzen,heute,N=AUTO.btcSma){
  const r=kerzen.filter(k=>k[0]<heute).sort((a,b)=>a[0]-b[0]);
  const cl=r.map(k=>k[1]),last=cl.at(-1),sma=cl.length>=N&&cl.slice(-N).every(v=>v>0)?cl.slice(-N).reduce((s,v)=>s+v,0)/N:NaN;
  const ok=last>0&&sma>0;
  return{gruen:ok?last>sma:null,schluss:last??null,sma:ok?+sma.toFixed(2):null,tage:N,abstand_pct:ok?+((last/sma-1)*100).toFixed(2):null,tag:r.length?tagUTC(r.at(-1)[0]):null};
}

// Gewicht je Coin (seit 13.12.2026): 95 % verteilt auf die handelbaren Coins der Liste, mindestens auf 4 Plätze
// (5 Coins: 19 %, 4 Coins: 23,75 %, 3 oder weniger: höchstens 23,75 %, damit die Kaufgrenze von 25 % hält).
export const AUTO_MIN_PLAETZE=4;
export const gewichtJeCoin=n=>(1-AUTO.reserve)/Math.max(AUTO_MIN_PLAETZE,Math.min(AUTO.n,n||AUTO.n));

// Welche USDC-Märkte zählen für die Automatik als liquide? Neu: > 50k $ am letzten Tag UND > 1 Mio. $ in 30 Tagen.
// Ein Coin, der schon in der Liste oder im Kassenbuch ist, bleibt drin, solange die 30 Tage reichen
// (kein Rauswurf, nur weil ein ruhiger Tag unter 50k $ fiel). maerkte: [{base, vol, vol30d}]
export function liquideFuerAuto({maerkte,vorher=[],minVol=50000,minVol30=1000000}){
  const v=new Set(vorher);
  return maerkte.filter(m=>(m.vol30d??0)>=minVol30&&(m.vol>=minVol||v.has(m.base))).map(m=>m.base);
}

export const wertKassenbuch=(pos,cash,books,sig={})=>cash+Object.entries(pos).reduce((s,[c,q])=>s+q*(books[c]?.bid||sig[c]?.schluss||0),0);

// Plan des Tages, gleiche Regeln wie bisher: zuerst verkaufen (nicht mehr gewünscht oder übergewichtet),
// dann kaufen (neu oder untergewichtet), Gewicht je Coin laut gewichtJeCoin (19 % bei 5 Coins), Band 5 Punkte, Reserve 5 %, Mindestorder 5 USDC.
// Live: Mengen zusätzlich durch das echte Konto begrenzt (bal). Erlöse der Verkäufe werden geschätzt (Geldkurs − Gebühr).
export function planeOrders({pos,cash,top,sig,books,dec={},bal=null,ampel=true}){
  const want=new Set(ampel===false?[]:top.filter(c=>sig[c]?.ueber)),w=gewichtJeCoin(top.length),wp=+(w*100).toFixed(2)+' %';
  const S={pos:{...pos},cash},orders=[];let balU=bal?(bal.USDC||0):Infinity;
  const V=()=>wertKassenbuch(S.pos,S.cash,books,sig);
  for(const [c,q] of Object.entries(pos)){const bk=books[c];if(!bk)continue;
    const v=V(),cur=S.pos[c]*bk.bid;let amt,grund;
    if(want.has(c)){amt=cur-v*w>v*AUTO.band?(cur-v*w)/bk.bid:0;grund='übergewichtet, auf '+wp+' zurück'}
    else{amt=S.pos[c];grund=!top.includes(c)?'nicht mehr in den Top 5':!sig[c]?.ueber?'unter dem 50-Tage-Durchschnitt':'Marktampel rot (BTC unter dem 100-Tage-Durchschnitt)'}
    if(bal)amt=Math.min(amt,bal[c]||0);amt=floorDec(amt,dec[c]??6);
    if(amt>0&&amt*bk.bid>=AUTO.minOrder){const erl=amt*bk.bid*(1-AUTO.fee);
      orders.push({seite:'verkauf',coin:c,markt:c+'-USDC',menge:amt,kurs:bk.bid,betrag_usdc:+(amt*bk.bid).toFixed(2),grund});
      S.pos[c]-=amt;if(S.pos[c]<1e-12)delete S.pos[c];S.cash+=erl;balU+=erl}}
  for(const c of want){const bk=books[c];if(!bk)continue;
    const v=V(),cur=(S.pos[c]||0)*bk.bid;
    if(S.pos[c]&&v*w-cur<=v*AUTO.band)continue;
    let amt=Math.min(v*w-cur,S.cash-v*AUTO.reserve);if(bal)amt=Math.min(amt,balU-0.01);amt=floor2(amt);
    if(amt>=AUTO.minOrder){
      orders.push({seite:'kauf',coin:c,markt:c+'-USDC',menge:+(amt*(1-AUTO.fee)/bk.ask).toFixed(8),kurs:bk.ask,betrag_usdc:amt,grund:S.pos[c]?'untergewichtet, auf '+wp+' auf':'neu über dem 50-Tage-Durchschnitt'});
      S.pos[c]=(S.pos[c]||0)+amt*(1-AUTO.fee)/bk.ask;S.cash-=amt;balU-=amt}}
  return orders;
}

// Unabhängige Prüfung einer Order. kontext:
//   top, pos (Kassenbuch), cash, wert (Kassenbuchwert), books, sig, bal (echtes Konto, nur live), ordersHeute,
//   abgleichOk (Kassenbuch = Konto), manuell (Notausstieg «auto verkaufen»: nur Markt und Menge prüfen)
// Ergebnis: {ok, grund, warnung}
export function pruefeOrder(o,k){
  const no=grund=>({ok:false,grund}),warn=[];
  const c=o.coin,bk=k.books?.[c],seite=o.seite;
  if(!c||o.markt!==c+'-USDC')return no(`Markt ${o.markt} ist kein USDC-Markt dieses Coins`);
  if(seite!=='kauf'&&seite!=='verkauf')return no('unbekannte Seite');
  if(seite==='kauf'&&!k.top?.includes(c))return no(`${c} ist heute nicht in den Top 5`);
  if(seite==='verkauf'&&!(k.pos?.[c]>0))return no(`${c} steht nicht im Kassenbuch`);
  if(seite==='verkauf'){
    if(!(o.menge>0))return no('Menge fehlt');
    if(o.menge>(k.pos[c]||0)*(1+1e-9))return no(`Verkauf von ${o.menge} ${c}, im Kassenbuch nur ${k.pos[c]}`);
    if(k.bal&&o.menge>(k.bal[c]||0)*(1+1e-9))return no(`Verkauf von ${o.menge} ${c}, auf dem Konto nur ${k.bal[c]||0}`);
  }
  if(!bk||!(bk.bid>0)||!(bk.ask>0))return no('kein Kurs im Orderbuch');
  const spread=bk.ask/bk.bid-1;
  if(k.manuell){   // Notausstieg: nur Markt und Menge, sonst nur warnen
    if(spread>RISK.maxSpread)warn.push(`Spread ${(spread*100).toFixed(2)} % ist hoch`);
    return{ok:true,grund:null,warnung:warn.join('; ')||null};
  }
  if((k.ordersHeute||0)>=RISK.maxOrdersTag)return no(`Tageslimit von ${RISK.maxOrdersTag} Orders erreicht`);
  if(spread>RISK.maxSpread)return no(`Spread ${(spread*100).toFixed(2)} % über ${RISK.maxSpread*100} %`);
  const schluss=k.sig?.[c]?.schluss,px=seite==='kauf'?bk.ask:bk.bid;
  const abw=schluss>0?Math.abs(px/schluss-1):null;
  if(seite==='kauf'){
    if(abw==null)return no('kein Tagesschluss zum Vergleich');
    if(abw>RISK.maxAbweichung)return no(`Kurs ${(abw*100).toFixed(1)} % vom letzten Tagesschluss entfernt`);
    if(k.abgleichOk===false)return no('Kontoabgleich stimmt nicht – keine Käufe, bis er wieder stimmt');
    if(o.betrag_usdc>k.wert*RISK.maxAnteilKauf+0.005)return no(`Betrag ${o.betrag_usdc.toFixed(2)} USDC über ${RISK.maxAnteilKauf*100} % des Kassenbuchwerts`);
    if(k.cash-o.betrag_usdc<k.wert*AUTO.reserve-0.01)return no(`Reserve von ${AUTO.reserve*100} % würde unterschritten`);
    if(k.bal&&o.betrag_usdc>(k.bal.USDC||0))return no(`nur ${(k.bal.USDC||0).toFixed(2)} USDC auf dem Konto`);
  }else if(abw!=null&&abw>RISK.maxAbweichung)warn.push(`Kurs ${(abw*100).toFixed(1)} % vom letzten Tagesschluss entfernt – Verkauf trotzdem ausgeführt`);
  return{ok:true,grund:null,warnung:warn.join('; ')||null};
}

// Kassenbuch gegen Konto (nur live): auf dem Konto muss mindestens so viel liegen wie im Kassenbuch
export function abgleichen(pos,cash,bal){
  const zeilen=Object.fromEntries(Object.entries(pos).map(([c,q])=>[c,{kassenbuch:+q.toFixed(8),konto:bal[c]||0,ok:(bal[c]||0)>=q*0.999}]));
  zeilen.USDC={kassenbuch:+cash.toFixed(2),konto:bal.USDC||0,ok:(bal.USDC||0)>=cash*0.999-0.05};
  return{zeilen,ok:Object.values(zeilen).every(x=>x.ok)};
}

// Bestätigungsmodus: was mit einem wartenden Plan geschieht
export function planStatus(plan,jetzt,ja){
  if(!plan||plan.status!=='wartet')return'kein';
  if(jetzt>plan.gueltig_bis)return'verfallen';
  return ja?'ausfuehren':'wartet';
}
export const endeTagUTC=t=>Math.floor(t/DAY)*DAY+DAY-1;

export function planText(orders){
  if(!orders.length)return'Keine Orders.';
  return orders.map(o=>`${o.pruefung?.ok===false?'⛔ ':''}${o.seite==='kauf'?'Kauf':'Verkauf'} ${o.coin} ${o.betrag_usdc.toFixed(2)} USDC${o.pruefung?.ok===false?` (${o.pruefung.grund})`:''}`).join(' · ');
}

// Warnung bei grösserem Rückgang vom Höchststand (kein Stopp: die Strategie hatte im Test Rückgänge bis −50 %).
// Erste Warnung ab −15 %, danach bei jedem weiteren 5er-Schritt (−20, −25 …). Erholt sich der Wert über −10 %, beginnt es von vorn.
export const WARNUNG={ab:0.15,schritt:0.05,zurueck:0.10};
export function rueckgangWarnung({hoch,wert,stufe=0}){
  hoch=Math.max(hoch||0,wert);
  const rueckgang=hoch>0?wert/hoch-1:0;
  if(rueckgang>-WARNUNG.zurueck)return{hoch,rueckgang,stufe:0,warnen:false};
  const tiefe=-rueckgang<WARNUNG.ab?0:Math.round((WARNUNG.ab+Math.floor((-rueckgang-WARNUNG.ab+1e-9)/WARNUNG.schritt)*WARNUNG.schritt)*100);
  return tiefe>stufe?{hoch,rueckgang,stufe:tiefe,warnen:true}:{hoch,rueckgang,stufe,warnen:false};
}

// Kalibrierung des Kurzfrist-Modells: stimmen die genannten Trefferwahrscheinlichkeiten mit dem überein, was danach passiert ist?
// paare = [{p: Wahrscheinlichkeit 0..1, y: 1 = Ziel vor Stop erreicht, sonst 0}]
// Brier-Score = Mittel von (p − y)²; 0 ist perfekt. Vergleich: immer die Basisrate vorhersagen. Skill > 0 heisst: besser als diese.
export function kalibrierung(paare,klassen=[0,0.1,0.2,0.3,0.4,0.5,0.6,1.01]){
  const n=paare.length;if(!n)return{n:0};
  const basis=paare.reduce((s,x)=>s+x.y,0)/n;
  const brier=paare.reduce((s,x)=>s+(x.p-x.y)**2,0)/n,ref=paare.reduce((s,x)=>s+(basis-x.y)**2,0)/n;
  const tabelle=[];
  for(let k=0;k<klassen.length-1;k++){const t=paare.filter(x=>x.p>=klassen[k]&&x.p<klassen[k+1]);if(!t.length)continue;
    tabelle.push({von_pct:Math.round(klassen[k]*100),bis_pct:Math.min(100,Math.round(klassen[k+1]*100)),n:t.length,
      vorhergesagt_pct:+(t.reduce((s,x)=>s+x.p,0)/t.length*100).toFixed(1),eingetroffen_pct:+(t.reduce((s,x)=>s+x.y,0)/t.length*100).toFixed(1)})}
  return{n,basisrate_pct:+(basis*100).toFixed(1),brier:+brier.toFixed(4),brier_basis:+ref.toFixed(4),skill:ref>0?+(1-brier/ref).toFixed(3):null,tabelle};
}

// Prüfung einer echten Ausführung (Antwort von Bitvavo) gegen die Erwartung. Auffälligkeiten → Automatik pausieren.
// erwartet: {seite, menge (Verkauf), betrag_usdc (Kauf), kurs}
export const AUSF={maxPreisAbw:0.03,maxGebuehr:0.003,minFuellung:0.9};
export function pruefeAusfuehrung(erwartet,o){
  const fa=+o?.filledAmount||0,fq=+o?.filledAmountQuote||0,fee=+o?.feePaid||0,fc=o?.feeCurrency;
  if(!o||!o.orderId)return{ok:false,grund:'Antwort ohne Order-Nummer'};
  if(!(fa>0)||!(fq>0))return{ok:false,grund:`Order nicht ausgeführt (Status ${o.status||'unbekannt'})`};
  const preis=fq/fa;
  if(erwartet.kurs>0&&Math.abs(preis/erwartet.kurs-1)>AUSF.maxPreisAbw)return{ok:false,grund:`Ausführungskurs ${preis.toPrecision(6)} weicht mehr als ${AUSF.maxPreisAbw*100} % vom erwarteten ${(+erwartet.kurs).toPrecision(6)} ab`};
  const feeUsdc=fc==='USDC'?fee:fee*preis;
  if(feeUsdc>fq*AUSF.maxGebuehr)return{ok:false,grund:`Gebühr ${feeUsdc.toFixed(4)} USDC über ${AUSF.maxGebuehr*100} % des Betrags`};
  if(erwartet.seite==='verkauf'&&erwartet.menge>0&&fa<erwartet.menge*AUSF.minFuellung)return{ok:false,grund:`nur ${fa} von ${erwartet.menge} verkauft`};
  if(erwartet.seite==='kauf'&&erwartet.betrag_usdc>0&&fq+(fc==='USDC'?fee:0)<erwartet.betrag_usdc*AUSF.minFuellung)return{ok:false,grund:`nur ${fq.toFixed(2)} von ${erwartet.betrag_usdc.toFixed(2)} USDC gekauft`};
  return{ok:true,preis,gebuehr_usdc:+feeUsdc.toFixed(6)};
}

/* ---------- Fear & Greed aus beliebigen Antworten lesen (CoinMarketCap, CoinGecko) ----------
   Sucht in einer verschachtelten Antwort den ersten Zahlenwert 0..100 unter einem Schlüssel mit
   «fear»/«greed» oder «value», plus die Klassifizierung, falls vorhanden. Gibt null zurück, wenn nichts passt. */
export function findeFng(obj,tiefe=0){
  if(!obj||typeof obj!=='object'||tiefe>5)return null;
  const zahl=v=>{const n=typeof v==='string'&&v.trim()!==''?+v:v;return typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=100?n:null};
  const text=o=>{for(const k of ['value_classification','classification','sentiment','label'])if(typeof o[k]==='string')return o[k];return ''};
  const eintrag=Array.isArray(obj)?null:obj;
  if(eintrag){
    for(const k of Object.keys(eintrag))if(/fear|greed/i.test(k)){const v=eintrag[k];
      const n=zahl(v);if(n!=null)return{wert:n,text:text(eintrag)};
      const tief=findeFng(v,tiefe+1);if(tief)return tief}
    for(const k of ['value','score','index']){const n=zahl(eintrag[k]);if(n!=null&&(tiefe>0||text(eintrag)))return{wert:n,text:text(eintrag)}}
  }
  const kinder=Array.isArray(obj)?obj.slice(0,1):Object.values(obj);
  for(const v of kinder){const r=findeFng(v,tiefe+1);if(r)return r}
  return null;
}
