async () => {
  const now = () => performance.now();
  const source = threads[0].source;
  const result = {};
  for (const action of ["add","delete"]) {
    const adding = action === "add";
    const start=now();
    const response=await fetch("/api/events"+(adding?"":"/bench-live")+"?persist=true", {
      method:adding?"POST":"DELETE", headers:{"Content-Type":"application/json"},
      body:adding ? JSON.stringify({source,uuid:"bench-live",labels:{time:["2000/2001"],title:["实时新增压力测试"]}}) : undefined
    });
    if (!response.ok) throw Error(await response.text());
    const ack=now();
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    while (allEvents.some(e=>e.uuid==="bench-live") !== adding || applyingChanges) {
      if (now()-start>60000) throw Error("WebSocket timeout");
      await frame();
    }
    await frame();
    const painted=now();
    while (layoutFiles.get(source).busy) {
      if (now()-start>60000) throw Error("Layout save timeout");
      await frame();
    }
    if (layoutFiles.get(source).error) throw Error(layoutFiles.get(source).error);
    result[action] = {http:Math.round(ack-start),live:Math.round(painted-start),saved:Math.round(now()-start)};
  }
  return result;
}
