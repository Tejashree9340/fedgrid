import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import EvPortal from './EvPortal';
import { evCatalogue } from './evCatalogue';
import './evPortal.css';
import { ArrowUpRight, Zap } from 'lucide-react';
import district from '../../design-references/intro/charging-district.png';
import vehicle from '../../design-references/intro/ev-reveal.png';
import hub from '../../design-references/intro/charging-at-dusk.png';

const workspaces = [
  { path: '/research', title: 'Research Studio', description: 'Explore the live grid, import datasets and evaluate federated models.', image: district },
  { path: '/ev', title: 'EV Connect', description: 'Manage your vehicles and reserve a simulated Bengaluru charging bay.', image: vehicle },
  { path: '/admin', title: 'Control Centre', description: 'Monitor reservations and manage station availability.', image: hub },
  { path: '/chargepass', title: 'ChargePass', description: 'Validate booking passes and authorize station entry.', image: hub },
  { path: '/comparison', title: 'Comparison Lab', description: 'Run reproducible EV charging experiments.', image: district },
];

function TripEstimate({ vehicles = [], onFindStations }) {
  const [estimate, setEstimate] = useState(null);
  const [vehicleId, setVehicleId] = useState(vehicles[0]?.id ?? '');
  const [soc, setSoc] = useState(Math.round(vehicles[0]?.soc ?? 0));
  const selected = vehicles.find((item) => item.id === vehicleId);
  const specification=evCatalogue[selected?.model];
  const ratedEstimate=specification?.ratedRange ? Math.round(specification.pack*1000/specification.ratedRange) : '';

  function calculate(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const read = (name) => Number(fields.get(name));
    const capacity = selected?.capacity ?? read('capacity');
    const consumption = read('consumption');
    const currentEnergy = capacity * read('soc') / 100;
    const tripEnergy = read('distance') * consumption / 1000;
    const requiredEnergy = tripEnergy + capacity * read('reserve') / 100;
    const target = Math.min(capacity, Math.max(requiredEnergy,currentEnergy));
    setEstimate({ tripEnergy, topUp: target-currentEnergy, target:100*target/capacity,
      range:target*1000/consumption, impossible: requiredEnergy > capacity });
  }

  return <>
    <p className="panel-subtitle">Use your vehicle's usable battery capacity and estimated consumption.</p>
    <form className="ev-fields" onSubmit={calculate} onChange={() => setEstimate(null)}>
      {vehicles.length > 0 && <label>Vehicle<select value={vehicleId} onChange={(event)=>{
        const id=event.target.value;
        setVehicleId(id);
        setSoc(Math.round(vehicles.find((item)=>item.id===id)?.soc ?? 0));
      }}>
        <option value="">Enter capacity manually</option>
        {vehicles.map(item=><option value={item.id} key={item.id}>{item.model} · {item.plate}</option>)}
      </select></label>}
      {!selected && <label className="field-label">Usable battery capacity (kWh)
        <input className="select-input" name="capacity" type="number" min="1" max="300" step="any" required />
      </label>}
      <label className="field-label">Current battery · {soc}%
        <input name="soc" type="range" min="0" max="100" value={soc} onChange={event=>setSoc(Number(event.target.value))} />
      </label>
      <label className="field-label">Trip distance (km)
        <input className="select-input" name="distance" type="number" min="0" step="any" required />
      </label>
      <label className="field-label">Estimated consumption (Wh/km)
        <input key={vehicleId} className="select-input" name="consumption" type="number" min="1" step="any" defaultValue={ratedEstimate} required />
        {ratedEstimate!=='' && <small>Starting estimate from the published pack and certified range. Adjust for your route.</small>}
      </label>
      <label className="field-label">Minimum arrival reserve (%)
        <input className="select-input" name="reserve" type="number" min="0" max="100" defaultValue="15" required />
      </label>
      <button className="btn btn-primary" type="submit">Estimate trip energy</button>
    </form>
    {estimate && <div className="callout" role="status">
      <p>Estimated trip demand is {estimate.tripEnergy.toFixed(2)} kWh.</p>
      <p>Estimated battery energy to add is {estimate.topUp.toFixed(2)} kWh before charging losses.</p>
      <p>Charging target {Math.ceil(estimate.target)}% · Estimated range {Math.floor(estimate.range)} km</p>
      {estimate.impossible && <p>This trip requires an intermediate charge to reach the requested arrival reserve.</p>}
      <button className="btn btn-secondary" type="button" onClick={onFindStations}>Find a station</button>
    </div>}
  </>;
}

export default function WorkspaceHome({ portal }) {
  if (portal) return <EvPortal admin={portal === 'admin'} TripEstimate={TripEstimate} />;
  return (
    <main className="ev-portal ev-workspaces">
      <header className="ev-editorial">
        <div className="ev-brand"><Zap size={20} aria-hidden="true" /> FedGrid Agents</div>
        <h1>Choose your workspace</h1>
      </header>
      <nav aria-label="FedGrid workspaces" className="ev-destinations">
        {workspaces.map(({ path, title, description, image }) => (
          <Link to={path} key={path} className="ev-destination">
            <img src={image} alt="" />
            <div><h2>{title}</h2><p>{description}</p><span>Open workspace <ArrowUpRight size={17} aria-hidden="true" /></span></div>
          </Link>
        ))}
      </nav>
    </main>
  );
}
