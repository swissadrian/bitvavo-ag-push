// Welche Coins schliesst der Liquiditätsfilter (USDC-Markt > 50k $/24h, > 1 Mio. $/30 Tage) aus?
// Listet die grössten Coins nach Marktkapitalisierung mit ihren Bitvavo-Märkten (USDC, EUR), Volumen und Spread.
const j=async u=>{for(let i=0;i<4;i++){try{const r=await fetch(u);if(r.ok)return r.json()}catch(e){}await new Promise(r=>setTimeout(r,3000))}return null};
const STABLE=new Set(['USDT','USDC','DAI','FDUSD','TUSD','USDE','USDS','PYUSD','EURC','USD1','BUSD','USDD','FRAX','RLUSD','EURS','USDG']);
const cg=await j('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=40&page=1');
const tick=await j('https://api.bitvavo.com/v2/ticker/24h'),book=await j('https://api.bitvavo.com/v2/ticker/book');
const eurUsd=+(tick.find(t=>t.market==='USDC-EUR')?.last||0.92);
const T=Object.fromEntries(tick.map(t=>[t.market,t])),Bk=Object.fromEntries(book.map(b=>[b.market,b]));
const vol30=async m=>{const k=await j(`https://api.bitvavo.com/v2/${m}/candles?interval=1d&limit=30`);return k?k.reduce((s,x)=>s+(+x[5])*(+x[4]),0):null};
const out=[];let rang=0;
for(const c of cg){const s=c.symbol.toUpperCase();if(STABLE.has(s))continue;rang++;if(rang>15)break;
  const z={rang,coin:s,mcap_mrd:+(c.market_cap/1e9).toFixed(1)};
  for(const [q,f] of [['USDC',1],['EUR',1/eurUsd]]){const m=`${s}-${q}`,t=T[m];if(!t){z[q]='kein Markt';continue}
    const b=Bk[m],v=(+t.volumeQuote||0)*f,sp=b&&+b.bid>0?(+b.ask/+b.bid-1)*100:null,v30=await vol30(m);
    z[q]={vol24h_usd:Math.round(v),vol30d_usd:v30!=null?Math.round(v30*f):null,spread_pct:sp!=null?+sp.toFixed(3):null}}
  out.push(z)}
console.log('JSON-START');console.log(JSON.stringify(out));console.log('JSON-ENDE');
