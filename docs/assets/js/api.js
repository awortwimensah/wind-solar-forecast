/* Free data sources (no keys): Open-Meteo (weather), BigDataCloud (reverse geocoding), Energinet (DK prices) */
(function (A) {
  'use strict';
  const api = A.api = {};
  const OM = {
    forecast: 'https://api.open-meteo.com/v1/forecast',
    historical: 'https://historical-forecast-api.open-meteo.com/v1/forecast',
    ensemble: 'https://ensemble-api.open-meteo.com/v1/ensemble',
    archive: 'https://archive-api.open-meteo.com/v1/archive',
    geocode: 'https://geocoding-api.open-meteo.com/v1/search',
  };
  api.VARS = ['wind_speed_10m', 'wind_speed_100m', 'wind_direction_100m', 'wind_gusts_10m', 'temperature_2m', 'relative_humidity_2m', 'surface_pressure',
    'shortwave_radiation', 'cloud_cover', 'precipitation', 'snowfall', 'snow_depth', 'visibility', 'cape', 'weather_code'];
  api.ENS_VARS = ['wind_speed_10m', 'wind_speed_100m', 'wind_gusts_10m', 'temperature_2m', 'surface_pressure', 'shortwave_radiation'];
  api.MODELS = { ecmwf_ifs025: 'ECMWF IFS', gfs_seamless: 'NOAA GFS', icon_seamless: 'DWD ICON', meteofrance_seamless: 'Météo-France' };
  api.ENSEMBLES = { ecmwf_ifs025: 'ECMWF ENS', gfs025: 'GFS GEFS', icon_seamless: 'ICON EPS' };

  const cache = new Map();
  async function getJSON(url) {
    if (cache.has(url)) return cache.get(url);
    const r = await fetch(url);
    let j; try { j = await r.json(); } catch (e) { throw new Error(`Bad response from ${new URL(url).host} (HTTP ${r.status})`); }
    if (!r.ok || j.error) throw new Error(j.reason || j.message || `HTTP ${r.status} from ${new URL(url).host}`);
    if (cache.size > 60) cache.clear();
    cache.set(url, j);
    return j;
  }
  const qs = (o) => Object.entries(o).filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(Array.isArray(v) ? v.join(',') : v)}`).join('&');
  const frame = (h) => { const o = { time: h.time.map(A.parseUTC) }; for (const k in h) if (k !== 'time') o[k] = h[k]; return o; };

  /* ---------- location ---------- */
  api.search = async (q) => (await getJSON(`${OM.geocode}?${qs({ name: q, count: 6, language: 'en' })}`)).results || [];
  api.reverse = async (lat, lon) => {
    try {
      const j = await getJSON(`https://api.bigdatacloud.net/data/reverse-geocode-client?${qs({ latitude: lat, longitude: lon, localityLanguage: 'en' })}`);
      return { name: j.city || j.locality || j.principalSubdivision || '', region: j.principalSubdivision || '', country: j.countryName || '', cc: j.countryCode || '' };
    } catch (e) { return { name: '', region: '', country: '', cc: '' }; }
  };
  api.siteInfo = async (lat, lon) => {   // timezone + model-grid elevation
    const j = await getJSON(`${OM.forecast}?${qs({ latitude: lat, longitude: lon, hourly: 'temperature_2m', forecast_days: 1, timezone: 'auto' })}`);
    return { tz: j.timezone || 'UTC', elevation: j.elevation };
  };

  /* ---------- weather ---------- */
  // Picks the right endpoint for the requested window: archived forecasts for the past,
  // live forecast API (start/end dates, ≤16 days ahead) for recent/future dates.
  api.weather = async (model, lat, lon, start, end) => {
    const today = A.todayUTC(), recent = A.addDays(today, -80);
    const parts = [];
    const base = { latitude: lat, longitude: lon, hourly: api.VARS, models: model, wind_speed_unit: 'ms', timezone: 'GMT' };
    if (start < recent) {
      const e = end < today ? end : A.addDays(today, -1);
      parts.push(getJSON(`${OM.historical}?${qs({ ...base, start_date: A.isoDate(start), end_date: A.isoDate(e) })}`));
      if (end >= today) parts.push(getJSON(`${OM.forecast}?${qs({ ...base, start_date: A.isoDate(today), end_date: A.isoDate(end) })}`));
    } else {
      parts.push(getJSON(`${OM.forecast}?${qs({ ...base, start_date: A.isoDate(start), end_date: A.isoDate(end) })}`));
    }
    const frames = (await Promise.all(parts)).map((j) => frame(j.hourly));
    if (frames.length === 1) return frames[0];
    const out = { time: [] };
    for (const f of frames) for (const k in f) out[k] = (out[k] || []).concat(f[k]);
    return out;
  };
  // Ensemble members (future only). Returns [{member, time, vars...}]
  api.ensemble = async (model, lat, lon, start, end) => {
    const today = A.todayUTC();
    if (end < today) return [];
    const days = Math.min(35, Math.round((end - today) / A.DAY) + 1);
    const j = await getJSON(`${OM.ensemble}?${qs({ latitude: lat, longitude: lon, hourly: api.ENS_VARS, models: model, forecast_days: days, wind_speed_unit: 'ms', timezone: 'GMT' })}`);
    const h = j.hourly, time = h.time.map(A.parseUTC), members = {};
    for (const key in h) {
      for (const v of api.ENS_VARS) {
        let id = null;
        if (key === v) id = '00';
        else if (key.startsWith(v + '_')) { const m = /^_member(\d+)$/.exec(key.slice(v.length)); if (m) id = m[1].padStart(2, '0'); }
        if (id == null) continue;
        (members[id] = members[id] || { member: `${model}:${id}`, time })[v] = h[key];
      }
    }
    return Object.values(members);
  };
  // ERA5 reanalysis for site assessment
  api.archive = async (lat, lon, start, end) => frame((await getJSON(`${OM.archive}?${qs({
    latitude: lat, longitude: lon, start_date: A.isoDate(start), end_date: A.isoDate(end),
    hourly: ['wind_speed_10m', 'wind_speed_100m', 'temperature_2m', 'surface_pressure', 'shortwave_radiation'], wind_speed_unit: 'ms', timezone: 'GMT',
  })}`)).hourly);

  /* ---------- world electricity prices ----------
     docs/data/prices.json is refreshed 4x a day by .github/workflows/prices.yml (backend/prices.py),
     server side, so browser CORS limits do not matter. It holds the last ~35 days + tomorrow,
     hourly, in EUR/MWh. Older dates fall back to the few APIs that allow browser requests. */
  // code -> [label, region] (same list as backend/prices.py)
  api.ZONES = {
    'DE-LU': ['Germany & Luxembourg', 'Europe'], AT: ['Austria', 'Europe'], BE: ['Belgium', 'Europe'], CH: ['Switzerland', 'Europe'],
    CZ: ['Czechia', 'Europe'], FR: ['France', 'Europe'], HU: ['Hungary', 'Europe'], 'IT-North': ['Italy North', 'Europe'],
    NL: ['Netherlands', 'Europe'], PL: ['Poland', 'Europe'], SI: ['Slovenia', 'Europe'], ES: ['Spain', 'Europe'], GB: ['Great Britain', 'Europe'],
    DK1: ['Denmark West', 'Nordics'], DK2: ['Denmark East', 'Nordics'], NO2: ['Norway South-West', 'Nordics'],
    SE3: ['Sweden Stockholm', 'Nordics'], SE4: ['Sweden Malmö', 'Nordics'],
    'NY-NYC': ['New York City', 'Americas'], 'NY-LONGIL': ['New York Long Island', 'Americas'], 'NY-CAPITL': ['New York Capital', 'Americas'], 'NY-WEST': ['New York West', 'Americas'],
    'AU-NSW': ['Australia NSW', 'Asia-Pacific'], 'AU-QLD': ['Australia Queensland', 'Asia-Pacific'], 'AU-VIC': ['Australia Victoria', 'Asia-Pacific'],
    'AU-SA': ['Australia South', 'Asia-Pacific'], 'AU-TAS': ['Australia Tasmania', 'Asia-Pacific'],
  };
  api.PRICE_AREAS = Object.keys(api.ZONES);
  api.suggestArea = (cc, lon, lat) => {
    const direct = { DE: 'DE-LU', LU: 'DE-LU', AT: 'AT', BE: 'BE', CH: 'CH', CZ: 'CZ', FR: 'FR', HU: 'HU', NL: 'NL', PL: 'PL', SI: 'SI', ES: 'ES', PT: 'ES', GB: 'GB', IE: 'GB', IT: 'IT-North', NO: 'NO2', FI: 'SE3' };
    if (cc === 'DK') return lon < 11.0 ? 'DK1' : 'DK2';
    if (cc === 'SE') return lat > 57.2 ? 'SE3' : 'SE4';
    if (cc === 'US' && lat > 40.4 && lat < 45.1 && lon > -79.9 && lon < -71.8) return lat < 41 ? (lon > -73.7 ? 'NY-LONGIL' : 'NY-NYC') : lon < -76.5 ? 'NY-WEST' : 'NY-CAPITL';
    if (cc === 'AU') return lon > 150.5 && lat > -29 ? 'AU-QLD' : lat < -39.5 ? 'AU-TAS' : lon < 141 ? 'AU-SA' : lat < -34 && lon < 150 ? 'AU-VIC' : 'AU-NSW';
    return direct[cc] || 'tou';   // no open wholesale market: time-of-use tariff
  };

  let priceFile = null;
  api.priceFile = () => (priceFile = priceFile || fetch('data/prices.json', { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .catch((e) => { console.warn('prices.json', e); priceFile = null; return null; }));
  // Map(utcHourMs -> EUR/MWh) for one zone from the file
  api.zoneSeries = (file, area) => {
    const z = file?.zones?.[area], out = new Map();
    if (!z) return out;
    z.v.forEach((v, i) => { if (v != null) out.set((z.t0 + i * 3600) * 1000, v); });
    return out;
  };

  // Browser-callable fallbacks for dates older than the file (these APIs allow CORS)
  const hourlyAvg = (pairs) => { const acc = new Map();
    for (const [ms, p] of pairs) { if (p == null || !isFinite(p)) continue; const h = Math.floor(ms / A.HOUR) * A.HOUR; const a = acc.get(h) || [0, 0]; a[0] += +p; a[1]++; acc.set(h, a); }
    return new Map([...acc].map(([h, [s, n]]) => [h, s / n])); };
  async function directGB(start, end) {
    const fx = (await api.priceFile())?.fx?.rates?.GBP || 0.85, pairs = [];
    for (let s = new Date(start); s <= end; s = A.addDays(s, 7)) {
      const e = new Date(Math.min(A.addDays(s, 7).getTime(), A.addDays(end, 1).getTime()));
      const j = await getJSON(`https://data.elexon.co.uk/bmrs/api/v1/balancing/pricing/market-index?${qs({ from: A.isoDate(s) + 'T00:00Z', to: A.isoDate(e) + 'T00:00Z', dataProviders: 'APXMIDP' })}`);
      for (const r of j.data || []) if (r.volume) pairs.push([A.parseUTC(r.startTime), r.price / fx]);
    }
    return hourlyAvg(pairs);
  }
  async function directES(start, end) {
    const pairs = [];
    for (let s = new Date(start); s <= end; s = A.addDays(s, 14)) {
      const e = new Date(Math.min(A.addDays(s, 13).getTime(), end.getTime()));
      const j = await getJSON(`https://apidatos.ree.es/en/datos/mercados/precios-mercados-tiempo-real?${qs({ start_date: A.isoDate(s) + 'T00:00', end_date: A.isoDate(e) + 'T23:59', time_trunc: 'hour' })}`);
      for (const inc of j.included || []) if (/spot/i.test(inc.attributes?.title || inc.type))
        for (const v of inc.attributes.values) pairs.push([new Date(v.datetime).getTime(), v.value]);
    }
    return hourlyAvg(pairs);
  }

  // Returns Map(utcHourMs -> EUR/MWh) covering [start, end] as far as data exists.
  api.prices = async (area, start, end) => {
    const file = await api.priceFile();
    const fromFile = api.zoneSeries(file, area);
    const z = file?.zones?.[area];
    const fileStart = z ? z.t0 * 1000 : Infinity;
    if (start.getTime() >= fileStart - A.DAY || !(area === 'GB' || area === 'ES' || /^(DK|NO|SE)|^DE/.test(area))) return fromFile;
    // the period starts before the file: add older data from a browser-callable API
    let older = new Map();
    try {
      if (area === 'GB') older = await directGB(start, new Date(Math.min(end.getTime(), fileStart)));
      else if (area === 'ES') older = await directES(start, new Date(Math.min(end.getTime(), fileStart)));
      else older = await energinet(area === 'DE-LU' ? 'DE' : area, start, new Date(Math.min(end.getTime(), fileStart)));
    } catch (e) {
      if (!fromFile.size) throw e;
      console.warn('older prices', e);
    }
    for (const [h, p] of fromFile) older.set(h, p);
    return older;
  };

  // Energinet direct (works only when their API allows browser requests). 15-min values averaged to hourly.
  const energinet = async (area, start, end) => {
    const cut = Date.UTC(2025, 9, 1);
    const sets = [];
    if (start.getTime() < cut) sets.push(['Elspotprices', start, new Date(Math.min(end.getTime() + A.DAY, cut))]);
    if (end.getTime() + A.DAY > cut) sets.push(['DayAheadPrices', new Date(Math.max(start.getTime(), cut)), end]);
    const acc = new Map();
    for (const [ds, s, e] of sets) {
      const url = `https://api.energidataservice.dk/dataset/${ds}?${qs({
        start: A.isoDate(A.addDays(s, -1)) + 'T00:00', end: A.isoDate(A.addDays(e, 2)) + 'T00:00',
        filter: JSON.stringify({ PriceArea: [area] }), sort: 'TimeUTC asc', limit: 0 })}`;
      const j = await getJSON(url);
      const recs = j.records || [];
      if (!recs.length) continue;
      const keys = Object.keys(recs[0]);
      const tKey = keys.find((k) => /^(Time|Hour|Minutes?\d*)UTC$/i.test(k)) || keys.find((k) => /UTC/i.test(k));
      const pKey = keys.find((k) => /(DayAhead|Spot)Price.*EUR/i.test(k)) || keys.find((k) => /EUR/i.test(k));
      if (!tKey || !pKey) throw new Error(`Unexpected price columns: ${keys.join(', ')}`);
      for (const r of recs) {
        if (r[pKey] == null) continue;
        const h = Math.floor(A.parseUTC(r[tKey]) / A.HOUR) * A.HOUR;
        const a = acc.get(h) || [0, 0]; a[0] += +r[pKey]; a[1]++; acc.set(h, a);
      }
    }
    const out = new Map();
    for (const [h, [s, n]] of acc) out.set(h, s / n);
    return out;
  };
})(window.App);
