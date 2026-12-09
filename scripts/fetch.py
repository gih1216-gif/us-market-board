"""Collect a public snapshot. Prices are unadjusted and changes compare trading sessions."""
import csv
import io
import json
import math
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd
import pandas_market_calendars as calendars
import requests
import yfinance as yf

ROOT = Path(__file__).resolve().parents[1]
ET = ZoneInfo("America/New_York")
INDICES = "^GSPC ^IXIC ^DJI ^RUT ^SOX ^VIX".split()
SECTORS = "XLK XLF XLV XLE XLY XLP XLI XLB XLU XLRE XLC".split()
WATCH = "AAPL MSFT NVDA AMZN GOOGL META TSLA AVGO BRK-B JPM".split()
FX = ["DX-Y.NYB", "KRW=X"]
ASSETS = ["GC=F", "CL=F", "BTC-USD"]
# Fixed US company ranking, retrieved 2026-12-09.
# https://companiesmarketcap.com/usa/largest-companies-in-the-usa-by-market-cap/
UNIVERSE = """AAPL MSFT GOOG NVDA AMZN SPCX META ANT AVGO TSLA LLY BRK-B WMT JPM V MU AMD
XOM JNJ MA ABBV COST CSCO PLTR KO CVX PG PANW MRK HD GE UNH BAC ORCL INTC PM RTX IBM CRWD
TMO MS AMGN CAT TXN AMAT ANET NFLX WFC LRCX GS""".split()


def number(value):
    return round(float(value), 6) if pd.notna(value) and math.isfinite(value) else None


def market_calendar(now):
    date = now.astimezone(ET).date()
    first, last = date - timedelta(days=10), date + timedelta(days=100)
    schedule = calendars.get_calendar("NYSE").schedule(first, last)
    sessions = []
    state = "closed"
    for day, row in schedule.iterrows():
        pre = datetime.combine(day.date(), time(4), ET).astimezone(timezone.utc)
        opening, closing = row.market_open, row.market_close
        after = closing + timedelta(hours=4)
        sessions.append(dict(date=day.date().isoformat(), pre=pre.isoformat(),
                             open=opening.isoformat(), close=closing.isoformat(), after=after.isoformat()))
        if pre <= now < after:
            state = "pre" if now < opening else "open" if now < closing else "after"
    today = next((r for r in sessions if r["date"] == date.isoformat()), None)
    return dict(sessions=sessions, today=today, start=first.isoformat(), end=last.isoformat(),
                next_open_utc=schedule.loc[schedule.market_open > now, "market_open"].iloc[0].isoformat(),
                next_close_utc=schedule.loc[schedule.market_close > now, "market_close"].iloc[0].isoformat()), state


def previous_snapshot():
    try:
        response = requests.get("https://gih1216-gif.github.io/us-market-board/data.json",
                                params={"t": int(datetime.now(timezone.utc).timestamp())}, timeout=15)
        response.raise_for_status()
        data = response.json()
        return data if isinstance(data, dict) else {}
    except (ValueError, requests.RequestException) as exc:
        print(f"Previous snapshot unavailable: {type(exc).__name__}")
        return {}


def recover(row, old, stamp):
    """Keep quote fields on one observation date and preserve original collection times."""
    missing = [k for k, value in row.items() if value is None]
    if not missing:
        return
    row["errors"] = missing
    if not stamp or not old:
        return
    fields = set(missing)
    quote_fields = {"price", "pct", "change", "date"}.intersection(row)
    if fields & quote_fields and row["date"] != old.get("date"):
        if row["price"] is None and old.get("price") is not None:
            fields.update(quote_fields)
        else:
            fields -= quote_fields
    dates = {}
    for key in sorted(fields):
        if key in ("spark", "position") and row.get("date") != old.get("date"):
            continue
        if old.get(key) is not None and key != "position":
            row[key] = old[key]
            dates[key] = old.get("stale_fields", {}).get(key, stamp)
    if "position" in row and None not in (row["price"], row["low"], row["high"]) and row["high"] > row["low"]:
        row["position"] = number((row["price"]-row["low"])/(row["high"]-row["low"])*100)
    if dates:
        row.update(stale=True, stale_at_utc=min(dates.values()), stale_fields=dates)


def download(symbols, period, interval):
    try:
        return yf.download(symbols, period=period, interval=interval, group_by="ticker",
                           auto_adjust=False, progress=False, threads=4, timeout=10,
                           ignore_tz=interval == "1d", prepost=False)
    except Exception as exc:
        print(f"Yahoo {interval}: {type(exc).__name__}")
        return pd.DataFrame()


def series(frame, symbol, column):
    if (symbol, column) not in frame.columns:
        return pd.Series(dtype=float)
    return frame[symbol, column].dropna().sort_index()


def quote(symbol, daily, minutes):
    closes = series(daily, symbol, "Close")
    bars = series(minutes, symbol, "Close")
    day = closes.index[-1].date() if len(closes) else None
    price = number(closes.iloc[-1]) if len(closes) else None
    spark = None
    if len(bars):
        # Intraday requests cover US indices only and carry an exchange-aware index.
        bars.index = bars.index.tz_convert(ET)
        observed = bars[bars.index.date == day]
        if len(observed):
            spark = [number(x) for x in observed]
    prior = closes[closes.index.date < day] if day and len(closes) else []
    previous = number(prior.iloc[-1]) if len(prior) else None
    change = number(price - previous) if previous is not None and price is not None else None
    pct = number(change / previous * 100) if previous and change is not None else None
    row = dict(symbol=symbol, price=price, change=change, pct=pct,
               date=day.isoformat() if day else None)
    if symbol in INDICES:
        row["spark"] = spark
    return row


def fred(code, now, histories):
    row = dict(symbol=code, date=None, price=None, change=None)
    try:
        response = requests.get("https://fred.stlouisfed.org/graph/fredgraph.csv",
                                params={"id": code, "cosd": (now.date()-timedelta(days=60)).isoformat()},
                                timeout=15)
        response.raise_for_status()
        rows = [(r[0], float(r[1])) for r in list(csv.reader(io.StringIO(response.text)))[1:]
                if len(r) == 2 and r[1] not in ("", ".")]
        histories[code] = dict(rows)
        if rows:
            row.update(date=rows[-1][0], price=number(rows[-1][1]))
        if len(rows) >= 2:
            row["change"] = number(rows[-1][1] - rows[-2][1])
    except Exception as exc:
        print(f"FRED {code}: {type(exc).__name__}")
    return row


def watch_row(row):
    row = row.copy()
    try:
        info = yf.Ticker(row["symbol"]).get_info()
    except Exception:
        info = {}
    for key, field in [("low", "fiftyTwoWeekLow"), ("high", "fiftyTwoWeekHigh"),
                       ("cap", "marketCap")]:
        row[key] = number((info or {}).get(field))
    low, high, price = row["low"], row["high"], row["price"]
    row["position"] = None
    if None not in (low, high, price) and high > low:
        row["position"] = number((price-low)/(high-low)*100)
    return row


def main():
    yf.set_tz_cache_location(str(ROOT / ".local" / "yahoo"))
    now = datetime.now(timezone.utc)
    old = previous_snapshot()
    calendar, state = market_calendar(now)
    histories = {}
    groups = [INDICES, SECTORS, WATCH, UNIVERSE, FX, ASSETS, ["^TNX"]]
    symbols = sorted(set().union(*groups))
    daily = download(symbols, "5d", "1d")
    minutes = download(INDICES, "5d", "5m")
    quotes = {s: quote(s, daily, minutes) for s in symbols}
    ranked = [quotes[s] for s in UNIVERSE]
    # Compare one regular session only, including after weekends and holidays.
    schedule = calendars.get_calendar("NYSE").schedule(now.date()-timedelta(days=10), now.date())
    session = schedule[schedule.market_open <= now].index[-1].date().isoformat()
    data = dict(updated_at_utc=now.isoformat(), updated_at_kst=now.astimezone(
        ZoneInfo("Asia/Seoul")).isoformat(), market_state=state, calendar=calendar,
        delay_note="무료 데이터, 약 15분 지연", ranking_date=session,
        indices=[quotes[s] for s in INDICES], rates=[fred(s, now, histories) for s in ["DGS2","DGS10","T10Y2Y"]],
        intraday_rate=quotes["^TNX"], fx=[quotes[s] for s in FX], sectors=[quotes[s] for s in SECTORS],
        watch=[watch_row(quotes[s]) for s in WATCH], universe=ranked, assets=[quotes[s] for s in ASSETS])
    records = []
    for group in ("indices","rates","fx","sectors","watch","universe","assets","intraday_rate"):
        current = [data[group]] if group == "intraday_rate" else data[group]
        previous = old.get(group, [])
        if isinstance(previous, dict):
            previous = [previous]
        by_symbol = {r["symbol"]: r for r in previous if isinstance(r, dict) and "symbol" in r}
        for row in current:
            recover(row, by_symbol.get(row["symbol"]), old.get("updated_at_utc"))
        records.extend(current)
    common = histories.get("DGS2", {}).keys() & histories.get("DGS10", {}).keys()
    spread = dict(date=None, price=None)
    if common:
        day = max(common)
        spread.update(date=day, price=number(histories["DGS10"][day]-histories["DGS2"][day]))
    else:
        a, b = data["rates"][:2]
        if a["date"] and a["date"] == b["date"] and None not in (a["price"], b["price"]):
            spread.update(date=a["date"], price=number(b["price"]-a["price"]))
            stamps = [r["stale_at_utc"] for r in (a,b) if r.get("stale")]
            if stamps:
                spread.update(stale=True, stale_at_utc=min(stamps), stale_fields={"price":min(stamps),"date":min(stamps)})
        else:
            recover(spread, old.get("calculated_spread"), old.get("updated_at_utc"))
    data["calculated_spread"] = spread
    eligible = sorted((r for r in ranked if r["pct"] is not None and r["date"] == session),
                      key=lambda r: r["pct"])
    data.update(ranking_coverage=len(eligible), gainers=[r for r in reversed(eligible) if r["pct"] > 0][:5],
                losers=[r for r in eligible if r["pct"] < 0][:5])
    for row in data["indices"]:
        closes = series(daily, row["symbol"], "Close")
        print(row["symbol"], row["date"], "daily:", number(closes.iloc[-1]) if len(closes) else None,
              "price:", row["price"], "change:", row["change"], "pct:", row["pct"])
    missing = sum(v is None for r in records for v in r.values())
    payload = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    target = ROOT / "site" / "data.json"
    target.with_suffix(".tmp").write_text(payload, encoding="utf-8")
    target.with_suffix(".tmp").replace(target)
    print(f"Records: {len(records)}, missing fields: {missing}, affected records: "
          f"{sum(bool(r.get('errors')) for r in records)}, ranking coverage: {len(eligible)}/50")


if __name__ == "__main__":
    main()

