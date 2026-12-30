"use strict";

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
  const state = layoutFiles.get(thread.source);
  const scale = viewState.pxPerDay, orientation = viewState.orientation;
  const refresh = changed || !plan || plan.events !== thread.events ||
    plan.assignments !== state?.assignments;
  const index = refresh ? TimelineLayout.indexEvents(thread.events) : plan.index;
  // Temporary and filtered threads have no sidecar. Preserve their period
  // assignments across live edits just as the persistent layout does.
  const local = state ? null : refresh
    ? TimelineLayout.arrange(thread.events, plan?.local?.tracks || [], plan?.local?.assignments)
    : plan.local;
  const assignments = state?.assignments ?? local?.assignments;
  const small = index.pieces.length <= 256;
  // Include the longest floating label, manual offsets and a pan reserve.
  const left = jdToUs(axisToTime(-256)), right = jdToUs(axisToTime(axisLength()+256));
  const covers = p => p && p.lo <= left && p.hi >= right;
  if (refresh || plan.count !== count || plan.orientation !== orientation ||
      plan.scale !== scale || plan.mode !== mode || !covers(plan)) {
    if (refresh || plan.mode !== mode) zoomHistory.set(thread.source, new Map());
    const history = zoomHistory.get(thread.source);
    const current = plan?.mode === mode && plan.orientation === orientation ? plan : null;
    const level = TimelineLayout.levelAt(scale, current?.level);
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
        assignments, pieces);
      const placed = pieces.filter(e => plan.slots.has(TimelineLayout.key(e)));
      Object.assign(plan, {orientation, index, lo, hi, local, placed,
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
  const color = itemColor(thread)[1];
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
  for (const thread of threads) {
    if (!source || thread.source === source) layoutFiles.update(thread, true);
  }
  if (source) { trackPlans.delete(source); zoomHistory.delete(source); }
  else { trackPlans.clear(); zoomHistory.clear(); }
  layout(); draw(); persist();
}

function setPin(item, pin, save = true) {
  const s = layoutFiles.get(item.thread.source);
  if (s) {
    if (pin && item.point) s.offsets[item.event.uuid] = pin;
    else delete s.offsets[item.event.uuid];
    layoutFiles.change(item.thread, [{event:item.event, track:pin?.track}]);
    return;
  }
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
  const s = layoutFiles.get(item.thread.source);
  if (s) {
    item.dropTrack = track;
    if (item.point) s.offsets[item.event.uuid] = {track, offset, expanded:true};
    else {
      const target = threadMeta(item.thread.source).mode === "points" ? count-1-track : track;
      s.assignments.set(TimelineLayout.key(item.event), {track:target, manual:true});
    }
  } else setPin(item, {track, offset, expanded:true}, false);
  layoutBand(band, true);
}
