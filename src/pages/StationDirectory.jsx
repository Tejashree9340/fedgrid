import React, { lazy, Suspense, useEffect, useState } from 'react';
import { MapPin, Search } from 'lucide-react';
import ReservationStation from './ReservationStation';
import { stationAccess } from './stationAccess';

const BengaluruMap=lazy(()=>import('./BengaluruMap'));
const noRoads=[];
const title=station=>station?.name || 'Unnamed charging location';
const connectorText=value=>(value||'').toLowerCase().replace(/[^a-z0-9]/g,'')
  .replaceAll('ccstype2','ccs2').replaceAll('ccsii','ccs2').replaceAll('typeii','type2');

export default function StationDirectory({simulation=[],onBook,onActivate,onRefresh,picker=false,bookings=[],initialStation=''}) {
  const [directory,setDirectory]=useState(null);
  const [selected,select]=useState(initialStation);
  const [query,setQuery]=useState('');
  const [category,setCategory]=useState('');
  const [connector,setConnector]=useState('');
  const [access,setAccess]=useState('');
  const [power,setPower]=useState('');
  const [bookableOnly,setBookableOnly]=useState(false);
  const [mode,setMode]=useState(picker?'list':'map');
  const [details,setDetails]=useState(null);
  const [error,setError]=useState('');
  const [detailsError,setDetailsError]=useState('');
  const [operation,setOperation]=useState('');
  const [busy,setBusy]=useState(false);
  const [page,setPage]=useState(0);
  const pageSize=30;

  async function load(signal) {
    const response=await fetch('/api/ev/directory',{signal,headers:{Accept:'application/json'}});
    if (!response.ok) throw new Error('Directory API returned HTTP '+response.status+'.');
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new Error('The running server returned HTML for the directory API. Start the current FedGrid backend.');
    }
    const result=await response.json();
    if (!Array.isArray(result?.stations)) throw new Error('The directory API returned an invalid station list.');
    setDirectory(result);
  }
  useEffect(()=>{
    const controller=new AbortController();
    load(controller.signal).catch(failure=>{if(!controller.signal.aborted)setError(failure.message);});
    return ()=>controller.abort();
  },[]);
  const simulated=new Map(simulation.map(station=>[station.id,station]));
  const source=directory?.stations??[];
  const ids=new Set(source.map(station=>station.id));
  const all=[...source,...simulation.filter(station=>!ids.has(station.id)).map(station=>({
    ...station,category:'Mall',simulatedOnly:true,connectors:station.bays.map(bay=>bay.connector).join('; '),
    power:Math.max(0,...station.bays.map(bay=>bay.kw)),
  }))];
  const categories=[...new Set(all.map(entry=>entry.category))].filter(Boolean).sort();
  const stations=all.filter(station=>
    [station.name,station.address,station.locality,station.operator].join(' ').toLowerCase().replace(/bangalore/g,'bengaluru')
      .includes(query.trim().toLowerCase().replace(/bangalore/g,'bengaluru')) &&
    (!category||station.category===category) && (!access||(station.access??'unknown')===access) &&
    (!connector||connectorText(station.connectors).includes(connector)) &&
    (!power||(station.power!=null&&station.power>=Number(power))) &&
    (!bookableOnly||station.simulationEligible||simulated.get(station.id)?.enabled));
  const current=stations.find(station=>station.id===selected)??
    stations.find(station=>station.mappedFeatures>0&&station.category!=='Unknown')??stations[0];
  const sourceId=current&&!current.simulatedOnly?current.id:null;
  useEffect(()=>{
    setDetails(null);setDetailsError('');
    if (!sourceId) return;
    const controller=new AbortController();
    fetch('/api/ev/directory/'+encodeURIComponent(sourceId),{signal:controller.signal}).then(response=>{
      if (!response.ok) throw new Error('Station geometry returned HTTP '+response.status+'.');
      return response.json();
    }).then(setDetails).catch(failure=>{if(!controller.signal.aborted)setDetailsError(failure.message);});
    return ()=>controller.abort();
  },[sourceId]);
  const configuration=simulated.get(current?.id);
  const first=page*pageSize;
  const rows=stations.slice(first,first+pageSize);

  async function refresh() {
    setBusy(true);setOperation('');setError('');
    try {
      if (onRefresh) await onRefresh();
      await load();
      setOperation('Directory loaded.');
    } catch (failure) {setError(failure.message);}
    finally {setBusy(false);}
  }

  async function enable(event) {
    event.preventDefault();
    setBusy(true);setOperation('');
    try {
      const fields=Object.fromEntries(new FormData(event.currentTarget));
      const bays=Array.from({length:Number(fields.count)},()=>({connector:fields.connector,kw:Number(fields.kw)}));
      await onActivate(current.id,{grid:Number(fields.grid),load:Number(fields.load),tariff:Number(fields.tariff),bays});
      await load();
      setOperation('Virtual bays configured. This station can now accept simulated reservations.');
    } catch (failure) {setOperation(failure.message);}
    finally {setBusy(false);}
  }

  return <section className="ev-panel station-discovery stack-md">
    <header><h2>{picker?'Choose a station':'Find charging in Bengaluru'}</h2><p>{directory ? `${source.length.toLocaleString()} imported locations · ${stations.length.toLocaleString()} matches` : 'Loading local station directory…'}</p></header>
    {error&&<p role="alert">{error}</p>}
    {operation&&<p role="status">{operation}</p>}
    <div className="ev-fields" onChange={()=>setPage(0)}>
      <label><span><Search size={15}/> Search</span><input placeholder="Name, operator or locality" type="search" value={query} onChange={event=>setQuery(event.target.value)}/></label>
      <label>Category<select aria-label="Category" value={category} onChange={event=>setCategory(event.target.value)}><option value="">All categories</option>{categories.map(value=><option key={value}>{value}</option>)}</select></label>
      <label>Connector<select aria-label="Connector" value={connector} onChange={event=>setConnector(event.target.value)}><option value="">All connectors</option><option value="ccs2">CCS2</option><option value="type2">Type 2</option><option value="chademo">CHAdeMO</option><option value="bharat">Bharat</option></select></label>
      <label>Access<select aria-label="Access" value={access} onChange={event=>setAccess(event.target.value)}><option value="">All access types</option><option value="public">Public</option><option value="restricted">Restricted</option><option value="unknown">Unreported</option></select></label>
      <label>Minimum rated power<select aria-label="Minimum rated power" value={power} onChange={event=>setPower(event.target.value)}><option value="">Any power</option>{[7,22,50,100,150].map(value=><option value={value} key={value}>{value} kW</option>)}</select></label>
    </div>
    <div className="control-cluster">
      <button className="btn btn-secondary" type="button" aria-pressed={mode==='map'} onClick={()=>setMode('map')}>Map view</button>
      <button className="btn btn-secondary" type="button" aria-pressed={mode==='list'} onClick={()=>setMode('list')}>List view</button>
      <button className="btn btn-secondary" type="button" disabled={busy} onClick={refresh}>{onRefresh?'Reload prepared snapshot':'Reload directory'}</button>
      <label><span><input type="checkbox" checked={bookableOnly} onChange={event=>{setPage(0);setBookableOnly(event.target.checked);}}/> Simulated bookings only</span></label>
    </div>
    <div className={mode==='map'?'ev-map-layout':''}>
    <div className="stack-sm">
    <div className="ev-directory-results" aria-label="Matching station list">
      {rows.map(station=><button key={station.id} type="button" aria-pressed={current?.id===station.id} onClick={()=>select(station.id)}>
        <MapPin size={17}/><span>{title(station)}<small>{station.locality||station.address||station.category} · {simulated.get(station.id)?.enabled||station.simulationEligible?'Simulated booking available':station.category}</small></span>
      </button>)}
    </div>
    {!!stations.length&&<div className="control-cluster"><button type="button" disabled={page===0} onClick={()=>setPage(page-1)}>Previous</button>
      <span>{first+1}–{Math.min(first+pageSize,stations.length)} of {stations.length}</span>
      <button type="button" disabled={first+pageSize>=stations.length} onClick={()=>setPage(page+1)}>Next</button></div>}
    </div>
    {mode==='map'&&<Suspense fallback={<p role="status">Loading geographical map…</p>}>
      <BengaluruMap stations={stations} roads={directory?.roads??noRoads} current={current} focused={selected===current?.id} onSelect={id=>{
        const index=stations.findIndex(station=>station.id===id);
        if(index>=0){select(id);setPage(Math.floor(index/pageSize));}
      }}/>
    </Suspense>}
    </div>
    {directory&&!stations.length&&<p>{source.length?'No stations match these filters.':'No source snapshot has been imported.'}</p>}
    {current&&<section className="stack-sm">
      <h3>{title(current)}</h3>
      <p>{current.address||current.locality||'Address unreported'} · {current.category||'Unknown'}{current.categoryBasis&&' · '+current.categoryBasis}</p>
      {!current.simulatedOnly&&<p>{current.operator||'Operator unreported'} · {current.access||'Access unreported'} · {current.power!=null?`${current.power} kW reported`:'Power unreported'} · {current.connectors||'Connectors unreported'}</p>}
      {!current.simulatedOnly&&<p><a href={current.osm||current.source} target="_blank" rel="noreferrer">Source record</a> · <a href={`https://www.openstreetmap.org/?mlat=${current.lat}&mlon=${current.lon}#map=17/${current.lat}/${current.lon}`} target="_blank" rel="noreferrer">Open street map</a></p>}
      <div className="callout">
        <h4>Real-world arrival guidance</h4>
        {stationAccess[current.id]?<><p>{stationAccess[current.id].guidance}</p>
          <a href={stationAccess[current.id].url} target="_blank" rel="noreferrer">{stationAccess[current.id].label}</a></>:
          <p>The entrance and parking level are unverified. Check the source listing before driving there.</p>}
      </div>
      {detailsError&&<p role="alert">{detailsError}</p>}
      <p>Architectural preview is inferred. Where available, mapped OpenStreetMap footprints and roads add geographic context. All bookable bays are virtual.</p>
      <ReservationStation key={current.id} station={configuration??{id:current.id,enabled:false,bays:[]}} geography={details??current} bookings={bookings}/>
      {onBook&&(configuration?.enabled||current.simulationEligible)&&<button className="btn btn-primary" type="button" disabled={busy} onClick={async()=>{
        setBusy(true);setOperation('');
        try {await onBook(current.id,Boolean(configuration));}
        catch (failure) {setOperation(failure.message);}
        finally {setBusy(false);}
      }}>Reserve a simulated bay</button>}
      {!configuration&&current.simulationEligible&&<p>Uses a synthetic station profile with virtual CCS2 and Type 2 bays, virtual grid demand and a simulated tariff.</p>}
      {!configuration&&!current.simulationEligible&&!current.simulatedOnly&&<p>{current.access==='restricted'?'Restricted access.':'Public access is unverified.'} A network administrator can configure a separate simulation.</p>}
      {onActivate&&!configuration&&!current.simulatedOnly&&<form className="ev-fields" onSubmit={enable}>
        <label>Virtual bays<input required name="count" min="1" max="16" type="number"/></label>
        <label>Virtual connector<select name="connector"><option>CCS2</option><option>Type 2</option></select></label>
        <label>Power per bay (kW)<input required name="kw" min="1" max="350" type="number"/></label>
        <label>Grid limit (kW)<input required name="grid" min="1" max="10000" type="number"/></label>
        <label>Background load (kW)<input required name="load" min="0" type="number"/></label>
        <label>Simulated tariff (₹/kWh)<input required name="tariff" min="0" max="1000" step="0.01" type="number"/></label>
        <button className="btn btn-primary" disabled={busy}>Enable simulated booking</button>
      </form>}
    </section>}
    {!!source.length&&<footer><p>Sources are point-in-time listings. Live availability is unverified.</p>
      <a href="https://github.com/reclaimchennai/india-ev-charging-dataset">EV Charge India dataset</a> · <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors, ODbL</a> · <a href="/api/ev/directory">Local directory JSON</a>
    </footer>}
  </section>;
}
