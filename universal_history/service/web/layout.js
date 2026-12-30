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
  function gap(row, start, end) {
    let lo = 0, hi = row.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (row[mid].start < start) lo = mid + 1;
      else hi = mid;
    }
    if (lo && row[lo-1].end + GAP > start + 1e-6) return -1;
    if (lo < row.length && end + GAP > row[lo].start + 1e-6) return -1;
    return lo;
  }

  function solve(events, scale, count, previous, measure, mode, pins) {
    const level = levelAt(scale, previous?.level);
    const rows = Array.from({length:count}, () => []);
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
      const prior = previous?.slots.get(key(event));
      const old = prior && prior.since === event.since && prior.until === event.until ? prior : null;
      const pin = Object.hasOwn(pins, event.uuid) ? pins[event.uuid] : null;
      const pinned = pin?.track ?? null;
      return {event, point, pos, duration, old, pinned, pin};
    });
    const sameScale = previous?.scale === scale && previous.count === count;
    function priority(item) {
      if (item.pinned != null) return 0;
      if (item.old && (sameScale || (mode === "auto" && !item.point))) return 1;
      return item.point === (mode === "points") ? 2 : 3;
    }
    dated.sort((a,b) => Number(a.point) - Number(b.point) || priority(a) - priority(b) || Number(!!b.old) - Number(!!a.old) ||
      b.duration - a.duration || a.pos - b.pos);

    for (const {event, point, pos, duration, old, pinned, pin} of dated) {
      const preferred = pinned ?? old?.track;
      const outer = mode === "points" ? !point : mode === "periods" && point;
      const maxWidth = [9, 88, 132, 214][pin?.expanded ? Math.max(level, 2) : level];
      const desired = point ? Math.min(maxWidth,
        Math.max(54, Math.ceil(measure(event)) + (level === 3 ? 100 : 22))) : 0;
      const options = point ? [...new Set([desired, Math.min(desired, 76), 9])] : [Math.max(duration, 2)];
      let best = null;
      function trySlot(track, width, offset, cost) {
        if (track < 0 || track >= count || (best && best.cost <= cost)) return;
        const start = pos + offset, end = start + width;
        const row = !point ? rows[track] : width <= 10 ? dots : captions[track];
        const index = gap(row, start, end);
        // Preserve existing labels. New ones may float over a bar if other rows are full.
        if (point && width > 10 && cost >= 0 && gap(rows[track], start, end) < 0) cost += 90;
        if (best && best.cost <= cost) return;
        if (index >= 0) best = {start, end, width, track, offset, cost, index};
      }
      if (point && pin?.offset != null) trySlot(pinned, desired, pin.offset - desired/2, -2);
      // Reuse an established placement before trying to spend more space.
      if (sameScale && old && old.title === event.abstract && !pin?.expanded && (pinned == null || pinned === old.track)) {
        trySlot(old.track, old.width, old.offset, -1);
      }
      if (!best) {
        for (const [rank,width] of options.entries()) {
          const offsets = !point ? [0] : width === 9 ? [-4.5] :
            [6, -width-6, -width/2, 24, -width-24];
          for (let track = 0; track < count; track++) {
            const order = mode === "auto" && point
              ? (track === 0 ? 3 : track - 1)
              : outer ? count - 1 - track : track;
            const movement = preferred == null ? 0 :
              Math.abs(track - preferred) * (pinned == null ? 14 : 1000);
            for (const offset of offsets) {
              const drift = old && point ? Math.abs(offset + width/2 - old.offset - old.width/2) : 0;
              const cost = rank * 150 + movement + order * 2 +
                (point ? (offset === 6 ? 0 : offset === -width-6 ? 3 : offset === -width/2 ? 4 : 7) + drift * 0.04 : 0);
              trySlot(track, width, offset, cost);
            }
          }
          if (best && pinned == null) break;
        }
      }
      if (!best) { overflow.push({event, pos}); continue; }
      const row = !point ? rows[best.track] : best.width <= 10 ? dots : captions[best.track];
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
