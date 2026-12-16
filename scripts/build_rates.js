// Converts the Austral Macro daily monitor (hf-latam data/hf/_monitor.js) into
// data/latam_rates.json for the "Local yields & spreads" panel.
// Usage: node scripts/build_rates.js <path to _monitor.js>
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = process.argv[2];
if (!src) { console.error('usage: node scripts/build_rates.js <_monitor.js>'); process.exit(1); }
const ctx = { window: {} };
vm.runInNewContext(fs.readFileSync(src, 'utf8'), ctx);
const m = ctx.window.__HF_MONITOR__;
if (!m || !Array.isArray(m.rows)) { console.error('no __HF_MONITOR__.rows in ' + src); process.exit(1); }

const cell = c => c ? { v: c.v, chg: c.chg, asof: c.asof, src: c.src, label: c.label || null,
  spark: Array.isArray(c.spark) ? c.spark : [] } : null;

const rows = m.rows
  .map(r => ({ iso: r.iso, name: r.name, policy: cell(r.policy), y10: cell(r.y10), embig: cell(r.embig) }))
  .filter(r => r.policy || r.y10 || r.embig);

if (rows.length < 5) { console.error('only ' + rows.length + ' rows — refusing to write'); process.exit(1); }

const out = { generatedAt: m.generatedAt, note: m.note, rows };
const dest = path.join(__dirname, '..', 'data', 'latam_rates.json');
const next = JSON.stringify(out);
const prev = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : '';
if (prev === next) { console.log('latam_rates.json unchanged'); process.exit(0); }
fs.writeFileSync(dest, next);
console.log('wrote ' + rows.length + ' rows, data as of ' + m.generatedAt);
