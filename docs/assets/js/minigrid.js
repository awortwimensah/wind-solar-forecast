/* Mini-grid & hybrid system sizer: solar PV, battery, small wind and a backup generator, for any place on Earth.
   Weather: one full year of hourly ERA5 data from the Open-Meteo historical archive (free, no key).
   Everything runs in the browser: an hourly energy balance for every candidate design, then life-cycle costs. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem('ws_' + k)) ?? d; } catch (e) { return d; } },
    set: (k, v) => { try { localStorage.setItem('ws_' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } } };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const rad = (d) => d * Math.PI / 180, deg = (r) => r * 180 / Math.PI;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const HOUR = 3600e3, DAY = 24 * HOUR;
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /* ---------------------------------------------------------------- inputs & defaults */
  // Money defaults in US dollars (2026, indicative installed prices for small and mid-size systems)
  const USD = { cPV: 650, cBat: 300, cInv: 250, cGen: 400, cWind: 3000, fuel: 1.1, omPV: 12, omBat: 3, omWind: 60, omGen: 0.03 };
  const OTHER = { rate: 8, life: 20, batLife: 12, batCycles: 6000, dod: 90, rte: 90, cRate: 0.5, genMin: 30, genLifeH: 20000, pvLoss: 14, tilt: '', hub: 24 };
  const FIELDS = [
    // id, label, unit (money: '¤'), step, hint
    ['cPV', 'Solar PV, installed', '¤/kWp', 10, 'panels, mounting, wiring, charge control'],
    ['cBat', 'Battery (lithium LFP), installed', '¤/kWh', 10, 'nominal capacity'],
    ['cInv', 'Inverter / charger', '¤/kW', 10, 'sized at 1.25 × peak load'],
    ['cGen', 'Generator', '¤/kW', 10, 'diesel or gas genset'],
    ['cWind', 'Small wind turbine, installed', '¤/kW', 50, 'small turbines cost far more per kW than large ones'],
    ['fuel', 'Fuel price', '¤/litre', 0.01, 'delivered to site'],
    ['omPV', 'Solar upkeep', '¤/kWp per year', 1, ''],
    ['omBat', 'Battery upkeep', '¤/kWh per year', 0.5, ''],
    ['omWind', 'Wind upkeep', '¤/kW per year', 5, ''],
    ['omGen', 'Generator upkeep', '¤/kWh made', 0.005, 'oil, filters, service'],
    ['rate', 'Discount rate', '% per year', 0.5, 'cost of money'],
    ['life', 'Project life', 'years', 1, ''],
    ['batLife', 'Battery calendar life', 'years', 1, ''],
    ['batCycles', 'Battery cycle life', 'full cycles', 500, ''],
    ['dod', 'Battery usable depth', '%', 5, 'share of capacity used'],
    ['rte', 'Battery round-trip efficiency', '%', 1, ''],
    ['genMin', 'Generator minimum load', '% of rating', 5, ''],
    ['genLifeH', 'Generator life', 'running hours', 1000, ''],
    ['pvLoss', 'Solar losses (dust, heat, wiring)', '%', 1, 'use 18–20 % in very dusty places'],
    ['tilt', 'Panel tilt', '° (blank = automatic)', 1, 'facing the equator'],
    ['hub', 'Wind turbine hub height', 'm', 1, ''],
  ];
  const MONEY = Object.keys(USD);

  const PROFILES = {
    community: ['Village or community (mixed)', 120, 'Homes, a clinic, a school and small businesses. Rural homes use about 0.3–1 kWh a day each.'],
    homes: ['Households only (evening peak)', 60, 'About 0.3–1 kWh a day per rural home; 5–15 kWh for a city home with appliances.'],
    clinic: ['Health clinic', 25, 'Vaccine fridges run day and night. Small clinics use about 10–30 kWh a day.'],
    school: ['School (weekdays)', 15, 'Lights, computers and fans in school hours. About 5–20 kWh a day.'],
    business: ['Business or productive use (daytime)', 80, 'Mills, welding, cold rooms, workshops.'],
    telecom: ['Telecom tower or constant load', 48, 'Flat around the clock. Towers use about 24–70 kWh a day.'],
    pump: ['Water pumping or irrigation (daytime)', 40, 'Runs with the sun, so it suits solar very well.'],
    custom: ['Custom: my own 24-hour profile or hourly file', 50, 'Type 24 hourly values (any unit, they are scaled to your daily energy) or upload a CSV with 8,760 hourly kW values.'],
  };
  const SHAPE = {
    homes: [0.30, 0.25, 0.22, 0.22, 0.25, 0.40, 0.55, 0.50, 0.40, 0.35, 0.35, 0.38, 0.40, 0.38, 0.36, 0.38, 0.48, 0.75, 1.00, 1.00, 0.92, 0.78, 0.55, 0.38],
    clinic: [0.35, 0.35, 0.35, 0.35, 0.35, 0.40, 0.55, 0.80, 0.95, 1.00, 1.00, 1.00, 0.95, 1.00, 1.00, 0.95, 0.85, 0.65, 0.60, 0.55, 0.50, 0.45, 0.40, 0.35],
    school: [0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.10, 0.50, 0.90, 1.00, 1.00, 0.95, 0.85, 0.95, 0.90, 0.60, 0.25, 0.10, 0.08, 0.08, 0.06, 0.05, 0.05, 0.05],
    business: [0.10, 0.10, 0.10, 0.10, 0.10, 0.12, 0.25, 0.60, 0.90, 1.00, 1.00, 1.00, 0.85, 0.95, 1.00, 0.95, 0.85, 0.60, 0.35, 0.25, 0.18, 0.12, 0.10, 0.10],
    telecom: new Array(24).fill(1),
    pump: [0, 0, 0, 0, 0, 0, 0, 0.2, 0.6, 0.9, 1, 1, 1, 1, 1, 0.9, 0.6, 0.2, 0, 0, 0, 0, 0, 0],
  };
  // weekday factor Mon..Sun
  const WEEK = { school: [1, 1, 1, 1, 1, 0.15, 0.12], business: [1, 1, 1, 1, 1, 0.75, 0.35], clinic: [1, 1, 1, 1, 1, 0.85, 0.8], pump: [1, 1, 1, 1, 1, 1, 0.8] };
  const MIX = { homes: 0.55, clinic: 0.15, school: 0.10, business: 0.20 };

  const EXAMPLES = [
    ['Tamale, Ghana', 9.40, -0.85], ['Kano, Nigeria', 12.00, 8.52], ['Lodwar, Kenya', 3.12, 35.60], ['Jaisalmer, India', 26.91, 70.91],
    ['Sumba, Indonesia', -9.65, 120.26], ['Labasa, Fiji', -16.43, 179.37], ['Calama, Chile', -22.46, -68.93], ['Ushuaia, Argentina', -54.80, -68.30],
  ];
  const TZ_SITE = { 'Africa/Accra': 0, 'Africa/Lagos': 1, 'Africa/Nairobi': 2, 'Asia/Kolkata': 3, 'Asia/Calcutta': 3, 'Asia/Jakarta': 4, 'Asia/Makassar': 4,
    'Pacific/Fiji': 5, 'America/Santiago': 6, 'America/Argentina/Buenos_Aires': 7 };
  const TZ_CUR = { 'Africa/Accra': 'GHS', 'Africa/Lagos': 'NGN', 'Africa/Nairobi': 'KES', 'Africa/Johannesburg': 'ZAR', 'Africa/Cairo': 'EGP', 'Africa/Casablanca': 'MAD',
    'Asia/Kolkata': 'INR', 'Asia/Calcutta': 'INR', 'Asia/Shanghai': 'CNY', 'Asia/Tokyo': 'JPY', 'America/Sao_Paulo': 'BRL', 'America/Toronto': 'CAD',
    'Europe/London': 'GBP', 'Europe/Zurich': 'CHF', 'Europe/Stockholm': 'SEK', 'Europe/Oslo': 'NOK', 'Europe/Copenhagen': 'DKK', 'Europe/Warsaw': 'PLN' };
  Object.assign(TZ_CUR, { 'Africa/Abidjan': 'XOF', 'Africa/Dakar': 'XOF', 'Africa/Bamako': 'XOF', 'Africa/Ouagadougou': 'XOF', 'Africa/Niamey': 'XOF', 'Africa/Lome': 'XOF',
    'Africa/Porto-Novo': 'XOF', 'Africa/Douala': 'XAF', 'Africa/Libreville': 'XAF', 'Africa/Ndjamena': 'XAF', 'Africa/Kampala': 'UGX', 'Africa/Dar_es_Salaam': 'TZS',
    'Africa/Addis_Ababa': 'ETB', 'Africa/Kigali': 'RWF', 'Africa/Lusaka': 'ZMW', 'Africa/Maputo': 'MZN', 'Africa/Kinshasa': 'CDF', 'Africa/Lubumbashi': 'CDF',
    'Africa/Freetown': 'SLE', 'Africa/Monrovia': 'LRD', 'Africa/Conakry': 'GNF', 'Africa/Blantyre': 'MWK', 'Africa/Khartoum': 'SDG', 'Africa/Windhoek': 'NAD',
    'Asia/Karachi': 'PKR', 'Asia/Dhaka': 'BDT', 'Asia/Manila': 'PHP', 'Asia/Jakarta': 'IDR', 'Asia/Makassar': 'IDR', 'Asia/Ho_Chi_Minh': 'VND', 'Asia/Saigon': 'VND',
    'Asia/Yangon': 'MMK', 'Asia/Kathmandu': 'NPR', 'Asia/Colombo': 'LKR', 'Asia/Bangkok': 'THB', 'Asia/Kuala_Lumpur': 'MYR', 'Asia/Dubai': 'AED', 'Asia/Riyadh': 'SAR',
    'Pacific/Fiji': 'FJD', 'Pacific/Port_Moresby': 'PGK', 'Australia/Sydney': 'AUD', 'Australia/Perth': 'AUD', 'Pacific/Auckland': 'NZD',
    'America/Santiago': 'CLP', 'America/Lima': 'PEN', 'America/Bogota': 'COP', 'America/Mexico_City': 'MXN', 'America/Argentina/Buenos_Aires': 'ARS',
    'America/La_Paz': 'BOB', 'America/Guatemala': 'GTQ', 'America/Port-au-Prince': 'HTG', 'America/Vancouver': 'CAD' });

  let fx = { USD: 1 }, cur = 'USD', site = null, map = null, marker = null, last = null, sel = null, charts = {};
  const symCache = {};
  // short symbol where it is unambiguous (€, £, ₦, GH₵, ₹), otherwise the ISO code
  function symOf(c) {
    if (symCache[c]) return symCache[c];
    const part = (d) => { try { return new Intl.NumberFormat('en', { style: 'currency', currency: c, currencyDisplay: d }).formatToParts(0).find((x) => x.type === 'currency').value; } catch (e) { return c; } };
    let s = part('symbol');
    if (s === c) { const n = part('narrowSymbol'); if (n && n !== '$' && n !== '¥' && n !== 'kr' && n !== '£' && n !== '€') s = n; }
    return (symCache[c] = s);
  }
  const sym = () => symOf(cur);
  const usdTo = (c) => fx[c] || 1;
  const curName = (() => { try { const d = new Intl.DisplayNames(['en'], { type: 'currency' }); return (c) => d.of(c); } catch (e) { return (c) => c; } })();

  /* ---------------------------------------------------------------- formatting */
  const nf = (x, d = 0) => (x == null || !isFinite(x) ? '–' : Number(x).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }));
  const NB = '\u00a0';   // keep the currency symbol on the same line as its number
  const money = (x) => { const a = Math.abs(x); return `${sym()}${NB}${nf(x, a >= 100 ? 0 : a >= 1 ? 2 : 3)}`; };
  const big = (x) => { const a = Math.abs(x); return a >= 1e9 ? `${sym()}${NB}${nf(x / 1e9, 2)}${NB}bn` : a >= 1e6 ? `${sym()}${NB}${nf(x / 1e6, 2)}${NB}m` : `${sym()}${NB}${nf(x, 0)}`; };
  const perKWh = (x) => `${money(x)}/kWh`;
  const kw = (x, u) => `${Number(x).toLocaleString(undefined, { maximumFractionDigits: x < 100 ? 1 : 0 })} ${u}`;

  /* ---------------------------------------------------------------- weather */
  const wxCache = new Map();
  async function getJSON(url) {
    const r = await fetch(url);
    let j; try { j = await r.json(); } catch (e) { throw new Error(`bad response from ${new URL(url).host} (HTTP ${r.status})`); }
    if (!r.ok || j.error) throw new Error(j.reason || `HTTP ${r.status} from ${new URL(url).host}`);
    return j;
  }
  async function weather(lat, lon) {
    const now = new Date(), year = now.getUTCFullYear() - (now.getUTCMonth() === 0 && now.getUTCDate() < 10 ? 2 : 1), key = `${lat.toFixed(2)},${lon.toFixed(2)},${year}`;
    if (wxCache.has(key)) return wxCache.get(key);
    const q = (o) => new URLSearchParams(o).toString();
    const [a, f] = await Promise.all([
      getJSON('https://archive-api.open-meteo.com/v1/archive?' + q({ latitude: lat.toFixed(4), longitude: lon.toFixed(4), start_date: `${year}-01-01`, end_date: `${year}-12-31`,
        hourly: 'shortwave_radiation,temperature_2m,wind_speed_10m,wind_speed_100m', wind_speed_unit: 'ms', timezone: 'GMT' })),
      getJSON('https://api.open-meteo.com/v1/forecast?' + q({ latitude: lat.toFixed(4), longitude: lon.toFixed(4), hourly: 'temperature_2m', forecast_days: 1, timezone: 'auto' })).catch(() => ({ timezone: 'UTC' })),
    ]);
    const h = a.hourly;
    const t = h.time.map((s) => Date.parse(s + ':00Z'));
    const w = { year, tz: f.timezone || 'UTC', elev: a.elevation ?? 0, t, ghi: h.shortwave_radiation, temp: h.temperature_2m, ws10: h.wind_speed_10m, ws100: h.wind_speed_100m };
    if (w.ghi.filter((x) => x != null).length < 0.9 * t.length) throw new Error('no reliable weather data for this point');
    wxCache.set(key, w);
    return w;
  }

  // local calendar of every UTC hour (offset taken at noon of each UTC day, so DST is handled day by day)
  function localCalendar(t, tz) {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    const off = new Map();
    const offsetAt = (ms) => {
      const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
      return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - ms;
    };
    const n = t.length, month = new Uint8Array(n), hour = new Uint8Array(n), dow = new Uint8Array(n), day = new Uint16Array(n), ld = new Int32Array(n);
    let d0 = null;
    for (let i = 0; i < n; i++) {
      const dayKey = Math.floor(t[i] / DAY);
      if (!off.has(dayKey)) off.set(dayKey, offsetAt(dayKey * DAY + 12 * HOUR));
      const L = new Date(t[i] + off.get(dayKey));
      month[i] = L.getUTCMonth(); hour[i] = L.getUTCHours(); dow[i] = (L.getUTCDay() + 6) % 7;
      const dk = Math.floor((t[i] + off.get(dayKey)) / DAY);
      if (d0 == null) d0 = dk;
      day[i] = dk - d0; ld[i] = dk;
    }
    return { month, hour, dow, day, ld };
  }

  /* ---------------------------------------------------------------- physics (same methods as the Studio) */
  function sunPos(ms, lat, lon) {
    const d = new Date(ms), doy = Math.floor((ms - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY) + 1;
    const hour = d.getUTCHours() + d.getUTCMinutes() / 60, g = 2 * Math.PI / 365 * (doy - 1 + (hour - 12) / 24);
    const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
    const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
    const ha = rad((hour * 60 + eqt + 4 * lon) / 4 - 180), la = rad(lat);
    const cz = Math.sin(la) * Math.sin(decl) + Math.cos(la) * Math.cos(decl) * Math.cos(ha);
    const zen = deg(Math.acos(clamp(cz, -1, 1)));
    const az = (deg(Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(la) - Math.tan(decl) * Math.cos(la))) + 180) % 360;
    return { zen, az, i0: 1367 * (1 + 0.033 * Math.cos(2 * Math.PI * doy / 365)) };
  }
  // Erbs decomposition + isotropic sky; radiation is the mean of the preceding hour -> sun position at t - 30 min
  function poa(msEnd, ghi, lat, lon, tilt, azi) {
    if (ghi == null || ghi <= 0) return 0;
    const s = sunPos(msEnd - 30 * 60e3, lat, lon);
    if (s.zen >= 90) return 0;
    const cz = Math.max(Math.cos(rad(s.zen)), 0.065), kt = clamp(ghi / (s.i0 * cz), 0, 1);
    const fd = kt <= 0.22 ? 1 - 0.09 * kt : kt <= 0.8 ? 0.9511 - 0.1604 * kt + 4.388 * kt ** 2 - 16.638 * kt ** 3 + 12.336 * kt ** 4 : 0.165;
    const dhi = fd * ghi, dni = Math.max(0, (ghi - dhi) / cz), tr = rad(tilt), zr = rad(s.zen);
    const cosAoi = Math.cos(zr) * Math.cos(tr) + Math.sin(zr) * Math.sin(tr) * Math.cos(rad(s.az - azi));
    return Math.max(0, dni * Math.max(cosAoi, 0) + dhi * (1 + Math.cos(tr)) / 2 + ghi * 0.2 * (1 - Math.cos(tr)) / 2);
  }
  function hubWind(v10, v100, hub) {
    if (v100 != null && v10 != null && v10 > 0.5 && v100 > 0.5) return v100 * Math.pow(hub / 100, clamp(Math.log(v100 / v10) / Math.log(10), 0, 0.5));
    if (v100 != null) return v100 * Math.pow(hub / 100, 0.143);
    return v10 != null ? v10 * Math.pow(hub / 10, 0.143) : 0;
  }
  // per-unit series: kW per kWp of solar, kW per kW of small wind
  function perUnit(w, lat, lon, A) {
    const n = w.t.length, pv = new Float64Array(n), wind = new Float64Array(n), hubWs = new Float64Array(n);
    const tilt = A.tilt !== '' && isFinite(+A.tilt) ? clamp(+A.tilt, 0, 90) : clamp(Math.abs(lat), 10, 60);
    const azi = lat >= 0 ? 180 : 0;
    const rho = 101325 * Math.pow(1 - 2.25577e-5 * (w.elev || 0), 5.25588) / (287.05 * 288.15);
    const vr = 11, cube = vr ** 3 - 27;
    for (let i = 0; i < n; i++) {
      const p = poa(w.t[i], w.ghi[i], lat, lon, tilt, azi), T = w.temp[i] ?? 25, ws = w.ws10[i] ?? 1;
      const tc = T + p / (25 + 6.84 * ws);
      pv[i] = Math.max(0, p / 1000 * (1 - 0.0035 * (tc - 25)) * (1 - A.pvLoss / 100) * 0.96);
      const v = hubWind(w.ws10[i], w.ws100[i], A.hub) * Math.cbrt(rho / 1.225);
      hubWs[i] = v;
      wind[i] = v < 3 || v > 25 ? 0 : v >= vr ? 0.9 : 0.9 * (v ** 3 - 27) / cube;
    }
    return { pv, wind, hubWs, tilt, azi };
  }

  /* ---------------------------------------------------------------- load */
  function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function profileShape(kind, custom24) {
    if (kind === 'custom') return custom24 && custom24.length === 24 ? custom24 : SHAPE.homes;
    if (kind !== 'community') return SHAPE[kind];
    const out = new Array(24).fill(0);
    for (const [k, share] of Object.entries(MIX)) { const s = SHAPE[k], tot = s.reduce((a, b) => a + b, 0); s.forEach((v, h) => { out[h] += share * v / tot; }); }
    return out;
  }
  function buildLoad(cal, kind, kwhDay, custom24, file) {
    const n = cal.hour.length, load = new Float64Array(n);
    if (file && file.length >= 24) { for (let i = 0; i < n; i++) load[i] = Math.max(0, file[(cal.day[i] * 24 + cal.hour[i]) % file.length]); }
    else {
      const shape = profileShape(kind, custom24), r = rng(20260101);
      const days = cal.day[n - 1] + 1, dayF = Array.from({ length: days }, () => 1 + 0.16 * (r() - 0.5));
      const weekly = (k) => (kind === 'community' ? 1 - 0.1 * (k >= 5) : (WEEK[kind] || [1, 1, 1, 1, 1, 1, 1])[k]);
      for (let i = 0; i < n; i++) load[i] = shape[cal.hour[i]] * weekly(cal.dow[i]) * dayF[cal.day[i]] * (1 + 0.2 * (r() - 0.5));
    }
    let tot = 0; for (let i = 0; i < n; i++) tot += load[i];
    const days = n / 24, scale = tot > 0 ? (file ? 1 : kwhDay * days / tot) : 0;
    let peak = 0; for (let i = 0; i < n; i++) { load[i] *= scale; if (load[i] > peak) peak = load[i]; }
    return { load, peak, kwhDay: (file ? tot : kwhDay * days) / days };
  }

  /* ---------------------------------------------------------------- hourly energy balance */
  // Load-following dispatch: renewables -> load, surplus -> battery -> spill; deficit -> battery -> generator -> unserved.
  function simulate(sz, S, A, rec) {
    const n = S.n, L = S.load, PV = S.pv, WD = S.wind;
    const Emax = sz.bat, Emin = sz.bat * (1 - A.dod / 100), eta = Math.sqrt(A.rte / 100);
    const pB = Math.min(sz.bat * A.cRate, S.invKW), G = sz.gen, gMin = G * A.genMin / 100, F0 = 0.08145 * G, F1 = 0.246;
    let soc = Emax, unmet = 0, pvUse = 0, wUse = 0, batOut = 0, batIn = 0, genOut = 0, genLoad = 0, fuel = 0, gh = 0, spill = 0, pvProd = 0, wProd = 0;
    const R = rec ? { pv: new Float32Array(n), wind: new Float32Array(n), bat: new Float32Array(n), gen: new Float32Array(n), unmet: new Float32Array(n), soc: new Float32Array(n),
      pvD: new Float32Array(n), wD: new Float32Array(n), batIn: new Float32Array(n), spill: new Float32Array(n) } : null;
    for (let i = 0; i < n; i++) {
      const ld = L[i], p = sz.pv * PV[i], w = sz.wind * WD[i], ren = p + w;
      pvProd += p; wProd += w;
      const direct = ren < ld ? ren : ld, fp = ren > 0 ? p / ren : 0;
      pvUse += direct * fp; wUse += direct * (1 - fp);
      let deficit = ld - direct, surplus = ren - direct, cin = 0, dout = 0, g = 0;
      if (surplus > 0 && Emax > 0) { cin = Math.min(surplus, pB, (Emax - soc) / eta); soc += cin * eta; surplus -= cin; }
      spill += surplus;
      if (deficit > 0 && Emax > 0) { dout = Math.min(deficit, pB, (soc - Emin) * eta); if (dout < 0) dout = 0; soc -= dout / eta; deficit -= dout; }
      if (deficit > 1e-9 && G > 0) {
        g = Math.min(G, Math.max(deficit, gMin));
        const toLoad = Math.min(g, deficit); deficit -= toLoad; genLoad += toLoad;
        let extra = g - toLoad;
        if (extra > 0 && Emax > 0) { const c = Math.min(extra, pB, (Emax - soc) / eta); soc += c * eta; cin += c; extra -= c; }
        genOut += g; fuel += F0 + F1 * g; gh++;
      }
      batIn += cin; batOut += dout; unmet += deficit;
      if (R) { R.pv[i] = p; R.wind[i] = w; R.pvD[i] = direct * fp; R.wD[i] = direct * (1 - fp); R.bat[i] = dout; R.batIn[i] = cin; R.gen[i] = g; R.unmet[i] = deficit;
        R.soc[i] = Emax > 0 ? 100 * soc / Emax : 0; R.spill[i] = surplus; }
    }
    const yr = 8760 / n;   // scale a leap year to 8,760 h
    return { unmet: unmet * yr, pvUse: pvUse * yr, wUse: wUse * yr, batOut: batOut * yr, batIn: batIn * yr, genOut: genOut * yr, genLoad: genLoad * yr,
      fuel: fuel * yr, genHours: gh * yr, spill: spill * yr, pvProd: pvProd * yr, wProd: wProd * yr, load: S.total * yr, rec: R };
  }

  /* ---------------------------------------------------------------- life-cycle cost */
  function econ(sz, r, A, S, fuelMult = 1) {
    const i = A.rate / 100, N = A.life, df = (t) => Math.pow(1 + i, -t);
    const pva = i > 0 ? (1 - Math.pow(1 + i, -N)) / i : N, crf = 1 / pva;
    const efc = sz.bat > 0 ? r.batOut / (sz.bat * A.dod / 100) : 0;
    const batYears = sz.bat > 0 ? Math.min(A.batLife, efc > 0 ? A.batCycles / efc : A.batLife) : N;
    const inv = sz.pv > 0 || sz.bat > 0 || sz.wind > 0 ? S.invKW : 0;
    const comps = [
      ['Solar PV', sz.pv * A.cPV, 25, sz.pv * A.omPV],
      ['Battery', sz.bat * A.cBat, batYears, sz.bat * A.omBat],
      ['Inverter / charger', inv * A.cInv, 10, 0],
      ['Wind turbines', sz.wind * A.cWind, 20, sz.wind * A.omWind],
      ['Generator', sz.gen * A.cGen, r.genHours > 0 ? A.genLifeH / r.genHours : 1e9, r.genOut * A.omGen],
    ].map(([name, capex, life, om]) => {
      let repl = 0, t = life, lastInstall = 0;
      if (capex > 0) { while (t < N - 1e-9) { repl += capex * df(t); lastInstall = t; t += life; } }
      const remaining = Math.max(0, lastInstall + life - N), salvage = capex > 0 && life < 1e8 ? capex * Math.min(1, remaining / life) * df(N) : 0;
      return { name, capex, repl, om: om * pva, salvage, life };
    });
    const fuelCost = r.fuel * A.fuel * fuelMult;
    comps.push({ name: 'Fuel', capex: 0, repl: 0, om: fuelCost * pva, salvage: 0 });
    const npc = comps.reduce((s, c) => s + c.capex + c.repl + c.om - c.salvage, 0);
    const capex = comps.reduce((s, c) => s + c.capex, 0);
    const served = r.load - r.unmet;
    const opex = comps.reduce((s, c) => s + c.om, 0) / pva;      // yearly running cost incl. fuel
    return { npc, capex, lcoe: served > 0 ? npc * crf / served : Infinity, comps, efc, batYears, opex, annual: npc * crf };
  }

  /* ---------------------------------------------------------------- design search */
  function niceKW(x) { const steps = [1, 1.5, 2, 3, 4, 5, 6, 7.5, 10, 12.5, 15, 20, 25, 30, 40, 50, 60, 75, 80, 100, 125, 150, 200, 250, 300, 400, 500, 600, 750, 800, 1000];
    return steps.find((s) => s >= x) || Math.ceil(x / 250) * 250; }

  function search(S, A, opt) {
    const E = S.kwhDay, avgKW = E / 24, ydPV = S.pvYield, cfW = S.windCF;
    const pvRef = E / Math.max(ydPV, 0.5);
    const pvF = [0, 0.25, 0.4, 0.55, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.45, 1.6, 1.8, 2, 2.3, 2.6, 3, 3.5];
    const batH = [0, 1, 2, 3, 4, 6, 8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48];
    const windOK = opt.wind && cfW >= 0.08;
    const wF = windOK ? [0, 0.25, 0.5, 1] : [0];
    const G = opt.gen ? niceKW(S.peak * 1.25) : 0;
    const gens = opt.gen ? [0, G] : [0];
    const mk = (pv, bat, wind, gen) => ({ pv, bat, wind, gen });
    const all = [];
    const run = (sz) => { const r = simulate(sz, S, A, false), e = econ(sz, r, A, S); const o = { sz, r, e, uf: r.unmet / r.load }; all.push(o); return o; };
    for (const f of pvF) for (const h of batH) for (const wf of wF) for (const g of gens) {
      const pv = f * pvRef, bat = h * avgKW / (A.dod / 100), wind = wf * avgKW / Math.max(cfW, 0.05);
      if (pv === 0 && wind === 0 && bat > 0) continue;
      if (pv === 0 && wind === 0 && g === 0) continue;
      run(mk(pv, bat, wind, g));
    }
    const target = opt.target / 100;
    const ok = (o) => o.uf <= target + 1e-9;
    const cats = {
      diesel: (o) => o.sz.pv === 0 && o.sz.wind === 0 && o.sz.gen > 0,
      pvgen: (o) => o.sz.pv > 0 && o.sz.bat === 0 && o.sz.gen > 0 && o.sz.wind === 0,
      pvbat: (o) => o.sz.pv > 0 && o.sz.bat > 0 && o.sz.gen === 0 && o.sz.wind === 0,
      hybrid: (o) => o.sz.pv > 0 && o.sz.bat > 0 && o.sz.gen > 0 && o.sz.wind === 0,
      wind: (o) => o.sz.wind > 0,
    };
    const bestOf = (pred) => all.filter((o) => pred(o) && ok(o)).reduce((b, o) => (!b || o.e.lcoe < b.e.lcoe ? o : b), null);
    // refine each family's best on a finer grid around it
    const refine = (b, pred) => {
      if (!b || b.sz.pv === 0) return b;
      const pvs = pvF.map((f) => f * pvRef), bats = batH.map((h) => h * avgKW / (A.dod / 100));
      const ip = pvs.findIndex((v) => Math.abs(v - b.sz.pv) < 1e-9), ib = bats.findIndex((v) => Math.abs(v - b.sz.bat) < 1e-9);
      const lo = (arr, k) => arr[Math.max(0, k - 1)], hi = (arr, k) => arr[Math.min(arr.length - 1, k + 1)];
      let best = b;
      for (let a = 0; a <= 6; a++) for (let c = 0; c <= 6; c++) {
        const pv = lo(pvs, ip) + (hi(pvs, ip) - lo(pvs, ip)) * a / 6;
        const bat = b.sz.bat === 0 ? 0 : lo(bats, ib) + (hi(bats, ib) - lo(bats, ib)) * c / 6;
        if (pv <= 0 || (b.sz.bat > 0 && bat <= 0)) continue;
        const o = run(mk(pv, bat, b.sz.wind, b.sz.gen));
        if (pred(o) && ok(o) && o.e.lcoe < best.e.lcoe) best = o;
        if (b.sz.bat === 0) break;
      }
      return best;
    };
    const fam = {};
    for (const [k, pred] of Object.entries(cats)) fam[k] = refine(bestOf(pred), pred);
    // solar + battery alone may not reach the target: show the most reliable one instead
    if (!fam.pvbat) fam.pvbat = all.filter(cats.pvbat).reduce((b, o) => (!b || o.uf < b.uf || (o.uf === b.uf && o.e.lcoe < b.e.lcoe) ? o : b), null);
    const feasible = Object.values(fam).filter((o) => o && ok(o));
    const best = feasible.reduce((b, o) => (!b || o.e.lcoe < b.e.lcoe ? o : b), null);
    return { fam, best, n: all.length, G, windOK, pvRef };
  }

  /* ---------------------------------------------------------------- UI: inputs */
  function readA() {
    const A = { cRate: OTHER.cRate };
    for (const [id] of FIELDS) { const v = $('f_' + id).value; A[id] = id === 'tilt' ? v.trim() : +v; }
    for (const k of MONEY) A[k] = A[k] || 0;
    A.dod = clamp(A.dod || 90, 10, 100); A.rte = clamp(A.rte || 90, 50, 100); A.life = clamp(Math.round(A.life || 20), 1, 40);
    A.genMin = clamp(A.genMin, 0, 90); A.hub = clamp(A.hub || 24, 5, 150); A.pvLoss = clamp(A.pvLoss, 0, 60);
    return A;
  }
  function buildFields() {
    $('assumptions').innerHTML = FIELDS.map(([id, label, unit, step, hint]) =>
      `<label class="field"><span>${esc(label)} <small data-unit="${esc(unit)}"></small></span><input type="number" id="f_${id}" step="${step}" ${id === 'tilt' ? 'placeholder="auto"' : 'min="0"'}>${hint ? `<small>${esc(hint)}</small>` : ''}</label>`).join('');
  }
  function unitsText() { document.querySelectorAll('[data-unit]').forEach((s) => { s.textContent = '(' + s.dataset.unit.replace('¤', sym()) + ')'; }); }
  function setMoneyDefaults(c) {
    const f = usdTo(c);
    for (const k of MONEY) { const v = USD[k] * f; $('f_' + k).value = +v.toPrecision(v >= 100 ? 3 : 2); }
  }
  function convertMoney(from, to) {
    const f = usdTo(to) / usdTo(from);
    for (const k of MONEY) { const el = $('f_' + k), v = +el.value * f; el.value = +v.toPrecision(v >= 100 ? 3 : 3); }
  }
  function saveInputs() {
    const v = { cur, site, profile: $('profile').value, kwh: $('kwh').value, custom: $('custom24').value, gen: $('optGen').checked, wind: $('optWind').checked, target: $('target').value, f: {} };
    for (const [id] of FIELDS) v.f[id] = $('f_' + id).value;
    store.set('mg', v);
  }

  /* ---------------------------------------------------------------- UI: site */
  function setSite(lat, lon, name, pan = true) {
    site = { lat: +(+lat).toFixed(4), lon: +(((+lon + 540) % 360) - 180).toFixed(4), name: name || `${(+lat).toFixed(3)}, ${(+lon).toFixed(3)}` };
    $('siteName').textContent = site.name;
    $('siteCoords').textContent = `${site.lat.toFixed(3)}, ${site.lon.toFixed(3)}`;
    if (map) { marker.setLatLng([site.lat, site.lon]); if (pan) map.setView([site.lat, site.lon], Math.max(map.getZoom(), 6)); }
    saveInputs();
  }
  async function reverseName(lat, lon) {
    try {
      const j = await getJSON(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`);
      const n = [j.city || j.locality, j.countryName].filter(Boolean).join(', ');
      if (n && site && Math.abs(site.lat - lat) < 1e-3 && Math.abs(site.lon - lon) < 1e-3) { site.name = n; $('siteName').textContent = n; saveInputs(); }
    } catch (e) { /* keep coordinates as name */ }
  }
  function initMap() {
    if (!window.L) return;
    map = L.map('map', { worldCopyJump: true }).setView([site.lat, site.lon], 5);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap' }).addTo(map);
    marker = L.marker([site.lat, site.lon], { draggable: true }).addTo(map);
    marker.on('dragend', () => { const p = marker.getLatLng(); setSite(p.lat, p.lng, null, false); reverseName(site.lat, site.lon); });
    map.on('click', (e) => { setSite(e.latlng.lat, e.latlng.lng, null, false); reverseName(site.lat, site.lon); });
  }
  let searchTimer;
  function initSearch() {
    const box = $('q'), sug = $('suggest');
    const close = () => { sug.hidden = true; sug.innerHTML = ''; };
    box.addEventListener('input', () => {
      clearTimeout(searchTimer);
      const q = box.value.trim(); if (q.length < 2) return close();
      searchTimer = setTimeout(async () => {
        try {
          const j = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en`);
          const res = j.results || [];
          sug.innerHTML = res.map((r, k) => `<button type="button" data-k="${k}">${esc([r.name, r.admin1, r.country].filter(Boolean).join(', '))}</button>`).join('') || '<button type="button" disabled>No place found</button>';
          sug.hidden = false;
          sug.onclick = (e) => { const b = e.target.closest('[data-k]'); if (!b) return; const r = res[+b.dataset.k]; setSite(r.latitude, r.longitude, [r.name, r.country].filter(Boolean).join(', ')); box.value = ''; close(); };
        } catch (e) { close(); }
      }, 300);
    });
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); if (e.key === 'Enter') { e.preventDefault(); sug.querySelector('[data-k]')?.click(); } });
    document.addEventListener('click', (e) => { if (!e.target.closest('.search-row')) close(); });
    $('gps').addEventListener('click', () => {
      if (!navigator.geolocation) return;
      $('gps').disabled = true;
      navigator.geolocation.getCurrentPosition((p) => { $('gps').disabled = false; setSite(p.coords.latitude, p.coords.longitude, 'My location'); reverseName(site.lat, site.lon); },
        () => { $('gps').disabled = false; }, { timeout: 10000 });
    });
    $('examples').innerHTML = EXAMPLES.map(([n], k) => `<button type="button" class="chip" data-ex="${k}">${esc(n)}</button>`).join('');
    $('examples').addEventListener('click', (e) => { const b = e.target.closest('[data-ex]'); if (!b) return; const [n, la, lo] = EXAMPLES[+b.dataset.ex]; setSite(la, lo, n); });
  }

  /* ---------------------------------------------------------------- UI: load */
  let fileLoad = null;
  function custom24() {
    const v = $('custom24').value.split(/[\s,;]+/).map(Number).filter((x) => isFinite(x));
    return v.length === 24 ? v : null;
  }
  function loadPreview() {
    const kind = $('profile').value, p = PROFILES[kind];
    $('profileHint').textContent = p[2];
    $('customBox').hidden = kind !== 'custom';
    const shape = fileLoad ? null : profileShape(kind, custom24());
    const kwh = +$('kwh').value || 0;
    if (shape) {
      const tot = shape.reduce((a, b) => a + b, 0) || 1, kwArr = shape.map((v) => v * kwh / tot);
      $('peakNote').textContent = `Average ${nf(kwh / 24, 1)} kW, typical peak about ${nf(Math.max(...kwArr) * 1.15, 1)} kW`;
      drawShape(kwArr);
    } else {
      $('peakNote').textContent = `Hourly file: ${nf(fileLoad.length)} values, ${nf(fileLoad.reduce((a, b) => a + b, 0) / (fileLoad.length / 24), 1)} kWh a day, peak ${nf(Math.max(...fileLoad), 1)} kW`;
      drawShape(null);
    }
  }

  /* ---------------------------------------------------------------- charts */
  function colors() {
    const dark = matchMedia('(prefers-color-scheme: dark)').matches, css = getComputedStyle(document.documentElement);
    return { solar: dark ? '#d28e05' : '#f2a600', wind: dark ? '#00a888' : '#00b894', bat: dark ? '#338ced' : '#257de0', gen: dark ? '#e76624' : '#f47230',
      unmet: dark ? '#9887ef' : '#6a4ce2', ink: css.getPropertyValue('--text-2').trim(), text: css.getPropertyValue('--text').trim(), grid: css.getPropertyValue('--line').trim(),
      surface: css.getPropertyValue('--surface').trim() || (dark ? '#141922' : '#ffffff') };
  }
  function chart(id, cfg) { if (charts[id]) charts[id].destroy(); if (!window.Chart) return; charts[id] = new Chart($(id), cfg); }
  function axes(c, yTitle, extra = {}) {
    return { x: { stacked: !!extra.stacked, grid: { display: false }, ticks: { color: c.ink, maxRotation: 0, autoSkip: true, autoSkipPadding: 12 } },
      y: { stacked: !!extra.stacked, beginAtZero: true, max: extra.max, grid: { color: c.grid }, border: { display: false }, ticks: { color: c.ink }, title: { display: !!yTitle, text: yTitle, color: c.ink } } };
  }
  const legend = (c) => ({ labels: { color: c.ink, usePointStyle: true, boxWidth: 10, boxHeight: 10, filter: (it, d) => d.datasets[it.datasetIndex].data.some((v) => v) } });
  function drawShape(kwArr) {
    const c = colors();
    if (!kwArr) { if (charts.shape) charts.shape.destroy(); charts.shape = null; return; }
    chart('shapeChart', { type: 'bar', data: { labels: kwArr.map((_, h) => String(h).padStart(2, '0')), datasets: [{ label: 'kW', data: kwArr, backgroundColor: c.bat, borderRadius: 3 }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { display: false }, tooltip: { callbacks: { title: (it) => `${it[0].label}:00`, label: (it) => ` ${nf(it.raw, 1)} kW` } } },
        scales: axes(c, 'kW') } });
  }

  /* ---------------------------------------------------------------- results */
  const FAM = { hybrid: 'Solar + battery + generator', pvbat: 'Solar + battery (no generator)', pvgen: 'Solar + generator (no battery)', diesel: 'Generator only', wind: 'With small wind' };
  function sizeText(sz) {
    const p = [];
    if (sz.pv > 0) p.push(`${kw(sz.pv, 'kWp')} solar`);
    if (sz.bat > 0) p.push(`${kw(sz.bat, 'kWh')} battery`);
    if (sz.wind > 0) p.push(`${kw(sz.wind, 'kW')} wind`);
    if (sz.gen > 0) p.push(`${kw(sz.gen, 'kW')} generator`);
    return p;
  }
  function renderResults() {
    const R = last, c = colors(), A = R.A;
    const best = R.res.best, diesel = R.res.fam.diesel;
    $('results').hidden = false;
    $('noBest').hidden = !!best; $('resultBody').hidden = !best;
    if (!best) {
      $('noBest').textContent = `No design kept unserved energy at or below ${R.opt.target}%. Allow a generator, accept a lower reliability target, or check the load. ${R.wxNote}`;
      return;
    }
    if (!sel || !R.res.fam[sel] || (R.res.fam[sel].uf > R.opt.target / 100 && sel !== 'pvbat')) sel = Object.keys(R.res.fam).find((k) => R.res.fam[k] === best);
    const o = R.res.fam[sel], e = o.e, r = o.r;
    const ren = clamp(1 - r.genOut / Math.max(1, r.load - r.unmet), 0, 1);
    const co2 = diesel ? Math.max(0, (diesel.r.fuel - r.fuel) * 2.68 / 1000) : null;
    const pay = diesel && diesel !== o && e.capex > diesel.e.capex && diesel.e.opex > e.opex ? (e.capex - diesel.e.capex) / (diesel.e.opex - e.opex) : null;
    const isBest = o === best;
    $('recTitle').textContent = isBest ? 'Recommended system' : FAM[sel];
    $('recSub').textContent = isBest ? `cheapest of ${nf(R.res.n)} designs tested that keeps unserved energy at or below ${R.opt.target}%` : 'alternative design (the recommended one is marked in the table)';
    $('recList').innerHTML = sizeText(o.sz).map((t) => `<span>${esc(t)}</span>`).join('') + `<span>${kw(R.S.invKW, 'kW')} inverter</span>`;
    $('k1').innerHTML = `${money(e.lcoe)} <span class="u">/kWh</span>`; $('k1n').textContent = diesel && diesel !== o ? `generator only: ${perKWh(diesel.e.lcoe)}` : 'life-cycle cost of each kWh';
    $('k2').textContent = big(e.capex); $('k2n').textContent = `then about ${big(e.opex)} a year to run`;
    $('k3').textContent = `${nf(ren * 100, 0)} %`; $('k3n').textContent = `${nf(r.fuel, 0)} litres of fuel a year`;
    $('k4').textContent = `${nf(100 * o.uf, 2)} %`; $('k4n').textContent = `${nf(r.unmet, 0)} kWh a year not supplied`;
    const extra = [];
    if (co2 != null && co2 > 0.05) extra.push(`saves about <b>${nf(co2, co2 < 10 ? 1 : 0)} t CO₂</b> and <b>${nf(diesel.r.fuel - r.fuel, 0)} litres of fuel</b> a year versus a generator alone`);
    if (pay != null) extra.push(`the extra upfront cost pays back in about <b>${nf(pay, 1)} years</b> through fuel savings`);
    if (o.sz.bat > 0) extra.push(`battery: ${nf(e.efc, 0)} full cycles a year, replaced about every ${nf(e.batYears, 1)} years`);
    if (r.spill > 0.02 * r.pvProd && o.sz.pv > 0) extra.push(`${nf(100 * r.spill / (r.pvProd + r.wProd), 0)}% of solar${o.sz.wind ? '/wind' : ''} output is spare and could power extra daytime uses (pumping, milling, ice)`);
    $('recMore').innerHTML = extra.length ? extra.map((x) => `• ${x}`).join('<br>') : '';
    $('recNote').innerHTML = R.res.fam.pvbat && R.res.fam.pvbat.uf > R.opt.target / 100
      ? `<div class="msg" style="margin-top:14px">Solar + battery alone did not reach ${R.opt.target}% unserved energy within the sizes tested (best: ${nf(100 * R.res.fam.pvbat.uf, 1)}%). ${esc(R.wxNote)}</div>` : '';

    // options table
    const rows = Object.entries(FAM).filter(([k]) => R.res.fam[k]);
    $('optTable').innerHTML = '<thead><tr><th>Design</th><th style="text-align:left">Sizes</th><th>Cost per kWh</th><th>Upfront</th><th>Fuel / year</th><th>Renewable</th><th>Unserved</th></tr></thead><tbody>' +
      rows.map(([k, label]) => {
        const x = R.res.fam[k], bad = x.uf > R.opt.target / 100, rn = clamp(1 - x.r.genOut / Math.max(1, x.r.load - x.r.unmet), 0, 1);
        return `<tr data-fam="${k}" class="${k === sel ? 'sel' : ''}" style="cursor:pointer"><td><b>${esc(label)}</b>${x === best ? ' <span class="pill" style="background:color-mix(in srgb,var(--green) 18%,transparent);color:var(--green)">recommended</span>' : ''}${bad ? ' <span class="pill">misses target</span>' : ''}</td>
          <td style="white-space:normal;text-align:left;min-width:180px">${sizeText(x.sz).join(' · ')}</td><td><b>${perKWh(x.e.lcoe)}</b></td><td>${big(x.e.capex)}</td>
          <td>${nf(x.r.fuel, 0)} L</td><td>${nf(rn * 100, 0)}%</td><td class="${bad ? 'up' : ''}">${nf(100 * x.uf, 1)}%</td></tr>`;
      }).join('') + '</tbody>';
    $('optFoot').textContent = R.res.windOK ? 'Small wind was included in the search.' : (R.opt.wind ? `Small wind was not tested: the average wind at ${A.hub} m here is ${nf(R.S.meanHubWs, 1)} m/s, too low for small turbines.` : 'Small wind was switched off.');

    // cost breakdown and diesel-price sensitivity
    $('costTable').innerHTML = '<thead><tr><th>Item</th><th>Upfront</th><th>Replacements</th><th>Running</th><th>Left at end</th><th>Total</th></tr></thead><tbody>' +
      e.comps.filter((x) => x.capex || x.om || x.repl).map((x) => `<tr><td>${esc(x.name)}</td><td>${big(x.capex)}</td><td>${big(x.repl)}</td><td>${big(x.om)}</td><td>${x.salvage ? '−' + big(x.salvage) : '–'}</td><td><b>${big(x.capex + x.repl + x.om - x.salvage)}</b></td></tr>`).join('') +
      `<tr><td><b>Total (present value)</b></td><td><b>${big(e.capex)}</b></td><td></td><td></td><td></td><td><b>${big(e.npc)}</b></td></tr></tbody>`;
    const mults = [0.5, 1, 1.5, 2];
    $('sensTable').innerHTML = `<thead><tr><th>Design</th>${mults.map((m) => `<th>${m === 1 ? 'today' : (m > 1 ? '+' : '−') + Math.abs(Math.round((m - 1) * 100)) + '%'}<br><small>${money(A.fuel * m)}/L</small></th>`).join('')}</tr></thead><tbody>` +
      (() => {
        const okRows = rows.filter(([k]) => R.res.fam[k].uf <= R.opt.target / 100 + 1e-9);
        const M = okRows.map(([k]) => mults.map((m) => econ(R.res.fam[k].sz, R.res.fam[k].r, A, R.S, m).lcoe));
        const colMin = mults.map((_, j) => Math.min(...M.map((r) => r[j])));
        return okRows.map(([, label], i) => `<tr><td><b>${esc(label)}</b></td>${M[i].map((v, j) => `<td${v === colMin[j] ? ' class="best"' : ''}>${money(v)}</td>`).join('')}</tr>`).join('');
      })() + '</tbody>';

    // hourly detail for the selected design
    const rec = simulate(o.sz, R.S, A, true).rec;
    R.rec = rec; R.selSz = o.sz;
    const n = R.S.n, cal = R.cal, mon = (arr) => { const out = new Array(12).fill(0); for (let i = 0; i < n; i++) out[cal.month[i]] += arr[i]; return out; };
    const sum = { pv: mon(rec.pvD), wind: mon(rec.wD), bat: mon(rec.bat), gen: (() => { const g = new Float32Array(n); for (let i = 0; i < n; i++) g[i] = Math.min(rec.gen[i], R.S.load[i] - rec.pvD[i] - rec.wD[i] - rec.bat[i]); return mon(g); })(), unmet: mon(rec.unmet) };
    const bar = (label, data, col) => ({ label, data: data.map((v) => Math.round(v)), backgroundColor: col, borderColor: c.surface, borderWidth: { top: 2 }, borderSkipped: 'bottom', stack: 's' });
    chart('monthChart', { type: 'bar', data: { labels: MONTHS, datasets: [bar('Solar (used directly)', sum.pv, c.solar), bar('Wind (used directly)', sum.wind, c.wind),
      bar('Battery', sum.bat, c.bat), bar('Generator', sum.gen, c.gen), bar('Not supplied', sum.unmet, c.unmet)] },
    options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: legend(c), tooltip: { callbacks: { label: (it) => ` ${it.dataset.label}: ${nf(it.raw)} kWh` } } }, scales: axes(c, 'kWh per month', { stacked: true }) } });
    renderWeek();
    $('results').hidden = false;
  }

  function renderWeek() {
    const R = last, rec = R.rec, c = colors(), n = R.S.n, cal = R.cal;
    let start;
    const pick = $('week').value;
    if (pick === 'hard') {   // the 7 days with the most generator + unserved energy (or the lowest battery charge)
      let bestV = -1;
      for (let d = 0; d + 7 <= Math.floor(n / 24); d++) {
        let v = 0; for (let i = d * 24; i < (d + 7) * 24; i++) v += rec.gen[i] + 5 * rec.unmet[i] + (R.selSz.bat > 0 ? (100 - rec.soc[i]) * 0.001 : 0);
        if (v > bestV) { bestV = v; start = d * 24; }
      }
    } else {
      const m = +pick; start = 0; for (let i = 48; i < n; i++) if (cal.month[i] === m) { start = i; break; }
      start += 9 * 24; if (start + 168 > n) start = n - 168;
    }
    start = Math.max(0, start - (cal.hour[start] || 0));
    const idx = Array.from({ length: Math.min(168, n - start) }, (_, k) => start + k);
    const narrow = $('weekChart').parentElement.clientWidth < 560;   // phones: weekday only, so seven labels fit
    const fmt = new Intl.DateTimeFormat(undefined, narrow ? { weekday: 'short', timeZone: 'UTC' } : { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    const labels = idx.map((i) => (cal.hour[i] === 0 ? fmt.format(new Date(cal.ld[i] * DAY)) : `${String(cal.hour[i]).padStart(2, '0')}:00`));
    const dFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    $('weekRange').textContent = `${dFmt.format(new Date(cal.ld[idx[0]] * DAY))} to ${dFmt.format(new Date(cal.ld[idx[idx.length - 1]] * DAY))}, local time`;
    const genToLoad = new Float32Array(n);
    for (const i of idx) genToLoad[i] = Math.max(0, Math.min(rec.gen[i], R.S.load[i] - rec.pvD[i] - rec.wD[i] - rec.bat[i]));
    const series = [['Solar (used directly)', rec.pvD, c.solar], ['Wind (used directly)', rec.wD, c.wind], ['Battery', rec.bat, c.bat], ['Generator', genToLoad, c.gen], ['Not supplied', rec.unmet, c.unmet]];
    const ds = series.map(([label, arr, col], k) => ({ label, data: idx.map((i) => +arr[i].toFixed(2)), backgroundColor: col, borderColor: col, borderWidth: 0,
      pointRadius: 0, fill: k === 0 ? 'origin' : '-1', stack: 'supply', stepped: 'middle', order: 2 }));
    ds.push({ label: 'Demand', data: idx.map((i) => +R.S.load[i].toFixed(2)), borderColor: c.text, backgroundColor: c.text, borderWidth: 1.6, pointRadius: 0,
      fill: false, stepped: 'middle', stack: 'demand', order: 1 });
    const xTicks = { ...axes(c).x, ticks: { color: c.ink, maxRotation: 0, autoSkip: false, callback: (v, k) => (cal.hour[idx[k]] === 0 ? labels[k] : '') } };
    chart('weekChart', { type: 'line', data: { labels, datasets: ds }, options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { ...legend(c), labels: { ...legend(c).labels, sort: (a, b) => a.datasetIndex - b.datasetIndex } },
        tooltip: { filter: (it) => it.raw > 0.005 || it.dataset.label === 'Demand', callbacks: { label: (it) => ` ${it.dataset.label}: ${nf(it.raw, 1)} kW` } } },
      scales: { x: xTicks, y: { ...axes(c, 'kW').y, stacked: true } } } });
    chart('socChart', { type: 'line', data: { labels, datasets: [{ label: 'Battery charge', data: idx.map((i) => +rec.soc[i].toFixed(1)), borderColor: c.bat, backgroundColor: c.bat, borderWidth: 2, pointRadius: 0, fill: false }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (it) => ` Battery charge: ${nf(it.raw, 0)}%` } } },
        scales: { x: xTicks, y: axes(c, '% full', { max: 100 }).y } } });
    $('socBox').hidden = !(R.selSz.bat > 0);
  }

  /* ---------------------------------------------------------------- run */
  async function run() {
    const btn = $('runBtn'), prog = $('progress');
    if (!site) return;
    btn.disabled = true; $('err').hidden = true;
    try {
      prog.textContent = `Downloading a full year of hourly weather for ${site.name}…`;
      const A = readA(), opt = { gen: $('optGen').checked, wind: $('optWind').checked, target: +$('target').value };
      const wx = await weather(site.lat, site.lon);
      prog.textContent = 'Building the demand profile and solar and wind output…';
      await new Promise((r) => setTimeout(r, 20));
      const cal = localCalendar(wx.t, wx.tz);
      const L = buildLoad(cal, $('profile').value, +$('kwh').value || 0, custom24(), fileLoad);
      if (!(L.kwhDay > 0)) throw new Error('enter how many kWh a day the site needs');
      const U = perUnit(wx, site.lat, site.lon, A);
      const n = wx.t.length;
      let pvTot = 0, wTot = 0, wsTot = 0, tot = 0;
      for (let i = 0; i < n; i++) { pvTot += U.pv[i]; wTot += U.wind[i]; wsTot += U.hubWs[i]; tot += L.load[i]; }
      const S = { n, load: L.load, pv: U.pv, wind: U.wind, total: tot, kwhDay: L.kwhDay, peak: L.peak, invKW: niceKW(L.peak * 1.25),
        pvYield: pvTot / (n / 24), windCF: wTot / n, meanHubWs: wsTot / n };
      prog.textContent = 'Testing designs…';
      await new Promise((r) => setTimeout(r, 20));
      const t0 = performance.now();
      const res = search(S, A, opt);
      const ghiDay = wx.ghi.reduce((a, b) => a + (b || 0), 0) / 1000 / (n / 24);
      const wxNote = ghiDay < 3 ? 'This site gets little sun in its darkest months; a generator or wind usually makes more sense than a very large battery.' : 'Try allowing a generator or a slightly lower reliability target.';
      last = { wx, cal, S, A, opt, res, U, wxNote };
      sel = null;
      $('wxInfo').textContent = `${wx.year} weather (ERA5) for ${site.name}: sunshine ${nf(ghiDay, 2)} kWh/m² a day, solar yield ${nf(S.pvYield, 2)} kWh per kWp a day (panels at ${nf(U.tilt, 0)}°), wind ${nf(S.meanHubWs, 1)} m/s at ${A.hub} m. Time zone ${wx.tz}. ${nf(res.n)} designs tested in ${nf((performance.now() - t0) / 1000, 1)} s.`;
      renderResults();
      history.replaceState(null, '', '#' + new URLSearchParams({ lat: site.lat, lon: site.lon, kwh: +S.kwhDay.toFixed(1), p: $('profile').value, n: site.name }).toString());
      prog.textContent = '';
      $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
      window.goatcounter?.count?.({ path: 'minigrid-run', title: 'Mini-grid run', event: true });
    } catch (e) {
      prog.textContent = '';
      $('err').hidden = false; $('err').textContent = `Could not size the system: ${e.message}.`;
    } finally { btn.disabled = false; }
  }

  function csv() {
    const R = last, rec = R.rec, cal = R.cal; if (!rec) return;
    const lines = ['local_day,local_hour,month,demand_kw,solar_kw,wind_kw,battery_discharge_kw,battery_charge_kw,battery_soc_pct,generator_kw,unserved_kw,spare_kw'];
    for (let i = 0; i < R.S.n; i++) lines.push([cal.day[i] + 1, cal.hour[i], cal.month[i] + 1, R.S.load[i].toFixed(3), rec.pv[i].toFixed(3), rec.wind[i].toFixed(3), rec.bat[i].toFixed(3),
      rec.batIn[i].toFixed(3), rec.soc[i].toFixed(1), rec.gen[i].toFixed(3), rec.unmet[i].toFixed(3), rec.spill[i].toFixed(3)].join(','));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
    a.download = `minigrid-${(site.name || 'site').replace(/[^\w-]+/g, '_')}-${R.wx.year}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  async function copySummary() {
    const R = last, o = R.res.fam[sel], e = o.e;
    const t = `${FAM[sel]} for ${site.name} (${nf(R.S.kwhDay, 0)} kWh/day): ${sizeText(o.sz).join(', ')}, ${kw(R.S.invKW, 'kW')} inverter. ` +
      `Cost of electricity ${perKWh(e.lcoe)}, upfront ${big(e.capex)}, ${nf(o.r.fuel, 0)} L fuel/yr, ${nf(100 * o.uf, 1)}% unserved. ` +
      `Pre-feasibility estimate from WindSolar Studio: ${location.href}`;
    try { await navigator.clipboard.writeText(t); $('copyBtn').textContent = 'Copied ✓'; } catch (err) { prompt('Copy this summary:', t); }
    setTimeout(() => { $('copyBtn').textContent = 'Copy summary'; }, 2000);
  }

  /* ---------------------------------------------------------------- init */
  async function init() {
    buildFields();
    $('profile').innerHTML = Object.entries(PROFILES).map(([k, p]) => `<option value="${k}">${esc(p[0])}</option>`).join('');
    $('week').innerHTML = '<option value="hard">Hardest week of the year</option>' + MONTHS.map((m, k) => `<option value="${k}">A week in ${m}</option>`).join('');
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const saved = store.get('mg', null);
    // exchange rates: ExchangeRate-API open feed (about 160 currencies, US-dollar base); fall back to the rates in the price file
    try {
      const j = await getJSON('https://open.er-api.com/v6/latest/USD');
      if (j.result !== 'success' || !j.rates) throw new Error('fx');
      fx = { ...j.rates, USD: 1 }; $('fxNote').textContent = `Exchange rates of ${new Date(j.time_last_update_unix * 1000).toLocaleDateString()}.`;
    } catch (e) {
      try { const p = await fetch('data/prices.json', { cache: 'no-cache' }).then((r) => r.json()); const r = { EUR: 1, ...(p.fx?.rates || {}) }; fx = {}; for (const k in r) fx[k] = r[k] / r.USD; }
      catch (e2) { fx = { USD: 1 }; }
    }
    const top = ['USD', 'EUR'], curs = [...top, ...Object.keys(fx).filter((k) => !top.includes(k)).sort()].filter((k) => fx[k]);
    $('cur').innerHTML = curs.map((k) => `<option value="${k}">${k} · ${esc(curName(k) || k)}</option>`).join('');
    cur = saved?.cur && fx[saved.cur] ? saved.cur : TZ_CUR[tz] && fx[TZ_CUR[tz]] ? TZ_CUR[tz] : (tz.startsWith('Europe/') ? 'EUR' : 'USD');
    $('cur').value = cur;
    for (const [id] of FIELDS) if (!MONEY.includes(id)) $('f_' + id).value = OTHER[id];
    setMoneyDefaults(cur);
    if (saved) {
      for (const [id] of FIELDS) if (saved.f?.[id] != null && saved.f[id] !== '') $('f_' + id).value = saved.f[id];
      if (PROFILES[saved.profile]) $('profile').value = saved.profile;
      $('kwh').value = saved.kwh || PROFILES[$('profile').value][1];
      $('custom24').value = saved.custom || '';
      $('optGen').checked = saved.gen !== false; $('optWind').checked = saved.wind !== false;
      if (saved.target != null) $('target').value = saved.target;
    } else { $('kwh').value = PROFILES.community[1]; }
    unitsText();
    const ex = EXAMPLES[TZ_SITE[tz] ?? 0];
    // a shared link (#lat=..&lon=..&kwh=..&p=..&n=..) wins over saved inputs
    const h = new URLSearchParams(location.hash.slice(1)), shared = h.has('lat') && h.has('lon') && isFinite(+h.get('lat')) && isFinite(+h.get('lon'));
    if (shared) {
      if (PROFILES[h.get('p')]) $('profile').value = h.get('p');
      if (+h.get('kwh') > 0) $('kwh').value = +h.get('kwh');
    }
    const s0 = shared ? { lat: clamp(+h.get('lat'), -89.9, 89.9), lon: +h.get('lon'), name: (h.get('n') || '').slice(0, 80) || `${(+h.get('lat')).toFixed(3)}, ${(+h.get('lon')).toFixed(3)}` }
      : saved?.site?.lat != null ? saved.site : { lat: ex[1], lon: ex[2], name: ex[0] };
    site = s0; $('siteName').textContent = s0.name; $('siteCoords').textContent = `${(+s0.lat).toFixed(3)}, ${(+s0.lon).toFixed(3)}`;
    initMap(); initSearch(); loadPreview();

    $('profile').addEventListener('change', () => { $('kwh').value = PROFILES[$('profile').value][1]; fileLoad = null; $('csvFile').value = ''; loadPreview(); saveInputs(); });
    ['kwh', 'custom24'].forEach((id) => $(id).addEventListener('input', () => { loadPreview(); saveInputs(); }));
    $('csvFile').addEventListener('change', async () => {
      const f = $('csvFile').files[0]; if (!f) { fileLoad = null; return loadPreview(); }
      const vals = (await f.text()).split(/\r?\n/).map((l) => parseFloat((l.split(/[,;\t]/).find((x) => isFinite(parseFloat(x))) || ''))).filter((x) => isFinite(x));
      fileLoad = vals.length >= 24 * 7 ? vals : null;
      if (!fileLoad) $('peakNote').textContent = 'The file needs at least one week of hourly kW values (one number per line).';
      else loadPreview();
    });
    $('cur').addEventListener('change', () => { const old = cur; cur = $('cur').value; convertMoney(old, cur); unitsText(); saveInputs(); if (last) { last.A = readA(); rerunEcon(); } });
    $('resetCosts').addEventListener('click', () => { for (const [id] of FIELDS) if (!MONEY.includes(id)) $('f_' + id).value = OTHER[id]; setMoneyDefaults(cur); saveInputs(); });
    document.querySelectorAll('#assumptions input, #optGen, #optWind, #target').forEach((el) => el.addEventListener('change', saveInputs));
    $('runBtn').addEventListener('click', run);
    $('optTable').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-fam]'); if (!tr) return; sel = tr.dataset.fam; renderResults(); });
    $('week').addEventListener('change', renderWeek);
    $('csvBtn').addEventListener('click', csv);
    $('copyBtn').addEventListener('click', copySummary);
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { loadPreview(); if (last) renderResults(); });
    if (!window.Chart) window.addEventListener('load', loadPreview);
    if (shared) run();
  }
  // currency change after a run: same energy results, new money (sizes stay the same)
  function rerunEcon() {
    const R = last;
    for (const o of Object.values(R.res.fam)) if (o) o.e = econ(o.sz, o.r, R.A, R.S);
    renderResults();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
