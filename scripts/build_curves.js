// Builds data/latam_curves.json: Brazil and Mexico government bond curves (nominal and
// inflation-linked) from the Austral Macro yields module (hf-latam data/yields/<iso>.js).
//   Brazil: daily, Tesouro Direto (LTN/NTN-F nominal, NTN-B real), bond closest to each tenor.
//   Mexico nominal: daily, from Banxico's price vector of government securities when
//     BANXICO_TOKEN is set (Cetes yields + yield to maturity of the representative Bono M in
//     each maturity bucket); otherwise monthly auction averages.
//   Mexico real: monthly averages of Banxico Udibono auctions.
// Usage: node scripts/build_curves.js <dir with br.js and mx.js>
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dir = process.argv[2];
if (!dir) { console.error('usage: node scripts/build_curves.js <yields dir>'); process.exit(1); }

const MONTHS = { '3m': 3, '6m': 6, '1y': 12, '2y': 24, '3y': 36, '5y': 60, '7y': 84, '10y': 120, '20y': 240, '30y': 360 };
const SPEC = {
  BR: { name: 'Brazil', freq: 'daily', window: 10, histDays: 400,
        source: 'Tesouro Direto (LTN/NTN-F nominal, NTN-B real), bond closest to each tenor',
        slope: ['10y', '2y'] },
  MX: { name: 'Mexico', freq: 'monthly', window: 62, histDays: 365 * 5,
        source: 'Banxico primary auctions, monthly average (Cetes, Bonos M, Udibonos)',
        slope: ['10y', '3m'] }
};

const day = s => Date.parse(s + 'T00:00:00Z');
const iso = t => new Date(t).toISOString().slice(0, 10);

function load(code) {
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(dir, code.toLowerCase() + '.js'), 'utf8'), ctx);
  const v = ctx.window.__YIELDS__ && ctx.window.__YIELDS__[code];
  if (!v || !v.days || !v.series) throw new Error('no __YIELDS__.' + code);
  return v;
}

// Latest value of each tenor on or before `target`, no older than `window` days.
function curveAt(v, tenors, target, window) {
  const y = [], dates = [];
  for (const t of tenors) {
    const s = v.series[t];
    let j = v.days.length - 1;
    while (j >= 0 && (v.days[j] > target || s[j] == null)) j--;
    const ok = j >= 0 && day(target) - day(v.days[j]) <= window * 864e5;
    y.push(ok ? +s[j].toFixed(3) : null);
    dates.push(ok ? v.days[j] : null);
  }
  if (y.filter(x => x != null).length < Math.min(3, tenors.length)) return null;
  const date = dates.filter(Boolean).sort().pop();
  return { date, y, dates };
}

// ---- Mexico daily nominal curve from Banxico's "Vector de precios de títulos gubernamentales".
const MX_CETES = [['28D', 'SF45470'], ['3M', 'SF45471'], ['6M', 'SF45472'], ['1Y', 'SF45473']];
const MX_BONOS = [ // label, days to maturity, dirty price, current coupon
  ['0-3Y', 'SF45427', 'SF45449', 'SF45475'], ['3-5Y', 'SF45428', 'SF45451', 'SF45476'],
  ['5-7Y', 'SF45429', 'SF45453', 'SF45477'], ['7-10Y', 'SF45430', 'SF45455', 'SF45478'],
  ['10-20Y', 'SF45431', 'SF45457', 'SF45479']
];
// Bono M yield: semiannual 182-day coupons, face 100, the nominal 182-day rate desks quote.
function mxYtm(dirty, cpn, D) {
  if (!(dirty > 0) || !(D > 0) || cpn == null) return null;
  const P = 182, N = Math.ceil(D / P), d = D - P * (N - 1), C = cpn * P / 360;
  const f = r => { const b = 1 + r * P / 360; let s = 0;
    for (let k = 1; k <= N; k++) s += (C + (k === N ? 100 : 0)) / Math.pow(b, k - 1 + d / P);
    return s - dirty; };
  let lo = -0.05, hi = 0.8;
  if (f(lo) < 0 || f(hi) > 0) return null;
  for (let i = 0; i < 100; i++) { const m = (lo + hi) / 2; if (f(m) > 0) lo = m; else hi = m; }
  return (lo + hi) / 2 * 100;
}
async function mxDaily() {
  const token = process.env.BANXICO_TOKEN;
  if (!token) throw new Error('BANXICO_TOKEN not set');
  const ids = MX_CETES.map(x => x[1]).concat(MX_BONOS.flatMap(x => x.slice(1)));
  const end = new Date(), start = new Date(end - 2 * 400 * 864e5);
  const url = 'https://www.banxico.org.mx/SieAPIRest/service/v1/series/' + ids.join(',') + '/datos/' +
    iso(start) + '/' + iso(end);
  const r = await fetch(url, { headers: { 'Bmx-Token': token }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error('Banxico HTTP ' + r.status);
  const o = {};
  for (const sr of (await r.json()).bmx.series) {
    o[sr.idSerie] = {};
    for (const d of sr.datos || []) {
      const v = parseFloat(String(d.dato).replace(/,/g, ''));
      const [dd, mm, yy] = d.fecha.split('/');
      if (!isNaN(v)) o[sr.idSerie][yy + '-' + mm + '-' + dd] = v;
    }
  }
  const days = Object.keys(o.SF45455 || {}).sort();
  const series = {};
  for (const [lab, id] of MX_CETES) series[lab] = days.map(d => o[id] && o[id][d] != null ? o[id][d] : null);
  for (const [lab, pl, px, cp] of MX_BONOS) series[lab] = days.map(d => {
    const y = mxYtm(o[px] && o[px][d], o[cp] && o[cp][d], o[pl] && o[pl][d]);
    return y == null ? null : +y.toFixed(3);
  });
  if (days.length < 100) throw new Error('only ' + days.length + ' days from Banxico');
  return { days, series, tenors: MX_CETES.map(x => x[0]).concat(MX_BONOS.map(x => x[0])) };
}

function build(code, mxd) {
  const sp = SPEC[code], v = load(code);
  const nom = v.tenors.filter(t => MONTHS[t]).sort((a, b) => MONTHS[a] - MONTHS[b]);
  const real = v.tenors.filter(t => /_real$/.test(t) && MONTHS[t.replace('_real', '')])
    .sort((a, b) => MONTHS[a.replace('_real', '')] - MONTHS[b.replace('_real', '')]);
  // Last day with any nominal print.
  let j = v.days.length - 1;
  while (j >= 0 && !nom.some(t => v.series[t][j] != null)) j--;
  const last = v.days[j];
  const back = d => iso(day(last) - d * 864e5);
  const backFrom = (d0, n) => iso(day(d0) - n * 864e5);
  const set = tenors => {
    const c = {
      latest: curveAt(v, tenors, last, sp.window),
      w1: sp.freq === 'daily' ? curveAt(v, tenors, back(7), sp.window) : null,
      m1: curveAt(v, tenors, back(sp.freq === 'daily' ? 30 : 20), sp.window),
      y1: curveAt(v, tenors, back(365), sp.window)
    };
    for (const k of Object.keys(c)) if (!c[k]) delete c[k];
    return c;
  };
  const label = t => t.replace('_real', '').toUpperCase();
  const slopeOf = (src, a, b, lab, from) => {
    const hd = [], hy = [], ia = src.series[a], ib = src.series[b];
    src.days.forEach((d, i) => { if (d >= from && ia[i] != null && ib[i] != null) { hd.push(d); hy.push(Math.round((ia[i] - ib[i]) * 100)); } });
    return { label: lab, a, b, dates: hd, bp: hy };
  };
  const res = {
    name: sp.name, currency: v.currency,
    nominal: { freq: sp.freq, source: sp.source, tenors: nom.map(label), curves: set(nom) },
    real: real.length ? { freq: sp.freq, source: sp.source, tenors: real.map(label), curves: set(real) } : null,
    slope: Object.assign(slopeOf(v, sp.slope[0], sp.slope[1], label(sp.slope[0]) + '–' + label(sp.slope[1]), back(sp.histDays)),
      { a: label(sp.slope[0]), b: label(sp.slope[1]) }),
    slopeFreq: sp.freq
  };
  if (code === 'MX' && mxd) {
    const dl = mxd.days[mxd.days.length - 1];
    const c = {
      latest: curveAt(mxd, mxd.tenors, dl, 10), w1: curveAt(mxd, mxd.tenors, backFrom(dl, 7), 10),
      m1: curveAt(mxd, mxd.tenors, backFrom(dl, 30), 10), y1: curveAt(mxd, mxd.tenors, backFrom(dl, 365), 10)
    };
    for (const k of Object.keys(c)) if (!c[k]) delete c[k];
    res.nominal = { freq: 'daily', tenors: mxd.tenors, curves: c,
      source: 'Banxico price vector of government securities (Cetes yields; Bono M yield to maturity of the representative issue in each maturity bucket)' };
    res.slope = slopeOf(mxd, '7-10Y', '3M', '10Y–3M', backFrom(dl, 400));
    res.slopeFreq = 'daily';
  }
  return res;
}

(async () => {
let mxd = null;
try { mxd = await mxDaily(); console.log('MX daily: ' + mxd.days.length + ' days to ' + mxd.days[mxd.days.length - 1]); }
catch (e) { console.warn('MX daily curve unavailable (' + e.message + '); using monthly auctions'); }
const out = { countries: {} };
for (const code of Object.keys(SPEC)) {
  try { out.countries[code] = build(code, mxd); console.log(code + ': latest ' + out.countries[code].nominal.curves.latest.date); }
  catch (e) { console.error(code + ': ' + e.message); }
}
if (!Object.keys(out.countries).length) process.exit(1);
// Banxico unreachable this run: keep the last daily Mexico curve rather than dropping to monthly.
const destPrev = path.join(__dirname, '..', 'data', 'latam_curves.json');
if (!mxd && out.countries.MX && fs.existsSync(destPrev)) {
  const prev = JSON.parse(fs.readFileSync(destPrev, 'utf8')).countries.MX;
  if (prev && prev.nominal && prev.nominal.freq === 'daily') {
    Object.assign(out.countries.MX, { nominal: prev.nominal, slope: prev.slope, slopeFreq: prev.slopeFreq });
    console.warn('MX: kept the previous daily curve (' + prev.nominal.curves.latest.date + ')');
  }
}
const dest = path.join(__dirname, '..', 'data', 'latam_curves.json');
const next = JSON.stringify(out);
if (fs.existsSync(dest) && fs.readFileSync(dest, 'utf8') === next) console.log('latam_curves.json unchanged');
else fs.writeFileSync(dest, next);
})();
