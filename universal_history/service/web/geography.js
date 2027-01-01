"use strict";

// The host owns records, persistence, import/export and interaction between the two views.
const geography=(()=>{
  const el=id=>document.getElementById("geo-"+id);
  const wrap=document.getElementById("canvas-wrap"), drawer=el("drawer");
  const config=prefs.geography??={};
  config.threads??=[];
  let widget, builtin=[], custom=[], raster=null, rasterURL, ready=false, loading;
  let catalog=new HistoryPlaces([],timeline.yearAt), records=new Map(), index=new Map();
  let current=null, hover=null, cursor=null, selectedPlaces=[], previous=null;
  let frame, lastYear, lastExtent, shown=[], tool, timer, previousMode="split";
  let lastCounts, dataVersion=0, renderedVersion=-1;
  const mode=()=>el("mode").value;
  const enabled=()=>mode()!=="off";
  const centerYear=()=>timeline.centerYear();
  const year=()=>cursor??centerYear();
  const name=f=>HistoryPlaces.name(f,year());
  const describe=f=>{
    const p=f.properties, label=name(f);
    return (p.approximate?"≈ ":"")+label+(p.name!==label?" · "+p.name:"");
  };
  const localAxis=createPlaceTimeline({el,config,describe,details,eventsFor,
    dismiss:()=>{if(drawer.hidden){selectedPlaces=[];focus();}},
    matchesPlace:(event,feature)=>index.get(event.uuid)?.features.includes(feature)});
  function msg(text,delay=4300){
    clearTimeout(timer);
    el("message").textContent=text;
    el("message").hidden=!text;
    if(delay)timer=setTimeout(()=>el("message").hidden=true,delay);
  }
  function node(tag,text,cls) {
    const n=document.createElement(tag);
    if(text!=null)n.textContent=text;
    if(cls)n.className=cls;
    return n;
  }
  function button(label,action,cls) {
    const b=node("button",label,cls);
    b.type="button";b.onclick=action;return b;
  }
  function row(...items){const r=node("div",null,"geo-row");r.append(...items);return r;}
  function entry(text,hint,action){
    const b=button(text,action,"geo-list");
    if(hint!=null)b.append(node("small",hint));
    return b;
  }
  function open(title,back){
    drawer.hidden=false;drawer.replaceChildren();
    const h=node("header");
    if(back)h.append(button("‹",back));
    h.append(node("strong",title),button("×",close));
    drawer.append(h);drawer.scrollTop=0;
  }
  function close(){if(tool)cancel();drawer.hidden=true;selectedPlaces=[];timeline.highlightEvents([]);focus();}
  function field(title,value="",type="text"){
    const label=node("label",title),input=node("input");
    input.type=type;input.value=value;label.append(input);drawer.append(label);
    return input;
  }
  function dataStore(write) {
    return new Promise((resolve,reject)=>{
      const req=indexedDB.open("universal-history-atlas",1);
      req.onupgradeneeded=()=>req.result.createObjectStore("layers");
      req.onerror=()=>reject(req.error);
      req.onsuccess=()=>{
        const db=req.result,tx=db.transaction("layers",write?"readwrite":"readonly");
        const os=tx.objectStore("layers");
        const record=write?os.put({custom,raster},"atlas"):os.get("atlas");
        tx.oncomplete=()=>{db.close();resolve(record.result)};
        tx.onabort=()=>{db.close();reject(tx.error)};
      };
    });
  }
  async function saveLayers(){
    try {await dataStore(true);}
    catch {msg(tr("Local storage failed. Export your changes before leaving."));}
  }
  function rebuild(){
    // Explicit user features take precedence for matching names and IDs.
    const names=new Set(custom.filter(f=>f.properties.match!==false && f.geometry).map(f=>f.properties.name));
    const defaults=config.builtin===false?[]:builtin.filter(f=>!names.has(f.properties.name));
    catalog=new HistoryPlaces([...defaults,...custom],timeline.yearAt);
    const suggestions=el("names");
    suggestions.replaceChildren(...[...catalog.names.keys()].slice(0,2000).map(key=>{
      const f=catalog.names.get(key).values().next().value;
      const value=[f.properties.name,...f.properties.aliases||[]].find(s=>s.toLowerCase()===key) || key;
      return new Option(value,value);
    }));
    index=new Map();
    for(const e of allEvents)index.set(e.uuid,catalog.resolve(e));
    syncThreads();renderThreadManager();
  }
  async function load(){
    if(loading)return loading;
    loading=(async()=>{
      try {
        const response=await fetch("history-map/qing.geojson");
        if(!response.ok)throw Error(response.status);
        builtin=HistoryPlaces.parse(await response.json());
      } catch {msg(tr("Could not load the built-in gazetteer."));}
      try {
        const saved=await dataStore(false);
        custom=saved?.custom||[];raster=saved?.raster||null;
        if(raster)rasterURL=URL.createObjectURL(raster.blob);
      } catch {msg(tr("Local storage unavailable."));}
      ready=true;rebuild();
    })();
    return loading;
  }
  function matches(e,def){
    if(isEntity(e))return false;
    const hit=index.get(e.uuid);
    return hit?.features.some(f=>def.box ? HistoryMap.intersects(f,def.box) :
      def.region ? f.properties.region===def.region : def.ids.includes(f.id)) || false;
  }
  function sync(){
    if(!ready){
      if(enabled()||config.threads.length)load();
      return;
    }
    const next=new Map();
    for(const e of allEvents){
      if(records.get(e.uuid)!==e)index.set(e.uuid,catalog.resolve(e));
      next.set(e.uuid,e);
    }
    for(const id of records.keys())if(!next.has(id))index.delete(id);
    records=next;dataVersion++;
    localAxis.sync(catalog);
    if(!records.has(current))current=null;
    for(const def of config.threads){
      const meta=threadMeta(def.id), events=allEvents.filter(e=>matches(e,def));
      let thread=threads.find(t=>t.source===def.id);
      if(!thread){
        thread={source:def.id,geo:def,custom:true,share:meta.share,side:meta.side,order:meta.order,
          colorIdx:meta.colorIdx,fixedColors:["#e5efed","#8bc3b6"]};
        threads.push(thread);
      }
      Object.assign(thread,{events,eventCount:events.length});
    }
    if(config.threads.length) threads.sort((a,b)=>a.order-b.order);
    schedule();
  }
  function patch(changes){
    if(!ready)return;
    dataVersion++;
    for(const [id,e] of changes) {
      if(e){records.set(id,e);index.set(id,catalog.resolve(e));}
      else {records.delete(id);index.delete(id);if(id===current)current=null;}
    }
    localAxis.patch(changes);
    schedule();
  }
  function addThread(spec,suggested){
    const title=prompt(tr("Geographic thread name"),suggested)?.trim();
    if(!title)return;
    const def={id:"geo-"+crypto.randomUUID(),title,...spec};
    config.threads.push(def);
    syncThreads();persist();renderThreadManager();close();
    if(mode()==="map")setMode("split");
    msg(tr("Thread added · {name}",{name:title}));
  }
  function remove(source){config.threads=config.threads.filter(t=>t.id!==source);}
  function title(source){return config.threads.find(t=>t.id===source)?.title;}
  function inTime(e,lo,hi){
    if(e.temporal?.parts?.length)return e.temporal.parts.some(p=>p.start.lo<hi&&(p.end||p.start).stop>lo);
    return e.since!=null && e.since<hi && (e.until??e.since)>=lo;
  }
  function extent(){
    if(config.scope==="year")return [timeline.fromYear(year()),timeline.fromYear(year()+1)];
    if(config.scope==="window")return timeline.visibleRange();
    return [-Infinity,Infinity];
  }
  function schedule(){
    if(!widget || !enabled() || !ready || frame)return;
    frame=requestAnimationFrame(()=>{frame=null;render();});
  }
  function render(){
    if(!enabled())return;
    lastYear=year();
    localAxis.labels();
    const [lo,hi]=extent();
    if(renderedVersion!==dataVersion || lastExtent?.[0]!==lo || lastExtent?.[1]!==hi){
      const counts=new Map();
      for(const [id,hit] of index){
        const e=records.get(id);
        if(!hit.features.length || !e || isEntity(e) || (config.scope!=="all" && !inTime(e,lo,hi)))continue;
        for(const f of hit.features)counts.set(f,(counts.get(f)||0)+1);
      }
      lastCounts=counts;
      lastExtent=[lo,hi];
      renderedVersion=dataVersion;
    }
    const counts=lastCounts, before=shown;
    shown=[];
    for(const f of catalog.byId.values()){
      if(!f.geometry)continue;
      const p=f.properties;
      const overlay=f.geometry.type!=="Point" || p.match===false;
      if (overlay && config.shapes===false)continue;
      if((config.scope==="year" || (overlay && !p.schematic)) && !HistoryPlaces.valid(f,lastYear))continue;
      if(config.scope==="window" && (p.start>timeline.yearAt(hi)||p.end<timeline.yearAt(lo)))continue;
      if(!counts.has(f) && !(overlay&&!p.schematic) && !config.showAll)continue;
      shown.push({feature:f,name:describe(f),count:counts.get(f)||0});
    }
    if(before.length!==shown.length || shown.some((e,i)=>e.feature!==before[i].feature ||
        e.name!==before[i].name || e.count!==before[i].count)) widget.setData(shown);
    drawRaster();
    if(selectedPlaces.length && !drawer.hidden){
      const offset=drawer.scrollTop;
      details(selectedPlaces,false);
      drawer.scrollTop=offset;
    }else focus();
  }
  function drawRaster(){
    const ok=raster && config.image!==false && (raster.start==null||raster.start<=year()) &&
      (raster.end==null||raster.end>=year());
    const url=ok?rasterURL:null;
    if(widget.currentImage!==url){
      widget.setImage(url,raster?.extent,config.opacity??.65);
      widget.currentImage=url;
    }
  }
  function focus(){
    if(!widget||!enabled())return;
    const id=hover||current, hit=index.get(id);
    let label="";
    const features=hover?hit?.features||[]:selectedPlaces.length?selectedPlaces:hit?.features||[];
    if(features.length)label=features.map(describe).join(" · ");
    if(id && records.get(id)?.abstract && !selectedPlaces.length && label)label=records.get(id).abstract+" · "+label;
    if(hit?.missing.length && !selectedPlaces.length)label+=" · "+tr("Unlocated")+" "+hit.missing.join(" / ");
    if(!label)label=id?tr("No place recorded"):tr("{count} mapped places",{count:shown.length});
    el("year").textContent=config.scope==="window"&&lastExtent?.every(Number.isFinite)
      ? lastExtent.map(t=>timeline.formatYear(timeline.yearAt(t))).join(" – ")
      : timeline.formatYear(year());
    el("summary").textContent=label;el("summary").title=label;
    widget.highlight(features.filter(f=>f.geometry.type==="Point" ||
      (config.shapes!==false && (f.properties.schematic || HistoryPlaces.valid(f,year())))));
  }
  function select(id){
    if(current!==id)previous=current;
    current=id;selectedPlaces=[];hover=null;
    if(!widget||!enabled())return;
    if(!drawer.hidden)close();
    const hit=index.get(id);
    widget.resize();
    const places=hit?.features.filter(f=>!f.properties.containsPlaces && !f.properties.schematic) || [];
    if(!config.locked && hit?.features.length)widget.fit(places.length?places:hit.features,Math.max(5.75,widget.getView().zoom));
    focus();
  }
  function geoText(e){
    const hit=index.get(e.uuid);
    const f=hit?.features.find(f=>f.geometry.type==="Point");
    const before=index.get(current===e.uuid?previous:current)?.features.find(f=>f.geometry.type==="Point");
    let line=(e.locations||[]).join(" · ");
    if(f&&!e.locations?.includes(f.properties.name))line+=" · "+f.properties.name;
    if(f && before && f!==before && !f.properties.approximate && !before.properties.approximate){
      const [x,y]=f.geometry.coordinates,[a,b]=before.geometry.coordinates;
      const km=L.latLng(y,x).distanceTo(L.latLng(b,a))/1000;
      const rad=Math.PI/180;
      const angle=Math.atan2(Math.sin((x-a)*rad)*Math.cos(y*rad),
        Math.cos(b*rad)*Math.sin(y*rad)-Math.sin(b*rad)*Math.cos(y*rad)*Math.cos((x-a)*rad));
      line+=" · "+before.properties.name+" "+ "↑↗→↘↓↙←↖"[(Math.round(angle*4/Math.PI)+8)%8]+" "+Math.round(km)+" km";
    }
    return line;
  }
  function eventsFor(features,range=false){
    const set=new Set(features), [lo,hi]=extent();
    return allEvents.filter(e=>!isEntity(e) && (!range || config.scope==="all" || inTime(e,lo,hi)) &&
      index.get(e.uuid)?.features.some(f=>set.has(f))).sort((a,b)=>(a.since??Infinity)-(b.since??Infinity));
  }
  function eventRows(list){
    const root=node("div");drawer.append(root);
    let n=0;
    function more(){
      root.querySelector(".more")?.remove();
      for(const e of list.slice(n,n+60)){
        root.append(entry(e.abstract||tr("(untitled)"),e.since==null?"":timeline.formatYear(timeline.yearAt(e.since)),()=>{
          if(!records.has(e.uuid)){browse();return;}
          if(mode()==="map")setMode("split");
          timeline.revealEvent(e.uuid);timeline.selectEvent(e.uuid);
          showEvent(e.uuid);
        }));
      }
      n+=60;
      if(n<list.length)root.append(button(tr("More events"),more,"more"));
    }
    more();
  }
  function details(features,showAxis=true){
    if(showAxis && features.length===1)localAxis.open(features[0]);
    selectedPlaces=features;
    const list=eventsFor(features,true);
    timeline.highlightEvents(list.map(e=>e.uuid));
    focus();
    const label=features.map(describe).join(" / ");
    open(label,browse);
    const places=allEvents.filter(e=>e.kind==="place" &&
      index.get(e.uuid)?.features.some(f=>features.includes(f) && !f.properties.containsPlaces));
    if(places.length){
      drawer.append(node("p",tr("Place records")));
      for(const e of places)drawer.append(entry(e.abstract,fileLabel(e.source),()=>showEvent(e.uuid)));
    }
    drawer.append(row(button(tr("Locate"),()=>widget.fit(features)),
      button(tr("Add thread"),()=>addThread({ids:features.map(f=>f.id)},label),"geo-primary")));
    for(const f of features){
      const p=f.properties;
      const meta=[p.region,...(p.aliases||[]),p.approximate?tr("Approximate area"):null];
      if(f.geometry.type==="Point")meta.push(f.geometry.coordinates.slice(0,2).map(n=>n.toFixed(4)).join(", "));
      if(p.start!=null||p.end!=null)meta.push((p.start??"…")+" – "+(p.end??"…"));
      drawer.append(node("p",meta.filter(Boolean).join(" · ")));
      if(f.geometry.type==="LineString"){
        let meters=0;
        const pts=f.geometry.coordinates.map(([x,y])=>L.latLng(y,x));
        for(let i=1;i<pts.length;i++)meters+=pts[i].distanceTo(pts[i-1]);
        drawer.append(node("p",tr("Segment total · {km} km",{km:Math.round(meters)})));
      }
      for(const n of p.names||[])drawer.append(node("p",n.name+"  "+(n.start??"…")+" – "+(n.end??"…")));
      if(p.source&&/^https?:\/\//i.test(p.source)){
        const a=node("a",tr("Source"));a.href=p.source;a.target="_blank";a.rel="noopener noreferrer";drawer.append(a);
      }
      if(current && !p.eventIds?.includes(current) && !index.get(current)?.features.includes(f)){
        drawer.append(button(tr("Link selected event"),async()=>{
          if(!current || !records.has(current))return;
          if(!confirm(tr("Link {event} to {place} locally?",{event:records.get(current).abstract,place:p.name})))return;
          const copy={...f,properties:{...p,eventIds:[...p.eventIds||[],current]}};
          custom=custom.filter(x=>x.id!==f.id).concat(copy);
          rebuild();await saveLayers();details([copy]);
        }));
      }
      if(custom.includes(f)){
        drawer.append(button(tr("Remove layer"),()=>removeFeature(f)));
      }
    }
    if(features.length===1 && features[0].geometry.type==="Point") {
      const [x,y]=features[0].geometry.coordinates;
      const here=L.latLng(y,x);
      const nearby=shown.filter(i=>i.feature!==features[0] && i.feature.geometry.type==="Point" && i.count)
        .map(i=>({f:i.feature,km:here.distanceTo(L.latLng(i.feature.geometry.coordinates.slice(0,2).reverse()))/1000}))
        .filter(i=>i.km<=250).sort((a,b)=>a.km-b.km);
      if(nearby.length){
        const near=node("details");
        near.append(node("summary",tr("Nearby places")+" · "+nearby.length));
        for(const i of nearby)near.append(entry(describe(i.f),"≈ "+Math.round(i.km)+" km",()=>details([i.f])));
        drawer.append(near);
      }
    }
    drawer.append(node("p",tr("{count} events",{count:list.length})));
    eventRows(list);
  }
  function pick(items){
    if(items.length===1){
      close();
      const feature=items[0].feature;
      localAxis.open(feature);
      if(!config.locked && feature.geometry?.type==="Point"){
        widget.resize();
        widget.map.panInside(L.latLng(feature.geometry.coordinates.slice(0,2).reverse()),
          {padding:[24,24],animate:false});
      }
      selectedPlaces=[feature];
      focus();
      return;
    }
    close();
    open(tr("Nearby places"),browse);
    drawer.append(button(tr("Zoom to group"),()=>{close();widget.fit(items.map(i=>i.feature),16);}));
    for(const i of items)drawer.append(entry(describe(i.feature),i.count,()=>details([i.feature])));
  }
  function browse(){
    close();open(tr("Places"));
    const input=field(tr("Find a place or alias"));
    const group=node("select");
    group.append(new Option(tr("All regions"),""));
    const regions=new Set([...catalog.byId.values()].filter(f=>f.geometry).map(f=>f.properties.region).filter(Boolean));
    for(const r of regions)group.append(new Option(r,r));
    const add=button(tr("Add thread"),()=>addThread({region:group.value},group.value),"geo-primary");
    const missing=new Map();
    for(const hit of index.values())for(const s of hit.missing)missing.set(s,(missing.get(s)||0)+1);
    drawer.append(row(group,add),row(button(tr("Unlocated")+" · "+missing.size,()=>{
      open(tr("Unlocated"),browse);
      drawer.append(node("p",tr("Choose a name, then click its position on the map.")));
      for(const [s,n] of missing)drawer.append(entry(s,n,()=>pin(s)));
    }),button(tr("Add place"),()=>pin(""))));
    const list=node("div");drawer.append(list);
    function display(){
      add.disabled=!group.value;
      const term=input.value.toLowerCase().trim();
      const matches=[...catalog.byId.values()].filter(f=>f.geometry &&
        (!group.value||f.properties.region===group.value) &&
        [f.properties.name,...f.properties.aliases||[],...(f.properties.names||[]).map(n=>n.name)].some(s=>s.toLowerCase().includes(term)));
      const counts=new Map(shown.map(i=>[i.feature,i.count]));
      list.replaceChildren();
      let offset=0;
      function more(){
        list.querySelector(".more")?.remove();
        for(const f of matches.slice(offset,offset+80))list.append(entry(describe(f),counts.get(f)||0,()=>{
          if(!config.locked)widget.fit([f],widget.kind==="terrain"?5.75:11);
          details([f]);
        }));
        offset+=80;
        if(offset<matches.length)list.append(button(tr("More places"),more,"more"));
      }
      more();
    }
    input.oninput=group.onchange=display;display();
  }
  function pin(raw){
    close();cancel();
    tool={type:"pin",raw};
    el("map").classList.add("picking");
    msg(tr("Click to place a pin · Esc to cancel"),0);
  }
  function pinForm(ll,raw){
    cancel();open(tr("Add place"),browse);
    const name=field(tr("Place name"),raw);
    const region=field(tr("Region"));
    const aliases=field(tr("Aliases separated by commas"));
    const lon=field(tr("Longitude"),ll.lng.toFixed(5),"number");
    const lat=field(tr("Latitude"),ll.lat.toFixed(5),"number");
    const start=field(tr("First year (optional)"),"","number"),end=field(tr("Last year (optional)"),"","number");
    const source=field(tr("Source URL (optional)"));
    drawer.append(button(tr("Save place"),async()=>{
      try{
        const unresolvedId=raw && !catalog.byId.has(raw) && allEvents.some(e=>e.place_ids?.includes(raw));
        const f={type:"Feature",id:unresolvedId?raw:"local:"+crypto.randomUUID(),properties:{name:name.value.trim(),region:region.value.trim(),
          aliases:aliases.value.split(/[,，]/).map(x=>x.trim()).filter(Boolean),source:source.value,
          start:start.value?+start.value:undefined,end:end.value?+end.value:undefined},
          geometry:{type:"Point",coordinates:[lon.valueAsNumber,lat.valueAsNumber]}};
        HistoryPlaces.parse({type:"FeatureCollection",features:[f]});
        custom.push(f);rebuild();await saveLayers();details([f]);
      }catch(e){msg(tr("Invalid data")+" · "+e.message);}
    },"geo-primary"));
  }
  async function removeFeature(f){
    if(!confirm(tr("Remove this local layer?")))return;
    custom=custom.filter(x=>x.id!==f.id);rebuild();await saveLayers();browse();
  }
  function download(){
    const blob=new Blob([JSON.stringify({type:"FeatureCollection",features:[...catalog.byId.values()]},null,2)],{type:"application/geo+json"});
    const a=node("a");a.download="places.geojson";a.href=URL.createObjectURL(blob);a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),5000);
  }
  function upload(accept,callback){
    const file=node("input");file.type="file";file.accept=accept;
    file.onchange=async()=>{
      try{if(file.files[0])await callback(file.files[0]);}
      catch(e){msg(tr("Invalid data")+" · "+e.message);}
    };
    file.click();
  }
  async function importPlaces(file){
    const incoming=HistoryPlaces.parse(JSON.parse((await file.text()).replace(/^\uFEFF/,"")));
    const byId=new Map(custom.map(f=>[f.id,f]));
    if(incoming.some(f=>catalog.byId.has(f.id))&&!confirm(tr("Replace matching place IDs locally?")))return;
    for(const f of incoming)byId.set(f.id,f);
    custom=[...byId.values()];rebuild();await saveLayers();layers();
    if(!config.locked)widget.fit(incoming);
  }
  async function imageForm(file){
    const image=await createImageBitmap(file);image.close();
    open(tr("Historical map"),layers);
    drawer.append(node("p",tr("Use a north-up Web Mercator image. Enter the coordinates of its edges.")));
    const b=widget.map.getBounds();
    const edges=[tr("West"),tr("South"),tr("East"),tr("North")].map((k,i)=>
      field(k,[b.getWest(),b.getSouth(),b.getEast(),b.getNorth()][i].toFixed(6),"number"));
    const first=field(tr("First year (optional)"),"","number"),last=field(tr("Last year (optional)"),"","number");
    drawer.append(button(tr("Apply image"),async()=>{
      const [w,s,e,n]=edges.map(input=>input.valueAsNumber);
      const start=first.value?+first.value:undefined,end=last.value?+last.value:undefined;
      if(!(w>=-180&&w<e&&e<=180&&s>=-85.05113&&s<n&&n<=85.05113)||
         [start,end].some(t=>t!=null&&!Number.isSafeInteger(t))||start>end){msg(tr("Invalid data"));return;}
      if(raster && !confirm(tr("Replace the current historical image?")))return;
      if(rasterURL)URL.revokeObjectURL(rasterURL);
      rasterURL=URL.createObjectURL(file);
      raster={blob:file,name:file.name,extent:[[s,w],[n,e]],start,end};
      config.image=true;persist();drawRaster();await saveLayers();layers();
      if(!config.locked)widget.map.fitBounds(raster.extent);
    },"geo-primary"));
  }
  function layers(){
    close();open(tr("Map layers"));
    function toggle(label,k,def,change){
      const b=button(label,()=>{
        config[k]=!(config[k]??def);
        b.setAttribute("aria-pressed",config[k]);persist();change();
      });
      b.setAttribute("aria-pressed",config[k]??def);return b;
    }
    const base=node("select");
    base.append(new Option(tr("Terrain · offline"),"terrain"),new Option(tr("Modern streets · online"),"modern"));
    base.value=widget.kind;
    base.onchange=()=>widget.setBase(base.value);
    drawer.append(base,node("p",tr("Street tiles are requested from OpenStreetMap. Terrain stays offline.")),
      row(toggle(tr("Qing gazetteer"),"builtin",true,rebuild),toggle(tr("Unused places"),"showAll",false,schedule),
      toggle(tr("Routes and areas"),"shapes",true,schedule)),
      node("p",tr("Dots mark locations, squares approximate regions. Numbers group adjacent places. Dashed routes are schematic.")),
      row(button(tr("Draw route"),()=>startSketch("LineString")),button(tr("Draw area"),()=>startSketch("Polygon"))),
      row(button(tr("Import GeoJSON"),()=>upload(".geojson,.json",importPlaces)),
      button(tr("Export GeoJSON"),download)),
      node("p",tr("Local places · {count}",{count:custom.length})),
      row(button(tr("Add place"),()=>pin("")),button(tr("Historical map"),()=>upload("image/png,image/jpeg,image/webp",imageForm))));
    if(raster){
      drawer.append(node("p",raster.name),row(toggle(tr("Show image"),"image",true,drawRaster),
        button(tr("Locate"),()=>widget.map.fitBounds(raster.extent)),button(tr("Remove layer"),async()=>{
          if(!confirm(tr("Remove this local layer?")))return;
          raster=null;drawRaster();URL.revokeObjectURL(rasterURL);await saveLayers();layers();
        })));
      const opacity=field(tr("Opacity"),"","range");
      opacity.value=(config.opacity??.65)*100;
      opacity.oninput=()=>{config.opacity=+opacity.value/100;widget.image?.setOpacity(config.opacity);persist();};
    }
    drawer.append(node("p",tr("Imported data is stored in this browser. Export GeoJSON to keep a separate copy.")));
  }
  function startSketch(type){
    close();cancel();
    tool={type,points:[],preview:L.layerGroup().addTo(widget.map)};
    el("map").classList.add("picking");
    paintSketch();
  }
  function paintSketch(){
    const {points,preview,type}=tool;
    preview.clearLayers();
    const latlngs=points.map(([lng,lat])=>[lat,lng]);
    const polygon=type==="Polygon", needed=polygon?3:2;
    for(const ll of latlngs)L.circleMarker(ll,{color:"#b95427",radius:4,interactive:false}).addTo(preview);
    if(points.length>1)(polygon?L.polygon:L.polyline)(latlngs,{color:"#b95427",weight:2,interactive:false}).addTo(preview);
    const finish=button(tr("Finish"),finishSketch,"geo-primary");
    finish.disabled=points.length<needed;
    const undo=button(tr("Undo"),()=>{points.pop();paintSketch();});
    undo.disabled=!points.length;
    el("sketch").replaceChildren(node("strong",tr("Vertices · {count}",{count:points.length})),undo,finish,button(tr("Cancel"),cancel));
    el("sketch").hidden=false;
  }
  function vertex(ll){
    const point=[+ll.lng.toFixed(6),+ll.lat.toFixed(6)];
    if(tool.points.at(-1)?.join()===point.join())return;
    tool.points.push(point);
    paintSketch();
  }
  function finishSketch(){
    const {type,points}=tool;
    const ring=type==="Polygon";
    el("sketch").hidden=true;
    open(ring?tr("Draw area"):tr("Draw route"),()=>{drawer.hidden=true;paintSketch();});
    const name=field(tr("Name"));
    const first=field(tr("First year (optional)"),"","number"),last=field(tr("Last year (optional)"),"","number");
    const source=field(tr("Source URL (optional)"));
    const contains=ring?field(tr("Include places inside this area"),"","checkbox"):null;
    if(contains)contains.checked=true;
    const event=current && records.get(current);
    const bind=event?field(tr("Link selected event")+" · "+event.abstract,"","checkbox"):null;
    drawer.append(button(tr("Save layer"),async()=>{
      if(!tool || tool.points!==points)return;
      const coordinates=ring?[[...points,points[0]]]:points;
      const props={name:name.value.trim(),source:source.value.trim(),start:first.value?+first.value:undefined,
        end:last.value?+last.value:undefined,containsPlaces:!!contains?.checked,match:false,
        eventIds:bind?.checked?[event.uuid]:[]};
      const feature={type:"Feature",id:"local:"+crypto.randomUUID(),properties:props,geometry:{type,coordinates}};
      try{HistoryPlaces.parse({type:"FeatureCollection",features:[feature]});}
      catch(e){msg(tr("Invalid data")+" · "+e.message);return;}
      custom.push(feature);cancel();rebuild();await saveLayers();details([feature]);
    },"geo-primary"));
  }
  function cancel(){
    tool?.preview?.remove();
    el("sketch").hidden=true;
    if(tool?.type==="box")widget.map.dragging.enable();
    tool=null;el("map").classList.remove("picking","boxing");el("box").hidden=true;msg("");
  }
  el("box-select").onclick=()=>{
    if(tool){cancel();return;}
    close();widget.map.dragging.disable();tool={type:"box"};
    el("map").classList.add("picking","boxing");msg(tr("Drag a rectangle · Esc to cancel"),0);
  };
  function boxPoint(e){
    const b=el("map").getBoundingClientRect();
    return L.point(Math.max(0,Math.min(b.width,e.clientX-b.x)),Math.max(0,Math.min(b.height,e.clientY-b.y)));
  }
  el("map").addEventListener("pointerdown",e=>{
    if(tool?.type!=="box")return;
    e.preventDefault();e.stopPropagation();el("map").setPointerCapture(e.pointerId);
    tool.start=boxPoint(e);
  },true);
  el("map").addEventListener("pointermove",e=>{
    if(!tool?.start)return;
    const b=L.bounds([boxPoint(e),tool.start]);
    el("box").hidden=false;
    Object.assign(el("box").style,{left:b.min.x+"px",top:b.min.y+"px",width:b.getSize().x+"px",height:b.getSize().y+"px"});
  });
  el("map").addEventListener("pointerup",e=>{
    if(!tool?.start)return;
    const start=tool.start, end=boxPoint(e);
    cancel();
    if(Math.abs(start.x-end.x)<4||Math.abs(start.y-end.y)<4)return;
    const box=[start,end].map(p=>{
      const {lat,lng}=widget.map.containerPointToLatLng(p);return [lat,lng];
    });
    addThread({box},tr("Map selection"));
  });
  el("map").addEventListener("pointercancel",cancel);
  document.addEventListener("keydown",e=>{
    if(e.key==="Escape"&&enabled()){cancel();close();}
  });
  const panel=el("panel"), head=panel.querySelector(".geo-head");
  let drag=null, resizeStart=null;
  function positionMini(){
    if(mode()!=="mini") {
      panel.style.right=panel.style.bottom="";
      return;
    }
    const right=Math.max(0,wrap.clientWidth-panel.offsetWidth);
    const bottom=Math.max(0,wrap.clientHeight-panel.offsetHeight);
    panel.style.right=Math.min(right,config.miniRight??12)+"px";
    panel.style.bottom=Math.min(bottom,config.miniBottom??12)+"px";
  }
  const boundsObserver=new ResizeObserver(positionMini);
  boundsObserver.observe(wrap);
  boundsObserver.observe(panel);
  head.addEventListener("pointerdown",e=>{
    if(mode()!=="mini"||drag||resizeStart||e.button!==0||!e.isPrimary||e.target.closest("button,select,input"))return;
    e.preventDefault();
    head.setPointerCapture(e.pointerId);
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,right:parseFloat(panel.style.right),bottom:parseFloat(panel.style.bottom)};
    document.body.classList.add("geo-dragging");
  });
  head.addEventListener("pointermove",e=>{
    if(drag?.id!==e.pointerId||mode()!=="mini")return;
    config.miniRight=Math.max(0,Math.min(wrap.clientWidth-panel.offsetWidth,drag.right+drag.x-e.clientX));
    config.miniBottom=Math.max(0,Math.min(wrap.clientHeight-panel.offsetHeight,drag.bottom+drag.y-e.clientY));
    positionMini();
  });
  head.addEventListener("lostpointercapture",e=>{
    if(drag?.id!==e.pointerId)return;
    drag=null;
    document.body.classList.remove("geo-dragging");
    persist();
  });
  for(const grip of panel.querySelectorAll(":scope > [data-corner]")){
    const east=grip.dataset.corner.endsWith("e"), south=grip.dataset.corner.startsWith("s");
    grip.onpointerdown=e=>{
      if(drag||resizeStart||e.button!==0||!e.isPrimary)return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const {width,height}=panel.getBoundingClientRect();
      resizeStart={id:e.pointerId,x:e.clientX,y:e.clientY,width,height,mode:mode(),
        right:parseFloat(panel.style.right)||0,bottom:parseFloat(panel.style.bottom)||0};
      document.body.classList.add("geo-resizing");
    };
    grip.onpointermove=e=>{
      const start=resizeStart;
      if(start?.id!==e.pointerId||start.mode!==mode()||!grip.hasPointerCapture(e.pointerId))return;
      const mini=mode()==="mini", w=wrap.clientWidth, h=wrap.clientHeight;
      const percent=(pixels,total)=>Math.max(21,Math.min(80,100*pixels/total));
      if(mini||innerWidth>800){
        const width=start.width+(east?1:-1)*(e.clientX-start.x);
        config.width=percent(Math.min(width,east?start.width+start.right:w-start.right),w);
      }
      if(mini||innerWidth<=800){
        const height=start.height+(south?1:-1)*(e.clientY-start.y);
        config.height=percent(Math.min(height,south?start.height+start.bottom:h-start.bottom),h);
      }
      size();
      if(mini){
        // Use the rendered size so CSS minimums (including the place timeline) keep the opposite corner fixed.
        const {width,height}=panel.getBoundingClientRect();
        config.miniRight=Math.max(0,start.right+(east?start.width-width:0));
        config.miniBottom=Math.max(0,start.bottom+(south?start.height-height:0));
        positionMini();
      }
    };
    grip.onlostpointercapture=e=>{
      if(resizeStart?.id!==e.pointerId)return;
      resizeStart=null;
      document.body.classList.remove("geo-resizing");
      persist();
    };
  }
  function size(){
    wrap.style.setProperty("--geo-width",(config.width||42)+"%");
    wrap.style.setProperty("--geo-height",(config.height||42)+"%");
  }
  function init(){
    widget=new HistoryMap(el("map"),config.view);
    widget.on("error",kind=>{
      if(kind==="modern"){widget.setBase("terrain");layers();}
      msg(tr("Map unavailable. Check the connection or local assets."));
    });
    widget.on("view",view=>{if(enabled()){config.view=view;persist();}});
    widget.on("outside",arrows=>{
      el("summary").textContent=([...new Set(arrows)].join("")+" "+el("summary").title).trim();
    });
    widget.on("pick",items=>{
      if(tool?.points){
        const f=items[0].feature;
        if(drawer.hidden && f.geometry.type==="Point")vertex(L.latLng(f.geometry.coordinates.slice(0,2).reverse()));
      }else if(tool?.type==="pin"){
        const f=items[0].feature;
        if(f.geometry.type==="Point")pinForm(L.latLng(f.geometry.coordinates.slice(0,2).reverse()),tool.raw);
      }else if(!tool)pick(items);
    });
    widget.on("blank",ll=>{
      if(tool?.points && drawer.hidden)vertex(ll);
      else if(tool?.type==="pin")pinForm(ll,tool.raw);
      else if(!tool&&!drawer.hidden)close();
    });
  }
  function setMode(value){
    if(wrap.dataset.map==="mini"||wrap.dataset.map==="split")previousMode=wrap.dataset.map;
    el("mode").value=value;
    config.mode=wrap.dataset.map=value;
    el("panel").hidden=!enabled();
    size();
    positionMini();
    if(enabled()){
      if(!widget)init();
      load();
      widget.resize();schedule();
    }else if(widget){localAxis.close();cancel();close();}
    persist();
  }
  el("mode").onchange=()=>setMode(mode());
  el("scope").value=config.scope||"window";
  config.scope=el("scope").value;
  el("scope").onchange=()=>{config.scope=el("scope").value;close();schedule();persist();};
  el("expand").onclick=()=>setMode(mode()==="map"?previousMode:"map");
  el("map").addEventListener("dblclick",e=>{
    if(tool)e.stopImmediatePropagation();
    else if(mode()==="mini"){e.stopImmediatePropagation();setMode("map");}
  },true);
  el("fit").onclick=()=>widget.fit();
  el("lock").setAttribute("aria-pressed",!!config.locked);
  el("lock").onclick=()=>{config.locked=!config.locked;el("lock").setAttribute("aria-pressed",config.locked);persist();};
  async function openPlaces(){
    if(!enabled())setMode("split");
    await load();
    if(enabled())browse();
  }
  el("browse").onclick=openPlaces;
  el("layers").onclick=()=>{if(ready)layers();};
  el("summary").onclick=()=>{
    const features=selectedPlaces.length?selectedPlaces:index.get(current)?.features;
    if(features?.length){widget.fit(features);details(features);}
    else browse();
  };
  el("year").onclick=()=>runAction("jump");
  el("prev").onclick=()=>timeline.goTo(timeline.fromYear(year()-1));
  el("next").onclick=()=>timeline.goTo(timeline.fromYear(year()+1));
  timeline.setTooltipFormatter(info=>{
    if(!info.event)return info.rows;
    const line=geoText(info.event);
    return line?[...info.rows,[line]]:info.rows;
  });
  function cursorChanged(){
    if(!enabled())return;
    if(year()!==lastYear)schedule();
    else focus();
  }
  timeline.on("crosshairChanged",info=>{
    if(!enabled())return;
    const next=timeline.yearAt(info.time);
    if(hover===info.eventId&&next===cursor)return;
    hover=info.eventId;cursor=next;cursorChanged();
  });
  timeline.on("crosshairLeave",()=>{
    hover=null;
    if(config.scope!=="year")cursor=null;
    cursorChanged();
  });
  timeline.on("viewportChanged",()=>{
    if(!enabled())return;
    cursor=null;hover=null;
    if(config.scope==="window" || year()!==lastYear)schedule();
    else focus();
  });
  new ResizeObserver(()=>{if(config.scope==="window")schedule();}).observe(document.getElementById("timeline"));
  document.addEventListener("languagechange",()=>{if(enabled()){close();schedule();}});
  const initial=initialView.get("map")||config.mode;
  if(["mini","split","map"].includes(initial))setMode(initial);
  else if(initial==="off")setMode("off");
  async function locate(uuid,location){
    if(!enabled())setMode("split");
    await load();
    const e=records.get(uuid);
    if(!e)return;
    const hit=catalog.resolve({...e,locations:[location],place_ids:[],uuid:null});
    const features=hit.features.filter(f=>!f.properties.containsPlaces);
    if(features.length){
      close();widget.resize();widget.fit(features);details(features);
    }else{
      browse();
      const input=drawer.querySelector("input");input.value=location;input.oninput();
      msg(tr("Unlocated")+" · "+location);
    }
  }
  return {sync,patch,matches,title,remove,select,locate,openPlaces};
})();
