// Builds data/latam_curves.json: Brazil and Mexico government bond curves (nominal and
// inflation-linked) from the Austral Macro yields module (hf-latam data/yields/<iso>.js).
//   Brazil: daily, Tesouro Direto (LTN/NTN-F nominal, NTN-B real), bond closest to each tenor.
//   Mexico: monthly averages of Banxico primary auctions (Cetes, Bonos M, Udibonos).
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

function build(code) {
  const sp = SPEC[code], v = load(code);
  const nom = v.tenors.filter(t => MONTHS[t]).sort((a, b) => MONTHS[a] - MONTHS[b]);
  const real = v.tenors.filter(t => /_real$/.test(t) && MONTHS[t.replace('_real', '')])
    .sort((a, b) => MONTHS[a.replace('_real', '')] - MONTHS[b.replace('_real', '')]);
  // Last day with any nominal print.
  let j = v.days.length - 1;
  while (j >= 0 && !nom.some(t => v.series[t][j] != null)) j--;
  const last = v.days[j];
  const back = d => iso(day(last) - d * 864e5);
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
  const cutoff = back(sp.histDays);
  const hd = [], hy = [];
  const [a, b] = sp.slope, ia = v.series[a], ib = v.series[b];
  v.days.forEach((d, i) => { if (d >= cutoff && ia[i] != null && ib[i] != null) { hd.push(d); hy.push(+(ia[i] - ib[i]).toFixed(3)); } });
  return {
    name: sp.name, freq: sp.freq, source: sp.source, currency: v.currency,
    nominal: { tenors: nom.map(label), curves: set(nom) },
    real: real.length ? { tenors: real.map(label), curves: set(real) } : null,
    slope: { label: label(a) + '–' + label(b), dates: hd, bp: hy.map(x => Math.round(x * 100)) }
  };
}

const out = { countries: {} };
for (const code of Object.keys(SPEC)) {
  try { out.countries[code] = build(code); console.log(code + ': latest ' + out.countries[code].nominal.curves.latest.date); }
  catch (e) { console.error(code + ': ' + e.message); }
}
if (!Object.keys(out.countries).length) process.exit(1);
const dest = path.join(__dirname, '..', 'data', 'latam_curves.json');
const next = JSON.stringify(out);
if (fs.existsSync(dest) && fs.readFileSync(dest, 'utf8') === next) console.log('latam_curves.json unchanged');
else fs.writeFileSync(dest, next);
