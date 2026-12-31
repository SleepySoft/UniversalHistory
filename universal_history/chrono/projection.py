"""Lossless time input and integer projections. All coverage windows are half-open."""
from __future__ import annotations

from dataclasses import asdict, dataclass, replace
import re

from universal_history.parsing.cn_num import text_cn_num_to_arab
from .expressions import Date, Term, parse, solve
from .jdn_timestamp import JDNTimestamp as Stamp
from .time_utils import parse_iso


@dataclass(frozen=True)
class Bound:
    lo: int
    stop: int
    precision: str
    text: str
    qualifier: str = ""


@dataclass(frozen=True)
class Part:
    start: Bound
    end: Bound | None = None
    choice: bool = False

    @property
    def stop(self):
        return (self.end or self.start).stop

    @property
    def last(self):
        bound = self.end or self.start
        return bound.stop - 1 if bound.precision in ("window", "season") else bound.lo

    def match(self, lo, stop):
        if lo >= self.stop or stop <= self.start.lo:
            return ""
        if self.start.qualifier or (self.end and self.end.qualifier):
            return "possible"
        if self.end:
            definite = stop >= self.start.stop and lo <= self.end.lo
        else:
            definite = lo <= self.start.lo and stop >= self.stop
        return "certain" if definite else "possible"


@dataclass(frozen=True)
class Projection:
    status: str
    parts: tuple[Part, ...] = ()
    normalized: str = ""

    def bounds(self):
        if not self.parts:
            return None, None
        return Stamp(min(p.start.lo for p in self.parts)), Stamp(max(p.last for p in self.parts))

    def match(self, start, end):
        lo = start.value if start is not None else -10**40
        stop = end.value + 1 if end is not None else 10**40
        hits = [p.match(lo, stop) for p in self.parts]
        if self.parts and self.parts[0].choice:
            return "certain" if all(h == "certain" for h in hits) else "possible" if any(hits) else ""
        return "certain" if "certain" in hits else "possible" if any(hits) else ""

    def wire(self):
        return {"status": self.status, "normalized": self.normalized,
                "parts": [asdict(p) for p in self.parts]}


def date_bound(date):
    y, m, d = date.year, date.month, date.day
    text = ("-" if y < 0 else "") + f"{abs(y):04}"
    if date.season:
        # Gregorian meteorological seasons, only when explicitly selected.
        month = 3 * ("春夏秋冬".index(date.season) + 1)
        return Bound(Stamp.from_ymd(y, month, 1).value,
                     Stamp.from_ymd(y + (month == 12), month % 12 + 3, 1).value,
                     "season", text + date.season)
    lo = Stamp.from_ymd(y, m or 1, d or 1).value
    if d:
        return Bound(lo, lo + Stamp.DAY_UNIT, "day", text + f"-{m:02}-{d:02}")
    if m:
        return Bound(lo, Stamp.from_ymd(y + (m == 12), m % 12 + 1, 1).value,
                     "month", text + f"-{m:02}")
    return Bound(lo, Stamp.from_year(y + 1).value, "year", text)


class Unresolved(Exception):
    pass


def _bound(raw, anchor, calendar, seasons):
    text = raw.strip()
    if text in calendar and parse(text).op == "unknown" and not re.match(r"[-0-9]", text):
        result = solve({"value": Term(text, "calendar", key=text)}, calendar)["value"]
        if result.status != "resolved":
            raise Unresolved(result.status)
        return date_bound(result.values[0])
    text = re.sub(r"（估）$|年前后$", lambda m: "~" if m[0] == "（估）" else "年~", text)
    text = re.sub(r"(?:（？）|存疑)$", "?", text)
    if text.startswith("约") and text.endswith("~"):
        text = text[1:]
    if text.endswith(("?", "~", "%")) or text.startswith("约"):
        if text.startswith("约约") or text.endswith(("??", "~~", "%%")):
            raise ValueError
        value = _bound(text[1:] if text.startswith("约") else text[:-1], anchor, calendar, seasons)
        if value.qualifier:
            raise ValueError
        q = "~" if text.startswith("约") else text[-1]
        return replace(value, qualifier=q, text=value.text + q)
    if century := re.fullmatch(r"(公元前|前|公元)?([1-9]\d{0,3})世纪", text):
        number = int(century[2])
        before = century[1] in ("公元前", "前")
        start = 1 - number * 100 if before else 1 + (number - 1) * 100
        return Bound(Stamp.from_year(start).value, Stamp.from_year(start + 100).value,
                     "window", text)
    if re.fullmatch(r"\d{2}(?:\d|[Xx])[Xx]", text):
        start = int(text.upper().replace("X", "0"))
        return Bound(Stamp.from_year(start).value, Stamp.from_year(start + (100 if text[-2] in "Xx" else 10)).value,
                     "window", text.upper())
    if match := re.fullmatch(r"(-?\d{1,6})-(\d\d?)-(\d\d?)[T ](\d\d?):(\d\d)(?::(\d\d)(?:\.(\d{1,6}))?)?(Z|[+-]\d\d:\d\d)?", text):
        y, m, d, h, minute, sec, fraction, zone = match.groups()
        Date(int(y), int(m), int(d))
        if int(h) >= 24 or int(minute) >= 60 or int(sec or 0) >= 60:
            raise ValueError
        lo = Stamp.from_ymd_hms(int(y), int(m), int(d), int(h), int(minute), int(sec or 0)).value
        if zone and zone != "Z":
            if int(zone[1:3]) > 23 or int(zone[-2:]) >= 60:
                raise ValueError
            lo -= (1 if zone[0] == "+" else -1) * (int(zone[1:3])*60 + int(zone[-2:])) * 60000000
        if fraction:
            lo += int(fraction.ljust(6, "0"))
        unit = 10**(6-len(fraction)) if fraction else 1000000 if sec else 60000000
        return Bound(lo, lo + unit, "fraction" if fraction else "second" if sec else "minute", text.replace(" ", "T"))
    # Expand explicit deep-time units with integer arithmetic. Do not round
    # fractional years or reinterpret bare eight-digit calendar dates.
    scaled = re.fullmatch(
        r"(公元前|前|公元)?(\d{1,12})(?:\.(\d{1,9}))? *(万|千万|亿|[KMB])年?(?: *(BC|AD))?",
        text, re.I)
    if scaled:
        era, whole, fraction, unit, suffix = scaled.groups()
        if era and suffix:
            raise ValueError
        factor = {"万": 10**4, "千万": 10**7, "亿": 10**8, "K": 10**3,
                  "M": 10**6, "B": 10**9}[unit.upper()]
        fraction = fraction or ""
        year, remainder = divmod(int(whole + fraction) * factor, 10**len(fraction))
        if remainder or not 0 < year < 10**12:
            raise ValueError
        before = era in ("前", "公元前") or (suffix or "").upper() == "BC"
        return date_bound(Date(1 - year if before else year))
    if m := re.fullmatch(r"(BC|AD) *(\d+)", text, re.I):
        text = m[2] + m[1]
    if re.fullmatch(r"(公元前|公元|前)\d+", text):
        text += "年"
    if m := re.fullmatch(r"(\d+) *(BC|AD)", text, re.I):
        text = ("前" if m[2].upper() == "BC" else "") + m[1] + "年"
    if m := re.fullmatch(r"(公元前|前|公元)?([1-9]\d{7,11})年", text):
        return date_bound(Date(1 - int(m[2]) if m[1] in ("前", "公元前") else int(m[2])))
    if re.fullmatch(r"-\d{7,12}", text):
        return date_bound(Date(int(text)))
    if re.fullmatch(r"(?:公元前|公元|前)?[〇零一二三四五六七八九十百千万\d]{1,12}年[〇零一二三四五六七八九十\d月日春夏秋冬]{0,10}", text):
        text = text_cn_num_to_arab(text)
    if re.fullmatch(r"-?\d{1,3}", text):
        return date_bound(Date(int(text)))
    term = parse(text, "base")
    if term.op == "unknown":
        if re.fullmatch(r"-?\d{1,6}-\d{1,2}-\d{1,2}(?: [\d:]+)?(?: BC| AD)?", text, re.I):
            stamp = parse_iso(text)
            if stamp:
                return Bound(stamp.value, stamp.value + 1, "instant", text)
        if re.fullmatch(r"[-\dT:/.+Z ]+", text):
            raise ValueError
        raise Unresolved("pending")
    terms = {"value": term}
    if anchor is not None:
        terms["base"] = Term("", "date", year=anchor)
    result = solve(terms, calendar)["value"]
    if result.status != "resolved":
        raise Unresolved(result.status)
    date = result.values[0]
    if date.season and seasons != "gregorian":
        raise Unresolved("pending")
    return date_bound(date)


def project(raw: str, *, anchor=None, calendar=None, seasons="") -> Projection:
    text = raw.strip()
    if not text or len(text) > 2048 or text.endswith(("至今", "迄今")):
        return Projection("pending")
    text = text.removesuffix("各一次")
    if window := re.fullmatch(r"(\d{4})年?至(\d{4})年间某年", text):
        lo, hi = map(int, window.groups())
        if lo > hi:
            return Projection("invalid")
        label = text
        for digits in (1, 2):
            if lo % (10**digits) == 0 and hi == lo + 10**digits - 1:
                label = window[1][:-digits] + "X"*digits
        b = Bound(Stamp.from_year(lo).value, Stamp.from_year(hi+1).value, "window", label)
        return Projection("resolved", (Part(b),), label)
    # Old depot files wrap ISO dates in brackets, including both ends of a range.
    text = re.sub(r"\[(\d{4}-\d\d-\d\d)\s*\]", r"\1", text)
    text = re.sub(r"\s+-\s+", "/", text)
    if "或" in text and re.search(r"至|[—－–/]|(?<=[年月日春夏秋冬])-", text):
        return Projection("pending")
    choice = text.startswith("[") or "或" in text
    if text.startswith(("[", "{")):
        if not text.endswith("]" if choice else "}"):
            return Projection("invalid")
        text = text[1:-1]
    parts, names, missing = [], [], ""
    try:
        separator = r"[或,，]" if choice else r"[、,，;；]|(?<=[年日月\d])(?:以及|和|及)"
        for piece in re.split(separator, text):
            piece = piece.strip()
            if re.fullmatch(r"\d{1,6}-\d{3,6}年?", piece) or re.fullmatch(r"约?(?:公元)?前\d+-约?(?:公元)?前\d+年?", piece):
                piece = piece.replace("-", "/")
            pair = re.split(r"(?<=[年月日春夏秋冬?Xx\d])[至到]|[—－–―/～]|~(?=[约公前\d])|(?<=[年月日春夏秋冬纪?])-", piece)
            if len(pair) > 2 or any(not p.strip() for p in pair):
                raise ValueError
            try:
                values = [_bound(p, anchor, calendar or {}, seasons) for p in pair]
            except Unresolved as exc:
                if str(exc) != "pending":
                    return Projection(str(exc))
                missing = "pending"
                continue
            if len(values) == 2 and values[0].lo >= values[1].stop:
                raise ValueError
            parts.append(Part(*values, choice=choice))
            names.append("/".join(v.text for v in values))
    except (ValueError, IndexError, OverflowError, RecursionError):
        return Projection("invalid")
    if missing:
        if not parts or choice:
            return Projection(missing)
        return Projection("partial", tuple(parts))
    name = names[0]
    if len(parts) > 1:
        name = ("[" if choice else "{") + ",".join(names) + ("]" if choice else "}")
    return Projection("choice" if choice else "resolved", tuple(parts), name)
