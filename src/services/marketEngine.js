const { pool } = require('../config/db');
const { sendPushNotification } = require('./notificationService');

const TEFAS_HEADERS = {
  'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
  'X-Requested-With': 'XMLHttpRequest',
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'Accept-Language': 'tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7',
  Origin: 'https://www.tefas.gov.tr',
  Referer: 'https://www.tefas.gov.tr/TarihselVeriler.aspx',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
};

async function fetchTefasFundMetrics(fundCode) {
  const code = String(fundCode || '').trim().toUpperCase();
  // Yöntem 0: TEFAS FonAnaliz.aspx HTML sayfasından doğrudan Son Fiyat (TL) çek
  try {
    const htmlRes = await fetch(`https://www.tefas.gov.tr/FonAnaliz.aspx?FonKod=${encodeURIComponent(code)}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'tr-TR,tr;q=0.9',
      },
    });
    if (htmlRes.ok) {
      const html = await htmlRes.text();
      const priceMatch = html.match(/Son Fiyat\s*\(TL\)[\s\S]{0,250}?<span[^>]*>\s*([0-9.,]+)\s*<\/span>/i);
      const dailyMatch = html.match(/Günlük Getiri\s*\(%\)[\s\S]{0,250}?<span[^>]*>\s*%?\s*([-0-9.,]+)\s*<\/span>/i);
      if (priceMatch && priceMatch[1]) {
        const latestPrice = parseFloat(priceMatch[1].replace(/\./g, '').replace(',', '.'));
        const dailyPct = dailyMatch && dailyMatch[1] ? parseFloat(dailyMatch[1].replace(',', '.')) : 0;
        if (latestPrice && !isNaN(latestPrice) && latestPrice > 0) {
          return {
            price: Number(latestPrice.toFixed(6)),
            dailyPct: isNaN(dailyPct) ? 0 : dailyPct,
            weeklyPct: 0,
            monthlyPct: 0,
          };
        }
      }
    }
  } catch (e) {}

  try {
    // 1. Önce TEFAS ana sayfasından oturum çerezi (cookie) al
    const initRes = await fetch('https://www.tefas.gov.tr/TarihselVeriler.aspx', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'tr-TR,tr;q=0.9',
      },
    });
    const rawCookie = initRes.headers.get('set-cookie') || '';
    const cookieHeader = rawCookie
      .split(',')
      .map((c) => c.split(';')[0].trim())
      .filter(Boolean)
      .join('; ');

    const end = new Date();
    const start = new Date();
    start.setDate(end.getDate() - 35);

    const fmt = (d) =>
      `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;

    const body = new URLSearchParams({
      fontip: 'YAT',
      sfontur: '',
      fonkod: code,
      fongrup: '',
      bastarih: fmt(start),
      bittarih: fmt(end),
      fonturkod: '',
      fonunvantip: '',
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);

    const res = await fetch('https://www.tefas.gov.tr/api/DB/BindHistoryInfo', {
      method: 'POST',
      headers: {
        ...TEFAS_HEADERS,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      body: body.toString(),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (res.ok) {
      const text = await res.text();
      if (text && text.trim().startsWith('{')) {
        const json = JSON.parse(text);
        const list = (json.data || []).sort((a, b) => Number(b.TARIH) - Number(a.TARIH));
        if (list.length > 0) {
          const latestPrice = parseFloat(String(list[0].FIYAT).replace(',', '.'));
          if (latestPrice && !isNaN(latestPrice) && latestPrice > 0) {
            const prevDayPrice = list[1] ? parseFloat(String(list[1].FIYAT).replace(',', '.')) : latestPrice;
            const weekAgoPrice = list[5]
              ? parseFloat(String(list[5].FIYAT).replace(',', '.'))
              : list[list.length - 1]
              ? parseFloat(String(list[list.length - 1].FIYAT).replace(',', '.'))
              : latestPrice;
            const monthAgoPrice = list[list.length - 1]
              ? parseFloat(String(list[list.length - 1].FIYAT).replace(',', '.'))
              : latestPrice;

            const calcPct = (now, old) => (old > 0 ? Number((((now - old) / old) * 100).toFixed(2)) : 0);

            return {
              price: Number(latestPrice.toFixed(6)),
              dailyPct: calcPct(latestPrice, prevDayPrice),
              weeklyPct: calcPct(latestPrice, weekAgoPrice),
              monthlyPct: calcPct(latestPrice, monthAgoPrice),
            };
          }
        }
      }
    }
  } catch (err) {
    console.log(`TEFAS cookie+history hatası (${code}):`, err.message);
  }

  return null;
}

async function fetchYahooMetrics(code, assetType) {
  try {
    let symbol = code.toUpperCase();
    if (assetType === 'Hisse' && !symbol.includes('.')) symbol = `${symbol}.IS`;
    if (assetType === 'Döviz') symbol = `${symbol}TRY=X`;
    if (assetType === 'Altın') symbol = 'GC=F';
    if (assetType === 'Kripto' && !symbol.includes('-')) symbol = `${symbol}-USD`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);

    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=1mo&interval=1d`;
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;

    const data = await res.json();
    const result = data?.chart?.result?.[0];
    const closes = (result?.indicators?.quote?.[0]?.close || []).filter((v) => v != null);
    if (closes.length === 0) return null;

    const latest = closes[closes.length - 1];
    const prevDay = closes[closes.length - 2] ?? latest;
    const weekAgo = closes[Math.max(0, closes.length - 6)] ?? latest;
    const monthAgo = closes[0] ?? latest;

    const calcPct = (now, old) => (old > 0 ? Number((((now - old) / old) * 100).toFixed(2)) : 0);

    return {
      price: Number(latest.toFixed(4)),
      dailyPct: calcPct(latest, prevDay),
      weeklyPct: calcPct(latest, weekAgo),
      monthlyPct: calcPct(latest, monthAgo),
    };
  } catch (err) {
    console.log(`Yahoo çekim hatası (${code}):`, err.message);
    return null;
  }
}

async function syncPortfolioMarketData(userId = 1) {
  const assetsRes = await pool.query(`
    SELECT 
      asset_type,
      fund_code,
      SUM(CASE WHEN action_type = 'buy' THEN units ELSE -units END) AS net_units,
      SUM(CASE WHEN action_type = 'buy' THEN total_amount ELSE -total_amount END) AS net_invested
    FROM fund_transactions
    WHERE user_id = $1
    GROUP BY asset_type, fund_code
    HAVING SUM(CASE WHEN action_type = 'buy' THEN units ELSE -units END) > 0
  `, [userId]);

  const updatedList = [];

  for (const row of assetsRes.rows) {
    const code = row.fund_code.toUpperCase();
    const type = row.asset_type || 'Fon';
    const netUnits = parseFloat(row.net_units);
    const netInvested = parseFloat(row.net_invested);
    const avgCost = netUnits > 0 ? netInvested / netUnits : 0;

    let metrics = null;
    if (type === 'Fon') {
      metrics = await fetchTefasFundMetrics(code);
    } else {
      metrics = await fetchYahooMetrics(code, type);
    }

    if (!metrics) continue;

    if (avgCost > 0 && (metrics.price > avgCost * 2.5 || metrics.price < avgCost * 0.2)) {
      console.log(`Anormal fiyat filtrelendi (${code}): çekilen=${metrics.price}, alış=${avgCost}`);
      continue;
    }

    const existingRes = await pool.query('SELECT last_alert_date FROM asset_prices WHERE fund_code = $1', [code]);
    const todayStr = new Date().toISOString().split('T')[0];
    const alreadyAlertedToday =
      existingRes.rows[0]?.last_alert_date &&
      new Date(existingRes.rows[0].last_alert_date).toISOString().split('T')[0] === todayStr;

    await pool.query(
      `INSERT INTO asset_prices (fund_code, current_price, daily_change_pct, weekly_change_pct, monthly_change_pct, updated_at)
       VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
       ON CONFLICT (fund_code) DO UPDATE SET
         current_price = EXCLUDED.current_price,
         daily_change_pct = EXCLUDED.daily_change_pct,
         weekly_change_pct = EXCLUDED.weekly_change_pct,
         monthly_change_pct = EXCLUDED.monthly_change_pct,
         updated_at = CURRENT_TIMESTAMP`,
      [code, metrics.price, metrics.dailyPct, metrics.weeklyPct, metrics.monthlyPct]
    );

    updatedList.push({ code, type, ...metrics });

    const triggers = [];
    if (Math.abs(metrics.dailyPct) >= 1.5) triggers.push({ period: 'Günlük', pct: metrics.dailyPct });
    else if (Math.abs(metrics.weeklyPct) >= 4.0) triggers.push({ period: 'Haftalık', pct: metrics.weeklyPct });
    else if (Math.abs(metrics.monthlyPct) >= 8.0) triggers.push({ period: 'Aylık', pct: metrics.monthlyPct });

    if (triggers.length > 0 && !alreadyAlertedToday) {
      const primary = triggers[0];
      const direction = primary.pct >= 0 ? 'değer kazandı' : 'değer kaybetti';
      const title = `${code} (${type}) ${primary.period} %${Math.abs(primary.pct)} ${direction}`;
      const summary = `${code} varlığının güncel birim fiyatı ${metrics.price.toLocaleString('tr-TR', { maximumFractionDigits: 6 })} TL oldu. Günlük: %${metrics.dailyPct}, Haftalık: %${metrics.weeklyPct}, Aylık: %${metrics.monthlyPct}.`;

      await pool.query(
        `INSERT INTO portfolio_alerts (user_id, fund_code, asset_type, period_label, change_pct, title, summary)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [userId, code, type, primary.period, primary.pct, title, summary]
      );

      await pool.query('UPDATE asset_prices SET last_alert_date = CURRENT_DATE WHERE fund_code = $1', [code]);

      if (primary.pct <= -1.5) {
        await sendPushNotification(userId, `Portföy Düşüş Uyarısı: ${code}`, title);
      }
    }
  }

  return updatedList;
}

async function fetchPortfolioNews(userId = 1) {
  try {
    const assetsRes = await pool.query(`
      SELECT DISTINCT fund_code, asset_type
      FROM fund_transactions
      WHERE user_id = $1
      GROUP BY fund_code, asset_type
      HAVING SUM(CASE WHEN action_type = 'buy' THEN units ELSE -units END) > 0
      LIMIT 5
    `, [userId]);

    if (assetsRes.rows.length === 0) return [];

    const newsPromises = assetsRes.rows.map(async (row) => {
      try {
        const queryText =
          row.asset_type === 'Fon'
            ? `${row.fund_code} yatırım fonu tefas`
            : `${row.fund_code} hisse borsa finans`;
        const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(queryText)}&hl=tr&gl=TR&ceid=TR:tr`;

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const res = await fetch(rssUrl, { signal: controller.signal });
        clearTimeout(timer);
        if (!res.ok) return [];
        const xml = await res.text();

        const itemMatches = xml.match(/<item>([\s\S]*?)<\/item>/g) || [];
        const items = [];
        for (const rawItem of itemMatches.slice(0, 2)) {
          const titleMatch = rawItem.match(/<title><!\[CDATA\[(.*?)\]\]><\/title>|<title>(.*?)<\/title>/);
          const pubDateMatch = rawItem.match(/<pubDate>(.*?)<\/pubDate>/);
          const sourceMatch = rawItem.match(/<source[^>]*>(.*?)<\/source>/);

          const cleanTitle = (titleMatch?.[1] || titleMatch?.[2] || '').replace(/ - [^-]+$/, '').trim();
          if (cleanTitle) {
            items.push({
              code: row.fund_code,
              fund_code: row.fund_code,
              asset_type: row.asset_type,
              title: cleanTitle,
              summary: `${row.fund_code} (${row.asset_type}) ile ilgili güncel piyasa gelişmesi.`,
              source: sourceMatch?.[1] || 'Finans Basını',
              pubDate: pubDateMatch?.[1] ? new Date(pubDateMatch[1]).toLocaleDateString('tr-TR') : 'Güncel',
            });
          }
        }
        return items;
      } catch (e) {
        return [];
      }
    });

    const nested = await Promise.all(newsPromises);
    return nested.flat();
  } catch (err) {
    console.log('Haber çekim hatası:', err.message);
    return [];
  }
}

module.exports = { syncPortfolioMarketData, fetchPortfolioNews };
