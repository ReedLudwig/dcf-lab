"""US market clock without third-party packages or tzdata.

GitHub's cron runs in UTC and Windows Python has no zoneinfo database by default,
so US Eastern time (with daylight saving) and NYSE holidays are computed by rule.
The page (js/common.js) uses the same rules.
"""
import datetime as dt

OPEN = dt.time(9, 30)
CLOSE = dt.time(16, 0)
EARLY_CLOSE = dt.time(13, 0)


def _nth_weekday(year, month, weekday, n):
    """n-th weekday (Mon=0) of a month; n=-1 means the last one."""
    if n > 0:
        d = dt.date(year, month, 1)
        d += dt.timedelta(days=(weekday - d.weekday()) % 7)
        return d + dt.timedelta(weeks=n - 1)
    nxt = dt.date(year + (month == 12), month % 12 + 1, 1)
    d = nxt - dt.timedelta(days=1)
    return d - dt.timedelta(days=(d.weekday() - weekday) % 7)


def eastern_offset(utc):
    """Hours from UTC to US Eastern at this UTC instant (-4 in summer, -5 in winter).
    DST: second Sunday of March 2:00 local (7:00 UTC) to first Sunday of November
    2:00 local (6:00 UTC)."""
    y = utc.year
    start = dt.datetime.combine(_nth_weekday(y, 3, 6, 2), dt.time(7), dt.timezone.utc)
    end = dt.datetime.combine(_nth_weekday(y, 11, 6, 1), dt.time(6), dt.timezone.utc)
    return -4 if start <= utc < end else -5


def now_eastern(utc=None):
    utc = utc or dt.datetime.now(dt.timezone.utc)
    return (utc + dt.timedelta(hours=eastern_offset(utc))).replace(tzinfo=None)


def _easter(y):
    a = y % 19
    b, c = divmod(y, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month, day = divmod(h + l - 7 * m + 114, 31)
    return dt.date(y, month, day + 1)


def _observed(d):
    if d.weekday() == 5:
        return d - dt.timedelta(days=1)
    if d.weekday() == 6:
        return d + dt.timedelta(days=1)
    return d


def holidays(y):
    h = set()
    ny = dt.date(y, 1, 1)
    if ny.weekday() == 6:
        h.add(ny + dt.timedelta(days=1))
    elif ny.weekday() != 5:  # NYSE does not close Dec 31 when Jan 1 is a Saturday
        h.add(ny)
    h.add(_nth_weekday(y, 1, 0, 3))   # Martin Luther King Jr. Day
    h.add(_nth_weekday(y, 2, 0, 3))   # Washington's Birthday
    h.add(_easter(y) - dt.timedelta(days=2))  # Good Friday
    h.add(_nth_weekday(y, 5, 0, -1))  # Memorial Day
    if y >= 2022:
        h.add(_observed(dt.date(y, 6, 19)))  # Juneteenth
    h.add(_observed(dt.date(y, 7, 4)))
    h.add(_nth_weekday(y, 9, 0, 1))   # Labor Day
    h.add(_nth_weekday(y, 11, 3, 4))  # Thanksgiving
    h.add(_observed(dt.date(y, 12, 25)))
    return h


def early_closes(y):
    e = set()
    j3 = dt.date(y, 7, 3)
    if j3.weekday() < 5 and j3 not in holidays(y):
        e.add(j3)
    e.add(_nth_weekday(y, 11, 3, 4) + dt.timedelta(days=1))  # day after Thanksgiving
    c24 = dt.date(y, 12, 24)
    if c24.weekday() < 5 and c24 not in holidays(y):
        e.add(c24)
    return e


def is_trading_day(d):
    return d.weekday() < 5 and d not in holidays(d.year)


def session(d):
    """(open, close) local times for a trading day, or None."""
    if not is_trading_day(d):
        return None
    return OPEN, (EARLY_CLOSE if d in early_closes(d.year) else CLOSE)


def market_open(et=None):
    et = et or now_eastern()
    s = session(et.date())
    return bool(s) and s[0] <= et.time() < s[1]
