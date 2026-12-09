/* Price forecast page: 7-day forecast per market and the record of past forecasts against real prices.
   Data: data/price_forecast.json (backend/price_forecast.py) and data/prices.json (exchange rates). */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem('ws_' + k)) ?? d; } catch (e) { return d; } },
    set: (k, v) => { try { localStorage.setItem('ws_' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } } };
  const LEADS = [1, 2, 3, 4, 5, 6, 7];
  let P = null, F, code, lead = store.get('flead', 1), fChart, vChart;

  /* ---------- helpers ---------- */
  const mean = (a) => { const v = a.filter((x) => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const noon = (d) => new Date(d + 'T12:00:00Z');
  const dfmt = (d, o) => new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', ...o }).format(noon(d));
  const dayLong = (d) => dfmt(d, { weekday: 'short', day: 'numeric', month: 'short' });
  const dayShort = (d) => dfmt(d, { weekday: 'short', day: 'numeric' });
  const addDays = (d, n) => new Date(noon(d).getTime() + n * 864e5).toISOString().slice(0, 10);
  const span = (a, b) => { const out = []; for (let d = a; d <= b; d = addDays(d, 1)) out.push(d); return out; };
  const money = (eur, digits) => WS.money(eur, digits ?? (WS.cur.perKWh ? undefined : 0));
  const withUnit = (eur) => `${money(eur)} ${WS.unit()}`;
  const kpi = (id, eur, prefix = '') => { $(id).innerHTML = `${prefix}${money(eur)} <span class="u">${WS.unit()}</span>`; };
  const signed = (eur) => (eur > 0 ? '+' : eur < 0 ? '−' : '') + WS.money(Math.abs(eur), WS.cur.perKWh ? undefined : Math.abs(eur) < 10 ? 1 : 0);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function colors() {
    const css = getComputedStyle(document.documentElement), dark = matchMedia('(prefers-color-scheme: dark)').matches;
    return {
      act: dark ? '#338ced' : '#257de0', fc: dark ? '#e76624' : '#f47230', fcFill: dark ? 'rgba(231,102,36,.30)' : 'rgba(244,114,48,.22)',
      ink: css.getPropertyValue('--text-2').trim() || '#555', ink3: css.getPropertyValue('--text-3').trim() || '#888',
      text: css.getPropertyValue('--text').trim() || '#111', grid: css.getPropertyValue('--line').trim() || '#e3e6eb',
      surf: css.getPropertyValue('--surface').trim() || '#fff', band: dark ? 'rgba(255,255,255,.045)' : 'rgba(16,24,40,.04)',
    };
  }

  /* ---------- Chart.js plugins: forecast band and range whiskers ---------- */
  const bandPlugin = {
    id: 'band',
    beforeDatasetsDraw(chart, _a, o) {
      if (o.from == null) return;
      const { ctx, chartArea: a, scales: { x } } = chart;
      const step = x.getPixelForValue(1) - x.getPixelForValue(0);
      const x0 = Math.max(a.left, x.getPixelForValue(o.from) - step / 2);
      ctx.save(); ctx.fillStyle = o.color; ctx.fillRect(x0, a.top, a.right - x0, a.bottom - a.top);
      ctx.fillStyle = o.label; ctx.font = '600 11px Inter, system-ui, sans-serif'; ctx.textBaseline = 'top';
      ctx.fillText(o.text || 'FORECAST', x0 + 6, a.top + 6); ctx.restore();
    },
  };
  const whiskerPlugin = {
    id: 'whiskers',
    afterDatasetsDraw(chart, _a, o) {
      if (!o.items?.length) return;
      const { ctx, scales: { x, y } } = chart;
      const step = Math.abs(x.getPixelForValue(1) - x.getPixelForValue(0)), cap = Math.max(3, Math.min(6, step * 0.18));
      ctx.save(); ctx.strokeStyle = o.color; ctx.lineWidth = 1.5; ctx.lineCap = 'round';
      for (const it of o.items) {
        const px = x.getPixelForValue(it.i), y0 = y.getPixelForValue(it.lo), y1 = y.getPixelForValue(it.hi);
        ctx.beginPath(); ctx.moveTo(px, y0); ctx.lineTo(px, y1);
        ctx.moveTo(px - cap, y0); ctx.lineTo(px + cap, y0); ctx.moveTo(px - cap, y1); ctx.lineTo(px + cap, y1); ctx.stroke();
      }
      ctx.restore();
    },
  };

  function baseOptions(c, extra = {}) {
    return {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { color: c.ink, usePointStyle: true, boxWidth: 10, boxHeight: 10,
        sort: (a, b) => a.datasetIndex - b.datasetIndex,
        filter: (it, data) => data.datasets[it.datasetIndex].data.some((v) => v != null) } }, ...extra.plugins },
      scales: {
        x: { grid: { display: false }, ticks: { color: c.ink, maxRotation: 0, autoSkip: true, autoSkipPadding: 10 } },
        y: { grid: { color: c.grid }, border: { display: false }, ticks: { color: c.ink, callback: (v) => money(v) },
          title: { display: true, text: WS.unit(), color: c.ink } },
      },
    };
  }

  /* ---------- forecast ---------- */
  function renderForecast(z) {
    const c = colors(), fc = z.fc, fcMap = Object.fromEntries(fc.map((f) => [f.d, f]));
    const start = addDays(z.issued, -20), end = fc.length ? fc[fc.length - 1].d : z.last_actual;
    const labels = span(start, end);
    const firstFc = labels.findIndex((d) => fcMap[d]);
    const ds = [
      { label: 'Actual', data: labels.map((d) => WS.conv(z.actual[d] ?? null)), backgroundColor: c.act, borderRadius: 4, grouped: false,
        barPercentage: 0.72, categoryPercentage: 0.9 },
      { label: 'Forecast', data: labels.map((d) => (fcMap[d] ? WS.conv(fcMap[d].p) : null)), backgroundColor: c.fcFill, borderColor: c.fc,
        borderWidth: 1.5, borderRadius: 4, grouped: false, barPercentage: 0.72, categoryPercentage: 0.9 },
    ];
    const items = labels.map((d, i) => (fcMap[d] ? { i, lo: WS.conv(fcMap[d].lo), hi: WS.conv(fcMap[d].hi) } : null)).filter(Boolean);
    const opts = baseOptions(c, {
      plugins: {
        band: { from: firstFc >= 0 ? firstFc : null, color: c.band, label: c.ink3 },
        whiskers: { items, color: c.text },
        tooltip: { callbacks: {
          title: (it) => dayLong(labels[it[0].dataIndex]),
          label: (it) => {
            const d = labels[it.dataIndex];
            if (it.datasetIndex === 0) return ` Actual: ${money(z.actual[d])} ${WS.unit()}`;
            const f = fcMap[d]; return ` Forecast: ${money(f.p)} (80% range ${money(f.lo)}–${money(f.hi)})`;
          } } },
      },
    });
    opts.scales.x.ticks.callback = (v) => dayShort(labels[v]);
    opts.scales.y.beginAtZero = true;
    if (fChart) fChart.destroy();
    fChart = new Chart($('fChart'), { type: 'bar', data: { labels, datasets: ds }, options: opts, plugins: [bandPlugin, whiskerPlugin] });

    // table
    const week = (d) => z.actual[addDays(d, -7)];
    const nat = (d) => { const w = noon(d).getUTCDay(); return w === 6 ? 1 : w === 0 ? 2 : 0; };
    $('fTable').innerHTML = '<thead><tr><th>Day</th><th>Forecast</th><th>80% range</th><th>Same day last week</th><th>Wind index</th><th>Temperature</th></tr></thead><tbody>' +
      fc.map((f) => `<tr><td><b>${dayLong(f.d)}</b>${f.type !== nat(f.d) ? ' <span class="pill">holiday effect</span>' : ''}<br><small class="muted">${f.lead} day${f.lead > 1 ? 's' : ''} ahead</small></td>
        <td><b>${money(f.p)}</b></td><td>${money(f.lo)} – ${money(f.hi)}</td>
        <td>${week(f.d) != null ? `${money(week(f.d))} <small class="${f.p > week(f.d) ? 'up' : 'down'}">${f.p > week(f.d) ? '▲' : '▼'}</small>` : '–'}</td>
        <td>${f.w}%</td><td>${f.t.toLocaleString(undefined, { maximumFractionDigits: 1 })} °C</td></tr>`).join('') + '</tbody>';
    const tomorrow = addDays(z.issued, 1);
    $('fNote').innerHTML = `Prices in ${WS.unit()}, daily average in local time (${esc(z.tz)}). ` +
      (z.last_actual >= tomorrow ? `Tomorrow's price is already published (${money(z.actual[tomorrow])}), so the forecast starts the day after. ` :
        'Tomorrow\'s day-ahead auction results are published around 12:45 CET. ') +
      'In testing, about 8 in 10 days landed inside the 80% range. Wind index = estimated output of a generic turbine at the main wind-farm areas, in % of capacity.';
    $('fTitle').textContent = `${z.name}: next ${fc.length} days`;
    $('fSub').textContent = `daily average day-ahead price · issued ${dayLong(z.issued)}`;

    // KPIs
    const ps = fc.map((f) => f.p), avg = mean(ps), last7 = mean(span(addDays(z.last_actual, -6), z.last_actual).map((d) => z.actual[d] ?? null));
    const hi = fc.reduce((b, f) => (f.p > b.p ? f : b), fc[0]), lo = fc.reduce((b, f) => (f.p < b.p ? f : b), fc[0]);
    kpi('kAvg', avg);
    $('kAvgN').innerHTML = last7 != null ? `<span class="${avg > last7 ? 'up' : 'down'}">${avg > last7 ? '▲' : '▼'} ${money(Math.abs(avg - last7))}</span> vs last 7 days (${money(last7)})` : '';
    kpi('kHigh', hi.p); $('kHighN').textContent = dayLong(hi.d);
    kpi('kLow', lo.p); $('kLowN').textContent = dayLong(lo.d);
    const b1 = z.bt.by_lead['1'];
    if (b1) kpi('kErr', b1.mae, '± '); else $('kErr').textContent = '–';
    $('kErrN').textContent = b1 ? `naive guess: ± ${money(b1.naive)} · tested on ${b1.n} days` : 'not enough history yet';

    // model coefficients in words
    const m = z.model;
    $('coef').innerHTML = m ? `${esc(z.name)} now (fitted ${dayLong(m.train[0])} – ${dayLong(m.train[1])}, R² ${m.r2}): each extra point of wind index ${signed(m.wind)}, each °C warmer ${signed(m.temp)}, Saturdays ${signed(m.sat)}, Sundays and holidays ${signed(m.sun)} ${WS.unit()}. Wind: ${esc(z.wind)}. Temperature: ${z.cities.map(esc).join(', ')}.` : '';
  }

  /* ---------- validation ---------- */
  function renderValidation(z) {
    const c = colors(), L = String(lead);
    $('leads').innerHTML = LEADS.map((k) => `<button class="chip ${k === lead ? 'active' : ''}" data-lead="${k}" aria-pressed="${k === lead}">${k} day${k > 1 ? 's' : ''} before</button>`).join('');
    const targets = Object.keys(z.actual).filter((d) => z.hist[d]?.[L] || z.bt.pred[d]?.[L]);
    const first = targets.length ? targets[0] : addDays(z.last_actual, -30);
    const labels = span(first < addDays(z.last_actual, -44) ? addDays(z.last_actual, -44) : first, z.last_actual);
    const live = labels.map((d) => z.hist[d]?.[L] || null), bt = labels.map((d, i) => (live[i] ? null : z.bt.pred[d]?.[L] ?? null));
    const ds = [
      { type: 'line', label: 'Real price', data: labels.map((d) => WS.conv(z.actual[d] ?? null)), borderColor: c.act, backgroundColor: c.act,
        borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0, order: 3 },
      { type: 'line', label: 'Forecast (live)', data: live.map((v) => (v ? WS.conv(v[0]) : null)), showLine: false, pointRadius: 5, pointHoverRadius: 6,
        pointBackgroundColor: c.fc, pointBorderColor: c.surf, pointBorderWidth: 1.5, borderColor: c.fc, backgroundColor: c.fc, order: 1 },
      { type: 'line', label: 'Forecast (back-test)', data: bt.map((v) => WS.conv(v)), showLine: false, pointRadius: 4.5, pointHoverRadius: 5.5,
        pointBackgroundColor: c.surf, pointBorderColor: c.fc, pointBorderWidth: 2, borderColor: c.fc, backgroundColor: c.surf, order: 2 },
    ];
    const items = live.map((v, i) => (v ? { i, lo: WS.conv(v[1]), hi: WS.conv(v[2]) } : null)).filter(Boolean);
    const opts = baseOptions(c, {
      plugins: {
        whiskers: { items, color: c.fc },
        tooltip: { callbacks: {
          title: (it) => dayLong(labels[it[0].dataIndex]),
          label: (it) => {
            const d = labels[it.dataIndex], a = z.actual[d];
            if (it.datasetIndex === 0) return ` Real price: ${money(a)}`;
            const p = it.datasetIndex === 1 ? live[it.dataIndex][0] : bt[it.dataIndex];
            return ` ${it.dataset.label}: ${money(p)} (off by ${money(Math.abs(a - p))})`;
          } } },
      },
    });
    opts.scales.x.ticks.callback = (v) => dayShort(labels[v]);
    if (vChart) vChart.destroy();
    vChart = new Chart($('vChart'), { type: 'line', data: { labels, datasets: ds }, options: opts, plugins: [whiskerPlugin] });

    // summary for this lead
    const liveRows = Object.entries(z.hist).filter(([d, h]) => h[L] && z.actual[d] != null);
    const lErr = mean(liveRows.map(([d, h]) => Math.abs(z.actual[d] - h[L][0])));
    const inside = liveRows.filter(([d, h]) => z.actual[d] >= h[L][1] && z.actual[d] <= h[L][2]).length;
    const s = z.bt.by_lead[L], starts = Object.keys(z.hist)[0];
    $('vSub').textContent = 'line = real price · dots = what the forecast said';
    $('vSummary').innerHTML = (liveRows.length
      ? `<b>Live record, ${lead} day${lead > 1 ? 's' : ''} ahead:</b> ${liveRows.length} day${liveRows.length > 1 ? 's' : ''}, average error ${withUnit(lErr)}, ${inside} of ${liveRows.length} inside the 80% range. `
      : `<b>Live record:</b> forecasts are stored from ${starts ? dayLong(addDays(starts, -1)) : 'today'}; the first ones are checked once their real price is published. Until then the hollow dots show the back-test. `) +
      (s ? `<b>Back-test</b> (re-run with the weather forecasts of the time, ${s.n} days): average error ${withUnit(s.mae)}, against ${money(s.naive)} for the naive guess "price stays at today's level".` : '');

    // accuracy table, all leads
    $('accTable').innerHTML = '<thead><tr><th>Days ahead</th><th>Model error<br><small>back-test</small></th><th>Naive guess error</th><th>Model better by</th><th>Live error</th><th>Live days</th><th>Inside 80% range<br><small>live</small></th></tr></thead><tbody>' +
      LEADS.map((k) => {
        const b = z.bt.by_lead[String(k)], rows = Object.entries(z.hist).filter(([d, h]) => h[k] && z.actual[d] != null);
        const le = mean(rows.map(([d, h]) => Math.abs(z.actual[d] - h[k][0])));
        const ins = rows.filter(([d, h]) => z.actual[d] >= h[k][1] && z.actual[d] <= h[k][2]).length;
        const better = b ? 1 - b.mae / b.naive : null;
        return `<tr class="${k === lead ? 'sel' : ''}"><td><b>${k}</b></td><td>${b ? '± ' + money(b.mae) : '–'}</td><td>${b ? '± ' + money(b.naive) : '–'}</td>
          <td class="${better > 0 ? 'down' : 'up'}">${better != null ? `${better > 0 ? '' : '−'}${Math.round(Math.abs(better) * 100)}%` : '–'}</td>
          <td>${le != null ? '± ' + money(le) : '<span class="muted">pending</span>'}</td><td>${rows.length}</td><td>${rows.length ? `${Math.round((100 * ins) / rows.length)}%` : '–'}</td></tr>`;
      }).join('') + `</tbody><caption class="small muted" style="caption-side:bottom;text-align:left;padding-top:10px">Errors are average absolute differences in ${WS.unit()} between the daily average forecast and the real daily average.</caption>`;
  }

  /* ---------- all markets ---------- */
  function renderAll() {
    const shown = Object.entries(F.zones).filter(([, z]) => z.shown && z.fc.length);
    const rows = shown.map(([k, z]) => {
      const avg = mean(z.fc.map((f) => f.p)), last7 = mean(span(addDays(z.last_actual, -6), z.last_actual).map((d) => z.actual[d] ?? null));
      return { k, z, avg, last7, ch: avg != null && last7 != null ? avg - last7 : null };
    }).sort((a, b) => b.avg - a.avg);
    $('allTable').innerHTML = '<thead><tr><th>Market</th><th>Next forecast day</th><th>7-day forecast avg</th><th>Last 7 days</th><th>Change</th><th>Error 1 day ahead</th><th>Beats naive guess by</th></tr></thead><tbody>' +
      rows.map(({ k, z, avg, last7, ch }) => {
        const f = z.fc[0], b = z.bt.by_lead['1'];
        return `<tr data-code="${k}" class="${k === code ? 'sel' : ''}" style="cursor:pointer"><td><div class="mkt"><span class="pill">${esc(k)}</span><div><b>${esc(z.name)}</b></div></div></td>
          <td>${money(f.p)} <small class="muted">${dayShort(f.d)}</small></td><td><b>${money(avg)}</b></td><td>${money(last7)}</td>
          <td class="${ch > 0 ? 'up' : 'down'}">${ch != null ? `${ch > 0 ? '▲' : '▼'} ${money(Math.abs(ch))}` : '–'}</td>
          <td>${b ? '± ' + money(b.mae) : '–'}</td><td>${z.skill != null ? Math.round(z.skill * 100) + '%' : '–'}</td></tr>`;
      }).join('') + '</tbody>';
    const hidden = Object.values(F.zones).filter((z) => !z.shown);
    $('hiddenNote').textContent = `${rows.length} markets, sorted by forecast average, in ${WS.unit()}. "Beats naive guess by" compares errors 1–3 days ahead in testing.` +
      (hidden.length ? ` Not shown: ${hidden.map((z) => `${z.name} (${z.note || 'not enough skill'})`).join(' ')}` : '');
  }

  /* ---------- wiring ---------- */
  function render() {
    WS.setCurrency(P, $('cur').value, $('unit').value === 'kwh');
    const z = F.zones[code];
    renderAll();
    if (!window.Chart) return;
    renderForecast(z);
    renderValidation(z);
  }

  function setMarket(k) {
    if (!F.zones[k]?.shown) return;
    code = k; $('mkt').value = k; store.set('fmkt', k);
    history.replaceState(null, '', '#' + k);
    render();
  }

  function init([pf, f]) {
    P = pf; F = f;
    const shown = Object.entries(F.zones).filter(([, z]) => z.shown && z.fc.length).sort((a, b) => a[1].name.localeCompare(b[1].name));
    if (!shown.length) throw new Error('no market has a forecast right now');
    $('updated').textContent = `Updated ${WS.ago(F.generated_utc)} · ${shown.length} markets · next ${F.method.leads} days`;
    $('mkt').innerHTML = shown.map(([k, z]) => `<option value="${k}">${esc(z.name)} (${esc(k)})</option>`).join('');
    const curs = ['EUR', ...Object.keys(P?.fx?.rates || {})];
    $('cur').innerHTML = curs.map((c) => `<option value="${c}">${c} ${WS.CURRENCIES[c] || ''}</option>`).join('');
    $('cur').value = curs.includes(store.get('cur', 'EUR')) ? store.get('cur', 'EUR') : 'EUR';
    $('unit').value = store.get('unit', 'mwh');
    const want = [decodeURIComponent(location.hash.slice(1)), store.get('fmkt', null), WS.guessZone(), 'DE-LU'].find((k) => k && F.zones[k]?.shown);
    code = want || shown[0][0]; $('mkt').value = code;

    $('mkt').addEventListener('change', () => setMarket($('mkt').value));
    ['cur', 'unit'].forEach((id) => $(id).addEventListener('change', () => { store.set(id, $(id).value); render(); }));
    $('leads').addEventListener('click', (e) => { const b = e.target.closest('[data-lead]'); if (!b) return; lead = +b.dataset.lead; store.set('flead', lead); renderValidation(F.zones[code]); });
    $('allTable').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-code]'); if (!tr) return; setMarket(tr.dataset.code); $('fTitle').scrollIntoView({ behavior: 'smooth', block: 'center' }); });
    window.addEventListener('hashchange', () => setMarket(decodeURIComponent(location.hash.slice(1))));
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', render);
    if (!LEADS.includes(lead)) lead = 1;
    render();
    if (!window.Chart) window.addEventListener('load', render);
  }

  Promise.all([
    WS.load().catch(() => null),
    fetch('data/price_forecast.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }),
  ]).then(init).catch((e) => {
    $('updated').textContent = 'Forecast unavailable';
    $('allTable').innerHTML = `<tbody><tr><td>The forecast could not be loaded (${esc(e.message)}). Try again later.</td></tr></tbody>`;
  });
})();
