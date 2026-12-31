// Public map component. No application, storage or timeline dependency.
(function () {
"use strict";
const base=new URL(".",document.currentScript.src);
const world=[[-85.051129,-180],[85.051129,180]];
const point=f=>f.geometry.type==="Point";
const latLng=f=>L.latLng(f.geometry.coordinates[1],f.geometry.coordinates[0]);
const bounds=f=>point(f)?L.latLngBounds([latLng(f)]):L.geoJSON(f).getBounds();
class HistoryMap {
  constructor(container,options={}) {
    const map=L.map(container,{preferCanvas:true,boxZoom:false,attributionControl:false,zoomControl:false,
      minZoom:1,maxZoom:18,maxBounds:world,maxBoundsViscosity:1,zoomSnap:.25,zoomAnimation:false});
    this.map=map;
    this.listeners=new Map();
    this.entries=[];
    this.active=[];
    this.markers=new Map();
    this.base=L.imageOverlay(new URL("earth.webp",base).href,world,{interactive:false,pane:"tilePane"});
    this.credit=L.control.attribution({prefix:false}).addTo(map);
    this.base.on("error",()=>this.emit("error","terrain"));
    this.setBase("terrain");
    map.setView(options.center||[33,112],options.zoom||(container.clientWidth<440||container.clientHeight<370?4:4.75));
    this.layer=L.layerGroup().addTo(map);
    this.focusLayer=L.layerGroup().addTo(map);
    this.scale=L.control.scale({imperial:false,maxWidth:85}).addTo(map);
    this.control=L.control.zoom({position:"topleft",zoomInTitle:"+",zoomOutTitle:"−"}).addTo(map);
    map.on("moveend",()=>{
      this.paint();this.emit("view",this.getView());
    });
    map.on("click",e=>this.emit("blank",e.latlng));
    this.observer=new ResizeObserver(()=>this.resize());
    this.observer.observe(container);
  }
  on(name,fn) {
    if (!this.listeners.has(name)) this.listeners.set(name,new Set());
    const group=this.listeners.get(name);group.add(fn);
    return ()=>group.delete(fn);
  }
  emit(name,value) { for (const f of this.listeners.get(name)||[]) f(value); }
  resize() { this.map.invalidateSize({pan:true,animate:false}); }
  getView() { const {lat,lng}=this.map.getCenter();return {center:[lat,lng],zoom:this.map.getZoom()}; }
  setView({center,zoom}) { this.map.setView(center,zoom,{animate:false}); }
  setBase(kind) {
    if (this.kind===kind) return;
    if (this.tiles) this.tiles.remove();
    const credit='<a href="https://www.naturalearthdata.com/">Natural Earth</a> · <a href="https://www.geonames.org/">GeoNames</a>';
    if (!this.kind) this.credit.addAttribution(credit);
    if (kind==="modern") {
      this.base.remove();
      this.tiles=L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",{
        maxZoom:18,noWrap:true,attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
      }).addTo(this.map);
      this.tiles.once("tileerror",()=>this.emit("error","modern"));
    } else this.base.addTo(this.map);
    this.kind=kind;
  }
  setImage(url,extent,opacity=.65) {
    this.image?.remove();
    this.image=url ? L.imageOverlay(url,extent,{opacity}).addTo(this.map) : null;
  }
  setData(entries) { this.entries=entries;this.paint(); }
  fit(features=this.entries.map(e=>e.feature),maxZoom=this.kind==="terrain"?5.75:11) {
    const box=L.latLngBounds([]);
    for (const f of features) if(f.geometry)box.extend(bounds(f));
    if (box.isValid()) this.map.fitBounds(box,{padding:[36,36],maxZoom,animate:false});
  }
  static intersects(feature,box) { return !!feature.geometry && bounds(feature).intersects(L.latLngBounds(box)); }
  paint() {
    if (!this.layer) return;
    this.layer.clearLayers();
    this.markers.clear();
    const map=this.map, occupied=[], area=map.getBounds().pad(.1);
    const cells=new Map();
    for (const entry of this.entries) {
      const f=entry.feature;
      if (!point(f)) {
        const path=L.geoJSON(f,{style:{weight:2.5,color:f.properties.schematic?"#ac4a25":"#365b90",
          dashArray:f.properties.schematic?"6 5":null,fillOpacity:.13},bubblingMouseEvents:false});
        const name=document.createElement("span");name.textContent=entry.name;
        path.bindTooltip(name,{sticky:true}).on("click",()=>this.emit("pick",[entry])).addTo(this.layer);
        continue;
      }
      const ll=latLng(f);
      if(!area.contains(ll))continue;
      const xy=map.latLngToContainerPoint(ll);
      const key=Math.round(xy.x/23)+":"+Math.round(xy.y/23);
      if(!cells.has(key))cells.set(key,[]);
      cells.get(key).push(entry);
    }
    const groups=[...cells.values()].map(items=>{
      items.sort((a,b)=>b.count-a.count);
      return {items, count:items.reduce((n,e)=>n+e.count,0)};
    }).sort((a,b)=>b.count-a.count);
    const sizeMap=map.getSize();
    for(const {items} of groups){
      const {x,y}=map.latLngToContainerPoint(latLng(items[0].feature));
      occupied.push([x-10,y-10,x+10,y+10]);
    }
    for (const {items,count} of groups) {
      const entry=items[0], ll=latLng(entry.feature);
      const {x,y}=map.latLngToContainerPoint(ll);
      const dot=document.createElement("button");
      dot.type="button";
      dot.className="hm-dot"+(entry.feature.properties.approximate?" hm-area":"")+(items.length>1?" hm-group":"");
      dot.title=items.map(e=>e.name+" · "+e.count).join(" / ");
      dot.setAttribute("aria-label",dot.title);
      const size=Math.min(23,10+Math.log2(1+count)*3);
      dot.style.setProperty("--diameter",size+"px");
      if(items.length>1)dot.textContent=items.length;
      const label=entry.name;
      const width=Math.min(148,[...label].reduce((w,c)=>w+(c.charCodeAt(0)>255?12:7),6));
      const gap=Math.max(12,size/2+3);
      const positions=[[gap,-9],[-gap-width,-9],[-width/2,-gap-18],[-width/2,gap]];
      for(const [dx,dy] of positions) {
        const rect=[x+dx,y+dy,x+dx+width,y+dy+18];
        if(rect[0]<1||rect[1]<1||rect[2]>sizeMap.x||rect[3]>sizeMap.y)continue;
        if(occupied.some(r=>r[0]<rect[2]&&rect[0]<r[2]&&r[1]<rect[3]&&rect[1]<r[3]))continue;
        const tag=document.createElement("span");tag.textContent=label;
        Object.assign(tag.style,{left:"calc(50% + "+dx+"px)",top:"calc(50% + "+(dy+9)+"px)",width:width+"px"});
        dot.append(tag);
        occupied.push(rect);
        break;
      }
      const marker=L.marker(ll,{keyboard:false,bubblingMouseEvents:false,icon:L.divIcon({
        className:"hm-place",html:dot,iconSize:[0,0],iconAnchor:[0,0]
      })}).addTo(this.layer);
      L.DomEvent.disableClickPropagation(dot);
      dot.onclick=()=>this.emit("pick",items);
      for (const item of items) this.markers.set(item.feature.id,{dot,marker});
    }
    this.highlight(this.active);
  }
  highlight(features) {
    this.active=features;
    this.focusLayer.clearLayers();
    for(const {dot,marker} of new Set(this.markers.values())) {
      dot.classList.remove("hm-current");marker.setZIndexOffset(0);
    }
    const arrows=[];
    for(const f of features) {
      if (!f.geometry) continue;
      const hit=this.markers.get(f.id);
      if(hit) { hit.dot.classList.add("hm-current");hit.marker.setZIndexOffset(2000); }
      if(!point(f))L.geoJSON(f,{style:{color:"#c55323",weight:4,dashArray:f.properties.schematic?"6 5":null},interactive:false}).addTo(this.focusLayer);
      else L.circleMarker(latLng(f),{radius:13,color:"#c55323",fillOpacity:.15,weight:2,interactive:false}).addTo(this.focusLayer);
      const center=bounds(f).getCenter();
      if(!this.map.getBounds().contains(center)){
        const offset=this.map.latLngToContainerPoint(center).subtract(this.map.getSize().divideBy(2));
        arrows.push("→↘↓↙←↖↑↗"[(Math.round(Math.atan2(offset.y,offset.x)*4/Math.PI)+8)%8]);
      }
    }
    this.emit("outside",arrows);
  }
  destroy() {this.observer.disconnect();this.listeners.clear();this.map.remove();}
}
globalThis.HistoryMap=HistoryMap;
})();
