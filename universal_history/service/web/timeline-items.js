"use strict";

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
function layoutBand(band, changed = false) {
  const {thread, start, bandSize} = band;
  const meta = threadMeta(thread.source);
  const mode = meta.mode || "auto";
  const count = Math.max(1, Math.floor((bandSize - RAIL - BASE + TRACK_GAP) / (ITEM_H + TRACK_GAP)));
  let plan = trackPlans.get(thread.source);
  if (changed || !plan || plan.events !== thread.events || plan.count !== count ||
      plan.scale !== viewState.pxPerDay || plan.mode !== mode) {
    ctx.font = "12px 'Segoe UI', sans-serif";
    const key = count + "/" + viewState.pxPerDay.toPrecision(10);
    if (!plan || plan.mode !== mode) zoomHistory.set(thread.source, new Map());
    const history = zoomHistory.get(thread.source);
    const saved = history.get(key);
    const previous = saved ? {...saved, scale:viewState.pxPerDay} : plan?.mode === mode ? plan : null;
    plan = TimelineLayout.solve(thread.events, viewState.pxPerDay, count,
      previous, e => ctx.measureText(e.abstract || "").width,
      mode, meta.pins || {});
    history.delete(key);
    history.set(key, {slots:plan.slots, count, level:plan.level});
    if (history.size > 32) history.delete(history.keys().next().value);
    trackPlans.set(thread.source, plan);
  }
  const items = [];
  function project(event, track, offset, width, point, group = null) {
    const anchor = timeToAxis(usToJd(event.since));
    const t0 = anchor + offset;
    const t1 = t0 + width;
    const height = group ? 16 : ITEM_H;
    const inset = Math.min(BASE, Math.max(0,bandSize - ITEM_H));
    const shift = group ? bandSize - height - 1 : inset + track * (ITEM_H + TRACK_GAP);
    const cross = thread.side === "right" ? start + shift : start + bandSize - height - shift;
    const rect = viewState.orientation === "horizontal"
      ? {x:t0, y:cross, w:width, h:height} : {x:cross, y:t0, w:height, h:width};
    items.push({event, thread, anchor, t0, t1, track, bandSize, point, group, cross,
      height, level:plan.level, ...rect});
  }
  for (const event of thread.events) {
    const slot = plan.slots.get(event.uuid);
    if (slot) project(event, slot.track, slot.offset, slot.width, slot.point);
  }
  for (const group of plan.groups) {
    project(group.events[0], -1, -group.width/2, group.width, false, group.events);
  }
  const periods = new Map();
  const obstacles = Array.from({length: count}, () => []);
  for (const item of items) {
    if (!item.point && !item.group) periods.set(item.event.uuid,item);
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
  // A pan reprojects the whole band. Sweep disjoint periods in time order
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

function paintItem(item, background = false) {
  const {thread, t0, t1, point, group, height, event, cross} = item;
  if (point && item.bare) return;
  const horizontal = viewState.orientation === "horizontal";
  const [lo, hi] = background || group || point
    ? [Math.max(0,t0), Math.min(axisLength(),t1)] : titleWindow(item, axisLength());
  const visible = hi - lo;
  if (visible <= 0) return;
  const color = itemColor(thread)[1];
  ctx.save();
  if (horizontal) ctx.translate(lo, cross);
  else { ctx.translate(cross, hi); ctx.rotate(-Math.PI/2); }
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  if (background || group) {
    ctx.fillStyle = group ? "#394e73" : color;
    roundRect(ctx, 0, 1, visible, height-2, Math.min(group ? 7 : 3, visible/2));
    ctx.fill();
    if (group && visible >= 14) {
      ctx.fillStyle = "#fff";
      ctx.fillText("+" + group.length, visible/2, height/2);
    }
  } else if (visible >= 26) {
    const title = event.abstract || tr("(untitled)");
    const date = item.level === 3 && point ? "  ·  " + fmtIndexTime(event) : "";
    const width = (point ? t1-t0 : visible) - 10;
    const label = date && ctx.measureText(title + date).width <= width
      ? title + date : ellipsize(title, width);
    const x = point ? (horizontal ? (t0+t1)/2-lo : hi-(t0+t1)/2) : visible/2;
    ctx.lineJoin = "round";
    ctx.lineWidth = point ? 3.5 : 2.5;
    ctx.strokeStyle = point ? "#ffffffed" : color;
    ctx.strokeText(label, x, height/2);
    ctx.fillStyle = point ? "#153d67" : "#162f49";
    ctx.fillText(label, x, height/2);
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
  for (const {anchor, dot, t0, t1, cross, bare} of points) {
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
    ctx.strokeStyle = "#53799db0";
    ctx.lineWidth = 1.15;
    ctx.stroke();
  }
  for (const item of periods) paintItem(item);
  for (const item of points) paintItem(item);
  const paintedDots = new Set();
  for (const {anchor, dot, linked} of points) {
    const key = anchor + "/" + dot;
    if (paintedDots.has(key)) continue;
    paintedDots.add(key);
    ctx.beginPath();
    ctx.arc(...xy(anchor,dot), 3.5, 0, Math.PI*2);
    ctx.fillStyle = linked ? "#184b68" : "#336aab";
    ctx.fill();
    ctx.lineWidth = 1.25; ctx.strokeStyle = "#fff"; ctx.stroke();
  }
  for (const item of visible) if (item.group) paintItem(item);
}

function showGroup(item) {
  const page = document.getElementById("text-body");
  showTextDialog(tr("{count} events · {file}", {count:item.group.length, file:fileLabel(item.thread.source)}), "");
  const zoom = document.createElement("button");
  zoom.className = "btn btn-primary";
  zoom.textContent = tr("Zoom to group");
  zoom.onclick = () => {
    const times = item.group.map(e => usToJd(e.since));
    const lo = Math.min(...times), hi = Math.max(...times);
    viewState.centerJd = (lo + hi) / 2;
    viewState.pxPerDay = Math.min(1e8, hi > lo ? axisLength()*0.75/(hi-lo) : viewState.pxPerDay*4);
    closeDialog("text-dialog"); layout(); draw(); persist();
  };
  page.append(zoom);
  for (const event of item.group) {
    const row = document.createElement("button");
    row.className = "menu-item";
    row.textContent = fmtIndexTime(event) + "   " + (event.abstract || tr("(untitled)"));
    row.onclick = () => { closeDialog("text-dialog"); showEvent(event.uuid); };
    page.append(row);
  }
}
function optimizeLayout(source) {
  if (source) { trackPlans.delete(source); zoomHistory.delete(source); }
  else { trackPlans.clear(); zoomHistory.clear(); }
  layout(); draw(); persist();
}

function setPin(item, pin, save = true) {
  const meta = threadMeta(item.thread.source);
  meta.pins ??= {};
  if (pin) Object.defineProperty(meta.pins, item.event.uuid, {
    value:pin, enumerable:true, configurable:true
  });
  else delete meta.pins[item.event.uuid];
  if (save) persist();
}

function moveCard(item, start, pos) {
  const band = bands.find(b => b.thread === item.thread);
  const count = trackPlans.get(item.thread.source).count;
  const along = viewState.orientation === "horizontal" ? pos.x - start.x : pos.y - start.y;
  const step = (crossPos(pos) - crossPos(start)) * direction(item.thread.side);
  const track = clamp(item.track + Math.round(step / (ITEM_H + TRACK_GAP)), 0, count - 1);
  const offset = clamp((item.t0 + item.t1)/2 - item.anchor + along, -125, 125);
  setPin(item, {track, offset, expanded:true}, false);
  layoutBand(band, true);
}
