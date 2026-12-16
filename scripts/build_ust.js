// Builds data/ust_curve.json: the US Treasury par yield curve (latest, 1 week, 1 month and
// 1 year ago) plus 13 months of daily history for every tenor.
// Source: US Treasury daily par yield curve CSV (no key). Fallback: FRED DGS* series when
// FRED_API_KEY is set (same Treasury data, republished by the St. Louis Fed).
// Usage: node scripts/build_ust.js
const fs = require('fs');
const path = require('path');

const TENORS = [ // label, months, Treasury CSV column, FRED series
  ['1M', 1, '1 Mo', 'DGS1MO'], ['3M', 3, '3 Mo', 'DGS3MO'], ['6M', 6, '6 Mo', 'DGS6MO'],
  ['1Y', 12, '1 Yr', 'DGS1'], ['2Y', 24, '2 Yr', 'DGS2'], ['3Y', 36, '3 Yr', 'DGS3'],
  ['5Y', 60, '5 Yr', 'DGS5'], ['7Y', 84, '7 Yr', 'DGS7'], ['10Y', 120, '10 Yr', 'DGS10'],
  ['20Y', 240, '20 Yr', 'DGS20'], ['30Y', 360, '30 Yr', 'DGS30']
];
const UA = { 'User-Agent': 'market-monitor (github.com/ramiromoya-econ/market-monitor)' };

async function get(url) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
  return r.text();
}

function splitCsv(line) {
  const out = []; let cur = '', q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === ',' && !q) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map(s => s.trim());
}

// -> Map(date 'YYYY-MM-DD' -> array of yields aligned to TENORS, null where missing)
async function fromTreasury() {
  const y = new Date().getUTCFullYear();
  const rows = new Map();
  for (const year of [y - 1, y]) {
    const url = 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/' +
      year + '/all?type=daily_treasury_yield_curve&field_tdr_date_value=' + year + '&page&_format=csv';
    const lines = (await get(url)).split(/\r?\n/).filter(Boolean);
    const head = splitCsv(lines[0]);
    const idx = TENORS.map(t => head.indexOf(t[2]));
    if (idx.filter(i => i >= 0).length < 8) throw new Error('unexpected Treasury CSV header: ' + head.join('|'));
    for (const line of lines.slice(1)) {
      const c = splitCsv(line);
      const m = c[0].match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      if (!m) continue;
      rows.set(m[3] + '-' + m[1] + '-' + m[2], idx.map(i => (i >= 0 && c[i] !== '' && !isNaN(+c[i])) ? +c[i] : null));
    }
  }
  return { rows, source: 'US Treasury, daily par yield curve rates' };
}

async function fromFred() {
  const key = process.env.FRED_API_KEY;
  if (!key) throw new Error('FRED_API_KEY not set');
  const start = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);
  const rows = new Map();
  for (let k = 0; k < TENORS.length; k++) {
    const url = 'https://api.stlouisfed.org/fred/series/observations?series_id=' + TENORS[k][3] +
      '&api_key=' + key + '&file_type=json&observation_start=' + start;
    const obs = JSON.parse(await get(url)).observations || [];
    for (const o of obs) {
      if (o.value === '.' || isNaN(+o.value)) continue;
      if (!rows.has(o.date)) rows.set(o.date, TENORS.map(() => null));
      rows.get(o.date)[k] = +o.value;
    }
  }
  return { rows, source: 'US Treasury par yields via FRED (St. Louis Fed)' };
}

(async () => {
  let got;
  try { got = await fromTreasury(); }
  catch (e) { console.warn('Treasury CSV failed (' + e.message + '), trying FRED'); got = await fromFred(); }

  const dates = [...got.rows.keys()].filter(d => got.rows.get(d).filter(v => v != null).length >= 8).sort();
  if (dates.length < 30) throw new Error('only ' + dates.length + ' usable days');
  const last = dates[dates.length - 1];
  const cutoff = new Date(Date.parse(last) - 400 * 864e5).toISOString().slice(0, 10);
  const hist = dates.filter(d => d >= cutoff);
  // The latest curve on or before a date `days` before the last one.
  const back = days => {
    const t = new Date(Date.parse(last) - days * 864e5).toISOString().slice(0, 10);
    const d = hist.filter(x => x <= t).pop();
    return d ? { date: d, y: got.rows.get(d) } : null;
  };
  const out = {
    generatedAt: new Date().toISOString(),
    source: got.source,
    tenors: TENORS.map(t => t[0]),
    months: TENORS.map(t => t[1]),
    curves: { latest: { date: last, y: got.rows.get(last) }, w1: back(7), m1: back(30), y1: back(365) },
    history: { dates: hist, y: hist.map(d => got.rows.get(d)) }
  };
  const dest = path.join(__dirname, '..', 'data', 'ust_curve.json');
  fs.writeFileSync(dest, JSON.stringify(out));
  console.log('ust_curve.json: ' + hist.length + ' days, latest ' + last + ' (' + got.source + ')');
})().catch(e => { console.error(e.message); process.exit(1); });
