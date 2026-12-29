"use strict";

const trackPlans = new Map();
const RAIL = 20;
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
  const count = Math.max(1, Math.floor((bandSize - RAIL + TRACK_GAP) / (ITEM_H + TRACK_GAP)));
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
    const t0 = point || group ? Math.round(anchor + offset) : anchor + offset;
    const t1 = t0 + width;
    const height = group ? 16 : ITEM_H;
    const shift = group ? bandSize - height - 1 : track * (ITEM_H + TRACK_GAP);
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
  return items;
}

function itemColor(thread) {
  return thread.fixedColors || THREAD_COLORS[thread.colorIdx % THREAD_COLORS.length];
}
function paintItem(item) {
  const {thread, t0, t1, point, group, height, event, cross, anchor} = item;
  const horizontal = viewState.orientation === "horizontal";
  const lo = Math.max(0, t0), hi = Math.min(axisLength(), t1);
  const visible = hi - lo;
  if (visible <= 0) return;
  const color = itemColor(thread)[1];
  ctx.save();
  // Text always reads in local +x. For vertical timelines that is upwards.
  if (horizontal) ctx.translate(lo, cross);
  else { ctx.translate(cross, hi); ctx.rotate(-Math.PI/2); }
  if (visible < 12 || t0 < 0 || t1 > axisLength()) {
    ctx.beginPath(); ctx.rect(0, 0, visible, height); ctx.clip();
  }
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillStyle = "#233951";
  if (group) {
    ctx.fillStyle = "#394e73";
    roundRect(ctx, 0, 0, visible, height, Math.min(8, visible/2)); ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.fillText("+" + group.length, visible/2, height/2);
  } else if (point && t1 - t0 <= 10) {
    const center = horizontal ? anchor - lo : hi - anchor;
    ctx.fillStyle = "#345580";
    ctx.translate(center, height/2); ctx.rotate(Math.PI/4);
    ctx.fillRect(-3,-3,6,6);
  } else {
    const width = Math.min(t1-t0, axisLength()+24);
    const left = horizontal ? Math.max(t0-lo,-12) : Math.max(hi-t1,-12);
    ctx.fillStyle = point ? "#ffffff" : color;
    roundRect(ctx, left, 1, width, height-2, Math.min(point ? 6 : 3, width/2));
    ctx.fill();
    if (point) {
      ctx.strokeStyle = "#627eab"; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = "#315fa9";
      ctx.fillRect(left, 4, 3, height-8);
    }
    if (visible >= 26) {
      const title = event.abstract || tr("(untitled)");
      const date = item.level === 3 && point && visible > 110 ? fmtIndexTime(event) : "";
      const suffix = date ? "  ·  " + date : "";
      const label = ctx.measureText(title + suffix).width < visible-12 ? title + suffix : title;
      ctx.fillStyle = "#142d48";
      ctx.fillText(ellipsize(label, visible-12), visible/2, height/2 + 0.5);
    }
  }
  ctx.restore();
}

function paintEvents(dirty) {
  const visible = layoutItems.filter(item => {
    const [lo, hi] = itemBounds(item);
    return hi >= 0 && lo <= axisLength() && (!dirty || dirty.some(([a,b]) => lo <= b && hi >= a));
  });
  // Connectors sit behind the bands so they never strike through a title.
  const horizontal = viewState.orientation === "horizontal";
  const lineTo = (t,c) => horizontal ? ctx.lineTo(t,c) : ctx.lineTo(c,t);
  for (const item of visible) {
    if (!item.point) continue;
    const {thread, t0, t1, anchor, cross} = item;
    const sign = direction(thread.side);
    const end = cross + (sign > 0 ? 0 : ITEM_H);
    const target = clamp(anchor, t0 + 4, t1 - 4);
    const from = connectorEnd(thread.side);
    ctx.beginPath();
    if (horizontal) ctx.moveTo(anchor, from); else ctx.moveTo(from, anchor);
    lineTo(anchor, end - sign * 4);
    lineTo(target, end);
    ctx.strokeStyle = "#496c9959"; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = "#345580"; ctx.beginPath();
    ctx.arc(horizontal ? anchor : crossCenter(), horizontal ? crossCenter() : anchor, 2.8, 0, 2*Math.PI);
    ctx.fill();
  }
  for (const item of visible) if (!item.group) paintItem(item);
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
