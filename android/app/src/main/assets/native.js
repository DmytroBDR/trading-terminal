/* Прямий доступ до бірж для Android-версії.
   Сторінка терміналу працює через window.claude.use('mcp').callTool(...);
   тут ці виклики перекладаються на публічні API бірж і виконуються через AndroidNet. */
(function () {
  'use strict';
  const pend = new Map();
  let seq = 0;

  window.__netDone = function (id, code, body) {
    const p = pend.get(id);
    if (!p) return;
    pend.delete(id);
    clearTimeout(p.timer);
    if (code >= 200 && code < 300) { p.res(body); return; }
    p.rej({
      code: code === 429 ? 'rate_limited' : code < 0 ? 'server_unavailable' : (code === 400 || code === 404) ? 'tool_error' : 'upstream_error',
      retryable: code === 429 || code < 0 || code >= 500,
      status: code,
      message: String(body || '').slice(0, 200)
    });
  };

  function net(url) {
    return new Promise(function (res, rej) {
      if (!window.AndroidNet) { rej({ code: 'no_mcp' }); return; }
      const id = 'r' + (++seq);
      const timer = setTimeout(function () { pend.delete(id); rej({ code: 'server_unavailable', retryable: true }); }, 25000);
      pend.set(id, { res: res, rej: rej, timer: timer });
      window.AndroidNet.get(id, url);
    });
  }
  async function J(url) { return JSON.parse(await net(url)); }

  // невеликий кеш, щоб не перевантажувати біржі однаковими запитами
  const cache = new Map(), inflight = new Map();
  function cached(key, stale, fn) {
    const c = cache.get(key);
    if (stale > 0 && c && Date.now() - c.t < stale) return Promise.resolve(c.v);
    if (inflight.has(key)) return inflight.get(key);
    const p = fn().then(function (v) { cache.set(key, { v: v, t: Date.now() }); inflight.delete(key); return v; },
                        function (e) { inflight.delete(key); throw e; });
    inflight.set(key, p);
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return p;
  }

  /* ---------- Crypto.com Exchange ---------- */
  const CDC = 'https://api.crypto.com/exchange/v1/public/';
  async function cdcCall(method, q) {
    const j = await J(CDC + method + '?' + new URLSearchParams(q));
    if (j.code !== 0 || !j.result) throw { code: 'tool_error', message: j.message || ('code ' + j.code) };
    return j.result;
  }
  const mapTicker = d => ({ instrument_name: d.i, last: d.a, change: d.c, high: d.h, low: d.l, volume: d.v, volume_value: d.vv, best_bid: d.b, best_ask: d.k });

  /* ---------- CoinGecko ---------- */
  const CG = 'https://api.coingecko.com/api/v3/';
  const mapCoin = c => ({
    id: c.id, symbol: c.symbol, name: c.name, currentPrice: c.current_price, marketCap: c.market_cap,
    marketCapRank: c.market_cap_rank, totalVolume: c.total_volume, priceChangePercentage24h: c.price_change_percentage_24h,
    sparkline7d: (c.sparkline_in_7d && c.sparkline_in_7d.price) || []
  });

  let lastUrl = null;
  const TOOLS = {
    'Crypto.com': {
      async get_candlestick(i) {
        const r = await cdcCall('get-candlestick', { instrument_name: i.instrument_name, timeframe: i.timeframe, count: 300 });
        return {
          instrument_name: i.instrument_name, timeframe: i.timeframe,
          data: (r.data || []).map(k => {
            const c = k.c != null ? k.c : k.close, v = k.v != null ? k.v : k.volume;
            return { open: k.o != null ? k.o : k.open, high: k.h != null ? k.h : k.high, low: k.l != null ? k.l : k.low, close: c,
                     volume: v, volume_usd: String((+v) * (+c)), timestamp: new Date(+(k.t != null ? k.t : k.timestamp)).toISOString() };
          })
        };
      },
      async get_ticker(i) {
        const r = await cdcCall('get-tickers', { instrument_name: i.instrument_name });
        const d = (r.data || [])[0];
        if (!d) throw { code: 'tool_error' };
        return mapTicker(d);
      },
      async get_tickers(i) {
        const q = i && i.instrument_name ? { instrument_name: i.instrument_name } : {};
        const r = await cdcCall('get-tickers', q);
        return { data: (r.data || []).map(mapTicker) };
      },
      async get_book(i) {
        const r = await cdcCall('get-book', { instrument_name: i.instrument_name, depth: i.depth || 50 });
        const d = (r.data || [])[0] || {};
        const m = x => Array.isArray(x) ? { price: x[0], qty: x[1] } : { price: x.price, qty: x.qty };
        return { instrument_name: i.instrument_name, bids: (d.bids || []).map(m), asks: (d.asks || []).map(m) };
      }
    },
    'CoinGecko': {
      async 'get-coin-markets'(i) {
        const q = { vs_currency: 'usd', sparkline: 'true', price_change_percentage: '24h' };
        if (i.ids) { q.ids = i.ids.join(','); q.per_page = String(Math.max(1, i.ids.length)); }
        else { q.order = 'market_cap_desc'; q.per_page = String(i.topN || 20); q.page = '1'; }
        const a = await J(CG + 'coins/markets?' + new URLSearchParams(q));
        return { coins: (Array.isArray(a) ? a : []).map(mapCoin) };
      },
      async 'get-coin-market-chart'(i) {
        const j = await J(CG + 'coins/' + encodeURIComponent(i.id) + '/market_chart?' + new URLSearchParams({ vs_currency: 'usd', days: i.days }));
        const P = (j.prices || []).filter(x => x && isFinite(x[1]));
        if (!P.length) throw { code: 'tool_error' };
        return { id: i.id, days: i.days, startTs: P[0][0], endTs: P[P.length - 1][0], prices: P.map(x => x[1]) };
      },
      async 'search-coingecko'(i) {
        const j = await J(CG + 'search?' + new URLSearchParams({ query: i.query }));
        const c = (j.coins || []).slice(0, 8).map(x => ({ identity: { type: 'coin', id: x.id }, name: x.name, symbol: x.symbol, marketCapRank: x.market_cap_rank }));
        const ex = c.filter(x => String(x.symbol).toUpperCase() === String(i.query).toUpperCase());
        return { status: ex.length === 1 ? 'selected' : 'ambiguous', selected: ex.length === 1 ? ex[0] : null, candidates: c };
      },
      async 'get-global-market'() {
        const j = await J(CG + 'global');
        const d = j.data || {};
        return {
          totalMarketCapUsd: d.total_market_cap && d.total_market_cap.usd,
          marketCapChangePercentage24hUsd: d.market_cap_change_percentage_24h_usd,
          totalVolumeUsd: d.total_volume && d.total_volume.usd,
          btcDominancePct: d.market_cap_percentage && d.market_cap_percentage.btc,
          ethDominancePct: d.market_cap_percentage && d.market_cap_percentage.eth
        };
      }
    },
    // Binance, Bybit, Yahoo: сторінка "відкриває" адресу API і читає її текст.
    'host:claude_browser': {
      async navigate(i) { lastUrl = i.url; return 'ok'; },
      async get_page_text() { if (!lastUrl) throw { code: 'tool_error' }; return await net(lastUrl); }
    }
  };

  const MCP = {
    async callTool(server, tool, input, opts) {
      const fn = TOOLS[server] && TOOLS[server][tool];
      if (!fn) throw { code: 'not_in_manifest' };
      const stale = server === 'host:claude_browser' ? 0 : ((opts && opts.cache && opts.cache.staleTime) || 0);
      const key = server + '|' + tool + '|' + JSON.stringify(input || {});
      const payload = await cached(key, stale, () => fn(input || {}));
      return { payload: payload, content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }] };
    },
    async listTools() { return Object.keys(TOOLS).flatMap(s => Object.keys(TOOLS[s]).map(t => ({ server: s, name: t }))); }
  };

  window.claude = { use: async name => (name === 'mcp' ? MCP : null) };
  window.__NATIVE_APP__ = true;
})();
