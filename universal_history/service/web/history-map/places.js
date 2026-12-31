// GeoJSON stays outside historical records. Bounds use inclusive astronomical years.
(function () {
"use strict";
const key = s => s.normalize("NFKC").trim().toLowerCase();
const valid = (p, lo, hi=lo) => (p.start ?? -Infinity) <= hi && (p.end ?? Infinity) >= lo;
const depths = {Point:0, MultiPoint:1, LineString:1, MultiLineString:2, Polygon:2, MultiPolygon:3};
function validate(feature) {
  if (feature.type !== "Feature" || !feature.properties) throw Error("Feature");
  const p=feature.properties, g=feature.geometry;
  if (typeof p.name !== "string" || !p.name.trim()) throw Error("properties.name");
  function dates(item) {
    if ([item.start,item.end].some(t=>t!=null && !Number.isSafeInteger(t)) || item.start>item.end) throw Error("start / end");
  }
  dates(p);
  for (const field of ["aliases","eventIds"]) {
    if (p[field]!=null && (!Array.isArray(p[field]) || p[field].some(s=>typeof s!=="string"))) throw Error(field);
  }
  for (const field of ["region","source"]) {
    if (p[field]!=null && typeof p[field]!=="string") throw Error(field);
  }
  if (p.names!=null && !Array.isArray(p.names)) throw Error("names");
  for (const n of p.names||[]) {
    dates(n);
    if (typeof n.name!=="string") throw Error("names");
  }
  if (g===null) return;
  if (!g || !Object.hasOwn(depths,g.type)) throw Error("geometry.type");
  function visit(node,level) {
    if (!Array.isArray(node) || !node.length) throw Error("coordinates");
    if (level) {
      if (level===1 && /LineString|Polygon/.test(g.type) && node.length<2) throw Error("LineString");
      if (level===1 && /Polygon/.test(g.type) && (node.length<4 || node[0].slice(0,2).join()!==node.at(-1).slice(0,2).join())) throw Error("Polygon");
      node.forEach(child=>visit(child,level-1));
    } else if (!Number.isFinite(node[0]) || !Number.isFinite(node[1]) || Math.abs(node[0])>180 || Math.abs(node[1])>90) throw Error("longitude / latitude");
  }
  visit(g.coordinates,depths[g.type]);
}
function collection(data) {
  if (data.type!=="FeatureCollection" || !Array.isArray(data.features)) throw Error("FeatureCollection");
  const ids=new Set();
  return data.features.map(f=>{
    validate(f);
    const p=f.properties;
    const id=String(f.id ?? p.id ?? [p.name,p.start,p.end].join("/"));
    if (!id || ids.has(id)) throw Error("id: "+id);
    ids.add(id);
    return {...f,id};
  });
}
// Ray casting in the input coordinate system. Interior rings exclude holes.
function inside([x,y],geometry) {
  function ring(vertices) {
    let result=false;
    for(let i=1;i<vertices.length;i++){
      const [a,b]=vertices[i-1], [c,d]=vertices[i];
      if((b>y)!==(d>y) && x<(c-a)*(y-b)/(d-b)+a)result=!result;
    }
    return result;
  }
  const polygons=geometry.type==="Polygon"?[geometry.coordinates]:geometry.coordinates;
  return polygons.some(([outer,...holes])=>ring(outer) && !holes.some(ring));
}
class HistoryPlaces {
  static parse(data) { return collection(data); }
  static name(f,year) { return f.properties.names?.find(n=>valid(n,year))?.name || f.properties.name; }
  static valid(f,year) { return valid(f.properties,year); }
  constructor(features,yearAt) {
    this.byId=new Map(features.map(f=>[f.id,f]));
    this.names=new Map();
    this.bound=new Map();
    this.regions=new Map();
    const polygons=[...this.byId.values()].filter(f=>f.properties.containsPlaces &&
      ["Polygon","MultiPolygon"].includes(f.geometry?.type));
    this.yearAt=yearAt;
    for (const f of this.byId.values()) {
      const p=f.properties;
      if(f.geometry?.type==="Point" && !p.approximate && polygons.length){
        this.regions.set(f,polygons.filter(poly=>inside(f.geometry.coordinates,poly.geometry)));
      }
      const add=(index,k)=>{
        if (!index.has(k)) index.set(k,new Set());
        index.get(k).add(f);
      };
      for (const id of p.eventIds||[]) add(this.bound,id);
      if (p.match===false || p.schematic) continue;
      for (const name of [p.name,...p.aliases||[],...(p.names||[]).map(n=>n.name)]) add(this.names,key(name));
    }
  }
  resolve(event) {
    const hits=new Set(this.bound.get(event.uuid)), missing=[];
    const years=event.temporal?.parts?.map(p=>[this.yearAt(p.start.lo),this.yearAt((p.end||p.start).lo)]) ||
      (event.since==null ? [] : [[this.yearAt(event.since),this.yearAt(event.until??event.since)]]);
    const fits=f=>!years.length || years.some(([lo,hi])=>valid(f.properties,lo,Math.max(lo,hi)));
    for (const id of event.place_ids||[]) {
      const f=this.byId.get(id);
      if (f?.geometry && fits(f)) hits.add(f); else missing.push(id);
    }
    for (const raw of event.locations||[]) {
      const candidates=[...this.names.get(key(raw))||[]].filter(f=>f.geometry && fits(f));
      const chosen=candidates.filter(f=>hits.has(f));
      if (chosen.length) continue;
      if (candidates.length===1) hits.add(candidates[0]);
      else missing.push(raw);
    }
    for(const f of hits)for(const poly of this.regions.get(f)||[])if(fits(poly))hits.add(poly);
    return {features:[...hits].filter(f=>f.geometry && fits(f)), missing};
  }
}
globalThis.HistoryPlaces=HistoryPlaces;
})();
