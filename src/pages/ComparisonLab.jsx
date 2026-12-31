import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import WorkspaceSwitcher from '../components/WorkspaceSwitcher';
import { compareCharging } from './compareCharging';
import ReservationStation from './ReservationStation';
import './evPortal.css';

const metrics=[
  ['Completed sessions','completed',''], ['Delivered energy','delivered',' kWh'],
  ['Unserved energy','unserved',' kWh'], ['Peak grid demand','peak',' kW'], ['Overload duration','overload',' min'],
  ['Average wait for admitted vehicles','averageWait',' min'], ['Maximum wait for admitted vehicles','maxWait',' min'],
  ['Maximum queue','maxQueue',' vehicles'],
  ['Completion fraction','completion',''], ['Charger utilization','utilization',''],
  ['Charging cost','cost',' INR'], ['Forecast MAE','mae',' kW'], ['Forecast RMSE','rmse',' kW'],
  ['Delivered-energy fairness (Jain index)','fairness',''],
];
const methods=[['First come, first served','conventional'],['Capacity-aware','capacityAware'],
  ['Local ML','local'],['FedAvg forecast','federated']];

function Playback({experiment}) {
  const [minute,setMinute]=useState(0);
  const [running,setRunning]=useState(false);
  const [speed,setSpeed]=useState(15);
  const [baseline,setBaseline]=useState('conventional');
  const [intelligent,setIntelligent]=useState('federated');
  const last=experiment.conventional.frames.length-1;
  useEffect(()=>{
    if (!running) return;
    const timer=setInterval(()=>setMinute(value=>Math.min(last,value+speed)),500);
    return ()=>clearInterval(timer);
  },[running,speed,last]);
  const station={id:'experiment',enabled:true,bays:Array.from({length:experiment.options.chargers},(_,index)=>({id:String(index)}))};
  const time=Date.parse(experiment.frames[Math.floor(minute/60)].timestamp)+(minute%60)*60000;
  return <section className="ev-panel stack-md">
    <h2>Shared simulation playback</h2>
    <div className="control-cluster">
      <button type="button" className="btn btn-primary" disabled={minute===last} onClick={()=>setRunning(value=>!value)}>{running&&minute<last?'Pause':minute?'Resume':'Start'}</button>
      <button type="button" className="btn btn-secondary" onClick={()=>{setMinute(0);setRunning(false);}}>Reset</button>
      <label>Minutes per step<select value={speed} onChange={event=>setSpeed(Number(event.target.value))}><option>1</option><option>5</option><option>15</option><option>60</option></select></label>
    </div>
    <label>Simulation time · {new Date(time).toISOString()}<input type="range" min="0" max={last} value={minute} onChange={event=>{setRunning(false);setMinute(Number(event.target.value));}} /></label>
    <div className="ev-station-cards">
      {[[baseline,setBaseline,methods.slice(0,2),'Baseline'],[intelligent,setIntelligent,methods.slice(2),'Forecast method']].map(([method,change,choices,label])=>{
        const frame=experiment[method].frames[minute];
        const bookings=[...frame.bays.map(vehicle=>({id:vehicle.id,bay:String(vehicle.bay),previewStage:'CHARGING'})),
          ...frame.waiting.map(id=>({id,bay:'0',previewStage:'WAITING_AT_GATE'}))].map(vehicle=>({...vehicle,station:station.id}));
        return <article key={label} className="ev-panel stack-sm">
          <label>{label}<select value={method} onChange={event=>change(event.target.value)}>
            {choices.map(([name,key])=><option value={key} key={key}>{name}</option>)}
          </select></label>
          <ReservationStation station={station} bookings={bookings} />
          <p>{frame.queue} queued · {frame.bays.length} in bays · {frame.departures.length} finished this minute</p>
          <p>Building demand {frame.load.toFixed(1)} kW · EV allocation {frame.power.toFixed(1)} kW · Grid limit {experiment.options.capacity} kW</p>
          <p>{frame.forecast===null?'No forecast used.':`Forecast ${frame.forecast.toFixed(1)} kW.`} Admission limit {frame.openingLimit} bays.</p>
        </article>;
      })}
    </div>
  </section>;
}

export default function ComparisonLab() {
  const {environment}=useApp();
  const [experiment,setExperiment]=useState(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const source=environment?.playback_frames ?? [];
  async function run(event) {
    event.preventDefault();
    const entries=Object.fromEntries(new FormData(event.currentTarget));
    const options=Object.fromEntries(Object.entries(entries).map(([key,value])=>[key,Number(value)]));
    setBusy(true);setError('');setExperiment(null);
    try {
      const response=await fetch('/api/fl/comparison');
      const result=await response.json();
      if (!response.ok) throw new Error(result.message);
      if (environment.dataset_id && result.datasetId!==environment.dataset_id) throw new Error('The active dataset changed. Reopen the lab and retry.');
      const expand=key=>result.frames.flatMap(frame=>Array(60).fill(frame[key]));
      setExperiment({options,...result,...compareCharging(expand('actual'),{...options,
        forecasts:{local:expand('local'),federated:expand('federated')}})});
    } catch (failure) {setError(failure.message);}
    finally {setBusy(false);}
  }
  function exportReport(csv=false) {
    const link=document.createElement('a');
    const quote=value=>'"'+String(value ?? '').replaceAll('"','""')+'"';
    const table=[['dataset_id','seed','model_version','dataset_provenance','experiment_configuration','method','metric','value'],
      ...methods.flatMap(([label,method])=>metrics.map(([metric,key])=>
        [experiment.datasetId,experiment.options.seed,experiment.modelVersion,JSON.stringify(experiment.provenance),
          JSON.stringify(experiment.options),label,metric,experiment[method][key]]))];
    const url=URL.createObjectURL(new Blob([csv?table.map(row=>row.map(quote).join(',')).join('\r\n'):
      JSON.stringify(experiment,null,2)],{type:csv?'text/csv':'application/json'}));
    link.href=url;link.download=csv?'fedgrid-comparison.csv':'fedgrid-comparison.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <main className="ev-portal stack-lg">
    <header className="stack-sm"><WorkspaceSwitcher workspace="lab"/><h1>Intelligence Comparison Lab</h1></header>
    <section className="ev-panel stack-md">
      <h2>Charging coordination benchmark</h2>
      <p>Four isolated runs share the same chronological evaluation window and seeded simulated arrivals. Forecasts guide admission for the two ML methods. Actual grid headroom limits charging power in every run.</p>
      {source.length>0 ? <form className="ev-fields" onSubmit={run}>
        <p>Active research dataset: {environment.dataset_name}</p>
        <label>Grid capacity (kW)<input name="capacity" type="number" min="1" max="100000" defaultValue={Math.max(1,environment.grid_capacity_kw||100)} step="any" required/></label>
        <label>Charger power (kW)<input name="chargerKw" type="number" min="1" max="350" defaultValue="22" required/></label>
        <label>Chargers<input name="chargers" type="number" min="1" max="32" defaultValue="4" required/></label>
        <label>Vehicles<input name="vehicles" type="number" min="1" max="500" defaultValue="30" required/></label>
        <label>Seed<input name="seed" type="number" min="0" max="4294967295" defaultValue="42" required/></label>
        <label>Simulated tariff (₹/kWh)<input name="tariff" type="number" min="0" max="1000" step="any" defaultValue="18" required/></label>
        <button className="btn btn-primary" disabled={busy}>{busy?'Evaluating models…':'Run comparison'}</button>
      </form> : <p>Load an energy dataset in Research Studio to run the experiment.</p>}
      {error && <p role="alert" className="callout">{error}</p>}
    </section>
    {experiment && <section className="ev-panel stack-md"><h2>Experiment results</h2>
      <p>{experiment.dataset} · {experiment.frames.length} source intervals · Seed {experiment.options.seed}</p>
      <div className="table-wrap"><table className="data-table"><thead><tr><th>Metric</th>{methods.map(([label])=><th key={label}>{label}</th>)}</tr></thead>
        <tbody>{metrics.map(([label,key,unit])=><tr key={key}><th scope="row">{label}</th>
          {methods.map(([,method])=><td key={method}>
            {experiment[method][key]===null?'—':`${experiment[method][key].toFixed(2)}${unit}`}
          </td>)}</tr>)}</tbody>
      </table></div>
      <button type="button" className="btn btn-secondary" onClick={()=>exportReport()}>Export JSON</button>
      <button type="button" className="btn btn-secondary" onClick={()=>exportReport(true)}>Export CSV</button>
    </section>}
    {experiment && <Playback experiment={experiment} />}
  </main>;
}
