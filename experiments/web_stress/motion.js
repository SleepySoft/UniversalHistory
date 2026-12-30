// Dispatch through the production handlers once per animation frame.
// Frame gaps include rendering and scheduling. Handler time is synchronous JS only.
async ({samples, span, vertical}) => {
  const now = () => performance.now();
  const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(now())));
  function stats(a) {
    const sorted = a.slice().sort((x,y) => x-y);
    const quantile = q => +sorted[Math.ceil(q*sorted.length)-1].toFixed(2);
    return {p50:quantile(.5), p95:quantile(.95), max:quantile(1),
      over50:a.filter(ms => ms>50).length, over100:a.filter(ms => ms>100).length};
  }
  const center = viewState.centerJd;
  viewState.orientation = vertical ? "vertical" : "horizontal";
  viewState.pxPerDay = axisLength() / (span * 365.2425);
  layout(); draw();
  const box = canvas.getBoundingClientRect();
  const x = box.x + box.width * (vertical ? .72 : .5);
  const y = box.y + box.height * (vertical ? .5 : .72);
  const mouse = (type,d=0) => canvas.dispatchEvent(new MouseEvent(type, {
    clientX:x+(vertical?0:d), clientY:y+(vertical?d:0), bubbles:true, buttons:type==="mouseup"?0:1
  }));
  const wheel = deltaY => canvas.dispatchEvent(new WheelEvent("wheel", {
    clientX:x, clientY:y, deltaY, ctrlKey:true, cancelable:true, bubbles:true
  }));
  const result = {span, vertical, items:layoutItems.length, groups:layoutItems.filter(i=>i.group).length,
    visible:layoutItems.filter(i => i.t1>=0 && i.t0<=axisLength()).length};
  const originalLayout = layout, originalDraw = draw;
  const originalSolve = TimelineLayout.solve;
  let layoutMs, drawMs, solves;
  TimelineLayout.solve = (...args) => {solves++; return originalSolve(...args);};
  layout = (...args) => {const t=now(); originalLayout(...args); layoutMs += now()-t;};
  draw = (...args) => {const t=now(); originalDraw(...args); drawMs += now()-t;};
  try {
    for (const action of ["pan","zoom","uncachedZoom"]) {
      let replans = 0, solverCalls = 0;
      const handler=[], frames=[], layouts=[], paints=[];
      if (action==="pan") mouse("mousedown");
      if (resizing) throw Error("Drag hit a divider");
      const scale=viewState.pxPerDay;
      await frame();
      let start=await frame();
      for (let i=0;i<samples+4;i++) {
        layoutMs=drawMs=solves=0;
        // Keep the index and current plan but simulate visiting new scales.
        if (action==="uncachedZoom") for (const history of zoomHistory.values()) history.clear();
        const previous = trackPlans.get(threads[0].source);
        const t=now();
        if (action==="pan") mouse("mousemove", Math.round(65*Math.sin((i+1)*.15)));
        else wheel(i%8<4 ? -120 : 120);
        if (!i && (action==="pan" ? center===viewState.centerJd : scale===viewState.pxPerDay))
          throw Error("Input had no effect");
        const sync=now()-t;
        const next=await frame();
        if (i>=4) {
          solverCalls += solves;
          if (previous !== trackPlans.get(threads[0].source)) replans++;
          frames.push(next-start); handler.push(sync); layouts.push(layoutMs); paints.push(drawMs);
        }
        start=next;
      }
      if (action==="pan") mouse("mouseup");
      result[action] = {replans, solverCalls, handler:stats(handler), frame:stats(frames), layout:stats(layouts), draw:stats(paints),
        fps:+(1000*samples/frames.reduce((a,b)=>a+b,0)).toFixed(1)};
      viewState.centerJd=center; viewState.pxPerDay=scale; layout(); draw();
    }
  } finally {TimelineLayout.solve=originalSolve; layout=originalLayout; draw=originalDraw;}
  return result;
}
