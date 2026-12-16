module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const type = String(req.query.type || '');
  try {

    if (type === 'stock-history' || type === 'mutual-fund-history') {
      const requested = Number(req.query.days || 30);
      const days = [7,30,90,180,365].includes(requested) ? requested : 30;
      const cutoff = new Date(Date.now() - (days - 1)*86400000).toISOString().slice(0,10);
      let points = [];
      if (type === 'stock-history') {
        const symbol = String(req.query.symbol || '').trim().toUpperCase();
        if (!/^[A-Z0-9.^_-]{1,30}$/.test(symbol) || !/\.(NS|BO)$/.test(symbol)) return res.status(400).json({error:'Use an Indian NSE/BSE ticker ending .NS or .BO.'});
        const range = days<=30?'1mo':days<=90?'3mo':days<=180?'6mo':'1y';
        const response = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/'+encodeURIComponent(symbol)+'?range='+range+'&interval=1d',{headers:{'User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(12000)});
        if(!response.ok) throw new Error('Stock history provider returned '+response.status);
        const data = (await response.json())?.chart?.result?.[0];
        if(data?.meta?.currency!=='INR') throw new Error('INR history unavailable');
        const closes=data?.indicators?.quote?.[0]?.close||[];
        points=(data.timestamp||[]).map((t,i)=>({day:new Date(t*1000+19800000).toISOString().slice(0,10),price:Number(closes[i])}));
      } else {
        const code=String(req.query.schemeCode||'').trim();
        if(!/^\d{4,10}$/.test(code)) return res.status(400).json({error:'Enter a valid AMFI scheme code.'});
        const response=await fetch('https://api.mfapi.in/mf/'+encodeURIComponent(code),{signal:AbortSignal.timeout(12000)});
        if(!response.ok) throw new Error('NAV history provider returned '+response.status);
        const data=await response.json();
        points=(data.data||[]).map(p=>({day:String(p.date||'').split('-').reverse().join('-'),price:Number(p.nav)}));
      }
      const unique=new Map();
      for(const p of points)if(/^\d{4}-\d{2}-\d{2}$/.test(p.day)&&p.day>=cutoff&&Number.isFinite(p.price)&&p.price>0)unique.set(p.day,p);
      points=[...unique.values()].sort((a,b)=>a.day.localeCompare(b.day)).slice(-366);
      if(!points.length)throw new Error('No historical prices found in this range.');
      return res.status(200).json({points,currency:'INR',source:type==='stock-history'?'Yahoo Finance':'AMFI NAV via MFapi.in'});
    }

    if (type === 'stock') {
      const symbol = String(req.query.symbol || '').trim().toUpperCase();
      if (!/^[A-Z0-9.^_-]{1,30}$/.test(symbol) || !/\.(NS|BO)$/.test(symbol)) {
        return res.status(400).json({ error: 'Enter an Indian NSE/BSE ticker ending in .NS or .BO, e.g. RELIANCE.NS' });
      }
      const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' +
        encodeURIComponent(symbol) + '?range=1d&interval=1m';
      const response = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!response.ok) throw new Error('Stock quote provider returned ' + response.status);
      const json = await response.json();
      const result = json?.chart?.result?.[0];
      const price = result?.meta?.regularMarketPrice ??
        result?.indicators?.quote?.[0]?.close?.filter(Number.isFinite).slice(-1)[0];
      if (!(Number(price) > 0)) throw new Error('No current quote found for ' + symbol);
      if (result.meta.currency !== 'INR') throw new Error('This ticker is not quoted in INR. Use an Indian NSE (.NS) or BSE (.BO) ticker.');
      return res.status(200).json({
        type: 'stock', symbol, price: Number(price),
        currency: result.meta.currency || 'INR',
        date: new Date((result.meta.regularMarketTime || Math.floor(Date.now()/1000))*1000).toISOString(),
        source: 'Yahoo Finance'
      });
    }

    if (type === 'mutual-fund-search') {
      const query = String(req.query.q || '').trim();
      if (query.length < 3) return res.status(200).json({ results: [] });
      const response = await fetch('https://api.mfapi.in/mf/search?q=' + encodeURIComponent(query));
      if (!response.ok) throw new Error('Mutual fund search provider returned ' + response.status);
      const results = await response.json();
      return res.status(200).json({results:(Array.isArray(results)?results:[]).slice(0,20).map(x=>({schemeCode:String(x.schemeCode||''),schemeName:String(x.schemeName||'')}))});
    }

    if (type === 'mutual-fund') {
      const schemeCode = String(req.query.schemeCode || '').trim();
      if (!/^\d{4,10}$/.test(schemeCode)) {
        return res.status(400).json({ error: 'Enter a valid AMFI mutual fund scheme code.' });
      }
      const response = await fetch('https://api.mfapi.in/mf/' + encodeURIComponent(schemeCode));
      if (!response.ok) throw new Error('Mutual fund NAV provider returned ' + response.status);
      const json = await response.json();
      const latest = json?.data?.[0];
      const price = Number(latest?.nav);
      if (!(price > 0)) throw new Error('No NAV found for scheme code ' + schemeCode);
      const parts = String(latest.date || '').split('-');
      const date = parts.length === 3 ? new Date(parts[2] + '-' + parts[1] + '-' + parts[0]).toISOString() : new Date().toISOString();
      return res.status(200).json({
        type: 'mutual-fund', schemeCode, schemeName: json.meta?.scheme_name || '',
        price, date, source: 'AMFI NAV via MFapi.in'
      });
    }

    return res.status(400).json({ error: 'Unsupported asset type.' });
  } catch (error) {
    return res.status(502).json({ error: error.message || 'Unable to fetch market data right now.' });
  }
}