/* Battery storage: finite-horizon DP schedule + lecture MDP (value & policy iteration) */
(function (A) {
  'use strict';
  const $ = A.$;
  const B = A.storage = {};

  /* ---------- finite-horizon dynamic programming ---------- */
  // prices[t] €/MWh, chargeCap[t] MW limit on charging (Infinity = grid), returns optimal schedule
  B.dp = ({ prices, E, P, rte, s0, deg, chargeCap, K = 40 }) => {
    const T = prices.length, ds = E / K, eta = Math.sqrt(rte);
    const upMax = Math.floor((P * eta) / ds + 1e-9);   // SoC levels gained per hour at full charge power
    const dnMax = Math.floor((P / eta) / ds + 1e-9);   // SoC levels lost per hour at full discharge power
    const k0 = Math.round(s0 * K);
    const NEG = -1e15;
    let V = new Float64Array(K + 1).fill(NEG);
    for (let k = k0; k <= K; k++) V[k] = 0;            // terminal: end at least at the start SoC
    const pol = Array.from({ length: T }, () => new Int16Array(K + 1));
    const reward = (t, dk) => {
      const dE = dk * ds;
      if (dk > 0) return -prices[t] * dE / eta - deg * dE;
      if (dk < 0) return prices[t] * (-dE) * eta - deg * (-dE);
      return 0;
    };
    for (let t = T - 1; t >= 0; t--) {
      const Vn = new Float64Array(K + 1).fill(NEG);
      const up = Math.min(upMax, Math.floor((Math.min(chargeCap[t], P) * eta) / ds + 1e-9));
      for (let k = 0; k <= K; k++) {
        let best = NEG, arg = 0;
        for (let dk = -Math.min(dnMax, k); dk <= Math.min(up, K - k); dk++) {
          const v = V[k + dk]; if (v <= NEG / 2) continue;
          const val = reward(t, dk) + v;
          if (val > best + 1e-9 || (Math.abs(val - best) <= 1e-9 && Math.abs(dk) < Math.abs(arg))) { best = val; arg = dk; }
        }
        Vn[k] = best; pol[t][k] = arg;
      }
      V = Vn;
    }
    // forward pass
    const soc = [k0 * ds], grid = [];
    let k = k0, profit = 0, thru = 0, buy = 0, buyE = 0, sell = 0, sellE = 0;
    for (let t = 0; t < T; t++) {
      const dk = pol[t][k], dE = dk * ds;
      const g = dk > 0 ? -dE / eta : dk < 0 ? -dE * eta : 0;   // + export, − import (MW over 1 h)
      profit += reward(t, dk); thru += Math.abs(dE);
      if (g < 0) { buy += -g * prices[t]; buyE += -g; } else if (g > 0) { sell += g * prices[t]; sellE += g; }
      grid.push(g); k += dk; soc.push(k * ds);
    }
    return { soc, grid, profit, cycles: thru / (2 * E), buyAvg: buyE ? buy / buyE : null, sellAvg: sellE ? sell / sellE : null, feasible: V[k0] > NEG / 2 };
  };

  // Typical lithium-ion (LFP) systems; users should replace these with datasheet / quote values
  B.PRESETS = {
    home: { bE: 0.0135, bP: 0.005, bEta: 90, bDeg: 40, bCapex: 600, bOm: 1, bLife: 12 },
    ci: { bE: 1, bP: 0.5, bEta: 88, bDeg: 25, bCapex: 400, bOm: 1.5, bLife: 15 },
    u1: { bE: 50, bP: 50, bEta: 86, bDeg: 20, bCapex: 350, bOm: 2, bLife: 15 },
    u2: { bE: 100, bP: 50, bEta: 87, bDeg: 15, bCapex: 280, bOm: 2, bLife: 15 },
    u4: { bE: 400, bP: 100, bEta: 86, bDeg: 12, bCapex: 230, bOm: 2, bLife: 20 },
  };

  // hourly delivery periods of the sidebar dates, in site time (used when no forecast has been run)
  const periodHours = () => {
    const { start, end } = A.period();
    const s = A.localToUTC(A.isoDate(start) + 'T00:00'), e = A.localToUTC(A.isoDate(A.addDays(end, 1)) + 'T00:00'), out = [];
    for (let h = s; h < e; h += A.HOUR) out.push(h);
    return out;
  };

  B.run = async () => {
    const d = A.data, srcSel = $('bSrc').value;
    if (!d && srcSel !== 'grid') throw new Error('Charging from your own plant needs a forecast: press "Update forecast" first, or choose "Grid (arbitrage)".');
    const hours = d ? d.hours : periodHours();
    const { lam, src } = await A.market.prices(hours);
    const E = A.num('bE'), P = A.num('bP'), rte = A.clamp(A.num('bEta') / 100, 0.3, 1), s0 = A.clamp(A.num('bS0') / 100, 0, 1), deg = A.num('bDeg');
    if (!(E > 0 && P > 0)) throw new Error('Energy and power must be positive');
    const cap = srcSel === 'grid' ? hours.map(() => Infinity) : d.q[srcSel].p50.map((x) => Math.max(0, x ?? 0));
    const r = B.dp({ prices: lam, E, P, rte, s0, deg, chargeCap: cap });

    // small systems are easier to read in kWh / kW
    const k = E < 1 ? 1000 : 1, uE = k > 1 ? 'kWh' : 'MWh', uP = k > 1 ? 'kW' : 'MW';
    const labels = hours.map((h) => A.fmtTime(h));
    A.chart('cSoc', 'line', [...labels, 'end'], [{ label: 'State of charge', data: r.soc.map((x) => x * k), borderColor: A.series(2), fill: { target: 'origin', above: A.alpha(A.series(2), 0.12) } }],
      { unit: uE, y: { max: E * k } });
    A.chart('cBat', 'bar', labels, [
      { label: 'Discharge (export)', data: r.grid.map((g) => (g > 0 ? g * k : 0)), backgroundColor: A.series(1), barPercentage: 0.9, categoryPercentage: 1, order: 2 },
      { label: 'Charge (import)', data: r.grid.map((g) => (g < 0 ? g * k : 0)), backgroundColor: A.series(0), barPercentage: 0.9, categoryPercentage: 1, order: 2 },
      { type: 'line', label: 'Price', unit: '€/MWh', data: lam, yAxisID: 'y1', borderColor: A.css('--text-secondary'), borderWidth: 1.4, stepped: 'before', order: 1 },
    ], { unit: uP, zero: false, stacked: true,
      scales: { y1: { position: 'right', stacked: false, grid: { display: false }, ticks: { color: A.css('--text-secondary') }, title: { display: true, text: '€/MWh', color: A.css('--text-secondary') } } } });

    const money = (x) => A.fmt(x, Math.abs(x) < 100 ? 2 : 0);
    const kpi = (l, v, u, x) => `<div class="kpi"><div class="l">${l}</div><div class="v">${v}<span class="u">${u}</span></div><div class="r">${x}</div></div>`;
    const days = hours.length / 24;
    $('bKpis').innerHTML =
      kpi('Arbitrage profit', money(r.profit), '€', `${hours.length} h · ${src}`) +
      kpi('Full cycles', A.fmt(r.cycles, 2), '', `${A.fmt(r.cycles / days, 2)} per day`) +
      kpi('Avg. buy price', A.fmt(r.buyAvg), '€/MWh', 'energy-weighted') +
      kpi('Avg. sell price', A.fmt(r.sellAvg), '€/MWh', `spread ${A.fmt((r.sellAvg ?? 0) - (r.buyAvg ?? 0))} €/MWh`);

    // screening business case: the period scaled to one year
    const capex = E * 1000 * A.num('bCapex'), om = capex * A.num('bOm') / 100, life = Math.max(1, A.num('bLife'));
    const annual = r.profit * 365 / days, net = annual - om, cyclesYr = r.cycles * 365 / days;
    const payback = net > 0 ? capex / net : null;
    A.table($('bEcon'), ['Item', 'Value', 'Note'], [
      ['Profit in the selected period', `${money(r.profit)} €`, `${A.fmt(days, 1)} days`],
      ['Annualised profit', `${money(annual)} €/yr`, 'period × 365 / days; seasons differ, so test several periods'],
      ['Investment (capex)', `${money(capex)} €`, `${A.fmt(E * k, k > 1 ? 1 : 0)} ${uE} × ${A.fmt(A.num('bCapex'), 0)} €/kWh`],
      ['Operation & maintenance', `${money(om)} €/yr`, `${A.fmt(A.num('bOm'), 1)} % of capex`],
      ['Net cash flow', `${money(net)} €/yr`, 'annualised profit − O&M'],
      ['Simple payback', payback ? `${A.fmt(payback, 1)} years` : 'never', payback && payback <= life ? 'within the lifetime' : 'longer than the lifetime: not profitable on arbitrage alone'],
      ['Lifetime result (undiscounted)', `${money(net * life - capex)} €`, `${A.fmt(life, 0)} years`],
      ['Cycles per year', A.fmt(cyclesYr, 0), cyclesYr * life > 6000 ? 'above ~6,000 lifetime cycles: expect cell replacement' : 'within typical LFP cycle life'],
    ]);

    const spread = Math.max(...lam) - Math.min(...lam);
    A.status('bStatus', !r.feasible ? 'Infeasible: cannot return to the start SoC with the charging source chosen.'
      : spread < 1 ? 'Prices are flat in this period, so there is nothing to arbitrage. Choose a market or a time-of-use tariff in the sidebar.'
        : `Optimal by backward induction over ${hours.length} stages × 41 SoC levels. End SoC ≥ start SoC enforced.${d ? '' : ' (No forecast needed for grid arbitrage.)'}`, r.feasible ? 'ok' : 'error');
  };

  /* ---------- lecture MDP: battery + two-state Markov price ---------- */
  B.mdp = ({ E, P, lo, hi, plh, phl, gamma }) => {
    const K = Math.max(1, Math.round(E / P));                 // SoC levels 0..K (steps of P)
    const prices = [lo, hi], Ptr = [[1 - plh, plh], [phl, 1 - phl]];
    const states = []; for (let k = 0; k <= K; k++) for (let j = 0; j < 2; j++) states.push([k, j]);
    const sid = (k, j) => k * 2 + j;
    const acts = { charge: 1, idle: 0, discharge: -1 };
    const avail = (k) => Object.keys(acts).filter((a) => k + acts[a] >= 0 && k + acts[a] <= K);
    const R = (k, j, a) => -acts[a] * prices[j] * P;           // charge pays, discharge earns
    const Q = (V, k, j, a) => R(k, j, a) + gamma * (Ptr[j][0] * V[sid(k + acts[a], 0)] + Ptr[j][1] * V[sid(k + acts[a], 1)]);

    // value iteration
    let V = new Array(states.length).fill(0); const deltas = [];
    for (let it = 0; it < 5000; it++) {
      const Vn = states.map(([k, j]) => Math.max(...avail(k).map((a) => Q(V, k, j, a))));
      const dlt = Math.max(...Vn.map((v, i) => Math.abs(v - V[i]))); deltas.push(dlt); V = Vn;
      if (dlt < 1e-6) break;
    }
    const greedy = (V) => states.map(([k, j]) => avail(k).reduce((b, a) => (Q(V, k, j, a) > Q(V, k, j, b) + 1e-9 ? a : b), 'idle'));
    const piVI = greedy(V);

    // policy iteration (exact evaluation: (I − γPπ)V = Rπ)
    let pi = states.map(() => 'idle'), piIters = 0, Vpi = null;
    for (; piIters < 100; piIters++) {
      const n = states.length, M = Array.from({ length: n }, (_, r) => Array(n).fill(0)), b = Array(n).fill(0);
      states.forEach(([k, j], r) => { const a = pi[r], k2 = k + acts[a];
        M[r][r] += 1; M[r][sid(k2, 0)] -= gamma * Ptr[j][0]; M[r][sid(k2, 1)] -= gamma * Ptr[j][1]; b[r] = R(k, j, a); });
      Vpi = A.solve(M, b);
      const newPi = greedy(Vpi);
      if (newPi.every((a, i) => a === pi[i])) break;
      pi = newPi;
    }
    return { K, states, V, piVI, piPI: pi, Vpi, deltas, viIters: deltas.length, piIters: piIters + 1 };
  };

  B.runMdp = () => {
    const p = { E: A.num('mE'), P: A.num('mP'), lo: A.num('mLo'), hi: A.num('mHi'), plh: A.clamp(A.num('mPlh'), 0, 1), phl: A.clamp(A.num('mPhl'), 0, 1), gamma: A.clamp(A.num('mGamma'), 0, 0.999) };
    if (p.P <= 0 || p.E <= 0) throw new Error('Capacity and power must be positive');
    const r = B.mdp(p);
    const tag = (a) => `<span class="tag ${a === 'charge' ? 'ch' : a === 'discharge' ? 'dis' : 'idle'}">${a}</span>`;
    const rows = [];
    for (let k = r.K; k >= 0; k--) {
      const i0 = k * 2, i1 = k * 2 + 1;
      rows.push([`SoC ${A.fmt(k * p.P, 0)} MWh`, `${tag(r.piVI[i0])} V*=${A.fmt(r.V[i0], 0)}`, `${tag(r.piVI[i1])} V*=${A.fmt(r.V[i1], 0)}`]);
    }
    A.table($('mPolicy'), ['State', `Low price (${p.lo})`, `High price (${p.hi})`], rows);
    const agree = r.piVI.every((a, i) => a === r.piPI[i]);
    $('mInfo').textContent = `Value iteration: ${r.viIters} sweeps to |ΔV| < 1e-6. Policy iteration: ${r.piIters} improvement steps. ` +
      (agree ? 'Both give the same optimal policy.' : 'Policies differ only where actions tie.');
    A.chart('cConv', 'line', r.deltas.map((_, i) => i + 1), [{ label: 'max |ΔV|', data: r.deltas, borderColor: A.series(6) }],
      { y: { type: 'logarithmic' }, zero: false, xtitle: 'iteration', digits: 4 });
  };

  B.init = () => {
    $('bRun').addEventListener('click', (e) => A.busy(e.target, B.run));
    $('bPreset').addEventListener('change', () => {
      const p = B.PRESETS[$('bPreset').value]; if (!p) return;
      for (const [id, v] of Object.entries(p)) { $(id).value = v; $(id).dispatchEvent(new Event('change', { bubbles: true })); }
      A.busy($('bRun'), B.run);
    });
    $('mRun').addEventListener('click', (e) => A.busy(e.target, async () => B.runMdp()));
  };
})(window.App);
