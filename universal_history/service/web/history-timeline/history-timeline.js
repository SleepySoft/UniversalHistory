// Self-contained classic entry for file:// embedding. See index.js for ES modules.
(function () {
"use strict";

// One logical time axis for both orientations. Coordinates in the solver
// are relative to a date in the data, never the edge of the viewport.
const TimelineLayout = (() => {
  const DAY = 86400000000, GAP = 4, CHIP = 38;
  const isPoint = e => e.until == null || e.until === e.since;

  const key = e => e.fragment ?? e.uuid;
  function fragments(event) {
    const parts = event.temporal?.parts;
    if (!parts?.length) return [event];
    return parts.map((part, i) => {
      const bracket = !part.end && ["window", "season"].includes(part.start.precision);
      return {...event, part, partIndex:i, bracket,
        fragment:parts.length > 1 ? JSON.stringify([event.uuid, i]) : event.uuid,
        since:part.start.lo, until:part.end?.stop ?? (bracket ? part.start.stop : part.start.lo)};
    });
  }
  // A source date covers its entire precision unit for search. When two
  // definite periods name the same boundary, share that edge on the canvas.
  // Resolve before windowing so zoom and pan cannot change a period's end.
  function displayPieces(events) {
    const pieces = events.flatMap(fragments).filter(e => e.since != null);
    const starts = new Map();
    function definite(bound) {
      return !bound.qualifier && !["window","season"].includes(bound.precision);
    }
    for (const e of pieces) {
      const p = e.part;
      if (!p?.end || p.choice || !definite(p.start)) continue;
      let units = starts.get(e.since);
      if (!units) starts.set(e.since, units = new Set());
      units.add(p.start.precision);
    }
    for (const e of pieces) {
      const p = e.part;
      if (!p?.end || p.choice || !definite(p.end) || p.end.lo <= e.since) continue;
      if (starts.get(p.end.lo)?.has(p.end.precision)) e.until = p.end.lo;
    }
    return pieces;
  }

  function possible(e, time) {
    const p = e.part;
    return !!(p && (p.choice || p.start.qualifier || p.end?.qualifier || e.bracket ||
      (p.end && ((p.start.precision === "window" && time < p.start.stop) ||
                 (p.end.precision === "window" && time >= p.end.lo)))));
  }
  function levelAt(scale, last) {
    // Enter and leave each detail level at different zoom thresholds.
    const thresholds = [0.014, 0.065, 0.65];
    let level = 0;
    for (const threshold of thresholds) {
      if (scale < threshold * (last > level ? 0.82 : 1)) break;
      level++;
    }
    return level;
  }

  // Sorted, disjoint reservations. Only the two nearest edges can block
  // a proposed placement, even in a thread with thousands of events.
  function gap(row, start, end, padding = GAP) {
    let lo = 0, hi = row.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (row[mid].start < start) lo = mid + 1;
      else hi = mid;
    }
    // Allow subpixel rounding only for screen-space labels.
    const margin = padding ? padding - 1e-6 : 0;
    if (lo && row[lo-1].end + margin > start) return -1;
    if (lo < row.length && end + margin > row[lo].start) return -1;
    return lo;
  }

  // Persistent tracks have no viewport limit. Only manually placed points
  // belong here. Automatic captions remain a screen-space decision.
  function arrange(events, tracks, previous, reset = false, repairDefault = false) {
    const known = new Map();
    const rows = tracks.map((track, index) => {
      for (const value of track.events) {
        const member = typeof value === "string" ? {id:value} : value;
        known.set(JSON.stringify([member.id, member.part || 0]), {track:index, manual:!!member.manual});
      }
      return {name:track.name || "", events:[], spans:[]};
    });
    const entries = [];
    const starts = new Map(), ends = new Map();
    for (const event of displayPieces(events)) {
      const part = event.partIndex ?? 0;
      const member = known.get(JSON.stringify([event.uuid, part]));
      if (isPoint(event) && !member?.manual) continue;
      const old = previous?.get(key(event));
      const changed = old && (old.since !== event.since || old.until !== event.until);
      const track = reset && !member?.manual ? undefined : member?.track;
      const rank = track == null ? 3 : member.manual ? 0 : changed ? 2 : 1;
      const entry = {event, part, track, rank, manual:!!member?.manual};
      entries.push(entry);
      if (isPoint(event) || event.bracket || event.until <= event.since) continue;
      // Do not invent a successor at a fork.
      starts.set(event.since, starts.has(event.since) ? null : entry);
      ends.set(event.until, ends.has(event.until) ? null : entry);
    }

    // Reserve unambiguous chains together. A long earlier period can block
    // track zero for just the first member, even when all later ones fit.
    for (const [time, left] of ends) {
      const right = starts.get(time);
      if (!left || !right) continue;
      left.after = right;
      right.before = left;
      const automatic = !left.manual && !right.manual;
      const splitDefault = repairDefault && left.track != null && right.track != null &&
        left.event.part?.end?.lo === time && !rows[left.track].name && !rows[right.track].name;
      if (automatic && ((left.track == null && right.track == null) || splitDefault)) {
        left.next = right;
        right.joined = true;
      }
    }
    const blocks = entries.filter(e => !e.joined);
    for (const block of blocks) {
      let last = block;
      while (last.next) last = last.next;
      block.last = last;
      block.length = last.event.until - block.event.since;
    }
    blocks.sort((a,b) => a.rank-b.rank || b.length-a.length || a.event.since-b.event.since);
    const assignments = new Map();
    for (const first of blocks) {
      const point = isPoint(first.event);
      const last = first.last;
      let i = first.track ?? first.before?.track ?? last.after?.track ?? 0;
      function reserve(index) {
        if (!rows[index]) rows[index] = {name:"", events:[], spans:[]};
        if (point) return true;
        const spans = rows[index].spans;
        const start = first.event.since, end = last.event.until;
        const pos = gap(spans, start, end, 0);
        if (pos < 0) return false;
        spans.splice(pos, 0, {start, end});
        return true;
      }
      if (!reserve(i)) {
        i = 0;
        while (!reserve(i)) i++;
      }
      for (let entry = first; entry; entry = entry.next) {
        const {event, part, manual} = entry;
        const id = event.uuid;
        entry.track = i;
        rows[i].events.push(part || manual ? {id, part, manual} : id);
        assignments.set(key(event), {track:i, manual, since:event.since, until:event.until});
      }
    }
    if (reset) while (rows.length && !rows.at(-1).events.length && !rows.at(-1).name) rows.pop();
    return {tracks:rows.map(({name,events}) => ({name, events})), assignments};
  }

  // Balanced interval tree in start order. Each midpoint stores the latest
  // end in its subtree, including periods that started far before the view.
  function indexEvents(events) {
    const pieces = displayPieces(events);
    const hasPoints = pieces.some(isPoint);
    const sorted = pieces.slice().sort((a,b) => a.since - b.since);
    const ends = new Float64Array(sorted.length);
    function build(a,b) {
      if (a >= b) return -Infinity;
      const m = (a+b) >> 1;
      return ends[m] = Math.max(sorted[m].until ?? sorted[m].since, build(a,m), build(m+1,b));
    }
    build(0,sorted.length);
    function query(lo,hi) {
      const found = [];
      function visit(a,b) {
        if (a >= b || sorted[a].since > hi) return;
        const m = (a+b) >> 1;
        if (ends[m] < lo) return;
        visit(a,m);
        const e = sorted[m];
        if (e.since <= hi && (e.until ?? e.since) >= lo) found.push(e);
        visit(m+1,b);
      }
      visit(0,sorted.length);
      return found;
    }
    return {pieces, hasPoints, query};
  }

  function solve(events, scale, count, previous, measure, mode, pins, assignments,
                 pieces = displayPieces(events), minLevel = 0) {
    const level = Math.max(minLevel, levelAt(scale, previous?.level));
    // Reserve half-open time intervals. Minimum paint widths and text padding
    // must never turn neighbouring periods into competing reservations.
    const periods = Array.from({length:count}, () => []);
    const bars = Array.from({length:count}, () => []);
    // Periods, captions and bare dots have independent collision domains.
    const captions = Array.from({length:count}, () => []);
    const dots = [];
    const slots = new Map(), overflow = [];
    const origin = pieces[0]?.since ?? 0;
    const dated = pieces.filter(e => e.since != null).map(event => {
      const point = isPoint(event);
      const pos = (event.since - origin) / DAY * scale;
      const duration = point ? 0 : (event.until - event.since) / DAY * scale;
      const prior = (point ? previous?.slots : previous?.periodSlots ?? previous?.slots)?.get(key(event));
      const old = prior && prior.since === event.since && prior.until === event.until ? prior : null;
      const saved = assignments?.get(key(event));
      const pin = Object.hasOwn(pins, event.uuid) ? pins[event.uuid] : null;
      const pinned = pin?.track ?? (saved?.manual ? saved.track : null);
      return {event, point, pos, duration, old, pinned, pin, saved};
    });
    const sameScale = previous?.scale === scale && previous.count === count;
    function priority(item) {
      if (item.pinned != null) return 0;
      if (item.old && (sameScale || !item.point)) return 1;
      return item.point === (mode === "points") ? 2 : 3;
    }
    dated.sort((a,b) => Number(a.point) - Number(b.point) || priority(a) - priority(b) || Number(!!b.old) - Number(!!a.old) ||
      b.duration - a.duration || a.pos - b.pos);

    for (const {event, point, pos, duration, old, pinned, pin, saved} of dated) {
      const preferred = pinned ?? old?.track;
      if (!point) {
        let best = null;
        const fixed = saved && mode === "points" ? count - 1 - saved.track : saved?.track;
        if (fixed != null && (fixed < 0 || fixed >= count)) {
          overflow.push({event, pos});
          continue;
        }
        for (let track = fixed ?? 0; track < count; track++) {
          const index = gap(periods[track], event.since, event.until, 0);
          if (index < 0) continue;
          const cost = preferred != null ? Math.abs(track - preferred)
            : mode === "points" ? count - 1 - track : track;
          if (!best || cost < best.cost) best = {track, index, cost};
          if (fixed != null || !cost) break;
        }
        if (!best) { overflow.push({event, pos}); continue; }
        const {track, index} = best;
        periods[track].splice(index, 0, {start:event.since, end:event.until});
        bars[track].splice(index, 0, {start:pos, end:pos + duration});
        slots.set(key(event), {since:event.since, until:event.until, title:event.abstract, track,
          width:duration, offset:0, point, level});
        continue;
      }
      const outer = mode === "periods";
      const maxWidth = [9, 88, 132, 214][pin?.expanded ? Math.max(level, 2) : level];
      // At overview scale all automatic dots share a single collision row.
      // Testing every track or measuring text cannot change the outcome.
      if (maxWidth === 9 && pin?.offset == null) {
        const start = pos - 4.5, end = pos + 4.5;
        const i = gap(dots, start, end);
        if (i < 0) { overflow.push({event, pos}); continue; }
        dots.splice(i, 0, {start, end});
        const track = preferred != null ? Math.min(count-1, Math.max(0,preferred))
          : outer ? count-1 : mode === "auto" && count > 1 ? 1 : 0;
        slots.set(key(event), {since:event.since, until:event.until, title:event.abstract,
          track, width:9, offset:-4.5, point, level});
        continue;
      }
      const desired = Math.min(maxWidth,
        Math.max(54, Math.ceil(measure(event, level, maxWidth - 10)) + 22));
      const options = [...new Set([desired, Math.min(desired, 76), 9])];
      let best = null;
      function trySlot(track, width, offset, cost) {
        if (track < 0 || track >= count || (best && best.cost <= cost)) return;
        const start = pos + offset, end = start + width;
        const row = width <= 10 ? dots : captions[track];
        const index = gap(row, start, end);
        if (index < 0) return;
        // Preserve existing labels. New ones may float over a bar if other rows are full.
        if (width > 10 && cost >= 0 && gap(bars[track], start, end) < 0) cost += 90;
        if (best && best.cost <= cost) return;
        best = {start, end, width, track, offset, cost, index};
      }
      if (pin?.offset != null) trySlot(pinned, desired, pin.offset - desired/2, -2);
      // Reuse an established placement before trying to spend more space.
      if (sameScale && old && old.title === event.abstract && !pin?.expanded && (pinned == null || pinned === old.track)) {
        trySlot(old.track, old.width, old.offset, -1);
      }
      if (!best) {
        for (const [rank,width] of options.entries()) {
          const offsets = width === 9 ? [-4.5] :
            [6, -width-6, -width/2, 24, -width-24];
          for (let track = 0; track < count; track++) {
            const order = mode === "auto"
              ? (track === 0 ? 3 : track - 1)
              : outer ? count - 1 - track : track;
            const movement = preferred == null ? 0 :
              Math.abs(track - preferred) * (pinned == null ? 14 : 1000);
            for (const offset of offsets) {
              const drift = old ? Math.abs(offset + width/2 - old.offset - old.width/2) : 0;
              const cost = rank * 150 + movement + order * 2 +
                (offset === 6 ? 0 : offset === -width-6 ? 3 : offset === -width/2 ? 4 : 7) + drift * 0.04;
              trySlot(track, width, offset, cost);
            }
          }
          if (best && pinned == null) break;
        }
      }
      if (!best) { overflow.push({event, pos}); continue; }
      const row = best.width <= 10 ? dots : captions[best.track];
      row.splice(best.index, 0, best);
      slots.set(key(event), {since:event.since, until:event.until, title:event.abstract, track:best.track,
        width:best.width, offset:best.offset, point, level});
    }

    // Only unplaceable events go into the outer rail. Keep membership
    // anchored in time so panning cannot split or merge a group.
    const groups = [];
    for (const {event, pos} of overflow.sort((a,b) => a.pos - b.pos)) {
      let group = groups.at(-1);
      if (!group || pos - group.pos >= CHIP + GAP) {
        group = {pos, events:[], width:CHIP};
        groups.push(group);
      }
      group.events.push(event);
    }
    return {events, pieces, scale, count, level, slots, groups, mode, hasPoints:dated.some(d => d.point)};
  }
  return {solve, arrange, levelAt, indexEvents, isPoint, key, fragments, possible};
})();


const styles = `
.ht-root {position:relative;width:100%;height:100%;overflow:hidden;}
  .ht-canvas { touch-action:none; width:100%; height:100%; display:block; cursor:grab; }
  .ht-canvas.dragging { cursor:grabbing; }
  .ht-guides { position:absolute; inset:0; pointer-events:none; z-index:4; }
  .ht-guides::before, .ht-guides::after { content:""; position:absolute; background:#315facc9; }
  .ht-guides::before { left:var(--x); top:0; width:1px; height:100%; }
  .ht-guides::after { top:var(--y); left:0; height:1px; width:100%; }
  .ht-tooltip { position:absolute; box-sizing:border-box; width:max-content; max-width:min(400px, 100%); max-height:100%;
    overflow:hidden; padding:7px 10px; background:#14243af5; color:#dbe7f5; border-radius:7px;
    font:12px/1.55 'Segoe UI',sans-serif; font-variant-numeric:tabular-nums; box-shadow:0 4px 14px #0f172a24; }
  .ht-tooltip > div { display:flex; justify-content:space-between; align-items:baseline; gap:14px; white-space:nowrap; }
  .ht-tooltip span { min-width:0; overflow:hidden; text-overflow:ellipsis; }
  .ht-tooltip span + span { flex-shrink:0; max-width:100%; color:#abd9ff; }
  .ht-tooltip.event-tip > div { flex-wrap:wrap; row-gap:0; }
  .ht-tooltip.event-tip span { white-space:normal; overflow-wrap:anywhere; }
  .ht-tooltip > div:first-child { color:white; font-size:13px; font-weight:600; }

`;
const chinese = {
  "Partially resolved": "部分已解",
  "One of these dates": "其中之一",
  "Unresolved": "待解",
  "invalid": "无效日期",
  "Drag to move axis": "拖动轴线调整位置",
  "Drag to resize threads": "拖动调整线索宽度",
  "(no time)": "（时间不详）",
  "(untitled)": "（无标题）",
  "No events here": "此处没有事件",
  "{year} BC": "公元前{year}",
  "{year}-Q{quarter}": "{year}第{quarter}季度",
  "Year {year} / {total}": "第{year}/{total}年",
  "Day {day} / {total}": "第{day}/{total}天",
  "Cursor {date}": "准星 {date}",
  "Part of {names}": "所属 {names}",
  "Concurrent {names}": "同期 {names}",
  "{count} events": "{count} 条"
};

class HistoryTimeline {
  constructor(container, options = {}) {
    if (!container?.append) throw new TypeError("A timeline container is required");
    const root = document.createElement("div");
    root.className = "ht-root";
    const style = document.createElement("style");
    style.textContent = styles;
    const canvas = document.createElement("canvas");
    canvas.className = "ht-canvas";
    canvas.tabIndex = 0;
    const guides = document.createElement("div");
    guides.className = "ht-guides";
    guides.hidden = true;
    const tooltip = document.createElement("div");
    tooltip.className = "ht-tooltip";
    guides.append(tooltip);
    root.append(style, canvas, guides);
    container.append(root);
    const ctx = canvas.getContext("2d");
    const controller = new AbortController();
    function listen(target, type, fn, config = {}) {
      target.addEventListener(type, fn, {...config, signal:controller.signal});
    }
    const listeners = new Map();
    function on(name, callback) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      const set = listeners.get(name);
      set.add(callback);
      return () => set.delete(callback);
    }
    function emit(name, payload) {
      for (const callback of listeners.get(name) || []) callback(payload);
    }
    let locale = options.locale || "en";
    function tr(key, args = {}) {
      if (options.translate) return options.translate(key, args);
      const text = (locale === "zh-CN" && chinese[key]) || key;
      return text.replace(/\{(\w+)\}/g, (all, k) => args[k] ?? all);
    }

    let threads = [], selection = null, highlights = new Set();
    let dragStart = null, downPosition = null, resizing = null;
    let tooltipFormatter = options.tooltipFormatter;
    const arrangements = new Map();

    const US_PER_DAY = 86400e6;
    function jdToGregorian(jd) {
      const z = Math.floor(jd + 0.5), f = jd + 0.5 - z;
      const alpha = Math.floor((z - 1867216.25) / 36524.25);
      const a = z + 1 + alpha - Math.floor(alpha / 4);
      const b = a + 1524, c = Math.floor((b - 122.1) / 365.25);
      const d = Math.floor(365.25 * c), e = Math.floor((b - d) / 30.6001);
      const dayFloat = b - d - Math.floor(30.6001 * e) + f;
      const month = e < 14 ? e - 1 : e - 13;
      const year = month > 2 ? c - 4716 : c - 4715;
      const day = Math.floor(dayFloat), frac = dayFloat - day;
      const secs = Math.floor(frac * 86400 + 1e-6);
      return { year, month, day, hour: Math.floor(secs / 3600),
        minute: Math.floor((secs % 3600) / 60), second: secs % 60 };
    }
    function gregorianToJd(y, m, d) {
      const a = Math.floor((14 - m) / 12), y2 = y + 4800 - a, m2 = m + 12 * a - 3;
      return d + Math.floor((153 * m2 + 2) / 5) + 365 * y2 + Math.floor(y2 / 4) -
        Math.floor(y2 / 100) + Math.floor(y2 / 400) - 32045;
    }
    const usToJd = us => us / US_PER_DAY;
    const jdToUs = jd => Math.round(jd * US_PER_DAY);

    const DAY = 1, WEEK = 7, MONTH = 30, QUARTER = 90, YEAR = 365.2425;
    const LEVELS = [
      { name: "minute", days: 1 / 1440, step: 1 }, { name: "10min", days: 10 / 1440, step: 10 },
      { name: "hour", days: 1 / 24, step: 1 }, { name: "6hour", days: 6 / 24, step: 6 },
      { name: "day", days: DAY, step: 1 }, { name: "week", days: WEEK, step: 1 },
      { name: "month", days: MONTH, step: 1 }, { name: "quarter", days: QUARTER, step: 3 },
      { name: "year", days: YEAR, step: 1 }, { name: "2year", days: 2 * YEAR, step: 2 },
      { name: "5year", days: 5 * YEAR, step: 5 }, { name: "10year", days: 10 * YEAR, step: 10 },
      { name: "20year", days: 20 * YEAR, step: 20 }, { name: "50year", days: 50 * YEAR, step: 50 },
      { name: "100year", days: 100 * YEAR, step: 100 }, { name: "200year", days: 200 * YEAR, step: 200 },
      { name: "500year", days: 500 * YEAR, step: 500 }, { name: "1000year", days: 1000 * YEAR, step: 1000 },
      { name: "2000year", days: 2000 * YEAR, step: 2000 }, { name: "5000year", days: 5000 * YEAR, step: 5000 }
    ];
    const FADE_MIN = 50, FADE_FULL = 100, DEMOTE = 300;
    function yearMagnitude(year) {
      let label = String(year);
      if (year >= 10000) {
        const units = locale === "zh-CN"
          ? [[1e8,"亿"], [1e7,"千万"], [1e4,"万"]] : [[1e9,"B"], [1e6,"M"], [1e3,"K"]];
        // Never round two neighbouring years to the same label.
        for (const [factor, unit] of units) {
          if (year >= factor && (year % (factor/100) === 0 || factor <= 10000)) {
            label = String(year / factor) + unit;
            break;
          }
        }
      }
      return label;
    }
    function fmtYear(y) {
      return y <= 0 ? tr("{year} BC", {year:yearMagnitude(1-y)}) : yearMagnitude(y);
    }
    function fmtDate(g) {
      return `${fmtYear(g.year)}-${String(g.month).padStart(2, "0")}-${String(g.day).padStart(2, "0")}`;
    }
    function tickLabel(jd, level) {
      const g = jdToGregorian(jd);
      if (level.name === "month") return `${fmtYear(g.year)}-${String(g.month).padStart(2, "0")}`;
      if (level.name === "quarter") return tr("{year}-Q{quarter}", {year:fmtYear(g.year), quarter:Math.ceil(g.month/3)});
      if (["minute", "10min", "hour", "6hour"].includes(level.name)) {
        return `${fmtDate(g)} ${String(g.hour).padStart(2, "0")}:${String(g.minute).padStart(2, "0")}`;
      }
      if (["day", "week"].includes(level.name)) return fmtDate(g);
      return fmtYear(g.year);
    }
    function snapJd(jd, level) {
      const g = jdToGregorian(jd);
      if (["minute", "10min"].includes(level.name)) {
        const minute = g.minute - g.minute % level.step;
        return gregorianToJd(g.year, g.month, g.day) + (g.hour * 60 + minute) / 1440 - 0.5;
      }
      if (["hour", "6hour"].includes(level.name)) {
        const hour = g.hour - g.hour % level.step;
        return gregorianToJd(g.year, g.month, g.day) + hour / 24 - 0.5;
      }
      if (["day", "week"].includes(level.name)) return Math.floor(jd + 0.5) - 0.5;
      if (["month", "quarter"].includes(level.name)) {
        const m = level.name === "quarter" ? Math.floor((g.month - 1) / 3) * 3 + 1 : g.month;
        return gregorianToJd(g.year, m, 1) - 0.5;
      }
      // Align multi-year marks to the displayed era, keeping astronomical
      // year zero (1 BC) for calendar calculations.
      const yy = g.year <= 0 ? 1 - Math.ceil((1 - g.year) / level.step) * level.step
        : Math.max(1, Math.floor(g.year / level.step) * level.step);
      return gregorianToJd(yy, 1, 1) - 0.5;
    }
    function nextJd(jd, level) {
      if (["minute", "10min", "hour", "6hour", "day", "week"].includes(level.name)) return jd + level.days;
      const g = jdToGregorian(jd + 0.1);
      if (level.name === "month") {
        let m = g.month + 1, y = g.year;
        if (m > 12) { m = 1; y++; }
        return gregorianToJd(y, m, 1) - 0.5;
      }
      if (level.name === "quarter") {
        let m = g.month + 3, y = g.year;
        if (m > 12) { m -= 12; y++; }
        return gregorianToJd(y, m, 1) - 0.5;
      }
      const year = g.year === 1 && level.step > 1 ? level.step : g.year + level.step;
      return gregorianToJd(year, 1, 1) - 0.5;
    }
    function tickLayers(centerJd, pxPerDay, length) {
      const out = [];
      if (!(pxPerDay > 0) || !Number.isFinite(pxPerDay)) return out;
      // Extend the 1–2–5 sequence only when an overview needs coarser ticks.
      while (LEVELS.at(-1).days * pxPerDay <= DEMOTE) {
        const decade = LEVELS.at(-1).step * 2;
        for (const step of [decade, 2 * decade, 5 * decade]) {
          LEVELS.push({name:step + "year", days:step * YEAR, step});
        }
      }
      for (const level of LEVELS) {
        const px = level.days * pxPerDay;
        if (px < FADE_MIN) continue;
        const alpha = px >= FADE_FULL ? 1 : (px - FADE_MIN) / (FADE_FULL - FADE_MIN);
        const role = px < FADE_FULL ? "minor" : px > DEMOTE ? "demoted" : "major";
        const start = centerJd - length / 2 / pxPerDay, end = centerJd + length / 2 / pxPerDay;
        const ticks = []; let t = snapJd(start, level), guard = 0;
        while (t < end && guard++ < 300) { if (t >= start) ticks.push(t); t = nextJd(t, level); }
        out.push({ level, ticks, alpha, role });
        if (px > DEMOTE) break;
      }
      return out;
    }


    const THREAD_COLORS = [["#def3ee", "#a3ded3"], ["#fce9df", "#f5c3ad"], ["#e2edfc", "#b3cff5"],
      ["#fcf1cf", "#efd17a"], ["#e4f2da", "#a7d69b"], ["#eee6fb", "#ccb1f3"]];
    let viewState = { centerJd: usToJd(211813444800000000), pxPerDay: 2, orientation: "horizontal",
      axisOffset: 50, tips: true, threadBackgrounds: true, trackDividers: true, threadMeta: Object.create(null) };

    function threadMeta(source) {
      if (!Object.hasOwn(viewState.threadMeta, source)) {
        const count = Object.keys(viewState.threadMeta).length;
        viewState.threadMeta[source] = { side: count % 2 === 0 ? "right" : "left",
          share: 0.5, colorIdx: count % THREAD_COLORS.length, order: count };
      }
      return viewState.threadMeta[source];
    }


    function signature(tracks) {
      return JSON.stringify(tracks.map(t => [t.name || "", t.events.map(v =>
        typeof v === "string" ? JSON.stringify([v,0,false]) :
          JSON.stringify([v.id,v.part || 0,!!v.manual])).sort()]));
    }


    function changeLayout(thread, items, clear = false) {
      const s = arrangements.get(thread.source);
      if (!s) return;
      const changes = new Map();
      for (const {event, track} of items) {
        const i = event.partIndex ?? 0;
        const target = track != null && !TimelineLayout.isPoint(event) && threadMeta(thread.source).mode === "points"
          ? trackPlans.get(thread.source).count - 1 - track : track;
        changes.set(JSON.stringify([event.uuid, i]), {id:event.uuid, part:i, target});
      }
      s.tracks = s.tracks.map(row => ({...row, events:row.events.filter(v => {
        const ref = typeof v === "string" ? [v,0] : [v.id,v.part || 0];
        return !(clear && v.manual) && !changes.has(JSON.stringify(ref));
      })}));
      for (const {id, part, target} of changes.values()) {
        if (target == null) continue;
        while (s.tracks.length <= target) s.tracks.push({name:"",events:[]});
        s.tracks[target].events.push({id, part, manual:true});
      }
      if (clear) s.offsets = Object.create(null);
      arrange(thread);
    }

    // Thread identity is local to the widget. No file or server is required.
    function eventIndex(record) {
      const uuid = record.uuid ?? record.id;
      if (typeof uuid !== "string" || !uuid) throw new TypeError("Missing event id");
      if (record.uuid && !record.time && record.abstract != null) return record;
      const time = record.time ?? {};
      const since = time.start ?? record.since ?? time.parts?.[0]?.start.lo ?? null;
      return {...record, uuid, abstract:record.title ?? record.abstract ?? "",
        time_text:time.text ?? record.time_text, since, until:time.end ?? record.until ?? since,
        temporal:record.temporal ?? (time.parts ? time : undefined),
        part_of:record.parentIds ?? record.part_of};
    }
    function indexEvents(records) {
      const events = records.map(eventIndex);
      if (new Set(events.map(e => e.uuid)).size !== events.length) throw new Error("Duplicate event id");
      return events;
    }
    function refreshSelection() {
      if (!selection) return;
      const next = findEvent(selection.eventId, selection.threadId);
      if (next?.event === selection.event) return;
      selection = next;
      emit("selectionChanged", selection);
    }
    function threadById(id) {
      const thread = threads.find(t => t.source === id);
      if (!thread) throw new Error("Unknown thread: " + id);
      return thread;
    }
    function installArrangement(id, layout) {
      if (layout != null && ((layout.version != null && layout.version !== 1) ||
          !Array.isArray(layout.tracks) || layout.tracks.some(row => !Array.isArray(row?.events))))
        throw new TypeError("Invalid timeline layout");
      const tracks = structuredClone(layout?.tracks || []);
      arrangements.set(id, {tracks, signature:layout ? signature(tracks) : null,
        offsets:Object.create(null)});
      trackPlans.delete(id);
      zoomHistory.delete(id);
    }
    function arrange(thread, reset = false, repair = false) {
      const threadId = thread.source, state = arrangements.get(threadId);
      const next = TimelineLayout.arrange(thread.events, state.tracks, state.assignments, reset, repair);
      state.assignments = next.assignments;
      const sig = signature(next.tracks);
      if (sig === state.signature) return;
      state.tracks = next.tracks;
      state.signature = sig;
      emit("layoutChanged", {threadId});
    }
    function exportLayout(id) {
      threadById(id);
      return {version:1, tracks:structuredClone(arrangements.get(id).tracks)};
    }
    function importLayout(id, data, config = {}) {
      const thread = threadById(id);
      installArrangement(id, data);
      arrange(thread, false, config.repairDefault);
      redraw();
    }
    function setThreads(list) {
      const ids = new Set();
      const next = list.map((item, n) => {
        const source = item.id;
        if (typeof source !== "string" || ids.has(source)) throw new Error("Invalid thread id");
        ids.add(source);
        const meta = threadMeta(source);
        const side = item.side ?? meta.side, share = item.weight ?? meta.share;
        Object.assign(meta,{side,share,order:n,mode:item.mode ?? meta.mode});
        return {source,title:item.title || source, side,share,order:n,
          colorIdx:item.colorIndex ?? meta.colorIdx, fixedColors:item.colors,
          events:indexEvents(item.events || [])};
      });
      for (const id of arrangements.keys()) if (!ids.has(id)) {
        arrangements.delete(id); trackPlans.delete(id); zoomHistory.delete(id);
      }
      threads = next;
      refreshSelection();
      threads.forEach((t,i) => {
        const item = list[i];
        if (!arrangements.has(t.source) || item.layout) installArrangement(t.source, item.layout);
        arrange(t, false, item.repairDefault);
      });
      redraw();
      threadChanged();
    }
    function threadInfo(t) {
      return {id:t.source, title:t.title, side:t.side, weight:t.share,
        mode:threadMeta(t.source).mode || "auto", colorIndex:t.colorIdx, colors:t.fixedColors};
    }
    function threadChanged() {
      emit("threadChanged", threads.map(threadInfo));
    }
    function updateThread(id, options) {
      const t = threadById(id), meta = threadMeta(id);
      if (options.title != null) t.title = options.title;
      if (options.side) t.side = meta.side = options.side;
      if (options.weight > 0) t.share = meta.share = options.weight;
      if (options.mode) meta.mode = options.mode;
      if (options.colors) t.fixedColors = options.colors;
      if (options.index != null) {
        threads.splice(threads.indexOf(t),1);
        threads.splice(options.index,0,t);
      }
      redraw();
      threadChanged();
    }
    function setEvents(id, records) {
      const thread = threadById(id);
      thread.events = indexEvents(records);
      refreshSelection();
      patchGeometry(new Set([thread]));
    }
    function applyChanges(batch) {
      const affected = new Set();
      for (const delta of Array.isArray(batch) ? batch : [batch]) {
        const thread = threadById(delta.threadId);
        const changes = new Map((delta.removed || []).map(id => [id,null]));
        for (const value of [...(delta.added || []), ...(delta.updated || [])]) {
          const record = eventIndex(value);
          changes.set(record.uuid,record);
        }
        patchRecords(thread.events,changes,() => true);
        affected.add(thread);
      }
      if (selection && affected.has(threadById(selection.threadId))) refreshSelection();
      patchGeometry(affected);
    }
    function optimizeLayout(id) {
      for (const thread of threads) if (id == null || thread.source === id) {
        arrange(thread,true);
        trackPlans.delete(thread.source);
        zoomHistory.delete(thread.source);
      }
      redraw();
    }
    function pin(id, eventId, track, part = 0) {
      const thread = threadById(id);
      if (track != null && (!Number.isInteger(track) || track < 0 || track > 10000))
        throw new RangeError("Invalid track");
      const record = thread.events.find(e => e.uuid === eventId);
      const event = record && Number.isInteger(part) && TimelineLayout.fragments(record)[part];
      if (!event) throw new RangeError("Unknown event or part");
      delete arrangements.get(id).offsets[eventId];
      changeLayout(thread,[{event,track}]);
      redraw();
    }
    function getViewState() {
      const {centerJd, pxPerDay, orientation, axisOffset, tips, threadBackgrounds, trackDividers} = viewState;
      return {centerJd, pxPerDay, orientation, axisOffset, tips, threadBackgrounds, trackDividers};
    }
    function persist() { emit("viewportChanged", getViewState()); }
    function setViewState(values, {silent = false} = {}) {
      const before = getViewState();
      for (const k of Object.keys(before)) if (values[k] != null) viewState[k] = values[k];
      if (!Number.isFinite(viewState.centerJd) || !Number.isFinite(viewState.pxPerDay) ||
          viewState.pxPerDay <= 0 || !["horizontal","vertical"].includes(viewState.orientation)) {
        Object.assign(viewState,before);
        throw new RangeError("Invalid viewport");
      }
      if (["centerJd","pxPerDay","orientation","axisOffset"].some(k => before[k] !== viewState[k])) layout();
      if (!viewState.tips) hideTips();
      draw();
      if (!silent) persist();
    }
    function redraw() { layout(); draw(); }
    function goTo(us, options = {}) {
      const values = {centerJd:usToJd(us)};
      if (options.spanDays > 0) values.pxPerDay = clamp(axisLength()/options.spanDays, 1e-11, 1e8);
      setViewState(values);
    }
    function setRange(start,end) {
      if (!(end > start)) throw new RangeError("Empty time range");
      goTo(start + (end-start)/2,{spanDays:usToJd(end-start)});
    }
    function setLocale(code) {
      locale = code;
      trackPlans.clear();
      zoomHistory.clear();
      redraw();
    }
    function paintSelection() {
      if (!selection && !highlights.size) return;
      ctx.save();
      for (const item of layoutItems) {
        const matches = e => selection?.threadId === item.thread.source && selection.eventId === e.uuid;
        const events = item.group || [item.event];
        const active = events.some(matches);
        if (!active && !events.some(e => highlights.has(e.uuid))) continue;
        ctx.strokeStyle = active ? "#1e56b1" : "#cd8217";
        ctx.lineWidth = 2;
        ctx.strokeRect(item.x,item.y,item.w,item.h);
      }
      ctx.restore();
    }
    function findEvent(id, threadId) {
      for (const thread of threads) {
        if (threadId != null && threadId !== thread.source) continue;
        const event = thread.events.find(e => e.uuid === id);
        if (event) return {threadId:thread.source, eventId:id, event};
      }
      return null;
    }
    function selectEvent(id, threadId) {
      selection = id == null ? null : findEvent(id,threadId);
      draw();
      emit("selectionChanged", selection);
    }
    function hitInfo(pos,item = itemAt(pos.x,pos.y)) {
      const thread = item?.thread || threadAt(pos.x,pos.y);
      const axis = viewState.orientation === "horizontal" ? pos.x : pos.y;
      const threadId = thread?.source;
      const event = item?.group ? null : item?.event;
      return {...pos,side:sideAt(pos.x,pos.y),threadId, eventId:event?.uuid, event, group:item?.group,
        part:event?.partIndex ?? 0,track:item?.track,
        pinned:event && arrangements.get(threadId)?.assignments.get(TimelineLayout.key(event))?.manual,
        time:jdToUs(axisToTime(axis)),date:clickedTimeText(pos.x,pos.y),
        eventTime:event && tipTime(event), progress:event && !item.point ? (axis-item.t0)/(item.t1-item.t0) : null};
    }
    function activate(e, twice) {
      const pos = canvasPosition(e);
      if (downPosition && Math.hypot(pos.x-downPosition.x,pos.y-downPosition.y)>6) return;
      const info = hitInfo(pos);
      if (info.group) { if (!twice) emit("groupClick", info); return; }
      if (info.eventId) {
        if (!twice) selectEvent(info.eventId, info.threadId);
        emit(twice ? "eventDoubleClick" : "eventClick", info);
      } else if (twice) emit("blankDoubleClick", info);
    }
    listen(canvas, "click", e => activate(e,false));
    listen(canvas, "dblclick", e => activate(e,true));
    listen(canvas, "contextmenu", e => {
      if (!listeners.get("contextMenu")?.size) return;
      e.preventDefault();
      hideTips();
      emit("contextMenu", {...hitInfo(canvasPosition(e)), clientX:e.clientX,clientY:e.clientY});
    });

    // Vertical captions use upright graphemes. Keep combining marks and emoji
    // together, and substitute vertical punctuation where Unicode supplies it.
    const verticalSegmenter = Intl.Segmenter && new Intl.Segmenter(undefined, {granularity:"grapheme"});
    const verticalForms = new Map(Array.from("（）《》〈〉「」『』【】…—", (c,i) =>
      [c, "︵︶︽︾︿﹀﹁﹂﹃﹄︻︼︙︱"[i]]));
    const verticalCache = new Map();
    const GLYPH_STEP = 14;
    function verticalGlyphs(text) {
      if (!verticalCache.has(text)) {
        const units = verticalSegmenter ? Array.from(verticalSegmenter.segment(text), s => s.segment) : Array.from(text);
        const cells = units.map(unit => verticalForms.get(unit) ?? unit);
        if (verticalCache.size >= 2048) verticalCache.delete(verticalCache.keys().next().value);
        verticalCache.set(text, cells);
      }
      return verticalCache.get(text);
    }
    function labelLength(text) {
      return viewState.orientation === "vertical"
        ? verticalGlyphs(text).length * GLYPH_STEP : ctx.measureText(text).width;
    }
    function pointCaption(event, level, available, before = false) {
      const title = event.abstract || tr("(untitled)");
      if (level !== 3) return title;
      const date = fmtIndexTime(event);
      const full = before ? date + "  ·  " + title : title + "  ·  " + date;
      return labelLength(full) <= available ? full : title;
    }
    function verticalLabel(text, x, center, available, outline = false, align = "center") {
      const cells = verticalGlyphs(text);
      const count = Math.min(cells.length, Math.floor(available / GLYPH_STEP));
      const slack = available - count * GLYPH_STEP;
      const inset = align === "left" ? 0 : align === "right" ? slack : slack/2;
      const top = center - available/2 + inset + GLYPH_STEP/2;
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      for (let i = 0; i < count; i++) {
        const glyph = count > 1 && i === count - 1 && count < cells.length ? "︙" : cells[i];
        const y = top + i * GLYPH_STEP;
        if (outline) ctx.strokeText(glyph, x, y, ITEM_H - 2);
        ctx.fillText(glyph, x, y, ITEM_H - 2);
      }
    }

    const trackPlans = new Map();
    const RAIL = 20, BASE = 12;
    function baseline(band) {
      return band.thread.side === "right" ? band.start + 5 : band.start + band.bandSize - 5;
    }
    // Retain a short zoom history. Returning to the same density restores the
    // earlier track choices, even when a tighter scale forced a temporary move.
    const zoomHistory = new Map();
    function itemBounds(item) {
      return [Math.min(item.anchor, item.t0) - 6, Math.max(item.anchor, item.t1) + 6];
    }
    // Measure from the axis on either side. Painting and event placement share
    // the same origin, including when a resized band can barely fit one track.
    function trackInset(band, track) {
      return Math.min(BASE, Math.max(0, band.bandSize - ITEM_H)) + track * (ITEM_H + TRACK_GAP);
    }
    function paintBandBackground(band, count) {
      const {thread, start, bandSize} = band;
      const horizontal = viewState.orientation === "horizontal";
      const length = axisLength();
      if (viewState.threadBackgrounds) {
        ctx.fillStyle = itemColor(thread)[0];
        if (horizontal) roundRect(ctx, 0, start, length, bandSize, 5);
        else roundRect(ctx, start, 0, bandSize, length, 5);
        ctx.fill();
      }
      if (!viewState.trackDividers || count < 2) return;
      const forward = thread.side === "right";
      const origin = forward ? start : start + bandSize;
      ctx.fillStyle = "#344d692b";
      for (let track = 1; track < count; track++) {
        const distance = trackInset(band, track) - TRACK_GAP / 2;
        const edge = Math.floor(origin + (forward ? distance : -distance));
        if (horizontal) ctx.fillRect(0, edge, length, 1);
        else ctx.fillRect(edge, 0, 1, length);
      }
    }
    function planForBand(thread, count, changed) {
      const meta = threadMeta(thread.source);
      const mode = meta.mode || "auto";
      let plan = trackPlans.get(thread.source);
      const state = arrangements.get(thread.source);
      const scale = viewState.pxPerDay, orientation = viewState.orientation;
      const refresh = changed || !plan || plan.events !== thread.events ||
        plan.assignments !== state?.assignments;
      const index = refresh ? TimelineLayout.indexEvents(thread.events) : plan.index;
      const assignments = state.assignments;
      const small = index.pieces.length <= 256;
      // Include the longest floating label, manual offsets and a pan reserve.
      const left = jdToUs(axisToTime(-256)), right = jdToUs(axisToTime(axisLength()+256));
      const covers = p => p && p.lo <= left && p.hi >= right;
      if (refresh || plan.count !== count || plan.orientation !== orientation ||
          plan.scale !== scale || plan.mode !== mode || !covers(plan)) {
        if (refresh || plan.mode !== mode) zoomHistory.set(thread.source, new Map());
        const history = zoomHistory.get(thread.source);
        const current = plan?.mode === mode && plan.orientation === orientation ? plan : null;
        const minLevel = options.preferPointLabels ? 1 : 0;
        const level = Math.max(minLevel, TimelineLayout.levelAt(scale, current?.level));
        const key = [orientation, count, scale.toPrecision(10), level].join("/");
        const saved = history.get(key);
        if (covers(saved)) {
          plan = saved;
        } else {
          const lo = small ? -Infinity : jdToUs(axisToTime(-512));
          const hi = small ? Infinity : jdToUs(axisToTime(axisLength()+512));
          const pieces = small ? index.pieces : index.query(lo,hi);
          ctx.font = "12px 'Segoe UI', sans-serif";
          const previous = saved || current;
          plan = TimelineLayout.solve(thread.events, scale, count, previous,
            (e, detail, width) => labelLength(pointCaption(e, detail, width)),
            mode, state?.offsets ?? meta.pins ?? {},
            assignments, pieces, minLevel);
          const placed = pieces.filter(e => plan.slots.has(TimelineLayout.key(e)));
          Object.assign(plan, {orientation, index, lo, hi, placed,
            assignments:state?.assignments, hasPoints:index.hasPoints});
        }
        history.delete(key);
        history.set(key, plan);
        // Budget slots separately from the much cheaper shared event references.
        let slots = 0, references = 0;
        for (const cached of history.values()) {
          slots += cached.slots.size;
          references += cached.pieces.length;
        }
        while (history.size > 1 && (history.size > 32 || slots > 60000 || references > 200000)) {
          const oldest = history.keys().next().value;
          slots -= history.get(oldest).slots.size;
          references -= history.get(oldest).pieces.length;
          history.delete(oldest);
        }
        trackPlans.set(thread.source, plan);
      }
      return plan;
    }

    function layoutBand(band, changed = false) {
      const {thread, start, bandSize} = band;
      const count = Math.max(1, Math.floor((bandSize - RAIL - BASE + TRACK_GAP) / (ITEM_H + TRACK_GAP)));
      const plan = planForBand(thread, count, changed);
      const items = [];
      function project(event, track, offset, width, point, group = null) {
        const anchor = timeToAxis(usToJd(event.since));
        const t0 = anchor + offset;
        // Project both ends identically so adjacent intervals share the exact edge.
        const t1 = point || group ? t0 + width : timeToAxis(usToJd(event.until));
        width = t1 - t0;
        const height = group ? 16 : ITEM_H;
        const shift = group ? bandSize - height - 1 : trackInset(band, track);
        const cross = thread.side === "right" ? start + shift : start + bandSize - height - shift;
        const rect = viewState.orientation === "horizontal"
          ? {x:t0, y:cross, w:width, h:height} : {x:cross, y:t0, w:height, h:width};
        items.push({event, thread, anchor, t0, t1, track, bandSize, point, group, cross,
          height, level:plan.level, ...rect});
      }
      for (const event of plan.placed) {
        const slot = plan.slots.get(TimelineLayout.key(event));
        if (slot) project(event, slot.track, slot.offset, slot.width, slot.point);
      }
      const badges = [];
      for (const group of plan.groups) {
        project(group.events[0], -1, -group.width/2, group.width, false, group.events);
        const badge = items.at(-1);
        badges.push([badge.t0 - 5, badge.t1 + 5]);
      }
      if (viewState.orientation === "vertical") {
        const length = axisLength();
        band.nameWindow = titleWindow({t0:10, t1:length-10, blocks:badges}, length);
      }
      const periods = new Map();
      const obstacles = Array.from({length: count}, () => []);
      for (const item of items) {
        if (!item.point && !item.group) periods.set(TimelineLayout.key(item.event),item);
      }
      for (const item of items) {
        if (!item.point) continue;
        const parents = (item.event.part_of || []).map(id => periods.get(id)).filter(p =>
          p && p.event.since <= item.event.since && item.event.since <= p.event.until);
        // Multiple simultaneous parents have no privileged display position.
        const parent = parents.length === 1 ? parents[0] : null;
        item.linked = !!parent;
        item.dot = parent ? parent.cross + ITEM_H/2 : baseline(band);
        item.bare = item.t1 - item.t0 <= 10;
        if (!item.bare) obstacles[item.track].push([item.t0,item.t1]);
        if (parent) obstacles[parent.track].push([item.anchor-6,item.anchor+6]);
        if (item.bare) {
          item.x = (viewState.orientation === "horizontal" ? item.anchor : item.dot) - 5;
          item.y = (viewState.orientation === "horizontal" ? item.dot : item.anchor) - 5;
          item.w = item.h = 10;
        }
      }
      for (const row of obstacles) row.sort((a,b) => a[0]-b[0]);
      // A pan reprojects the buffered window. Sweep disjoint periods in time order
      // instead of scanning every caption for each duration on the same track.
      const cursors = Array(count).fill(0);
      for (const period of [...periods.values()].sort((a,b) => a.t0 - b.t0)) {
        const row = obstacles[period.track];
        let i = cursors[period.track];
        while (i < row.length && row[i][1] <= period.t0) i++;
        cursors[period.track] = i;
        period.blocks = [];
        for (; i < row.length && row[i][0] < period.t1; i++) {
          if (row[i][1] > period.t0) period.blocks.push(row[i]);
        }
      }
      return items;
    }

    function itemColor(thread) {
      return thread.fixedColors || THREAD_COLORS[thread.colorIdx % THREAD_COLORS.length];
    }
    // Keep a duration's title inside the visible portion, in the largest free
    // space when a floating caption or an explicitly linked dot occupies its row.
    function titleWindow(item, length) {
      const lo = Math.max(0, item.t0), hi = Math.min(length, item.t1);
      let left = lo, best = [lo, lo];
      for (const [a,b] of item.blocks) {
        if (b <= left || a >= hi) continue;
        if (a - left > best[1] - best[0]) best = [left, a];
        left = Math.max(left, b);
      }
      return hi - left > best[1] - best[0] ? [left, hi] : best;
    }

    // Paint uncertainty inside the same clipped strip as an ordinary duration.
    function paintTimeBand(event, width, height, horizontal, lo, hi) {
      const x = us => {
        const t = timeToAxis(usToJd(us));
        return horizontal ? t - lo : hi - t;
      };
      if (event.bracket) {
        ctx.strokeStyle = "#995816";
        ctx.lineWidth = 1.5;
        if (width < 9) {
          ctx.beginPath();
          ctx.arc(width/2, height/2, 3, 0, 2*Math.PI);
          ctx.stroke();
          return;
        }
        const y = height - 3;
        ctx.setLineDash([4,3]);
        ctx.beginPath();
        ctx.moveTo(0,y); ctx.lineTo(width,y); ctx.stroke();
        ctx.setLineDash([]);
        for (const [edge,dir,clipped] of [[0,1,Math.min(x(event.since),x(event.until)) < -0.1],
                                         [width,-1,Math.max(x(event.since),x(event.until)) > width+0.1]]) {
          ctx.beginPath();
          if (clipped) {
            ctx.moveTo(edge+dir*4,y-3); ctx.lineTo(edge,y); ctx.lineTo(edge+dir*4,y+3);
          } else {
            ctx.moveTo(edge,y-6); ctx.lineTo(edge,y+2);
          }
          ctx.stroke();
        }
        return;
      }
      ctx.beginPath();
      ctx.rect(0, 1, width, height-2);
      ctx.clip();
      const p = event.part;
      if (!p?.end) return;
      for (const b of [p.start, p.end]) {
        if (b.precision !== "window" && !b.qualifier && b.precision !== "season") continue;
        const a = clamp(Math.min(x(b.lo), x(b.stop)), 0, width);
        const z = clamp(Math.max(x(b.lo), x(b.stop)), 0, width);
        if (a >= z) continue;
        ctx.save();
        ctx.beginPath(); ctx.rect(a,0,z-a,height); ctx.clip();
        ctx.fillStyle = "#ffffff99"; ctx.fillRect(a,0,z-a,height);
        ctx.strokeStyle = "#53678199"; ctx.beginPath();
        for (let i=a-height; i<z; i+=6) {
          ctx.moveTo(i,height); ctx.lineTo(i+height,0);
        }
        ctx.stroke(); ctx.restore();
      }
    }

    function paintItem(item, background = false) {
      const {thread, t0, t1, point, group, height, event, cross} = item;
      if ((point && item.bare) || (!group && !background && t1-t0 < 26)) return;
      const horizontal = viewState.orientation === "horizontal";
      const [lo, hi] = background || group || point
        ? [Math.max(0,t0), Math.min(axisLength(),t1)] : titleWindow(item, axisLength());
      const visible = hi - lo;
      if (visible <= 0) return;
      const color = event.color || itemColor(thread)[1];
      // Exact spans need neither a transformed coordinate system nor a clip.
      if (background && !event.bracket) {
        ctx.fillStyle = color;
        if (horizontal) ctx.fillRect(lo,cross+1,visible,height-2);
        else ctx.fillRect(cross+1,lo,height-2,visible);
        if (visible >= 1 && t0 >= 0) {
          ctx.fillStyle = "#21395740";
          if (horizontal) ctx.fillRect(lo,cross+1,1,height-2);
          else ctx.fillRect(cross+1,lo,height-2,1);
        }
        if (!event.part?.end || ![event.part.start,event.part.end].some(
            b => b.qualifier || b.precision === "window" || b.precision === "season")) return;
      }
      ctx.save();
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      if (background && !group) {
        // Only the geometry uses local strip coordinates.
        if (horizontal) ctx.translate(lo, cross);
        else { ctx.translate(cross, hi); ctx.rotate(-Math.PI/2); }
        paintTimeBand(event, visible, height, horizontal, lo, hi);
      } else if (group) {
        ctx.fillStyle = "#394e73";
        const radius = Math.min(7, visible/2);
        if (horizontal) roundRect(ctx, lo, cross+1, visible, height-2, radius);
        else roundRect(ctx, cross+1, lo, height-2, visible, radius);
        ctx.fill();
        if (visible >= 14) {
          ctx.fillStyle = "#fff";
          if (horizontal) ctx.fillText("+" + group.length, (lo+hi)/2, cross+height/2);
          else {
            ctx.fillText("+", cross+height/2, (lo+hi)/2-6);
            ctx.fillText(String(group.length), cross+height/2, (lo+hi)/2+6, height-3);
          }
        }
      } else if (visible >= 26) {
        const width = (point ? t1-t0 : visible) - 10;
        // Keep the title next to its leader. Extra detail grows away from it.
        const align = !point ? "center" : t0 >= item.anchor ? "left" : t1 <= item.anchor ? "right" : "center";
        const text = point ? pointCaption(event, item.level, width, align === "right")
          : event.abstract || tr("(untitled)");
        const center = point ? (t0+t1)/2 : (lo+hi)/2;
        ctx.lineJoin = "round";
        ctx.lineWidth = point ? 3.5 : 2.5;
        ctx.strokeStyle = point || event.bracket ? "#ffffffed" : color;
        ctx.fillStyle = event.bracket ? "#844609" : point ? "#153d67" : "#162f49";
        if (horizontal) {
          const label = ellipsize(text, width);
          ctx.textAlign = align;
          const x = align === "left" ? t0 + 5 : align === "right" ? t1 - 5 : center;
          ctx.strokeText(label, x, cross+height/2);
          ctx.fillText(label, x, cross+height/2);
        } else {
          verticalLabel(text, cross+height/2, center, width, true, align);
        }
      }
      ctx.restore();
    }

    function paintEvents(dirty) {
      const visible = layoutItems.filter(item => {
        const [lo, hi] = itemBounds(item);
        return hi >= 0 && lo <= axisLength() && (!dirty || dirty.some(([a,b]) => lo <= b && hi >= a));
      });
      const horizontal = viewState.orientation === "horizontal";
      const xy = (t,c) => horizontal ? [t,c] : [c,t];
      const periods = visible.filter(i => !i.point && !i.group);
      const points = visible.filter(i => i.point);
      for (const item of periods) paintItem(item, true);
      for (const {event, anchor, dot, t0, t1, cross, bare} of points) {
        if (bare) continue;
        const mid = cross + ITEM_H/2;
        const target = clamp(anchor,t0+1,t1-1);
        ctx.beginPath();
        ctx.moveTo(...xy(anchor, dot));
        if (anchor < t0 || anchor > t1) {
          ctx.lineTo(...xy(anchor,mid));
          ctx.lineTo(...xy(target,mid));
        } else {
          ctx.lineTo(...xy(anchor,mid - Math.sign(mid-dot)*8));
        }
        ctx.setLineDash(event.part?.choice || event.part?.start.qualifier ? [3,2] : []);
        ctx.strokeStyle = "#53799db0";
        ctx.lineWidth = 1.15;
        ctx.stroke(); ctx.setLineDash([]);
      }
      for (const item of periods) paintItem(item);
      for (const item of points) paintItem(item);
      const paintedDots = new Set();
      for (const {event, anchor, dot, linked} of points) {
        const key = anchor + "/" + dot;
        if (paintedDots.has(key)) continue;
        paintedDots.add(key);
        ctx.beginPath();
        ctx.arc(...xy(anchor,dot), 3.5, 0, Math.PI*2);
        const q = event.part?.start.qualifier;
        const hollow = event.part?.choice || q === "?" || q === "%";
        ctx.save();
        if (q === "~" || q === "%") { ctx.shadowColor = "#336aab"; ctx.shadowBlur = 6; }
        ctx.fillStyle = hollow ? "#fff" : linked ? "#184b68" : "#336aab";
        ctx.fill();
        ctx.lineWidth = 1.25; ctx.strokeStyle = hollow ? "#995816" : "#fff"; ctx.stroke();
        ctx.restore();
      }
      for (const item of visible) if (item.group) paintItem(item);
    }


    let layoutItems = [], bands = [], dividers = [];
    const crossPos = pos => viewState.orientation === "horizontal" ? pos.y : pos.x;
    const direction = side => side === "right" ? 1 : -1;
    const clamp = (v, low, high) => Math.max(low, Math.min(high, v));
    function resize() {
      canvas.width = canvas.clientWidth * devicePixelRatio;
      canvas.height = canvas.clientHeight * devicePixelRatio;
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      layout(); draw();
    }
    const axisLength = () => viewState.orientation === "horizontal" ? canvas.clientWidth : canvas.clientHeight;
    const crossLength = () => viewState.orientation === "horizontal" ? canvas.clientHeight : canvas.clientWidth;
    const crossCenter = () => crossLength() * (0.15 + 0.70 * viewState.axisOffset / 100);
    function timeToAxis(jd) { return axisLength() / 2 + (jd - viewState.centerJd) * viewState.pxPerDay; }
    function axisToTime(pos) { return viewState.centerJd + (pos - axisLength() / 2) / viewState.pxPerDay; }
    const ITEM_H = 22, TRACK_GAP = 4;
    const THREAD_GAP = 6, CROSS_EDGE_MARGIN = 25, AXIS_LABEL_CLEARANCE = 34;

    // Tick labels are drawn below a horizontal axis and to the left of a vertical
    // one.  Reserve that side of the axis so the nearest event cannot cover them.
    function axisGap(side) {
      if (side !== axisLabelSide()) return THREAD_GAP;
      return viewState.orientation === "vertical" ? 56 : AXIS_LABEL_CLEARANCE;
    }
    function axisLabelSide() {
      return viewState.orientation === "horizontal" ? "right" : "left";
    }
    function sideBudget(side) {
      const available = side === "left" ? crossCenter() : crossLength() - crossCenter();
      return Math.max(ITEM_H, available - CROSS_EDGE_MARGIN - axisGap(side));
    }

    function layout() {
      frozenTip = false;
      guides.hidden = true;
      layoutItems = [];
      bands = [];
      dividers = [{ at: crossCenter(), axis: true }];
      const center = crossCenter();
      for (const side of ["left", "right"]) {
        const sideThreads = threads.filter(t => t.side === side);
        if (!sideThreads.length) continue;
        const budget = sideBudget(side) - THREAD_GAP * (sideThreads.length - 1);
        const minimum = clamp(budget / sideThreads.length, ITEM_H, ITEM_H + RAIL);
        const free = Math.max(0, budget - minimum * sideThreads.length);
        const totalShare = sideThreads.reduce((sum, t) => sum + t.share, 0);
        const sign = direction(side);
        let nearEdge = center + sign * axisGap(side);
        let previous = null;
        for (const thread of sideThreads) {
          const bandSize = minimum + free * thread.share / totalShare;
          const start = side === "right" ? nearEdge : nearEdge - bandSize;
          const band = { thread, start, bandSize };
          bands.push(band);
          if (previous && free > 0) {
            dividers.push({ at: nearEdge - sign * THREAD_GAP / 2, previous, thread,
              sign, unitsPerPixel: totalShare / free });
          }
          previous = thread;
          for (const item of layoutBand(band)) layoutItems.push(item);
          nearEdge = side === "right" ? nearEdge + bandSize + THREAD_GAP : nearEdge - bandSize - THREAD_GAP;
        }
      }
    }
    function roundRect(c, x, y, w, h, r) {
      c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r);
      c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
    }
    function ellipsize(text, maxPx) {
      if (ctx.measureText(text).width <= maxPx) return text;
      while (text && ctx.measureText(text + "…").width > maxPx) text = text.slice(0, -1);
      return text + "…";
    }
    function draw(dirty = null) {
      const W = canvas.clientWidth, H = canvas.clientHeight;
      ctx.textAlign = "left";
      ctx.clearRect(0, 0, W, H); ctx.fillStyle = "#f5f7fb"; ctx.fillRect(0, 0, W, H);
      ctx.font = "12px 'Segoe UI', sans-serif"; ctx.textBaseline = "alphabetic";
      for (const band of bands) {
        const {thread, start, bandSize} = band;
        const plan = trackPlans.get(thread.source);
        paintBandBackground(band, plan?.count ?? 0);
        if (plan?.hasPoints) {
          const rail = baseline({thread, start, bandSize});
          ctx.fillStyle = "#7794b44d";
          if (viewState.orientation === "horizontal") ctx.fillRect(0,rail-0.5,W,1);
          else ctx.fillRect(rail-0.5,0,1,H);
        }
        if (bandSize < ITEM_H + RAIL) continue;
        ctx.fillStyle = "#6b7280"; ctx.save();
        const labelCross = thread.side === "right" ? start + bandSize - 5 : start + 14;
        if (viewState.orientation === "horizontal") ctx.fillText(thread.title, 8, labelCross);
        else {
          const label = thread.title;
          const [top, bottom] = band.nameWindow;
          const length = Math.min(labelLength(label), bottom-top);
          const x = thread.side === "right" ? start+bandSize-RAIL/2 : start+RAIL/2;
          verticalLabel(label, x, top+length/2, length);
        }
        ctx.restore();
      }
      const axisPos = crossCenter();
      ctx.strokeStyle = "#787878"; ctx.lineWidth = 2; ctx.beginPath();
      if (viewState.orientation === "horizontal") { ctx.moveTo(0, axisPos); ctx.lineTo(W, axisPos); }
      else { ctx.moveTo(axisPos, 0); ctx.lineTo(axisPos, H); }
      ctx.stroke();
      const layers = tickLayers(viewState.centerJd, viewState.pxPerDay, axisLength());
      // Wide year labels from adjacent layers can overlap at 2/5 intervals.
      const yearLabels = layers.find(l => l.role === "major" && l.level.days >= YEAR);
      for (let i = layers.length - 1; i >= 0; i--) {
        const layer = layers[i], alpha = layer.role === "demoted" ? 0.3 : layer.alpha;
        for (const tick of layer.ticks) {
          const pos = timeToAxis(tick); ctx.globalAlpha = alpha; ctx.strokeStyle = "#646464"; ctx.lineWidth = 1;
          ctx.beginPath();
          if (viewState.orientation === "horizontal") { ctx.moveTo(pos, axisPos); ctx.lineTo(pos, axisPos + (layer.role === "minor" ? 4 : 7)); }
          else { ctx.moveTo(axisPos, pos); ctx.lineTo(axisPos + (layer.role === "minor" ? 4 : 7), pos); }
          ctx.stroke();
          // Minor ticks provide useful visual density but their labels overlap
          // labels from major layers at shared dates, producing ghosted numerals.
          if (layer.role !== "minor" && (!yearLabels || layer === yearLabels)) {
            ctx.save(); ctx.fillStyle = "#52525b";
            if (viewState.orientation === "horizontal") {
              ctx.textAlign = "center"; ctx.fillText(tickLabel(tick, layer.level), pos, axisPos + 22);
            } else {
              const year = fmtYear(jdToGregorian(tick).year);
              const suffix = tickLabel(tick, layer.level).slice(year.length);
              const lines = suffix ? [year, ...suffix.slice(1).split(" ")] : [year];
              ctx.textAlign = "right";
              ctx.textBaseline = "middle";
              lines.forEach((line, row) =>
                ctx.fillText(line, axisPos-6, pos+(row-(lines.length-1)/2)*14, 46));
            }
            ctx.restore();
          }
          ctx.globalAlpha = 1;
        }
      }
      ctx.fillStyle = "#91a4bc";
      for (const divider of dividers) {
        if (divider.axis) continue;
        if (viewState.orientation === "horizontal") ctx.fillRect(W / 2 - 18, divider.at - 1, 36, 2);
        else ctx.fillRect(divider.at - 1, H / 2 - 18, 2, 36);
      }
      paintEvents(dirty);
      paintSelection();
    }
    /* ---------- canvas interactions ------------------------------------------- */
    function canvasPosition(event) {
      const rect = canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }
    function itemAt(x, y) {
      // A compact thread can place its overflow badge above the final track.
      for (const item of layoutItems) {
        if (item.group && x >= item.x && x <= item.x + item.w && y >= item.y && y <= item.y + item.h) return item;
      }
      const [along, across] = viewState.orientation === "horizontal" ? [x,y] : [y,x];
      for (const item of layoutItems) {
        if (!item.point) continue;
        if (Math.hypot(along-item.anchor, across-item.dot) <= 5) return item;
        if (!item.bare && x >= item.x && x <= item.x+item.w && y >= item.y && y <= item.y+item.h) return item;
      }
      for (let i = layoutItems.length - 1; i >= 0; i--) {
        const item = layoutItems[i];
        if (item.point || item.group) continue;
        if (along >= item.t0 && along < item.t1 &&
            across >= item.cross && across < item.cross + item.height) return item;
      }
      return null;
    }
    function threadAt(x, y) {
      const hit = itemAt(x, y);
      if (hit) return hit.thread;
      const cross = crossPos({ x, y });
      return bands.find(b => cross >= b.start && cross <= b.start + b.bandSize)?.thread ?? null;
    }
    function sideAt(x, y) {
      const near = crossCenter();
      return viewState.orientation === "horizontal" ? (y >= near ? "right" : "left") : (x >= near ? "right" : "left");
    }
    function clickedTimeText(x, y) {
      const jd = axisToTime(viewState.orientation === "horizontal" ? x : y);
      const g = jdToGregorian(jd);
      return `${g.year <= 0 ? (1-g.year) + " BC" : g.year}-${String(g.month).padStart(2, "0")}-${String(g.day).padStart(2, "0")}`;
    }
    function fmtIndexTime(index) {
      const original = index.time_text || index.labels?.time?.[0] || "";
      if (index.temporal) {
        const {normalized, status} = index.temporal;
        const value = original || normalized;
        if (status === "partial") return value + " · " + tr("Partially resolved");
        if (status === "choice") return value + " · " + tr("One of these dates");
        if (status === "invalid") return tr("invalid");
        if (status !== "resolved") return value + " · " + tr("Unresolved") + " (" + tr(status) + ")";
        const parts = index.temporal.parts;
        if (parts?.length === 1) {
          const {start, end} = parts[0];
          const bounds = end ? [start, end] : [start];
          if (bounds.every(b => b.precision === "year" && !b.qualifier) &&
              bounds.some(b => Number(b.text) <= -9999 || Number(b.text) >= 10000)) {
            return bounds.map(b => fmtYear(Number(b.text))).join(" – ");
          }
        }
        if (normalized && value !== normalized) return value + " → " + normalized;
        if (!/^\d{4}\/\d{4}$/.test(value)) return value;
      }
      if (/^-?\d{4,6}(?:-\d{2})?(?:\/-?\d{4,6}(?:-\d{2})?)?$/.test(original))
        return original.replace("/", " ~ ");
      const fmt = us => {
        const g = jdToGregorian(usToJd(us));
        return `${fmtYear(g.year)}-${String(g.month).padStart(2, "0")}-${String(g.day).padStart(2, "0")}`;
      };
      if (index.since == null) return tr("(no time)");
      return index.until != null && index.until !== index.since ? `${fmt(index.since)} ~ ${fmt(index.until)}` : fmt(index.since);
    }

    function moveCard(item, start, pos) {
      const band = bands.find(b => b.thread === item.thread);
      const count = trackPlans.get(item.thread.source).count;
      const along = viewState.orientation === "horizontal" ? pos.x - start.x : pos.y - start.y;
      const step = (crossPos(pos) - crossPos(start)) * direction(item.thread.side);
      const track = clamp(item.track + Math.round(step / (ITEM_H + TRACK_GAP)), 0, count - 1);
      const offset = clamp((item.t0 + item.t1)/2 - item.anchor + along, -125, 125);
      const s = arrangements.get(item.thread.source);
      if (s) {
        item.dropTrack = track;
        if (item.point) s.offsets[item.event.uuid] = {track, offset, expanded:true};
        else {
          const target = threadMeta(item.thread.source).mode === "points" ? count-1-track : track;
          s.assignments.set(TimelineLayout.key(item.event), {track:target, manual:true});
        }
      }
      layoutBand(band, true);
    }

    // Consider each thread independently so a small, distant thread stays visible.
    // Inspect endpoints, not durations: a long period can overlap the main window.
    function threadRange(events, main) {
      const dates = [];
      let lo = Infinity, hi = -Infinity;
      for (const event of events) {
        if (event.since == null) continue;
        const start = usToJd(event.since), end = usToJd(event.until ?? event.since);
        lo = Math.min(lo, start);
        hi = Math.max(hi, end);
        if (main) dates.push(start, end);
      }
      // Only exclude a sparse tail separated by at least ten central spans.
      const limit = Math.floor(dates.length / 20);
      if (limit) {
        dates.sort((a,b) => a-b);
        const last = dates.length - 1;
        const gap = 10 * Math.max(YEAR, dates[last-limit] - dates[limit]);
        for (let i = 1; i <= limit; i++) {
          if (dates[i] - dates[i-1] > gap) lo = dates[i];
          if (dates[last-i+1] - dates[last-i] > gap) hi = dates[last-i];
        }
      }
      return [lo, hi];
    }
    function fitToView(range = "all") {
      let lo = Infinity, hi = -Infinity;
      for (const thread of threads) {
        const [start, end] = threadRange(thread.events, range === "main");
        lo = Math.min(lo, start);
        hi = Math.max(hi, end);
      }
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
      viewState.centerJd = (lo + hi) / 2;
      viewState.pxPerDay = axisLength() * 0.9 / Math.max(hi - lo, 365);
      layout(); draw(); persist();
    }
    function toggleOrientation() {
      viewState.orientation = viewState.orientation === "horizontal" ? "vertical" : "horizontal";
      layout(); draw(); persist();
    }
    function revealTime(us) {
      if (us == null) return;
      const jd = usToJd(us), half = axisLength() / 2 / viewState.pxPerDay;
      if (jd < viewState.centerJd - half || jd > viewState.centerJd + half) {
        viewState.centerJd = jd; layout(); draw(); persist();
      }
    }

    function patchRecords(records, changes, accepts) {
      const unseen = new Set(changes.keys());
      let write = 0;
      for (const record of records) {
        if (!unseen.delete(record.uuid)) records[write++] = record;
        else {
          const next = changes.get(record.uuid);
          if (next && accepts(next)) records[write++] = next;
        }
      }
      records.length = write;
      for (const id of unseen) {
        const next = changes.get(id);
        if (next && accepts(next)) records.push(next);
      }
    }


    // Resolve only changed threads with the same planner as pan/zoom. Retain
    // unchanged item objects so editing, hover and partial repaint agree.
    function patchGeometry(affected) {
      const dirty = [], replacements = [];
      for (const band of bands) {
        if (!affected.has(band.thread)) continue;
        const old = new Map(layoutItems.filter(i => i.thread === band.thread).map(i => [TimelineLayout.key(i.event), i]));
        const hadPoints = trackPlans.get(band.thread.source)?.hasPoints;
        const oldName = band.nameWindow;
        arrange(band.thread);
        const nextItems = layoutBand(band, true);
        if (oldName && (oldName[0] !== band.nameWindow[0] || oldName[1] !== band.nameWindow[1])) {
          for (const [t0,t1] of [oldName, band.nameWindow]) dirty.push({anchor:t0, t0, t1});
        }
        if (hadPoints !== trackPlans.get(band.thread.source).hasPoints) {
          dirty.push({anchor:0, t0:0, t1:axisLength()});
        }
        for (const item of nextItems) {
          const prev = old.get(TimelineLayout.key(item.event));
          old.delete(TimelineLayout.key(item.event));
          if (prev && !prev.group && !item.group && prev.track === item.track &&
              prev.t0 === item.t0 && prev.t1 === item.t1 && prev.point === item.point &&
              prev.dot === item.dot && JSON.stringify(prev.blocks) === JSON.stringify(item.blocks) &&
              JSON.stringify(prev.event.part) === JSON.stringify(item.event.part) &&
              prev.event.color === item.event.color && prev.event.time_text === item.event.time_text &&
              prev.event.abstract === item.event.abstract && prev.event.since === item.event.since &&
              prev.event.until === item.event.until) {
            prev.event = item.event;
            replacements.push(prev);
          } else {
            if (prev) dirty.push(prev);
            dirty.push(item);
            replacements.push(item);
          }
        }
        dirty.push(...old.values());
      }
      layoutItems = layoutItems.filter(i => !affected.has(i.thread)).concat(replacements);
      repaintChanges(dirty);
    }

    function repaintChanges(items) {
      // Clip the full cross-axis extent by time, including
      // both old and new positions, so the underlying grid is restored too.
      const length = axisLength();
      const ranges = items.map(itemBounds).map(([a,b]) => [
        Math.max(0, Math.floor(a)-12), Math.min(length, Math.ceil(b)+12)
      ]).filter(([lo, hi]) => lo < hi).sort((a, b) => a[0] - b[0]);
      if (!ranges.length) return;
      const merged = [];
      for (const range of ranges) {
        const last = merged.at(-1);
        if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
        else merged.push(range);
      }
      // Single rectangular clips avoid differing anti-aliasing at shared paths.
      // Bound draw calls on large batches by spanning the affected intervals.
      const clips = merged.length <= 4 ? merged : [[merged[0][0], merged.at(-1)[1]]];
      for (const [lo, hi] of clips) {
        ctx.save();
        try {
          ctx.beginPath();
          if (viewState.orientation === "horizontal") ctx.rect(lo, 0, hi - lo, crossLength());
          else ctx.rect(0, lo, crossLength(), hi - lo);
          ctx.clip();
          draw([[lo, hi]]);
        } finally { ctx.restore(); }
      }
      if (!guides.hidden && lastTipPosition) showTips(lastTipPosition);
    }


    function hideTips() {
      if (!guides.hidden) emit("crosshairLeave");
      frozenTip = false;
      guides.hidden = true;
      canvas.style.cursor = "";
    }
    function dividerAt(pos) {
      return dividers.find(d => Math.abs(d.at - crossPos(pos)) <= (d.axis ? 4 : THREAD_GAP / 2));
    }
    function tipPosition(cursor, size, limit) {
      const after = cursor + 15;
      return clamp(after + size <= limit ? after : cursor - size - 15, 0, limit - size);
    }
    let lastTipPosition = null, compareThreads = false, frozenTip = false, movingCard = null;
    function tipTitle(e, time) {
      return (e.abstract || tr("(untitled)")) + (TimelineLayout.possible(e,time) ? " ?" : "");
    }

    // Use the hovered occurrence only, without the editor's normalization preview.
    function tipTime(e) {
      const p = e.part;
      // Legacy bounds can turn a century into its final day. Keep the source
      // precision and shorten only explicit year numbers in the original text.
      if ((!p || (p.end?.precision === "window" && e.time_text?.includes("世纪"))) && e.time_text) {
        return e.time_text.replace(/\b[1-9]\d{4,11}(?=年|\s*(?:BC|AD)\b)/gi,
          digits => yearMagnitude(Number(digits))).replace(/年-(?=公元|前)/g, "年 – ");
      }
      function label(us, bound) {
        const g = jdToGregorian(usToJd(us));
        if (!bound) return g.month === 1 && g.day === 1 ? fmtYear(g.year) : fmtDate(g);
        if (bound.precision === "year") return fmtYear(Number(bound.text.replace(/[?~%]$/, "")));
        if (bound.precision === "month") return fmtYear(g.year) + "-" + String(g.month).padStart(2,"0");
        if (bound.precision === "day") return fmtDate(g);
        return bound.text;
      }
      const from = label(e.since, p?.start);
      if (e.bracket || TimelineLayout.isPoint(e)) return from;
      const to = label(p?.end?.lo ?? e.until, p?.end);
      return from + " – " + to;
    }

    function periodProgress(e, time, date) {
      if (e.bracket || e.until <= e.since) return "";
      const start = jdToGregorian(usToJd(e.since)).year;
      const boundary = e.part?.end;
      const end = boundary?.precision === "year" && boundary.lo === e.until
        ? jdToGregorian(usToJd(e.until) - 1).year : boundary?.precision === "window"
          ? jdToGregorian(usToJd(boundary.stop) - 1).year : jdToGregorian(usToJd(boundary?.lo ?? e.until)).year;
      const fraction = clamp((time - e.since)/(e.until - e.since), 0, 1);
      const percent = fraction > 0 && fraction < 0.005 ? "<1%" :
        fraction >= 0.995 && fraction < 1 ? ">99%" : Math.round(fraction*100) + "%";
      if (start !== end) return tr("Year {year} / {total}", {
        year:yearMagnitude(clamp(date.year, start, end) - start + 1), total:yearMagnitude(end - start + 1)
      }) + " · " + percent;
      const days = Math.ceil(usToJd(e.until - e.since));
      return days <= 1 ? percent : tr("Day {day} / {total}", {
        day:clamp(Math.floor(usToJd(time - e.since))+1, 1, days), total:days
      }) + " · " + percent;
    }

    function concurrentPeriods(event) {
      // A floating label may be far from the point. Query its date, not the mouse.
      const hits = new Map();
      for (const thread of threads) {
        const index = trackPlans.get(thread.source)?.index;
        if (!index) continue;
        for (const e of index.query(event.since, event.since)) {
          if (e.uuid === event.uuid || e.bracket || !(e.until > event.since)) continue;
          hits.set(e.uuid, e);
        }
      }
      if (!hits.size) return "";
      const parents = (event.part_of || []).map(id => hits.get(id)).filter(Boolean);
      const items = parents.length ? parents : [...hits.values()];
      const names = items.slice(0,2).map(e => tipTitle(e, event.since)).join(" · ");
      const context = parents.length ? tr("Part of {names}", {names}) : tr("Concurrent {names}", {names});
      return context + (items.length > 2 ? " +" + (items.length - 2) : "");
    }

    function renderTip(rows) {
      tooltip.replaceChildren(...rows.map(values => {
        const row = document.createElement("div");
        for (const value of values) {
          if (!value) continue;
          const span = document.createElement("span");
          span.textContent = value;
          row.append(span);
        }
        return row;
      }));
    }

    function showTips(pos) {
      if (dragStart) return;
      lastTipPosition = pos;
      const divider = dividerAt(pos);
      canvas.style.cursor = divider ? (viewState.orientation === "horizontal" ? "row-resize" : "col-resize")
        : viewState.tips ? "crosshair" : "";
      if (!viewState.tips) return;
      const axis = viewState.orientation === "horizontal" ? pos.x : pos.y;
      const time = jdToUs(axisToTime(axis));
      const date = jdToGregorian(axisToTime(axis));
      const clock = [date.hour, date.minute, date.second].map(n => String(n).padStart(2, "0")).join(":");
      const cursor = fmtDate(date) + (viewState.pxPerDay >= 24 ? " " + clock : "");
      const item = itemAt(pos.x, pos.y);
      const rows = [];
      if (compareThreads) {
        rows.push([cursor]);
        for (const thread of threads) {
          const index = trackPlans.get(thread.source)?.index;
          if (!index) continue;
          const hits = new Map();
          for (const e of index.query(jdToUs(axisToTime(axis-4)), jdToUs(axisToTime(axis+4)))) {
            if (TimelineLayout.isPoint(e) ? Math.abs(timeToAxis(usToJd(e.since)) - axis) <= 3
                : e.since <= time && time < e.until) {
              hits.set(e.uuid, tipTitle(e, time));
            }
          }
          if (!hits.size) continue;
          const name = thread.title;
          const titles = [...hits.values()].slice(0,3).join(" · ");
          rows.push([name === titles ? name : name + "  ·  " + titles, hits.size > 3 ? "+" + (hits.size-3) : ""]);
        }
        if (rows.length === 1) rows[0].push(tr("No events here"));
      } else if (item?.group) {
        rows.push([cursor, tr("{count} events", {count:item.group.length})]);
        for (const e of item.group.slice(0,2)) rows.push([tipTitle(e,e.since), tipTime(e)]);
      } else if (item) {
        const e = item.event;
        const when = tipTime(e);
        rows.push([tipTitle(e, time), when]);
        const detail = item.point ? concurrentPeriods(e) : periodProgress(e, time, date);
        if (cursor !== when) rows.push([item.point ? tr("Cursor {date}", {date:cursor}) : cursor, detail]);
        else if (detail) rows.push([detail]);
      } else {
        rows.push([cursor, divider ? (divider.axis ? tr("Drag to move axis") : tr("Drag to resize threads")) : ""]);
      }
      tooltip.classList.toggle("event-tip", !!item && !compareThreads);
      if (tooltipFormatter || listeners.get("crosshairChanged")?.size) {
        const info = hitInfo(pos, item);
        emit("crosshairChanged", info);
        renderTip(tooltipFormatter?.({...info, rows}) ?? rows);
      } else renderTip(rows);
      guides.hidden = false;
      guides.style.setProperty("--x", Math.floor(pos.x) + "px");
      guides.style.setProperty("--y", Math.floor(pos.y) + "px");
      tooltip.style.left = tipPosition(pos.x, tooltip.offsetWidth, canvas.clientWidth) + "px";
      tooltip.style.top = tipPosition(pos.y, tooltip.offsetHeight, canvas.clientHeight) + "px";
    }

    listen(canvas, "mousedown", event => {
      if (event.button !== 0) return;
      downPosition = null;
      hideTips();
      dragStart = downPosition = canvasPosition(event);
      const hit = event.altKey && itemAt(dragStart.x, dragStart.y);
      movingCard = hit && !hit.group && (hit.point || arrangements.has(hit.thread.source)) ? hit : null;
      resizing = movingCard ? null : dividerAt(dragStart);
      if (resizing) {
        canvas.style.cursor = viewState.orientation === "horizontal" ? "row-resize" : "col-resize";
        if (!resizing.axis) {
          resizing.initial = resizing.previous.share;
          resizing.total = resizing.initial + resizing.thread.share;
        }
      } else canvas.classList.add("dragging");
    });
    listen(window, "mousemove", event => {
      if (!dragStart) return;
      const pos = canvasPosition(event);
      if (movingCard) {
        moveCard(movingCard, downPosition, pos);
      } else if (resizing?.axis) {
        viewState.axisOffset = clamp((crossPos(pos) / crossLength() - 0.15) * 100 / 0.70, 0, 100);
      } else if (resizing) {
        const { previous, thread, sign, initial, total, unitsPerPixel } = resizing;
        const delta = sign * (crossPos(pos) - crossPos(downPosition));
        previous.share = clamp(initial + delta * unitsPerPixel, 0.01, total - 0.01);
        thread.share = total - previous.share;
        threadMeta(previous.source).share = previous.share;
        threadMeta(thread.source).share = thread.share;
      } else {
        const delta = viewState.orientation === "horizontal" ? pos.x - dragStart.x : pos.y - dragStart.y;
        viewState.centerJd -= delta / viewState.pxPerDay;
      }
      dragStart = pos; layout(); draw();
    });
    function finishDrag() {
      if (!dragStart) return;
      if (movingCard && movingCard.dropTrack != null) {
        changeLayout(movingCard.thread, [{event:movingCard.event, track:movingCard.dropTrack}]);
        layoutBand(bands.find(b => b.thread === movingCard.thread), true);
        layout(); draw();
      }
      const resized = resizing;
      dragStart = resizing = movingCard = null;
      canvas.classList.remove("dragging");
      hideTips();
      if (resized) threadChanged();
      persist();
    }
    listen(window, "mouseup", finishDrag);
    listen(window, "blur", () => { compareThreads = false; finishDrag(); hideTips(); });
    listen(canvas, "wheel", event => {
      event.preventDefault();
      const pos = canvasPosition(event);
      if (event.ctrlKey) {
        const axisPosition = viewState.orientation === "horizontal" ? pos.x : pos.y;
        const mouseJd = axisToTime(axisPosition);
        const factor = event.deltaY < 0 ? 1.2 : 1 / 1.2;
        viewState.pxPerDay = Math.min(1e8, Math.max(1e-11, viewState.pxPerDay * factor));
        viewState.centerJd = mouseJd - (axisPosition - axisLength() / 2) / viewState.pxPerDay;
      } else {
        const delta = (event.deltaY + event.deltaX) / 120 * 0.1 * axisLength() / viewState.pxPerDay;
        viewState.centerJd += delta;
      }
      layout(); draw(); persist();
      showTips(pos);
    }, { passive: false });
    listen(canvas, "mousemove", event => {
      if (!frozenTip) showTips(canvasPosition(event));
    });
    listen(window, "keyup", event => {
      if (event.key === "Shift" && !guides.hidden) {
        compareThreads = false;
        if (!guides.hidden && !frozenTip) showTips(lastTipPosition);
      }
    });
    listen(canvas, "mouseleave", () => { if (!frozenTip) hideTips(); });
    listen(window, "keydown", event => {
      if (event.key === "Shift" && !guides.hidden) {
        compareThreads = true;
        if (!guides.hidden && !frozenTip) showTips(lastTipPosition);
      }
      if (event.code === "Space" && !guides.hidden && !event.repeat && canvas.matches(":hover") &&
          !event.target.closest?.("input, textarea, select, button, [contenteditable]")) {
        event.preventDefault();
        frozenTip = !frozenTip;
        if (!frozenTip) hideTips();
        return;
      }
    });

    // Public API. Calendar values use Julian-day microseconds.
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    listen(window, "resize", resize);
    Object.assign(this, {
      focus: () => canvas.focus(), on, resize, setThreads, updateThread, setEvents, applyChanges,
      getThreads: () => threads.map(threadInfo),
      addThread: item => setThreads([...threads.map(t => ({...threadInfo(t),events:t.events})),item]),
      removeThread: id => setThreads(threads.filter(t => t.source !== id).map(t => ({...threadInfo(t),events:t.events}))),
      exportLayout, importLayout, optimizeLayout, pin,
      clearPins(id) {
        changeLayout(threadById(id),[],true);
        optimizeLayout(id);
      },
      hasPins: id => [...arrangements.get(id).assignments.values()].some(a => a.manual),
      getViewState, setViewState, goTo, setRange, setLocale,
      fit: fitToView, revealTime, toggleOrientation,
      setOrientation: orientation => setViewState({orientation}),
      zoom: factor => setViewState({pxPerDay:clamp(viewState.pxPerDay*factor,1e-11,1e8)}),
      panBy: pixels => setViewState({centerJd:viewState.centerJd-pixels/viewState.pxPerDay}),
      centerYear: () => jdToGregorian(viewState.centerJd).year,
      yearAt: us => jdToGregorian(usToJd(us)).year,
      visibleRange: () => [0,axisLength()].map(pos => jdToUs(axisToTime(pos))),
      timeAt: position => jdToUs(axisToTime(position)),
      positionAt: us => timeToAxis(usToJd(us)),
      hitTest: (x,y) => hitInfo({x,y}),
      isDragging: () => !!dragStart,
      selectEvent,
      highlightEvents(ids) { highlights = new Set(ids); draw(); },
      revealEvent(id,threadId) {
        const result = findEvent(id,threadId);
        if (result?.event.since != null) goTo(result.event.since);
        return !!result;
      },
      setTooltipFormatter(fn) { tooltipFormatter = fn; },
      formatEventTime:fmtIndexTime, formatYear:fmtYear, fromYear:y => jdToUs(gregorianToJd(y,1,1)-.5),
      destroy() {
        observer.disconnect();
        controller.abort();
        listeners.clear();
        threads = []; bands = []; dividers = []; layoutItems = [];
        selection = dragStart = movingCard = resizing = lastTipPosition = null;
        highlights.clear(); arrangements.clear(); trackPlans.clear(); zoomHistory.clear(); verticalCache.clear();
        root.remove();
        canvas.width = canvas.height = 0;
      }
    });
    resize();
    setViewState({...options, tips:options.crosshair ?? options.tips}, {silent:true});

  }
}
globalThis.HistoryTimeline = HistoryTimeline;
})();
