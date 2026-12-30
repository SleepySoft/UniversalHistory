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
                 pieces = displayPieces(events)) {
    const level = levelAt(scale, previous?.level);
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
