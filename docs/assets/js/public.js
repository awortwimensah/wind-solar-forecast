/* Shared helpers for the public pages (home, world prices, learn). No dependencies. */
window.WS = (function () {
  'use strict';
  const WS = {};
  const HOUR = 3600e3, DAY = 24 * HOUR;

  /* ---------- mobile menu + share links ---------- */
  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.querySelector('.menu-btn'), nav = document.querySelector('.nav');
    if (btn && nav) btn.addEventListener('click', () => { const open = nav.classList.toggle('open'); btn.setAttribute('aria-expanded', open); });
    document.querySelectorAll('[data-share]').forEach((a) => {
      const url = encodeURIComponent(location.origin + location.pathname), text = encodeURIComponent(document.title);
      const map = {
        x: `https://twitter.com/intent/tweet?url=${url}&text=${text}`,
        linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${url}`,
        whatsapp: `https://wa.me/?text=${text}%20${url}`,
        facebook: `https://www.facebook.com/sharer/sharer.php?u=${url}`,
      };
      if (map[a.dataset.share]) { a.href = map[a.dataset.share]; a.target = '_blank'; a.rel = 'noopener'; }
      if (a.dataset.share === 'copy') a.addEventListener('click', async (e) => {
        e.preventDefault();
        try { await navigator.clipboard.writeText(location.origin + location.pathname); a.textContent = 'Link copied ✓'; } catch (err) { a.textContent = location.href; }
      });
    });
    const y = document.getElementById('year'); if (y) y.textContent = new Date().getFullYear();
  });

  /* ---------- price file ---------- */
  WS.TZ = { GB: 'Europe/London', US: 'America/New_York', 'AU-NSW': 'Australia/Sydney', 'AU-QLD': 'Australia/Brisbane', 'AU-VIC': 'Australia/Melbourne',
    'AU-SA': 'Australia/Adelaide', 'AU-TAS': 'Australia/Hobart' };
  WS.tzOf = (code, z) => WS.TZ[code] || WS.TZ[z.cc] || 'Europe/Berlin';
  WS.load = () => fetch('data/prices.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });

  const dayFmt = {};
  WS.localDay = (ms, tz) => (dayFmt[tz] = dayFmt[tz] || new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })).format(ms);
  const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

  // Per-zone statistics in the market's own time zone
  WS.stats = (code, z, now = Date.now()) => {
    const tz = WS.tzOf(code, z), pts = [];
    z.v.forEach((v, i) => { if (v != null) pts.push([(z.t0 + i * 3600) * 1000, v]); });
    const days = new Map();
    for (const [t, v] of pts) { const d = WS.localDay(t, tz); if (!days.has(d)) days.set(d, []); days.get(d).push(v); }
    const today = WS.localDay(now, tz), tomorrow = WS.localDay(now + DAY, tz);
    const full = [...days.entries()].filter(([d, a]) => d <= today && a.length >= 20).map(([d]) => d).sort();
    const latest = full[full.length - 1];
    const L = days.get(latest) || [];
    const T = days.get(tomorrow);
    const last7 = full.slice(-7).flatMap((d) => days.get(d));
    const sorted = [...L].sort((a, b) => a - b), eta = Math.sqrt(0.87);
    const battery = sorted.length >= 4 ? 2 * (mean(sorted.slice(-2)) * eta - mean(sorted.slice(0, 2)) / eta) : null;
    const prev = full[full.length - 2] ? mean(days.get(full[full.length - 2])) : null;
    const spark = pts.filter(([t]) => t >= now - 7 * DAY).map(([t, v]) => [t, v]);
    return {
      code, z, tz, latest, isToday: latest === today, avg: mean(L), min: sorted[0], max: sorted[sorted.length - 1],
      spread: sorted.length ? sorted[sorted.length - 1] - sorted[0] : null, prevAvg: prev,
      tomorrow: T && T.length >= 20 ? mean(T) : null, avg7: mean(last7), neg7: last7.filter((v) => v < 0).length,
      battery: battery != null ? Math.max(0, battery) : null, spark, days,
    };
  };

  /* ---------- currency & formatting ---------- */
  WS.CURRENCIES = { EUR: '€', USD: '$', GBP: '£', AUD: 'A$', GHS: 'GH₵', NGN: '₦', ZAR: 'R', KES: 'KSh', EGP: 'E£', MAD: 'MAD', INR: '₹', CNY: '¥', JPY: '¥', BRL: 'R$', CAD: 'C$', CHF: 'CHF', SEK: 'kr', NOK: 'kr', DKK: 'kr', PLN: 'zł' };
  WS.cur = { code: 'EUR', rate: 1, perKWh: false };
  WS.setCurrency = (file, code, perKWh) => { const r = code === 'EUR' ? 1 : file?.fx?.rates?.[code]; WS.cur = { code: r ? code : 'EUR', rate: r || 1, perKWh: !!perKWh }; };
  WS.conv = (eurPerMWh) => (eurPerMWh == null ? null : eurPerMWh * WS.cur.rate / (WS.cur.perKWh ? 1000 : 1));
  WS.unit = () => `${WS.CURRENCIES[WS.cur.code] || WS.cur.code}/${WS.cur.perKWh ? 'kWh' : 'MWh'}`;
  WS.fmt = (x, digits) => {
    if (x == null || !isFinite(x)) return '–';
    const d = digits ?? (WS.cur.perKWh ? (Math.abs(x) < 1 ? 3 : 2) : Math.abs(x) >= 1000 ? 0 : 1);
    return Number(x).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
  };
  WS.money = (eur, digits) => WS.fmt(WS.conv(eur), digits);

  /* ---------- tiny SVG sparkline ---------- */
  WS.spark = (pts, { w = 120, h = 32, stroke = 'currentColor', fill = null, zero = true } = {}) => {
    if (!pts.length) return '';
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys, zero ? 0 : Infinity), y1 = Math.max(...ys);
    const X = (x) => ((x - x0) / (x1 - x0 || 1)) * (w - 2) + 1, Y = (y) => h - 2 - ((y - y0) / (y1 - y0 || 1)) * (h - 4);
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
    const area = fill ? `<path d="${d}L${X(x1).toFixed(1)},${h}L${X(x0).toFixed(1)},${h}Z" fill="${fill}"/>` : '';
    const z = y0 < 0 ? `<line x1="0" x2="${w}" y1="${Y(0).toFixed(1)}" y2="${Y(0).toFixed(1)}" stroke="currentColor" stroke-opacity=".3" stroke-dasharray="2 2"/>` : '';
    return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true">${area}${z}<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`;
  };

  WS.ago = (iso) => {
    const t = Date.parse(iso.replace(/Z$/, ':00Z').replace(/:00:00Z$/, ':00Z'));
    const m = Math.round((Date.now() - t) / 60000);
    return !isFinite(m) ? iso : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
  };
  // pick a sensible default market from the visitor's browser
  WS.guessZone = () => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '', lang = (navigator.language || '').toUpperCase();
    if (/London|Dublin/.test(tz) || lang.endsWith('-GB')) return 'GB';
    if (/Madrid|Lisbon/.test(tz)) return 'ES';
    if (/Paris/.test(tz)) return 'FR';
    if (/Amsterdam/.test(tz)) return 'NL';
    if (/Copenhagen/.test(tz)) return 'DK2';
    if (/Stockholm/.test(tz)) return 'SE3';
    if (/Oslo/.test(tz)) return 'NO2';
    if (/New_York|Toronto/.test(tz)) return 'NY-NYC';
    if (/Sydney/.test(tz)) return 'AU-NSW';
    if (/Melbourne/.test(tz)) return 'AU-VIC';
    if (/Brisbane/.test(tz)) return 'AU-QLD';
    if (/Adelaide/.test(tz)) return 'AU-SA';
    if (/Vienna/.test(tz)) return 'AT';
    if (/Warsaw/.test(tz)) return 'PL';
    if (/Rome/.test(tz)) return 'IT-North';
    return 'DE-LU';
  };
  return WS;
})();
