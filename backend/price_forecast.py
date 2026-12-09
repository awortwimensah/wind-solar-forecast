"""Daily electricity price forecast -> docs/data/price_forecast.json

A small, transparent statistical model per market:

    daily average price = a + b * wind index + c * temperature + d * Saturday + e * Sunday/holiday

It is refitted on every run with ordinary least squares on the last 28 days. The inputs are
weather forecasts from Open-Meteo (ECMWF IFS 0.25 degree): 100 m wind speed at the main
wind-farm areas, turned into a 0-100 "wind index" with a generic turbine curve, and 2 m
temperature in the market's main cities.

Honest accuracy numbers:
  * back-test: once a day the model is re-run for each of the past ~5 weeks with the weather
    forecasts that were available at the time (Open-Meteo previous-runs API). This gives the
    typical error for 1-7 days ahead, the 80 % range and the comparison with a naive guess
    ("the price stays where it is today"). A market is only shown when the model clearly beats
    that naive guess.
  * live record: every published forecast is stored, so the website can compare it with the
    real price once the day has passed.

Only the standard library is used.

    python backend/price_forecast.py           # normal run, after backend/prices.py
    python backend/price_forecast.py --seed    # one-off: also download ~10 weeks of older prices
"""
from __future__ import annotations

import json
import sys
import urllib.parse
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))
from prices import get, log  # noqa: E402  (shared HTTP helper with retries)

ROOT = Path(__file__).resolve().parents[1]
PRICES = ROOT / "docs" / "data" / "prices.json"
OUT = ROOT / "docs" / "data" / "price_forecast.json"

LEADS = 7            # forecast up to 7 days ahead
TRAIN_DAYS = 28      # rolling training window
MIN_TRAIN = 21       # fewer days than this: no forecast
KEEP_DAYS = 60       # actual prices and forecast history kept in the file
MIN_SKILL = 0.10     # show a market only if it beats the naive guess by 10 % (leads 1-3)
MIN_BT = 8           # back-test cases needed per lead before its statistics are used
WEATHER_MODEL = "ecmwf_ifs025"

# Weather points: wind-farm areas (w_*) and cities (temperature)
PTS = {
    "w_german_bight": (54.3, 6.5), "w_schleswig": (54.4, 9.3), "w_lower_saxony": (52.9, 8.0), "w_brandenburg": (52.6, 13.4),
    "w_jutland": (56.0, 8.5), "w_nl_offshore": (52.8, 4.3), "w_baltic": (54.6, 13.8), "w_n_poland": (54.0, 17.0),
    "w_dogger": (54.8, 1.8), "w_scotland": (56.5, -3.5),
    "w_hornsea": (53.9, 1.6), "w_moray": (58.2, -3.0), "w_irish_sea": (53.8, -3.6), "w_east_anglia": (52.3, 2.3),
    "w_galicia": (43.0, -8.0), "w_aragon": (41.6, -1.0), "w_castilla": (41.8, -4.5), "w_navarra": (42.7, -1.6),
    "w_cadiz": (36.2, -5.6), "w_la_mancha": (39.5, -2.5),
    "Berlin": (52.52, 13.40), "Hamburg": (53.55, 9.99), "Munich": (48.14, 11.58), "Cologne": (50.94, 6.96),
    "Frankfurt": (50.11, 8.68), "Stuttgart": (48.78, 9.18), "Amsterdam": (52.37, 4.90), "Brussels": (50.85, 4.35),
    "Paris": (48.86, 2.35), "Lyon": (45.76, 4.84), "Vienna": (48.21, 16.37), "Zurich": (47.38, 8.54),
    "Prague": (50.08, 14.44), "Warsaw": (52.23, 21.01), "Budapest": (47.50, 19.04), "Ljubljana": (46.06, 14.51),
    "Milan": (45.46, 9.19), "Aarhus": (56.16, 10.20), "Copenhagen": (55.68, 12.57), "Stockholm": (59.33, 18.07),
    "Malmo": (55.60, 13.00), "Stavanger": (58.97, 5.73), "London": (51.51, -0.13), "Manchester": (53.48, -2.24),
    "Madrid": (40.42, -3.70), "Barcelona": (41.39, 2.17),
}
WIND_SETS = {
    "nw": ["w_german_bight", "w_schleswig", "w_lower_saxony", "w_brandenburg", "w_jutland", "w_nl_offshore",
           "w_baltic", "w_n_poland", "w_dogger", "w_scotland"],
    "gb": ["w_dogger", "w_hornsea", "w_scotland", "w_moray", "w_irish_sea", "w_east_anglia"],
    "es": ["w_galicia", "w_aragon", "w_castilla", "w_navarra", "w_cadiz", "w_la_mancha"],
}
WIND_LABEL = {"nw": "North Sea & Baltic (10 areas)", "gb": "Great Britain (6 areas)", "es": "Spain (6 areas)"}
# market: wind set, temperature cities
ZONES = {
    "DE-LU": ("nw", ["Berlin", "Hamburg", "Munich", "Cologne", "Frankfurt", "Stuttgart"]),
    "NL": ("nw", ["Amsterdam"]), "BE": ("nw", ["Brussels"]), "FR": ("nw", ["Paris", "Lyon"]),
    "AT": ("nw", ["Vienna"]), "CH": ("nw", ["Zurich"]), "CZ": ("nw", ["Prague"]), "PL": ("nw", ["Warsaw"]),
    "HU": ("nw", ["Budapest"]), "SI": ("nw", ["Ljubljana"]), "IT-North": ("nw", ["Milan"]),
    "DK1": ("nw", ["Aarhus"]), "DK2": ("nw", ["Copenhagen"]), "SE3": ("nw", ["Stockholm"]),
    "SE4": ("nw", ["Malmo"]), "NO2": ("nw", ["Stavanger"]),
    "GB": ("gb", ["London", "Manchester"]), "ES": ("es", ["Madrid", "Barcelona"]),
}
TZ = {"GB": "Europe/London"}          # same day boundaries as the website (public.js WS.tzOf)


def tz_of(code: str) -> ZoneInfo:
    return ZoneInfo(TZ.get(code, "Europe/Berlin"))


# ---------------------------------------------------------------- calendar
def easter(y: int) -> date:
    a, b, c = y % 19, y // 100, y % 100
    d, e = b // 4, b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    return date(y, month, (h + l - 7 * m + 114) % 31 + 1)


def day_type(d: date) -> int:
    """0 working day, 1 Saturday-like, 2 Sunday-like (Sundays and the main Europe-wide holidays)."""
    e = easter(d.year)
    if d.weekday() == 6 or (d.month, d.day) in {(1, 1), (5, 1), (12, 25), (12, 26)} or \
            d in {e - timedelta(2), e + timedelta(1), e + timedelta(39), e + timedelta(50)}:
        return 2
    if d.weekday() == 5 or (d.month, d.day) in {(12, 24), (12, 31)} or (d.month == 12 and 27 <= d.day <= 30):
        return 1
    return 0


# ---------------------------------------------------------------- maths (no numpy)
def solve(a: list[list[float]], b: list[float]) -> list[float]:
    n = len(b)
    m = [row[:] + [b[i]] for i, row in enumerate(a)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(m[r][c]))
        m[c], m[p] = m[p], m[c]
        if abs(m[c][c]) < 1e-12:
            raise ValueError("singular")
        for r in range(n):
            if r != c:
                f = m[r][c] / m[c][c]
                m[r] = [x - f * y for x, y in zip(m[r], m[c])]
    return [m[i][n] / m[i][i] for i in range(n)]


def ols(rows: list[list[float]], y: list[float], ridge: float = 1e-3) -> list[float]:
    k = len(rows[0])
    xtx = [[sum(r[i] * r[j] for r in rows) + (ridge if i == j and i else 0) for j in range(k)] for i in range(k)]
    xty = [sum(r[i] * v for r, v in zip(rows, y)) for i in range(k)]
    return solve(xtx, xty)


def pct(xs: list[float], q: float) -> float:
    s = sorted(xs)
    if not s:
        return float("nan")
    i = (len(s) - 1) * q / 100
    lo = int(i)
    return s[lo] + (s[min(lo + 1, len(s) - 1)] - s[lo]) * (i - lo)


def mean(xs):
    xs = [x for x in xs if x is not None]
    return sum(xs) / len(xs) if xs else None


def wind_cf(v):
    """Generic turbine: cut-in 3 m/s, rated 12 m/s, cut-out 25 m/s."""
    if v is None:
        return None
    if v < 3 or v > 25:
        return 0.0
    return 1.0 if v >= 12 else (v ** 3 - 27) / (12 ** 3 - 27)


def features(d: date, w: float, t: float) -> list[float]:
    k = day_type(d)
    return [1.0, w, t, 1.0 if k == 1 else 0.0, 1.0 if k == 2 else 0.0]


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


# ---------------------------------------------------------------- data
def fetch_weather(previous: bool) -> dict:
    names = list(PTS)
    if previous:
        hourly = [f"{v}_previous_day{k}" for v in ("wind_speed_100m", "temperature_2m") for k in range(1, LEADS + 1)]
        base, extra = "https://previous-runs-api.open-meteo.com/v1/forecast", {"past_days": 62, "forecast_days": 1}
    else:
        hourly = ["wind_speed_100m", "temperature_2m"]
        base, extra = "https://api.open-meteo.com/v1/forecast", {"past_days": 62, "forecast_days": LEADS + 2}
    q = urllib.parse.urlencode({
        "latitude": ",".join(str(PTS[n][0]) for n in names), "longitude": ",".join(str(PTS[n][1]) for n in names),
        "hourly": ",".join(hourly), "wind_speed_unit": "ms", "timezone": "GMT", "models": WEATHER_MODEL, **extra})
    data = json.loads(get(f"{base}?{q}"))
    if isinstance(data, dict):
        data = [data]
    out = {}
    for n, loc in zip(names, data):
        h = loc["hourly"]
        ts = [int(datetime.fromisoformat(t).replace(tzinfo=timezone.utc).timestamp()) for t in h["time"]]
        out[n] = {"t": ts, **{k: v for k, v in h.items() if k != "time"}}
    return out


def daily_weather(wx: dict, code: str, wkey: str, tkey: str) -> dict[date, tuple[float, float]]:
    """Daily wind index (0-100) and mean temperature for one market, in its local days."""
    wset, cities = ZONES[code]
    tz = tz_of(code)
    ts = wx[cities[0]]["t"]
    acc: dict[date, list[list[float]]] = {}
    for i, t in enumerate(ts):
        w = mean([wind_cf(wx[n][wkey][i]) for n in WIND_SETS[wset]])
        tc = mean([wx[n][tkey][i] for n in cities])
        if w is None or tc is None:
            continue
        d = datetime.fromtimestamp(t, tz).date()
        acc.setdefault(d, [[], []])
        acc[d][0].append(w)
        acc[d][1].append(tc)
    return {d: (100 * mean(a), mean(b)) for d, (a, b) in acc.items() if len(a) >= 20}


def daily_prices(z: dict, tz: ZoneInfo) -> dict[date, float]:
    acc: dict[date, list[float]] = {}
    for i, v in enumerate(z["v"]):
        if v is not None:
            acc.setdefault(datetime.fromtimestamp(z["t0"] + i * 3600, tz).date(), []).append(v)
    return {d: mean(v) for d, v in acc.items() if len(v) >= 20}


def seed_history(prices_file: dict) -> dict[str, dict[date, float]]:
    """One-off: older daily prices than prices.json holds, from the same sources."""
    import prices as P
    today = datetime.now(timezone.utc).date()
    start, end = today - timedelta(days=KEEP_DAYS + 12), today - timedelta(days=30)
    acc = P.Acc()
    ec = [z for z in ZONES if P.ZONES[z][3] == "ec"]
    gbp = prices_file.get("fx", {}).get("rates", {}).get("GBP", 0.85)
    for name, job in [("energinet", lambda: P.fetch_energinet(acc, start, end)),
                      ("ec", lambda: P.fetch_energy_charts(acc, start, end, ec)),
                      ("ree", lambda: P.fetch_ree(acc, start, end)),
                      ("elexon", lambda: P.fetch_elexon(acc, start, end, gbp))]:
        log(f"seed {name}: {start} -> {end}")
        try:
            job()
        except Exception as e:  # noqa: BLE001
            log(f"  failed: {e}")
    out = {}
    for code in ZONES:
        hourly = acc.hourly(code)
        if not hourly:
            continue
        t0 = min(hourly)
        z = {"t0": t0, "v": [hourly.get(h) for h in range(t0, max(hourly) + 3600, 3600)]}
        out[code] = daily_prices(z, tz_of(code))
    return out


# ---------------------------------------------------------------- model
def fit(actual: dict[date, float], obs: dict, upto: date):
    days = [d for d in sorted(actual) if d <= upto and d in obs][-TRAIN_DAYS:]
    if len(days) < MIN_TRAIN:
        return None
    rows = [features(d, *obs[d]) for d in days]
    y = [actual[d] for d in days]
    b = ols(rows, y)
    res = [v - dot(r, b) for r, v in zip(rows, y)]
    ym = mean(y)
    r2 = 1 - sum(e * e for e in res) / max(1e-9, sum((v - ym) ** 2 for v in y))
    return {"b": b, "days": days, "r2": r2, "rmse": (sum(e * e for e in res) / len(res)) ** 0.5}


def backtest(actual: dict[date, float], obs: dict, prev: dict[int, dict], last: date):
    errs = {k: [] for k in range(1, LEADS + 1)}
    naive = {k: [] for k in range(1, LEADS + 1)}
    preds: dict[str, dict[str, int]] = {}
    for i in sorted(actual):
        if i >= last:
            break
        m = fit(actual, obs, i)
        if not m:
            continue
        for k in range(1, LEADS + 1):
            t = i + timedelta(days=k)
            if t not in actual or t not in prev[k]:
                continue
            p = dot(features(t, *prev[k][t]), m["b"])
            errs[k].append(actual[t] - p)
            naive[k].append(actual[t] - actual[i])
            preds.setdefault(t.isoformat(), {})[str(k)] = round(p)
    by = {}
    for k in errs:
        e, nv = errs[k], naive[k]
        if not e:
            continue
        by[str(k)] = {"n": len(e), "mae": round(mean([abs(x) for x in e]), 1), "naive": round(mean([abs(x) for x in nv]), 1),
                      "med": round(pct(e, 50), 1), "p10": round(pct(e, 10), 1), "p90": round(pct(e, 90), 1)}
    return by, preds


# ---------------------------------------------------------------- main
def main(seed: bool = False) -> int:
    if not PRICES.exists():
        log("no prices.json - run backend/prices.py first")
        return 0
    pf = json.loads(PRICES.read_text(encoding="utf-8"))
    old = {}
    if OUT.exists():
        try:
            old = json.loads(OUT.read_text(encoding="utf-8"))
        except ValueError:
            old = {}
    now = datetime.now(timezone.utc)
    stamp = now.strftime("%Y-%m-%dT%H:%MZ")

    try:
        wx = fetch_weather(previous=False)
    except Exception as e:  # noqa: BLE001 - keep yesterday's file rather than break the site
        log("weather download failed, keeping the old forecast:", e)
        return 0
    # the back-test only needs refreshing once a day
    bt_day = now.date().isoformat()
    redo_bt = old.get("bt_day") != bt_day or seed
    prev_wx = None
    if redo_bt:
        try:
            prev_wx = fetch_weather(previous=True)
        except Exception as e:  # noqa: BLE001
            log("previous-runs download failed, reusing the last back-test:", e)
            redo_bt = False

    seeded = seed_history(pf) if seed else {}
    zones_out = {}
    for code, (wset, cities) in ZONES.items():
        z = pf["zones"].get(code)
        if not z:
            continue
        tz = tz_of(code)
        oz = old.get("zones", {}).get(code, {})
        today = now.astimezone(tz).date()
        cutoff = today - timedelta(days=KEEP_DAYS)

        actual = {date.fromisoformat(d): v for d, v in oz.get("actual", {}).items()}
        actual.update(seeded.get(code, {}))
        actual.update(daily_prices(z, tz))
        actual = {d: v for d, v in actual.items() if d >= cutoff}
        if not actual:
            continue
        last = max(actual)
        obs = daily_weather(wx, code, "wind_speed_100m", "temperature_2m")

        zo = {"name": z["name"], "tz": str(tz.key), "wind": WIND_LABEL[wset], "cities": cities, "issued": today.isoformat(),
              "last_actual": last.isoformat(), "actual": {d.isoformat(): round(v, 1) for d, v in sorted(actual.items())}}

        if redo_bt and prev_wx:
            prev = {k: daily_weather(prev_wx, code, f"wind_speed_100m_previous_day{k}", f"temperature_2m_previous_day{k}")
                    for k in range(1, LEADS + 1)}
            by, bpred = backtest(actual, obs, prev, last)
            zo["bt"] = {"day": bt_day, "by_lead": by, "pred": bpred}
        else:
            zo["bt"] = oz.get("bt", {"by_lead": {}, "pred": {}})
        by = zo["bt"]["by_lead"]

        # skill against the naive guess, leads 1-3
        use = [by[str(k)] for k in (1, 2, 3) if str(k) in by and by[str(k)]["n"] >= MIN_BT]
        skill = 1 - sum(s["mae"] for s in use) / sum(s["naive"] for s in use) if use else None
        zo["skill"] = round(skill, 3) if skill is not None else None
        zo["shown"] = skill is not None and skill >= MIN_SKILL
        if skill is None:
            zo["note"] = "Not enough history yet to test the model."
        elif not zo["shown"]:
            zo["note"] = "Hidden: in testing, the model was not clearly better than assuming prices stay where they are."

        m = fit(actual, obs, last)
        hist = {d: v for d, v in oz.get("hist", {}).items() if date.fromisoformat(d) >= cutoff}
        fc = []
        if m:
            zo["model"] = {"const": round(m["b"][0], 1), "wind": round(m["b"][1], 2), "temp": round(m["b"][2], 2),
                           "sat": round(m["b"][3], 1), "sun": round(m["b"][4], 1), "r2": round(m["r2"], 2),
                           "train": [m["days"][0].isoformat(), m["days"][-1].isoformat(), len(m["days"])]}
            for k in range(1, LEADS + 1):
                t = today + timedelta(days=k)
                if t <= last or t not in obs:
                    continue
                raw = dot(features(t, *obs[t]), m["b"])
                s = by.get(str(k))
                if s and s["n"] >= MIN_BT:
                    p, lo, hi = raw + s["med"], raw + s["p10"], raw + s["p90"]
                else:
                    p, lo, hi = raw, raw - 1.9 * m["rmse"], raw + 1.9 * m["rmse"]
                w, tc = obs[t]
                fc.append({"d": t.isoformat(), "lead": k, "p": round(p), "lo": round(lo), "hi": round(hi),
                           "w": round(w), "t": round(tc, 1), "type": day_type(t)})
                hist.setdefault(t.isoformat(), {})[str(k)] = [round(p), round(lo), round(hi)]
        zo["fc"] = fc
        zo["hist"] = dict(sorted(hist.items()))
        # recent and coming weather for context
        zo["wx"] = {d.isoformat(): [round(w), round(t, 1)] for d, (w, t) in sorted(obs.items()) if d >= today - timedelta(days=21)}
        zones_out[code] = zo
        log(f"{code:9} last {last}  skill {zo['skill']}  shown {zo['shown']}  " +
            " ".join(f"{f['d'][5:]}:{f['p']}" for f in fc))

    out = {
        "generated_utc": stamp, "unit": "EUR/MWh", "bt_day": bt_day if redo_bt else old.get("bt_day"),
        "method": {"train_days": TRAIN_DAYS, "leads": LEADS, "range": "10th-90th percentile of back-test errors (80 %)",
                   "weather": f"Open-Meteo, {WEATHER_MODEL}", "min_skill": MIN_SKILL,
                   "formula": "price = a + b*wind index + c*temperature + d*Saturday + e*Sunday/holiday"},
        "zones": zones_out,
    }
    OUT.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    shown = sum(1 for z in zones_out.values() if z["shown"])
    log(f"wrote {OUT.relative_to(ROOT)}: {len(zones_out)} markets, {shown} shown, {OUT.stat().st_size // 1024} kB")
    return 0


if __name__ == "__main__":
    sys.exit(main(seed="--seed" in sys.argv))
