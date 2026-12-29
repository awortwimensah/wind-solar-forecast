"""Thin client for the free Open-Meteo APIs (no key, non-commercial use)."""
from __future__ import annotations

import logging
import re
import time
from datetime import date, timedelta

import pandas as pd
import requests

log = logging.getLogger(__name__)

URLS = {
    "forecast": "https://api.open-meteo.com/v1/forecast",
    "ensemble": "https://ensemble-api.open-meteo.com/v1/ensemble",
    "historical": "https://historical-forecast-api.open-meteo.com/v1/forecast",
}

DET_VARS = [
    "wind_speed_10m", "wind_speed_100m", "wind_direction_100m", "wind_gusts_10m",
    "temperature_2m", "surface_pressure", "cloud_cover",
    "shortwave_radiation", "direct_normal_irradiance", "diffuse_radiation",
]
ENS_VARS = ["wind_speed_10m", "wind_speed_100m", "temperature_2m",
            "surface_pressure", "shortwave_radiation"]

_SESSION = requests.Session()
_SESSION.headers["User-Agent"] = "renewable-forecast/1.0 (open-source)"


# Open-Meteo sometimes refuses or fails requests from GitHub's shared runners (rate limits
# on a shared address, outages, or just one weather model being down). Wait and retry
# patiently, and honour the server's Retry-After hint.
WAITS = (10, 30, 60, 120)          # seconds before the 2nd, 3rd, 4th and 5th try
RETRY_BUDGET = 360                 # _get: seconds a run may spend on failed tries and waiting
ROUND_BUDGET = 240                 # fetch_models: seconds until no new round or retry starts
_spent = 0.0
_last_error = "none"


class Rejected(RuntimeError):
    """The request itself is wrong (HTTP 4xx): asking again will not help."""


class Unavailable(RuntimeError):
    """The service did not deliver; `hint` is its Retry-After in seconds (0 if none)."""
    hint = 0.0


def _retry_after(r: requests.Response) -> float:
    try:
        return float(r.headers.get("Retry-After", 0))
    except ValueError:             # an HTTP date instead of seconds: use our own wait
        return 0.0


def _get(kind: str, params: dict, waits: tuple = WAITS) -> dict:
    global _spent, _last_error
    p = {"wind_speed_unit": "ms", "timezone": "GMT", **params}
    for k, v in list(p.items()):
        if isinstance(v, (list, tuple)):
            p[k] = ",".join(map(str, v))
    if waits and _spent >= RETRY_BUDGET:
        raise RuntimeError(f"{kind} request skipped: Open-Meteo has been failing for "
                           f"{_spent / 60:.0f} min in this run (last error: {_last_error})")
    for attempt in range(len(waits) + 1):
        t0, hint = time.monotonic(), 0.0
        try:
            r = _SESSION.get(URLS[kind], params=p, timeout=60 if waits else 30)
        except requests.RequestException as e:          # no answer, timeout, connection reset
            last = f"{type(e).__name__}: {e}"
        else:
            try:
                j = r.json()
            except ValueError:
                j = {}
            if r.status_code == 200 and isinstance(j, dict) and not j.get("error"):
                return j
            reason = (j.get("reason") if isinstance(j, dict) else None) or r.text[:200].strip() or "no details"
            last = f"HTTP {r.status_code}: {reason}"
            if 400 <= r.status_code < 500 and r.status_code not in (408, 429):
                raise Rejected(f"{kind} request rejected ({last})")
            hint = _retry_after(r)
        _last_error = last
        _spent += time.monotonic() - t0
        if attempt == len(waits) or _spent >= RETRY_BUDGET:
            break
        wait = min(max(waits[attempt], hint), 300, RETRY_BUDGET - _spent)
        log.warning("%s request failed (%s); try %d of %d in %.0f s",
                    kind, last, attempt + 2, len(waits) + 1, wait)
        time.sleep(wait)
        _spent += wait
    err = Unavailable(f"{kind} request failed{f' after {attempt + 1} tries' if attempt else ''} ({last})")
    err.hint = hint
    raise err


def fetch_models(models: list[str], fetch) -> tuple[dict, dict]:
    """Download several models in rounds: ask every model once, then wait and ask only the
    ones that failed. A model that is down can therefore never use up the time of the others.
    Returns ({model: data}, {model: error}), both in the order of `models`."""
    got, errors, todo, hint, t0 = {}, {}, list(models), 0.0, time.monotonic()
    for n, wait in enumerate((0, *WAITS)):
        if n:
            wait = max(wait, hint)
            if time.monotonic() - t0 + wait > ROUND_BUDGET:
                break
            log.warning("waiting %.0f s, then asking again for: %s", wait, ", ".join(todo))
            time.sleep(wait)
        hint = 0.0
        for m in list(todo):
            if n and time.monotonic() - t0 > ROUND_BUDGET:
                break
            try:
                got[m] = fetch(m)
                errors.pop(m, None)
                todo.remove(m)
            except Rejected as e:
                errors[m] = str(e)
                todo.remove(m)
            except Exception as e:       # noqa: BLE001 - one model must not stop the others
                errors[m] = f"{e}, asked {n + 1}x"
                hint = max(hint, getattr(e, "hint", 0.0))
                log.warning("%s: %s", m, e)
        if not todo:
            break
    return {m: got[m] for m in models if m in got}, {m: errors[m] for m in models if m in errors}


def _frame(hourly: dict) -> pd.DataFrame:
    idx = pd.DatetimeIndex(pd.to_datetime(hourly["time"]), name="time").tz_localize("UTC")
    return pd.DataFrame({k: v for k, v in hourly.items() if k != "time"}, index=idx).astype(float)


def deterministic(model: str, lat: float, lon: float, days: int) -> pd.DataFrame:
    j = _get("forecast", {"latitude": lat, "longitude": lon, "hourly": DET_VARS,
                          "models": model, "forecast_days": days}, waits=())   # fetch_models retries
    return _frame(j["hourly"])


def historical(model: str, lat: float, lon: float, start: date, end: date,
               chunk_days: int = 90) -> pd.DataFrame:
    """Archived forecasts (for bias correction / ML training), downloaded in chunks."""
    parts, s = [], start
    while s <= end:
        e = min(s + timedelta(days=chunk_days - 1), end)
        j = _get("historical", {"latitude": lat, "longitude": lon, "hourly": DET_VARS,
                                "models": model, "start_date": s.isoformat(), "end_date": e.isoformat()})
        parts.append(_frame(j["hourly"]))
        s = e + timedelta(days=1)
        time.sleep(1)  # be polite to the free service
    return pd.concat(parts).sort_index()


_MEMBER = re.compile(r"^_member(\d+)$")


def ensemble(model: str, lat: float, lon: float, days: int) -> dict[str, pd.DataFrame]:
    """Returns {member_id: DataFrame(variables)}. Control run = member '00'."""
    j = _get("ensemble", {"latitude": lat, "longitude": lon, "hourly": ENS_VARS,
                          "models": model, "forecast_days": days}, waits=())       # fetch_models retries
    h = j["hourly"]
    idx = pd.DatetimeIndex(pd.to_datetime(h["time"])).tz_localize("UTC")
    members: dict[str, dict] = {}
    for key, vals in h.items():
        for var in ENS_VARS:
            # exact prefix match (so wind_speed_10m does not swallow wind_speed_100m)
            if key == var:
                mid = "00"
            elif key.startswith(var + "_") and (m := _MEMBER.match(key[len(var):])):
                mid = m.group(1).zfill(2)
            else:
                continue
            members.setdefault(mid, {})[var] = vals
    return {mid: pd.DataFrame(d, index=idx).astype(float) for mid, d in sorted(members.items())}
