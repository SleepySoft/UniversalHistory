"use strict";

// A map selection owns a viewport, never a workspace thread or a layout file.
function createPlaceTimeline({el, config, describe, details, eventsFor, matchesPlace, dismiss}) {
  const panel=el("history"), body=panel.parentElement, divider=el("divider");
  let chart=null, feature=null, vertical=config.vertical===true;
  const ids=new Set();
  divider.setAttribute("aria-valuemin","26");
  divider.setAttribute("aria-valuemax","78");
  const ratio=()=>vertical?"placeWidth":"placeHeight";
  function size(value) {
    const pct=Math.round(Math.max(26,Math.min(78,value)));
    config[ratio()]=pct;
    panel.style.setProperty("--place-size",pct+"%");
    divider.setAttribute("aria-valuenow",pct);
  }
  function labels() {
    if(!feature)return;
    el("place").title=el("place").textContent=describe(feature);
    el("count").textContent=tr("{count} events",{count:ids.size});
    el("rotate").textContent=tr(vertical?"Horizontal axis":"Vertical axis");
    el("all").textContent=vertical?"↕":"↔";
    el("chart").hidden=!ids.size;
    el("empty").hidden=!!ids.size;
    el("all").disabled=!ids.size;
  }
  function orient() {
    body.dataset.axis=vertical?"vertical":"horizontal";
    divider.setAttribute("aria-orientation",body.dataset.axis);
    size(config[ratio()]??(vertical?46:44));
    labels();
  }
  function close() {
    chart?.destroy();
    chart=feature=null;
    ids.clear();
    panel.hidden=true;
    delete body.dataset.axis;
  }
  function fit() {
    chart.fit();
    // Leave space after the last point for its caption.
    const length=vertical?el("chart").clientHeight:el("chart").clientWidth;
    if(length>120){
      const tail=Math.min(105,length*0.22);
      chart.zoom(1-tail/length);
      chart.panBy(-tail/2);
    }
  }
  function open(f) {
    if(feature===f)return;
    close();
    panel.hidden=false;
    feature=f;
    const events=eventsFor([f]).filter(e=>e.since!=null);
    for(const e of events)ids.add(e.uuid);
    orient();
    chart=new HistoryTimeline(el("chart"),{translate:tr,locale:document.documentElement.lang,
      orientation:body.dataset.axis,axisOffset:vertical?12:0,preferPointLabels:true});
    chart.setThreads([{id:f.id,title:f.properties.name,side:"right",events,colors:["#def1ec","#86c4b6"]}]);
    chart.on("eventClick",info=>showEvent(info.eventId));
    chart.on("groupClick",info=>showGroup(info,chart));
    if(ids.size)fit();
  }
  function patch(changes) {
    if(!chart)return;
    const removed=[], updated=[], added=[], empty=!ids.size;
    for(const [id,event] of changes) {
      if(event?.since!=null && matchesPlace(event,feature)) {
        (ids.has(id)?updated:added).push(event);
        ids.add(id);
      } else if(ids.delete(id))removed.push(id);
    }
    if(!removed.length&&!added.length&&!updated.length)return;
    labels();
    chart.applyChanges({threadId:feature.id,added,updated,removed});
    if(empty && ids.size){chart.resize();fit();}
  }
  function sync(catalog) {
    if(!feature)return;
    const next=catalog.byId.get(feature.id);
    if(!next)return close();
    feature=next;
    const changes=new Map(eventsFor([next]).map(e=>[e.uuid,e]));
    for(const id of ids)if(!changes.has(id))changes.set(id,null);
    patch(changes);
    labels();
  }
  el("details").onclick=()=>details([feature]);
  el("dismiss").onclick=()=>{close();dismiss();};
  el("all").onclick=fit;
  el("rotate").onclick=()=>{
    const range=chart.visibleRange();
    config.vertical=vertical=!vertical;
    orient();
    chart.setViewState({orientation:body.dataset.axis,axisOffset:vertical?12:0});
    chart.resize();
    if(ids.size && range[1]>range[0])chart.setRange(...range);
    persist();
  };
  divider.onpointerdown=e=>divider.setPointerCapture(e.pointerId);
  divider.onpointermove=e=>{
    if(!divider.hasPointerCapture(e.pointerId))return;
    const r=body.getBoundingClientRect();
    size(100*(vertical?(r.right-e.clientX)/r.width:(r.bottom-e.clientY)/r.height));
  };
  divider.onlostpointercapture=()=>persist();
  divider.onkeydown=e=>{
    const keys=vertical?["ArrowLeft","ArrowRight"]:["ArrowUp","ArrowDown"];
    if(!keys.includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    size(config[ratio()]+(e.key===keys[0]?5:-5));persist();
  };
  document.addEventListener("languagechange",()=>{
    chart?.setLocale(document.documentElement.lang);
    labels();
  });
  return {open,close,sync,patch,labels};
}
