import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Map, NavigationControl, FullscreenControl, GeolocateControl, LngLatBounds, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';

setWorkerUrl(workerUrl);

const center=[77.59,12.98];
const cityZoom=10.35;
const empty={type:'FeatureCollection',features:[]};
const fallbackStyle={
  version:8,
  sources:{city:{type:'geojson',data:'/api/ev/map/bengaluru',
    attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'}},
  layers:[
    {id:'background',type:'background',paint:{'background-color':'#24292a'}},
    {id:'parks',type:'fill',source:'city',filter:['==',['get','kind'],'park'],paint:{'fill-color':'#334c38'}},
    {id:'lakes',type:'fill',source:'city',filter:['==',['get','kind'],'water'],paint:{'fill-color':'#284e66'}},
    {id:'buildings',type:'fill',source:'city',minzoom:13,filter:['==',['get','kind'],'building'],paint:{'fill-color':'#51585c','fill-outline-color':'#646d71'}},
    {id:'streets',type:'line',source:'city',filter:['==',['get','kind'],'road'],
      paint:{'line-color':['match',['get','highway'],'motorway','#be9667','trunk','#aa896d','primary','#8f8576','#555c5d'],
        'line-width':['interpolate',['linear'],['zoom'],10,0.9,15,3.2]}},
    {id:'localities',type:'symbol',source:'city',filter:['in',['get','kind'],['literal',['city','town','suburb','neighbourhood','mall']]],
      layout:{'text-field':['get','name'],'text-font':['Noto Sans Regular'],
        'text-size':['match',['get','kind'],'city',18,'town',15,'neighbourhood',10,12]},
      paint:{'text-color':'#e2ded2','text-halo-color':'#202424','text-halo-width':1.1}},
  ],
  glyphs:location.origin+'/api/ev/map-font/{fontstack}/{range}.pbf',
};
const baseStyle='https://tiles.openfreemap.org/styles/liberty';

export default function BengaluruMap({stations,roads,current,focused,onSelect}) {
  const element=useRef(null);
  const map=useRef(null);
  const selection=useRef(onSelect);
  const lastData=useRef('');
  const [ready,setReady]=useState(false);
  const [online,setOnline]=useState(false);
  const [limited,setLimited]=useState(true);
  const [error,setError]=useState('');
  const features=useMemo(()=>({type:'FeatureCollection',features:stations.filter(site=>site.lat!=null).map(site=>({
    type:'Feature',id:site.id,properties:{id:site.id,enabled:site.simulationEnabled||site.simulationEligible},
    geometry:{type:'Point',coordinates:[site.lon,site.lat]},
  }))}),[stations]);
  useEffect(()=>{selection.current=onSelect;},[onSelect]);
  useEffect(()=>{
    let instance;
    let disposed=false;
    let fallback=!online;
    let timer;
    try {
      setReady(false);setLimited(fallback);setError('');
      instance=new Map({container:element.current,style:online?baseStyle:fallbackStyle,center,zoom:cityZoom,maxZoom:19,cooperativeGestures:true,
        pixelRatio:Math.min(window.devicePixelRatio,1.5)});
      map.current=instance;
      instance.addControl(new NavigationControl(),'top-right');
      instance.addControl(new FullscreenControl(),'top-right');
      instance.addControl(new GeolocateControl({positionOptions:{enableHighAccuracy:false}}),'top-right');
      function initialize() {
        if (disposed||instance.getSource('charging-stations')) return;
        clearTimeout(timer);
        instance.addSource('field-roads',{type:'geojson',data:empty,
          attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'});
        instance.addLayer({id:'field-road-lines',type:'line',source:'field-roads',
          paint:{'line-color':'#6e9390','line-width':['interpolate',['linear'],['zoom'],10,0.6,16,2]}});
        instance.addSource('charging-stations',{type:'geojson',data:empty,promoteId:'id',cluster:true,clusterRadius:48,clusterMaxZoom:14});
        instance.addLayer({id:'charger-clusters',source:'charging-stations',type:'circle',filter:['has','point_count'],
          paint:{'circle-color':'#26291a','circle-stroke-color':'#e7cb55','circle-stroke-width':2,
            'circle-radius':['step',['get','point_count'],16,25,21,100,27]}});
        instance.addLayer({id:'charger-counts',source:'charging-stations',type:'symbol',filter:['has','point_count'],
          layout:{'text-field':['get','point_count_abbreviated'],'text-font':['Noto Sans Regular'],'text-size':12},
          paint:{'text-color':'#ffe887'}});
        instance.addLayer({id:'charger-pins',source:'charging-stations',type:'circle',filter:['!',['has','point_count']],
          paint:{'circle-color':['case',['boolean',['feature-state','selected'],false],'#fff4bf',['boolean',['get','enabled'],false],'#e9cd54','#9b7851'],
            'circle-radius':['case',['boolean',['feature-state','selected'],false],10,5],
            'circle-stroke-width':1.5,'circle-stroke-color':'#191f20'}});
        instance.on('click','charger-clusters',async event=>{
          const cluster=event.features?.[0];
          if (!cluster) return;
          try {
            const zoom=await instance.getSource('charging-stations').getClusterExpansionZoom(cluster.properties.cluster_id);
            if (!disposed) instance.easeTo({center:cluster.geometry.coordinates,zoom});
          } catch { /* The filtered source may have changed during the click. */ }
        });
        instance.on('click','charger-pins',event=>{
          const feature=event.features?.[0];
          if(feature) selection.current(feature.properties.id);
        });
        for (const layer of ['charger-pins','charger-clusters']) {
          instance.on('mouseenter',layer,()=>{instance.getCanvas().style.cursor='pointer';});
          instance.on('mouseleave',layer,()=>{instance.getCanvas().style.cursor='';});
        }
        instance.on('idle',()=>{
          const canvas=element.current;
          if (canvas) {
            canvas.dataset.visibleClusters=String(instance.queryRenderedFeatures({layers:['charger-clusters']}).length);
            canvas.dataset.visibleStreets=String(instance.getLayer('streets')
              ?instance.queryRenderedFeatures({layers:['streets']}).length:0);
          }
        });
        setReady(true);
      }
      function useLocalMap() {
        if (disposed||instance.getSource('charging-stations')||fallback) return;
        fallback=true;
        setLimited(true);
        instance.setStyle(fallbackStyle,{diff:false});
      }
      instance.on('style.load',initialize);
      instance.on('error',event=>{
        if (!instance.getSource('charging-stations')) useLocalMap();
        else if (event.error?.message) setError(fallback?'Some local map layers could not be loaded.':'Some map tiles could not be loaded. Switch to the cached map or use station search.');
      });
      timer=setTimeout(useLocalMap,9000);
    } catch {
      setError('The geographical map could not start. Use the station list to continue.');
    }
    return ()=>{
      disposed=true;clearTimeout(timer);map.current=null;lastData.current='';instance?.remove();
    };
  },[online]);
  useEffect(()=>{
    if (!ready) return;
    const serialized=JSON.stringify(features);
    if(serialized!==lastData.current){
      map.current?.getSource('charging-stations')?.setData(features);
      lastData.current=serialized;
    }
  },[features,ready]);
  useEffect(()=>{
    if (!ready) return;
    map.current?.getSource('field-roads')?.setData({type:'FeatureCollection',features:(limited?roads:[]).map(points=>({
      type:'Feature',geometry:{type:'LineString',coordinates:points.map(([lat,lon])=>[lon,lat])},properties:{},
    }))});
  },[roads,limited,ready]);
  useEffect(()=>{
    const instance=map.current;
    if (!ready||!instance||current?.lat==null) return;
    const target=[current.lon,current.lat];
    instance.setFeatureState({source:'charging-stations',id:current.id},{selected:true});
    if (focused) instance.easeTo({center:target,zoom:Math.max(instance.getZoom(),15)});
    return ()=>{if(instance.getSource('charging-stations')) instance.removeFeatureState({source:'charging-stations',id:current.id});};
  },[current?.id,current?.lat,current?.lon,focused,ready]);
  function fit() {
    const extent=new LngLatBounds();
    for (const feature of features.features) extent.extend(feature.geometry.coordinates);
    if (!extent.isEmpty()) map.current?.fitBounds(extent,{padding:45,maxZoom:16,duration:400});
  }
  return <div className="ev-map-panel">
    <div ref={element} className="ev-directory-map" role="region" aria-label="Interactive Bengaluru geographical map" data-map-ready={ready} data-map-source={limited?'cached':'openfreemap'} />
    <div className="ev-map-actions control-cluster">
      <button className="btn btn-secondary" type="button" disabled={!ready||!features.features.length} onClick={fit}>Fit to results</button>
      <button className="btn btn-secondary" type="button" disabled={!ready} onClick={()=>map.current?.easeTo({center,zoom:cityZoom})}>Reset map</button>
      <button className="btn btn-secondary" type="button" onClick={()=>setOnline(value=>!value)}>{online?'Use cached map':'Use live map tiles'}</button>
      {!ready&&!error&&<span role="status">Loading geographical map…</span>}
    </div>
    {limited&&<p role="status">Cached Bengaluru street map · Live tiles are optional.</p>}
    {error&&<p role="status">{error}</p>}
    <p className="ev-map-credit">Basemap by <a href="https://openfreemap.org/">OpenFreeMap</a> · © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a></p>
  </div>;
}
