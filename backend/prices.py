"""World electricity price collector -> docs/data/prices.json

Downloads hourly wholesale electricity prices from free, openly licensed sources and writes
one compact JSON file that the website reads from its own domain. Running this on the
server side (GitHub Actions) avoids the browser CORS blocks that some APIs apply.

Sources (no API keys):
  energinet  Energi Data Service (Energinet), CC BY 4.0           DK1, DK2, NO2, SE3, SE4, DE-LU
  ec         Energy-Charts (Fraunhofer ISE), only zones whose data is CC BY 4.0 (from SMARD.de)
  elexon     Elexon BMRS Insights, market index price (GB)
  ree        Red Eléctrica (REE) REData, spot market price (Spain)
  nyiso      NYISO day-ahead zonal LBMP (New York, USD)
  aemo       AEMO NEMWEB Public_Prices, 5-minute regional price (Australia, AUD)
  fx         ExchangeRate-API open access endpoint (rates by https://www.exchangerate-api.com)

All prices are stored in EUR/MWh (converted with the day's FX rate) as hourly averages.
Only the standard library is used, so it runs anywhere with Python 3.9+.

    python backend/prices.py            # incremental update (last few days + tomorrow)
    python backend/prices.py --full     # rebuild the whole history window
"""
from __future__ import annotations

import csv
import io
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "data" / "prices.json"
DAYS_BACK = 35          # history kept in the file
RECENT_DAYS = 4         # incremental refresh window
HOUR = 3600
UA = {"User-Agent": "WindSolarStudio-price-collector/1.0 (+https://windsolarstudio.com)"}

# code: name, ISO country, region, source, market type
ZONES = {
    "DE-LU": ("Germany & Luxembourg", "DE", "Europe", "energinet", "Day-ahead"),
    "DK1": ("Denmark West", "DK", "Nordics", "energinet", "Day-ahead"),
    "DK2": ("Denmark East", "DK", "Nordics", "energinet", "Day-ahead"),
    "NO2": ("Norway South-West", "NO", "Nordics", "energinet", "Day-ahead"),
    "SE3": ("Sweden Stockholm", "SE", "Nordics", "energinet", "Day-ahead"),
    "SE4": ("Sweden Malmö", "SE", "Nordics", "energinet", "Day-ahead"),
    "AT": ("Austria", "AT", "Europe", "ec", "Day-ahead"),
    "BE": ("Belgium", "BE", "Europe", "ec", "Day-ahead"),
    "CH": ("Switzerland", "CH", "Europe", "ec", "Day-ahead"),
    "CZ": ("Czechia", "CZ", "Europe", "ec", "Day-ahead"),
    "FR": ("France", "FR", "Europe", "ec", "Day-ahead"),
    "HU": ("Hungary", "HU", "Europe", "ec", "Day-ahead"),
    "IT-North": ("Italy North", "IT", "Europe", "ec", "Day-ahead"),
    "NL": ("Netherlands", "NL", "Europe", "ec", "Day-ahead"),
    "PL": ("Poland", "PL", "Europe", "ec", "Day-ahead"),
    "SI": ("Slovenia", "SI", "Europe", "ec", "Day-ahead"),
    "ES": ("Spain", "ES", "Europe", "ree", "Day-ahead"),
    "GB": ("Great Britain", "GB", "Europe", "elexon", "Spot index"),
    "NY-NYC": ("New York City", "US", "Americas", "nyiso", "Day-ahead"),
    "NY-LONGIL": ("New York Long Island", "US", "Americas", "nyiso", "Day-ahead"),
    "NY-CAPITL": ("New York Capital", "US", "Americas", "nyiso", "Day-ahead"),
    "NY-WEST": ("New York West", "US", "Americas", "nyiso", "Day-ahead"),
    "AU-NSW": ("Australia New South Wales", "AU", "Asia-Pacific", "aemo", "Real-time"),
    "AU-QLD": ("Australia Queensland", "AU", "Asia-Pacific", "aemo", "Real-time"),
    "AU-VIC": ("Australia Victoria", "AU", "Asia-Pacific", "aemo", "Real-time"),
    "AU-SA": ("Australia South", "AU", "Asia-Pacific", "aemo", "Real-time"),
    "AU-TAS": ("Australia Tasmania", "AU", "Asia-Pacific", "aemo", "Real-time"),
}
SOURCES = {
    "energinet": {"name": "Energi Data Service (Energinet)", "url": "https://www.energidataservice.dk/", "license": "CC BY 4.0"},
    "ec": {"name": "Energy-Charts (Fraunhofer ISE) / Bundesnetzagentur | SMARD.de", "url": "https://www.energy-charts.info/", "license": "CC BY 4.0"},
    "ree": {"name": "Red Eléctrica (REE) REData", "url": "https://www.ree.es/en/datos/apidatos", "license": "Free reuse with attribution"},
    "elexon": {"name": "Elexon BMRS (market index)", "url": "https://bmrs.elexon.co.uk/", "license": "BMRS data licence (free)"},
    "nyiso": {"name": "NYISO", "url": "https://www.nyiso.com/energy-market-operational-data", "license": "Public market data"},
    "aemo": {"name": "AEMO NEMWEB", "url": "https://nemweb.com.au/", "license": "AEMO copyright permissions (with attribution)"},
}
FX_CODES = ["USD", "GBP", "AUD", "GHS", "NGN", "ZAR", "KES", "EGP", "MAD", "INR", "CNY", "JPY", "BRL", "CAD", "CHF", "SEK", "NOK", "DKK", "PLN"]
# SMARD.de series numbers (day-ahead price) of the Energy-Charts zones, used as their backup
SMARD = {"AT": 4170, "BE": 4996, "CH": 259, "CZ": 261, "FR": 254, "HU": 262, "IT-North": 255, "NL": 256, "PL": 257, "SI": 260}
CET = ZoneInfo("Europe/Berlin")
NATIVE = {"elexon": "GBP", "nyiso": "USD", "aemo": "AUD"}


# ---------------------------------------------------------------- helpers
def log(*a):
    print(*a, flush=True)


def get(url: str, *, binary=False, tries=4, pause=3.0, timeout=60):
    """GET with retries; backs off on HTTP 429/5xx and on empty bodies."""
    last = None
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
                body = r.read()
            if not body:
                raise ValueError("empty response")
            return body if binary else body.decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            last = e
            if e.code not in (429, 500, 502, 503, 504):
                raise
        except (urllib.error.URLError, TimeoutError, ValueError) as e:
            last = e
        if k < tries - 1:
            time.sleep(pause * (k + 1) * (4 if isinstance(last, urllib.error.HTTPError) and last.code == 429 else 1))
    raise RuntimeError(f"{url[:90]}... failed: {last}")


def hour_floor(ts: float) -> int:
    return int(ts // HOUR * HOUR)


class Acc:
    """Accumulates sub-hourly prices into hourly means per zone."""

    def __init__(self):
        self.d: dict[str, dict[int, list[float]]] = {}

    def add(self, zone: str, ts: float, value):
        if value is None:
            return
        try:
            v = float(value)
        except (TypeError, ValueError):
            return
        b = self.d.setdefault(zone, {}).setdefault(hour_floor(ts), [0.0, 0])
        b[0] += v
        b[1] += 1

    def hourly(self, zone: str) -> dict[int, float]:
        return {h: s / n for h, (s, n) in self.d.get(zone, {}).items() if n}


def us_eastern_offset(d: datetime) -> int:
    """UTC offset in hours for US Eastern local time d (naive). DST: 2nd Sun Mar – 1st Sun Nov."""
    y = d.year
    mar = datetime(y, 3, 8)
    dst_start = mar + timedelta(days=(6 - mar.weekday()) % 7, hours=2)
    nov = datetime(y, 11, 1)
    dst_end = nov + timedelta(days=(6 - nov.weekday()) % 7, hours=2)
    return -4 if dst_start <= d < dst_end else -5


# ---------------------------------------------------------------- sources
def fetch_energinet(acc: Acc, start: date, end: date):
    areas = {"DK1": "DK1", "DK2": "DK2", "NO2": "NO2", "SE3": "SE3", "SE4": "SE4", "DE": "DE-LU"}
    q = urllib.parse.urlencode({
        "start": f"{start.isoformat()}T00:00", "end": f"{(end + timedelta(days=1)).isoformat()}T00:00",
        "filter": json.dumps({"PriceArea": list(areas)}), "sort": "TimeUTC asc", "limit": 0,
    })
    recs = json.loads(get(f"https://api.energidataservice.dk/dataset/DayAheadPrices?{q}")).get("records", [])
    for r in recs:
        z = areas.get(r.get("PriceArea"))
        if z and r.get("DayAheadPriceEUR") is not None:
            ts = datetime.fromisoformat(r["TimeUTC"]).replace(tzinfo=timezone.utc).timestamp()
            acc.add(z, ts, r["DayAheadPriceEUR"])
    return len(recs)


def fetch_energy_charts(acc: Acc, start: date, end: date, zones: list[str]):
    """One request per zone. After two failed zones stop asking, instead of retrying every
    zone until the job's time limit (as on 2026-12-26).
    fill_from_smard then supplies the zones that were not fetched."""
    got, skipped, failed = 0, [], {}
    for z in zones:
        if len(failed) == 2:
            break
        url = f"https://api.energy-charts.info/price?bzn={urllib.parse.quote(z)}&start={start.isoformat()}&end={end.isoformat()}"
        try:
            d = json.loads(get(url, pause=6.0, tries=3, timeout=40))
        except Exception as e:  # noqa: BLE001 - one zone failing must not stop the rest
            log(f"  ec {z}: {e}")
            failed[z] = str(e)
            time.sleep(6)
            continue
        lic = d.get("license_info", "")
        if not lic.startswith("CC BY"):
            log(f"  ec {z}: skipped, licence does not allow redistribution ({lic[:60]})")
            skipped.append(z)
        else:
            for ts, p in zip(d.get("unix_seconds", []), d.get("price", [])):
                acc.add(z, ts, p)
            got += 1
        time.sleep(4)   # the API rate-limits bursts
    if failed and not got:
        raise RuntimeError(f"no zone could be downloaded: {next(iter(failed.values()))}")
    return got, skipped + list(failed)


def day_ahead_end(now: datetime) -> tuple[int, int]:
    """End (UTC seconds) of today and of the last day whose day-ahead prices should be out.
    Prices for tomorrow are published around 13:00 Central European time."""
    d = now.astimezone(CET).date()
    end = lambda n: int(datetime.combine(d + timedelta(days=n), datetime.min.time(), CET).timestamp())
    return end(1), end(2 if now.astimezone(CET).hour >= 15 else 1)


def fill_from_smard(acc: Acc, zones: list[str], have: dict[str, set[int]], start: int, end: int) -> tuple[dict, dict]:
    """Backup for Energy-Charts: SMARD.de (Bundesnetzagentur) has the same prices, one file
    per week. Only hours that are missing are filled, so a stored price is never changed.
    Without missing hours nothing is requested. Returns ({zone: hours filled}, {zone: error})."""
    base, filled, failed, in_a_row = "https://www.smard.de/app/chart_data", {}, {}, 0
    for z in zones:
        missing = {h for h in range(start, end, HOUR) if h not in have[z]}
        if not missing:
            continue
        if in_a_row == 2:              # SMARD is down as well: do not wait for every zone
            failed[z] = "not asked, SMARD.de is not answering"
            continue
        f, n = SMARD[z], 0
        try:
            weeks = json.loads(get(f"{base}/{f}/DE/index_hour.json", tries=2, timeout=20))["timestamps"]
            for i, w in enumerate(weeks):
                until = weeks[i + 1] if i + 1 < len(weeks) else w + 8 * 86400_000
                if not any(w <= h * 1000 < until for h in missing):
                    continue
                for ms, p in json.loads(get(f"{base}/{f}/DE/{f}_DE_hour_{w}.json", tries=2, timeout=20))["series"]:
                    if p is not None and ms // 1000 in missing:
                        acc.add(z, ms // 1000, p)
                        missing.discard(ms // 1000)
                        n += 1
            in_a_row = 0
        except Exception as e:  # noqa: BLE001 - one zone failing must not stop the rest
            log(f"  smard {z}: {e}")
            failed[z] = str(e)
            in_a_row += 1
        if n:
            filled[z] = n
    return filled, failed


def fetch_ree(acc: Acc, start: date, end: date):
    n, s = 0, start
    while s <= end:
        e = min(end, s + timedelta(days=13))
        q = urllib.parse.urlencode({"start_date": f"{s.isoformat()}T00:00", "end_date": f"{e.isoformat()}T23:59", "time_trunc": "hour"})
        d = json.loads(get(f"https://apidatos.ree.es/en/datos/mercados/precios-mercados-tiempo-real?{q}"))
        for inc in d.get("included", []):
            if "spot" not in (inc.get("attributes", {}).get("title", "") + inc.get("type", "")).lower():
                continue
            for v in inc["attributes"]["values"]:
                acc.add("ES", datetime.fromisoformat(v["datetime"]).timestamp(), v["value"])
                n += 1
        s = e + timedelta(days=1)
        time.sleep(1)
    return n


def fetch_elexon(acc: Acc, start: date, end: date, gbp_per_eur: float):
    n, s = 0, start
    while s <= end:
        e = min(end, s + timedelta(days=6))
        q = urllib.parse.urlencode({"from": f"{s.isoformat()}T00:00Z", "to": f"{(e + timedelta(days=1)).isoformat()}T00:00Z", "dataProviders": "APXMIDP"})
        d = json.loads(get(f"https://data.elexon.co.uk/bmrs/api/v1/balancing/pricing/market-index?{q}"))
        for r in d.get("data", []):
            # the index reports 0 with zero volume when there was no trade: skip those
            if r.get("price") is None or not r.get("volume"):
                continue
            ts = datetime.fromisoformat(r["startTime"].replace("Z", "+00:00")).timestamp()
            acc.add("GB", ts, float(r["price"]) / gbp_per_eur)
            n += 1
        s = e + timedelta(days=1)
        time.sleep(0.5)
    return n


def fetch_nyiso(acc: Acc, start: date, end: date, usd_per_eur: float):
    names = {"N.Y.C.": "NY-NYC", "LONGIL": "NY-LONGIL", "CAPITL": "NY-CAPITL", "WEST": "NY-WEST"}
    base = "https://mis.nyiso.com/public/csv/damlbmp"
    n, covered = 0, set()

    def parse(text: str):
        nonlocal n
        for r in csv.DictReader(io.StringIO(text)):
            z = names.get(r.get("Name"))
            if not z:
                continue
            local = datetime.strptime(r["Time Stamp"], "%m/%d/%Y %H:%M")
            ts = (local - timedelta(hours=us_eastern_offset(local))).replace(tzinfo=timezone.utc).timestamp()
            acc.add(z, ts, float(r["LBMP ($/MWHr)"]) / usd_per_eur)
            covered.add(local.date())
            n += 1

    # older days live only in the monthly archive; the archive of the current month may lag
    month = start.replace(day=1)
    while month <= end:
        try:
            z = zipfile.ZipFile(io.BytesIO(get(f"{base}/{month:%Y%m%d}damlbmp_zone_csv.zip", binary=True, tries=2)))
            for name in z.namelist():
                parse(z.read(name).decode("utf-8", "replace"))
        except Exception as e:  # noqa: BLE001
            log(f"  nyiso archive {month:%Y-%m}: {e}")
        month = (month + timedelta(days=32)).replace(day=1)
    d = start
    while d <= end:
        if d not in covered:
            try:
                parse(get(f"{base}/{d:%Y%m%d}damlbmp_zone.csv", tries=2))
            except Exception as e:  # noqa: BLE001 - tomorrow is often not published yet
                if d < date.today():
                    log(f"  nyiso {d}: {e}")
            time.sleep(0.3)
        d += timedelta(days=1)
    return n


def fetch_aemo(acc: Acc, start: date, end: date, aud_per_eur: float):
    regions = {"NSW1": "AU-NSW", "QLD1": "AU-QLD", "VIC1": "AU-VIC", "SA1": "AU-SA", "TAS1": "AU-TAS"}
    base = "https://nemweb.com.au"
    listing = get(f"{base}/Reports/Current/Public_Prices/")
    # one zip per market day; if a day was republished, the last (newest) link wins
    paths = {day: p for p, day in re.findall(r'(/Reports/[^"<>]*?PUBLIC_PRICES_(\d{8})\d{4}_\d+\.zip)', listing, flags=re.I)}
    if not paths:
        raise RuntimeError("no PUBLIC_PRICES files found in the NEMWEB listing (layout changed?)")
    n = 0
    for day in sorted(paths):
        dd = datetime.strptime(day, "%Y%m%d").date()
        if not (start - timedelta(days=1) <= dd <= end):
            continue
        z = zipfile.ZipFile(io.BytesIO(get(base + paths[day], binary=True)))
        for name in z.namelist():
            for row in csv.reader(io.StringIO(z.read(name).decode("utf-8", "replace"))):
                # D,DREGION,,2,SETTLEMENTDATE,RUNNO,REGIONID,INTERVENTION,RRP,...
                if len(row) < 9 or row[0] != "D" or row[1] != "DREGION" or row[7] != "0":
                    continue
                zone = regions.get(row[6])
                if not zone:
                    continue
                # NEM time = AEST (UTC+10, no DST); SETTLEMENTDATE is the END of the 5-min interval
                t_end = datetime.strptime(row[4], "%Y/%m/%d %H:%M:%S").replace(tzinfo=timezone(timedelta(hours=10)))
                acc.add(zone, t_end.timestamp() - 300, float(row[8]) / aud_per_eur)
                n += 1
        time.sleep(0.5)
    return n


def fetch_fx() -> dict:
    d = json.loads(get("https://open.er-api.com/v6/latest/EUR"))
    rates = d.get("rates", {})
    return {"base": "EUR", "updated": d.get("time_last_update_utc"), "source": "Rates by ExchangeRate-API (exchangerate-api.com)",
            "rates": {c: rates[c] for c in FX_CODES if c in rates}}


# ---------------------------------------------------------------- main
def main(full: bool = False):
    today = datetime.now(timezone.utc).date()
    cutoff = today - timedelta(days=DAYS_BACK)
    old = {}
    if OUT.exists():
        try:
            old = json.loads(OUT.read_text(encoding="utf-8"))
        except ValueError:
            old = {}
    old_zones = old.get("zones", {})

    def window(src: str) -> tuple[date, date]:
        have = [z for z, meta in ZONES.items() if meta[3] == src and z in old_zones]
        start = cutoff if (full or not have) else max(cutoff, today - timedelta(days=RECENT_DAYS))
        return start, today + timedelta(days=1)

    try:
        fx = fetch_fx()
    except Exception as e:  # noqa: BLE001
        log("fx failed, using previous rates:", e)
        fx = old.get("fx") or {"base": "EUR", "rates": {"USD": 1.08, "GBP": 0.85, "AUD": 1.65}, "source": "fallback"}
    r = fx["rates"]

    acc, status = Acc(), {}
    ec_zones = [z for z, m in ZONES.items() if m[3] == "ec"]
    jobs = {
        "energinet": lambda s, e: fetch_energinet(acc, s, e),
        "ec": lambda s, e: fetch_energy_charts(acc, s, e, ec_zones),
        "ree": lambda s, e: fetch_ree(acc, s, e),
        "elexon": lambda s, e: fetch_elexon(acc, s, e, r.get("GBP", 0.85)),
        "nyiso": lambda s, e: fetch_nyiso(acc, s, e, r.get("USD", 1.08)),
        "aemo": lambda s, e: fetch_aemo(acc, s, e, r.get("AUD", 1.65)),
    }
    for src, job in jobs.items():
        s, e = window(src)
        log(f"{src}: {s} -> {e}")
        try:
            res = job(s, e)
            status[src] = {"ok": True, "checked_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")}
            log(f"  ok ({res})")
        except Exception as ex:  # noqa: BLE001 - keep the old data for a failing source
            status[src] = {"ok": False, "error": str(ex)[:200], "checked_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")}
            log(f"  FAILED: {ex}")
        status[src]["last_ok_utc"] = status[src]["checked_utc"] if status[src]["ok"] else old.get("status", {}).get(src, {}).get("last_ok_utc")

    # Energy-Charts zones: fill what is still missing from SMARD.de
    t_min = int(datetime.combine(cutoff, datetime.min.time(), timezone.utc).timestamp())
    today_end, wanted_end = day_ahead_end(datetime.now(timezone.utc))
    have = {}
    for z in ec_zones:
        oz = old_zones.get(z, {"t0": 0, "v": []})
        have[z] = {oz["t0"] + i * HOUR for i, v in enumerate(oz["v"]) if v is not None} | set(acc.hourly(z))
    filled, failed = fill_from_smard(acc, ec_zones, have, t_min, wanted_end)
    if filled or failed:
        log(f"smard backup: filled {filled or 'nothing'}" + (f", failed {list(failed)}" if failed else ""))
    st, st_old = status["ec"], old.get("status", {}).get("ec", {})
    behind = [z for z in ec_zones if today_end - HOUR not in have[z] | set(acc.hourly(z))]
    if behind:                         # neither source has today's prices: say so on the site
        why = st.get("error") or next(iter(failed.values()), "not published yet")
        st.update(ok=False, error=f"no prices for today in {', '.join(behind)}: {why}"[:200],
                  last_ok_utc=st_old.get("last_ok_utc"))
    elif not st["ok"] and (filled or st_old.get("backup")):   # failed, but SMARD.de keeps it up to date
        log(f"  Energy-Charts failed, SMARD.de covers it: {st.pop('error')}")
        st.update(ok=True, last_ok_utc=st["checked_utc"], backup="SMARD.de")
    elif filled:
        st["backup"] = "SMARD.de"

    # merge with old data (new values win), trim to the window
    zones_out = {}
    for z, (name, cc, region, src, market) in ZONES.items():
        merged: dict[int, float] = {}
        oz = old_zones.get(z)
        if oz:
            for i, v in enumerate(oz.get("v", [])):
                if v is not None:
                    merged[oz["t0"] + i * HOUR] = v
        merged.update(acc.hourly(z))
        merged = {h: v for h, v in merged.items() if h >= t_min}
        if not merged:
            continue
        t0, t1 = min(merged), max(merged)
        zones_out[z] = {"name": name, "cc": cc, "region": region, "market": market, "src": src, "cur": NATIVE.get(src, "EUR"),
                        "t0": t0, "v": [None if (h not in merged) else round(merged[h], 2) for h in range(t0, t1 + HOUR, HOUR)]}

    if not zones_out:
        log("No price data at all - keeping the old file.")
        return 1
    out = {
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
        "unit": "EUR/MWh", "step_s": HOUR,
        "note": "Hourly averages. Non-EUR markets converted to EUR at the day's rate. Indicative only.",
        "fx": fx, "sources": SOURCES, "status": status, "zones": zones_out,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    log(f"wrote {OUT.relative_to(ROOT)}: {len(zones_out)} zones, {OUT.stat().st_size // 1024} kB")
    return 0


if __name__ == "__main__":
    sys.exit(main(full="--full" in sys.argv))
