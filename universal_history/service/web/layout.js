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
      return {...event, part, bracket,
        fragment:parts.length > 1 ? JSON.stringify([event.uuid, i]) : event.uuid,
        since:part.start.lo, until:part.end?.stop ?? (bracket ? part.start.stop : part.start.lo)};
    });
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

  function solve(events, scale, count, previous, measure, mode, pins) {
    const level = levelAt(scale, previous?.level);
    // Reserve half-open time intervals. Minimum paint widths and text padding
    // must never turn neighbouring periods into competing reservations.
    const periods = Array.from({length:count}, () => []);
    const bars = Array.from({length:count}, () => []);
    // Periods, captions and bare dots have independent collision domains.
    const captions = Array.from({length:count}, () => []);
    const dots = [];
    const slots = new Map(), overflow = [];
    const origin = events.find(e => e.since != null)?.since ?? 0;
    const pieces = events.flatMap(fragments);
    const dated = pieces.filter(e => e.since != null).map(event => {
      const point = isPoint(event);
      const pos = (event.since - origin) / DAY * scale;
      const duration = point ? 0 : (event.until - event.since) / DAY * scale;
      const prior = (point ? previous?.slots : previous?.periodSlots ?? previous?.slots)?.get(key(event));
      const old = prior && prior.since === event.since && prior.until === event.until ? prior : null;
      const pin = Object.hasOwn(pins, event.uuid) ? pins[event.uuid] : null;
      const pinned = pin?.track ?? null;
      return {event, point, pos, duration, old, pinned, pin};
    });
    const sameScale = previous?.scale === scale && previous.count === count;
    function priority(item) {
      if (item.pinned != null) return 0;
      if (item.old && (sameScale || !item.point)) return 1;
      return item.point === (mode === "points") ? 2 : 3;
    }
    dated.sort((a,b) => Number(a.point) - Number(b.point) || priority(a) - priority(b) || Number(!!b.old) - Number(!!a.old) ||
      b.duration - a.duration || a.pos - b.pos);

    for (const {event, point, pos, duration, old, pinned, pin} of dated) {
      const preferred = pinned ?? old?.track;
      if (!point) {
        let best = null;
        for (let track = 0; track < count; track++) {
          const index = gap(periods[track], event.since, event.until, 0);
          if (index < 0) continue;
          const cost = preferred != null ? Math.abs(track - preferred)
            : mode === "points" ? count - 1 - track : track;
          if (!best || cost < best.cost) best = {track, index, cost};
          if (!cost) break;
        }
        if (!best) { overflow.push({event, pos}); continue; }
        const {track, index} = best;
        periods[track].splice(index, 0, {start:event.since, end:event.until});
        bars[track].splice(index, 0, {start:pos, end:pos + duration});
        slots.set(key(event), {since:event.since, until:event.until, title:event.abstract, track,
          width:Math.max(duration, 2), offset:0, point, level});
        continue;
      }
      const outer = mode === "periods";
      const maxWidth = [9, 88, 132, 214][pin?.expanded ? Math.max(level, 2) : level];
      const desired = Math.min(maxWidth,
        Math.max(54, Math.ceil(measure(event)) + (level === 3 ? 100 : 22)));
      const options = [...new Set([desired, Math.min(desired, 76), 9])];
      let best = null;
      function trySlot(track, width, offset, cost) {
        if (track < 0 || track >= count || (best && best.cost <= cost)) return;
        const start = pos + offset, end = start + width;
        const row = width <= 10 ? dots : captions[track];
        const index = gap(row, start, end);
        // Preserve existing labels. New ones may float over a bar if other rows are full.
        if (width > 10 && cost >= 0 && gap(bars[track], start, end) < 0) cost += 90;
        if (best && best.cost <= cost) return;
        if (index >= 0) best = {start, end, width, track, offset, cost, index};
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
  return {solve, isPoint, key, fragments, possible};
})();
