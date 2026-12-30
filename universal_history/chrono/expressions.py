"""Historical calendar and dependency expressions. No implicit current date."""
from __future__ import annotations

from dataclasses import asdict, dataclass
import re

from universal_history.chrono.jdn_timestamp import JDNTimestamp
from universal_history.parsing.cn_num import text_cn_num_to_arab


@dataclass(frozen=True)
class Term:
    raw: str
    op: str
    args: tuple[Term, ...] = ()
    key: str = ""
    year: int | None = None
    shift: int = 0
    month: int | None = None
    day: int | None = None
    season: str = ""


@dataclass(frozen=True)
class Date:
    year: int
    month: int | None = None
    day: int | None = None
    season: str = ""

    def __post_init__(self):
        if self.month is None and self.day is not None:
            raise ValueError("missing month")
        if self.month is not None and not 1 <= self.month <= 12:
            raise ValueError("invalid month")
        if self.day is not None:
            ymd = self.year, self.month, self.day
            if JDNTimestamp.from_ymd(*ymd).to_gregorian()[:3] != ymd:
                raise ValueError("invalid day")

    @property
    def jdn(self):
        if self.day is not None:
            return JDNTimestamp.from_ymd(self.year, self.month, self.day).value // JDNTimestamp.DAY_UNIT + 1

    def display(self):
        label = f"前{1-self.year}年" if self.year <= 0 else f"{self.year}年"
        if self.month:
            label += f"{self.month}月"
        if self.day:
            label += f"{self.day}日"
        return label + self.season


@dataclass(frozen=True)
class Result:
    status: str
    values: tuple[Date, ...] = ()
    reasons: tuple[str, ...] = ()

    def export(self):
        return {"status": self.status, "values": [
            {**asdict(date), "display": date.display(), "jdn": date.jdn} for date in self.values
        ], "reasons": list(self.reasons)}


def number(text):
    if not text:
        return None
    return int(text) if text.isdecimal() else int(text_cn_num_to_arab(text))


def parse(raw: str, anchor: str = "") -> Term:
    """Recognize complete expressions only. The caller supplies a stable reference ID."""
    s = re.sub(r"\s+", "", raw).replace("（", "(").replace("）", ")")
    if len(s) > 512:
        return Term(raw, "unknown")
    if match := re.fullmatch(r"([^()]+)\(([^()]+)\)", s):
        return Term(raw, "check", tuple(parse(v, anchor) for v in match.groups()))
    for op, pattern in (("choice", "或"), ("range", r"至|[~～—－–/]|(?<=[年月日春夏秋冬])-")):
        parts = re.split(pattern, s)
        if len(parts) == 2 and all(parts) and parts[1] != "今":
            return Term(raw, op, tuple(parse(p, anchor) for p in parts))
    if match := re.fullmatch(r"(-?\d{4,6})(?:-(\d{2})(?:-(\d{2}))?)?", s):
        y, m, d = match.groups()
        return Term(raw, "date", year=int(y), month=number(m), day=number(d))
    suffix = r"(?:(\d{1,2})月(?:(\d{1,2})日)?|([春夏秋冬]))?"
    if match := re.fullmatch(r"(公元前|前|公元)?(\d{1,7})年" + suffix, s):
        era, y, m, d, season = match.groups()
        if not int(y):
            return Term(raw, "unknown")
        year = 1-int(y) if era in ("前", "公元前") else int(y)
        return Term(raw, "date", year=year, month=number(m), day=number(d), season=season or "")
    if match := re.fullmatch(r"(次年|翌年|同年|是年)" + suffix, s):
        word, m, d, season = match.groups()
        return Term(raw, "relative", key=anchor, shift=int(word in ("次年", "翌年")),
                    month=number(m), day=number(d), season=season or "")
    if match := re.fullmatch(r"(.{1,80})(前|后)([一二两三四五六七八九十]|\d{1,4})年", s):
        _, direction, amount = match.groups()
        return Term(raw, "relative", key=anchor, shift=number(amount) * (1 if direction == "后" else -1))
    if re.fullmatch(r"[\u3400-\u9fff]{2,12}[元一二三四五六七八九十百\d]+年.*", s):
        return Term(raw, "calendar", key=s)
    return Term(raw, "unknown")


def solve(expressions: dict[str, Term], calendar: dict) -> dict[str, Result]:
    """Recompute in a fresh snapshot. Cache results within this invocation only."""
    memo = {}
    active = set()

    def visit(key):
        if not key or key not in expressions:
            return Result("pending", reasons=("缺少参照事件 " + (key or "（未绑定）"),))
        if key in active:
            return Result("cycle", reasons=("循环引用 " + key,))
        if len(active) >= 80:
            return Result("pending", reasons=("引用过深",))
        if key not in memo:
            active.add(key)
            try:
                memo[key] = evaluate(expressions[key])
            except (ValueError, IndexError, OverflowError) as exc:
                memo[key] = Result("invalid", reasons=(str(exc),))
            finally:
                active.remove(key)
        return memo[key]

    def evaluate(term):
        if term.op == "unknown":
            return Result("pending", reasons=("未识别，保留原文",))
        if term.op == "calendar":
            facts = calendar.get(term.key, [])
            if not facts:
                return Result("pending", reasons=("缺少历表 " + term.key,))
            dates = []
            for fact in facts:
                if "jdn" in fact:
                    if type(fact["jdn"]) is not int:
                        raise ValueError("JDN must be an integer")
                    ts = JDNTimestamp(fact["jdn"] * JDNTimestamp.DAY_UNIT)
                    dates.append(Date(*ts.to_gregorian()[:3]))
                else:
                    dates.append(Date(fact["year"]))
            unique = tuple(dict.fromkeys(dates))
            return Result("resolved" if len(unique) == 1 else "ambiguous", unique,
                          tuple(f["source"] for f in facts))
        if term.op in ("date", "relative"):
            year = term.year
            reasons = ()
            if term.op == "relative":
                base = visit(term.key)
                reasons = (f"参照 {term.key}，年偏移 {term.shift:+d}",) + base.reasons
                if base.status != "resolved":
                    state = base.status if base.status in ("cycle", "conflict", "invalid") else "pending"
                    if base.status in ("range", "ambiguous"):
                        reasons += ("参照年份不唯一",)
                    return Result(state, reasons=reasons)
                year = base.values[0].year + term.shift
            return Result("resolved", (Date(year, term.month, term.day, term.season),), reasons)

        left, right = (evaluate(part) for part in term.args)
        reasons = tuple(dict.fromkeys(left.reasons + right.reasons))
        values = left.values + right.values
        for state in ("cycle", "invalid", "conflict", "pending"):
            if state in (left.status, right.status):
                return Result(state, values, reasons)
        if term.op == "choice" or "ambiguous" in (left.status, right.status):
            return Result("ambiguous", values, reasons)
        if len(values) != 2:
            return Result("pending", values, reasons + ("需明确区间端点",))
        a, b = values
        if term.op == "range":
            if a.season and b.season and a.year == b.year and "春夏秋冬".index(a.season) > "春夏秋冬".index(b.season):
                return Result("invalid", values, reasons + ("区间倒置",))
            for first, last in zip((a.year, a.month, a.day), (b.year, b.month, b.day)):
                if first is None or last is None or first < last:
                    break
                if first > last:
                    return Result("invalid", values, reasons + ("区间倒置",))
            return Result("range", values, reasons)
        if a == b:
            return Result("resolved", (a,), reasons + ("两种表达一致",))
        # Without a historical interval, a nominal era year cannot validate a day.
        if a.year == b.year and (a.month is None or b.month is None or a.day is None or b.day is None):
            return Result("pending", values, reasons + ("仅年份吻合，需核对精度",))
        return Result("conflict", values, reasons + ("两种表达不一致",))

    return {key: visit(key) for key in expressions}
