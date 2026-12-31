import React, { useEffect, useState } from 'react';
import ReservationStation, { bookingStage } from './ReservationStation';
import StationDirectory from './StationDirectory';
import { evCatalogue } from './evCatalogue';
import WorkspaceSwitcher from '../components/WorkspaceSwitcher';
import { BatteryCharging, Car, CircleUser, ClipboardList, Eye, EyeOff, Gauge, MapPin, Zap } from 'lucide-react';
import vehicleVisual from '../../design-references/intro/ev-reveal.png';
import stationVisual from '../../design-references/intro/charging-at-dusk.png';

const customerSections = [
  ['Overview', Gauge], ['My Vehicles', Car], ['Find Stations', MapPin],
  ['Book Charging', BatteryCharging], ['My Reservations', ClipboardList],
  ['Charging History', Zap], ['Profile', CircleUser],
];
const adminSections = [['Overview', Gauge], ['Stations', MapPin], ['Charging Network', MapPin], ['Bookings', ClipboardList], ['Ledger', Zap]];
const draftKey = (owner) => 'fedgrid-booking-draft:'+owner;

const dateTime = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
});

async function api(path, method = 'GET', body) {
  const response = await fetch('/api/ev' + path, {
    method,
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message || 'Request failed.'), { status: response.status, fields:data.fields });
  return data;
}

export default function EvPortal({ admin = false, TripEstimate }) {
  const [user, setUser] = useState(undefined);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [data, setData] = useState(null);
  const [stationId, setStationId] = useState('');
  const [at, setAt] = useState('');
  const [bay, setBay] = useState('');
  const [occupied, setOccupied] = useState([]);
  const [bayStates,setBayStates]=useState({});
  const [pickingStation,setPickingStation]=useState(false);
  const [automaticBay,setAutomaticBay]=useState(false);
  const [distance,setDistance]=useState('');
  const [consumption,setConsumption]=useState('160');
  const [busy, setBusy] = useState(false);
  const [register, setRegister] = useState(false);
  const [googleAvailable, setGoogleAvailable] = useState(null);
  const [section, setSection] = useState('Overview');
  const [showPassword, setShowPassword] = useState(false);
  const [vehicleId, setVehicleId] = useState('');
  const [energy, setEnergy] = useState('');
  const [vehicleErrors,setVehicleErrors] = useState({});
  const [removeVehicle,setRemoveVehicle] = useState(null);
  const [draftOwner,setDraftOwner] = useState(null);
  const [entryPass,setEntryPass] = useState(null);
  const [staff,setStaff] = useState(null);
  const [catalogueModel,setCatalogueModel] = useState('');
  const canAdmin=user?.superAdmin||user?.role==='admin'||user?.grants?.some(grant=>grant.permission!=='gate');

  useEffect(()=>{
    if (!user?.id || admin) return;
    let draft;
    try { draft=JSON.parse(sessionStorage.getItem(draftKey(user.id)) || 'null'); } catch { draft=null; }
    if (draft) {
      setVehicleId(draft.vehicleId ?? '');
      setStationId(draft.stationId ?? '');
      setAt(draft.at ?? '');
      setBay(draft.bay ?? '');
      setEnergy(draft.energy ?? '');
      setSection('Book Charging');
    }
    setDraftOwner(user.id);
  },[user?.id,admin]);

  useEffect(()=>{
    if (!draftOwner || draftOwner!==user?.id || admin) return;
    try {
      if (vehicleId || stationId || at || bay || energy) {
        sessionStorage.setItem(draftKey(draftOwner),JSON.stringify({vehicleId,stationId,at,bay,energy}));
      } else sessionStorage.removeItem(draftKey(draftOwner));
    } catch { /* storage can be unavailable in a restricted browser */ }
  },[draftOwner,user?.id,admin,vehicleId,stationId,at,bay,energy]);

  useEffect(() => {
    api('/auth/providers').then(({google}) => setGoogleAvailable(google)).catch(() => {});
    const result = new URLSearchParams(window.location.search).get('google');
    if (result === 'existing') setError('This email already has a FedGrid account. Sign in with your existing password.');
    if (result === 'failed') setError('Google sign-in could not be completed. Try again.');
  }, [admin]);

  useEffect(() => {
    api('/me').then(setUser).catch((err) => {
      setUser(null);
      if (err.status !== 401) setError(err.message);
    });
  }, []);

  async function refresh() {
    if (admin) return setData(await api('/admin'));
    const [stations, vehicles, bookings] = await Promise.all([api('/stations'), api('/vehicles'), api('/bookings')]);
    setData({ stations, vehicles, bookings });
  }

  useEffect(() => {
    if (!user || (admin && !canAdmin)) return;
    const update = () => refresh().catch((err) => {
      if (err.status === 401) { setUser(null); setData(null); }
      else setError(err.message);
    });
    update();
    const timer = setInterval(update, 3000);
    return () => clearInterval(timer);
  }, [user, admin, canAdmin]);

  useEffect(() => {
    if (!user || admin || !at || !stationId) return;
    let active = true;
    const update = () => api('/stations/'+encodeURIComponent(stationId)+'/bay-states?start=' + encodeURIComponent(at + ':00+05:30'))
      .then((result) => { if (active) {setBayStates(result);setOccupied(Object.keys(result));} })
      .catch((err) => { if (active) setError(err.message); });
    update();
    const timer = setInterval(update, 3000);
    return () => { active = false; clearInterval(timer); };
  }, [at, user, admin, stationId]);

  async function perform(action) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try { await action(); } catch (err) {
      if (err.fields) {
        setVehicleErrors(err.fields);
        document.getElementById('ev-vehicle-'+Object.keys(err.fields)[0])?.focus();
      }
      setError(err.message);
    }
    finally { setBusy(false); }
  }

  function submit(action) {
    return (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const values = Object.fromEntries(new FormData(form));
      perform(() => action(values, form));
    };
  }

  const station = data?.stations.find((item) => item.id === stationId) ?? data?.stations[0];
  const selectedVehicle = data?.vehicles?.find((item) => item.id === vehicleId);
  const selectedBay = station?.bays.find((item) => item.id === bay);
  async function chooseStation(id,configured) {
    if (!configured) {
      await api('/directory/'+encodeURIComponent(id)+'/scenario','POST',{});
      await refresh();
    }
    setStationId(id);setBay('');setOccupied([]);setBayStates({});setPickingStation(false);setSection('Book Charging');
  }
  const compatible = Boolean(selectedVehicle && selectedBay?.connector === selectedVehicle.connector);
  const estimatedKw = compatible ? Math.min(selectedVehicle.kw, selectedBay.kw) * (selectedBay.connector === 'CCS2' ? 0.75 : 1) : 0;
  const upcoming = data?.bookings.filter((item) => item.state === 'CONFIRMED').sort((a,b) => a.starts-b.starts)[0];
  const active = data?.bookings.find((item) => item.state === 'CHARGING');
  const canManageNetwork=user?.superAdmin||user?.role==='admin';
  const menu = admin ? adminSections.filter(([name])=>name!=='Charging Network'||canManageNetwork) : customerSections;
  function vehicleField(name, label, hint, input) {
    return <label>{label}
      {React.cloneElement(input,{name,id:'ev-vehicle-'+name,'aria-invalid':Boolean(vehicleErrors[name]),
        'aria-describedby':`ev-${name}-hint${vehicleErrors[name] ? ' ev-'+name+'-error' : ''}`})}
      <small id={`ev-${name}-hint`}>{hint}</small>
      {vehicleErrors[name] && <small id={`ev-${name}-error`} role="alert">{vehicleErrors[name]}</small>}
    </label>;
  }
  return <main className={`ev-portal ${user === null ? 'ev-auth-shell' : 'ev-dashboard'}`}>
    <header className="stack-sm">
      <WorkspaceSwitcher workspace={admin ? 'admin' : 'ev'} />
      <h1>{admin ? 'Control Centre' : 'EV Connect'}</h1>
      {user && <button className="btn btn-secondary" disabled={busy} onClick={() => perform(async () => {
        await api('/logout','POST');
        setDraftOwner(null);setVehicleId('');setStationId('');setAt('');setBay('');setEnergy('');
        setUser(null); setData(null); setSection('Overview'); setShowPassword(false);
      })}>Sign out</button>}
    </header>
    {error && <p role="alert" className="callout">{error}</p>}
    {notice && <p role="status" className="callout">{notice}</p>}
    {user === undefined && <p role="status">Checking session…</p>}
    {user === null && <div className="ev-auth-layout">
      <img className="ev-auth-image" src={admin ? stationVisual : vehicleVisual} alt="" />
      <form className="ev-panel stack-md" onSubmit={submit(async (fields) => {
      await api('/auth/' + (register ? 'register' : 'login'), 'POST', fields);
      setUser(await api('/me'));
    })}>
      <h2>{register ? 'Create your account' : admin ? 'Operator sign-in' : 'Sign in to charge'}</h2>
      {register && <label>Full name<input name="name" autoComplete="name" required maxLength={100} /></label>}
      <label>Email<input name="email" type="email" autoComplete="email" required aria-describedby="ev-email-hint" /><small id="ev-email-hint">Use an address like name@example.com.</small></label>
      <label>Password<input name="password" type={showPassword ? 'text' : 'password'} autoComplete={register ? 'new-password' : 'current-password'} minLength={10} maxLength={128} required aria-describedby="ev-password-hint" /><small id="ev-password-hint">10–128 characters.</small></label>
      <button type="button" className="btn btn-ghost ev-password" aria-pressed={showPassword} onClick={()=>setShowPassword(!showPassword)}>
        {showPassword ? <EyeOff size={17}/> : <Eye size={17}/>} {showPassword ? 'Hide password' : 'Show password'}
      </button>
      <button className="btn btn-primary" disabled={busy}>{busy ? 'Please wait…' : register ? 'Create account' : 'Sign in'}</button>
      {googleAvailable && <a className="btn btn-secondary" href="/api/ev/auth/google">Continue with Google</a>}
      {googleAvailable===false && <p>Google sign-in is unavailable on this server because OAuth is not configured.</p>}
      {!admin && <button type="button" className="btn btn-ghost" onClick={() => setRegister(!register)}>{register ? 'Use an existing account' : 'Register'}</button>}
    </form></div>}
    {user && admin && !canAdmin && <section className="ev-panel stack-md">
      <h2>Administrator access required</h2>
      <p>Your customer account can manage vehicles and reservations in EV Connect.</p>
      {googleAvailable&&<a className="btn btn-secondary" href="/api/ev/auth/google?switch=1">Choose another Google account</a>}
      {googleAvailable===false&&<p>Google sign-in is unavailable until this server is configured. Control Centre requires an account with administrator access.</p>}
      <a href="/ev">Return to EV Connect</a>
      <a href="/workspaces">All Workspaces</a>
      <button className="btn btn-secondary" type="button" onClick={()=>perform(async()=>{
        await api('/logout','POST');setData(null);setUser(null);
      })}>Switch to an administrator account</button>
    </section>}
    {user && data && <nav className="ev-section-nav" aria-label={admin ? 'Operations' : 'Customer navigation'}>
      {menu.map(([name, Icon]) => <button type="button" key={name} aria-current={section===name ? 'page' : undefined}
        onClick={()=>setSection(name)}><Icon size={17} aria-hidden="true" />{name}</button>)}
    </nav>}
    {user && !admin && data && <div className="ev-content stack-md">
      {section==='Overview' && <section className="ev-panel ev-overview">
        <div className="stack-md"><h2>Welcome, {user.name}</h2>
          {data.vehicles[0] ? <><h3>{data.vehicles[0].model}</h3><p>{Number(data.vehicles[0].soc).toFixed(1)}% battery</p></> :
            <p>Add a vehicle to find a compatible charger and make your first reservation.</p>}
          <p>{upcoming ? `Next reservation · ${upcoming.bay} · ${dateTime.format(upcoming.starts)} IST` : 'No upcoming reservation.'}</p>
          {active && <p>Charging at {active.bay} · {Number(active.delivered).toFixed(2)} / {active.energy} kWh</p>}
          <button className="btn btn-primary" onClick={()=>setSection(data.vehicles.length?'Find Stations':'My Vehicles')}>
            {data.vehicles.length?'Find a station':'Add a vehicle'}
          </button>
        </div>{!data.vehicles.length && <img src={vehicleVisual} alt="" />}
      </section>}
      {section==='Profile' && <section className="ev-panel stack-sm"><h2>Profile</h2><p>{user.name}</p></section>}
      {section==='Find Stations' && <StationDirectory simulation={data.stations} onBook={chooseStation} />}
      <section hidden={section!=='My Vehicles'} className="ev-panel stack-md">
        <h2>My Vehicles</h2>
        {data.vehicles.map((v) => <div key={v.id} className="ev-vehicle-row">
          <span>{v.model} · {v.plate} · {Number(v.soc).toFixed(1)}% · {v.connector}</span>
          {removeVehicle === v.id ? <div className="control-cluster">
            <p>Remove this vehicle from your list? Past bookings stay in your history.</p>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>perform(async()=>{
              await api('/vehicles/'+v.id,'DELETE');
              if (vehicleId===v.id) {setVehicleId('');setBay('');}
              setRemoveVehicle(null);await refresh();setNotice('Vehicle removed.');
            })}>Confirm removal</button>
            <button type="button" className="btn btn-ghost" onClick={()=>setRemoveVehicle(null)}>Keep vehicle</button>
          </div> : <button type="button" className="btn btn-ghost" aria-label={`Remove ${v.model} ${v.plate}`} onClick={()=>setRemoveVehicle(v.id)}>Remove</button>}
        </div>)}
        <form className="ev-fields" onChange={(event)=>{
          const field=event.target.name;
          if (vehicleErrors[field]) setVehicleErrors({...vehicleErrors,[field]:undefined});
        }} onSubmit={submit(async (fields,form) => {
          await api('/vehicles','POST',{...fields,kw:Number(fields.kw),capacity:Number(fields.capacity),soc:Number(fields.soc)});
          setVehicleErrors({});form.reset();setCatalogueModel(''); await refresh(); setNotice('Vehicle registered.');
        })}>
          {vehicleField('model','Model','Choose a manufacturer-listed variant or enter your exact model.',<input list="ev-models" maxLength={80} required value={catalogueModel} onChange={event=>{
            const name=event.target.value;
            setCatalogueModel(name);
            const connector=evCatalogue[name]?.connector;
            if(connector) event.target.form.elements.namedItem('connector').value=connector;
          }} />)}
          <datalist id="ev-models">{Object.keys(evCatalogue).map(model=><option key={model} value={model}/>)}</datalist>
          {evCatalogue[catalogueModel] && <p>Listed pack: {evCatalogue[catalogueModel].pack} kWh. Enter the usable capacity and charge limit for your vehicle. <a href={evCatalogue[catalogueModel].source} target="_blank" rel="noreferrer">Manufacturer specifications</a></p>}
          {vehicleField('plate','Registration','Example KA01AB1234 or 23BH1234AA.',<input placeholder="KA01AB1234" required />)}
          {vehicleField('connector','Connector','Choose the connector supported by your vehicle.',<select><option>CCS2</option><option>Type 2</option></select>)}
          {vehicleField('kw','Vehicle charge limit (kW)','1–350 kW.',<input type="number" min="1" max="350" step="any" required />)}
          {vehicleField('capacity','Usable capacity (kWh)','1–300 kWh.',<input type="number" min="1" max="300" step="any" required />)}
          {vehicleField('soc','Battery (%)','0–100%.',<input type="number" min="0" max="100" step="any" required />)}
          <button className="btn btn-primary" disabled={busy}>Register vehicle</button>
        </form>
      </section>
      <section hidden={section!=='Book Charging'} className="ev-panel stack-md">
        <h2>Reserve a charging bay</h2>
        <p>Simulated Bengaluru infrastructure · 08:00–22:00 IST</p>
        {section==='Book Charging'&&<div className="control-cluster">
          {stationId&&station&&<strong>{station.name} · {station.locality}</strong>}
          {stationId&&<button className="btn btn-secondary" type="button" onClick={()=>setPickingStation(value=>!value)}>{pickingStation?'Close station picker':'Change station'}</button>}
        </div>}
        {section==='Book Charging'&&(pickingStation||!stationId)&&<StationDirectory picker simulation={data.stations} onBook={chooseStation}/>}
        {stationId && station && section==='Book Charging' && !pickingStation && <ReservationStation station={station} occupied={occupied} bayStates={bayStates}
          compatibleConnector={selectedVehicle?.connector} bay={bay} onSelect={id=>{setBay(id);setAutomaticBay(false);}} bookings={data.bookings} />}
        <form className="ev-fields" onSubmit={submit(async (fields) => {
          const reservation=await api('/bookings','POST',{vehicle:fields.vehicle,station:stationId,bay:automaticBay?undefined:bay,at:at+':00+05:30',energy:Number(fields.energy),key:crypto.randomUUID()});
          setVehicleId('');setAt('');setBay('');setEnergy('');setBayStates({});setOccupied([]);
          await refresh(); setNotice('Reservation confirmed. '+(reservation.demand_source==='fedavg'?'Grid checks included the mapped FedAvg forecast.':
            reservation.demand_source==='mixed'?'Grid checks used FedAvg where covered and synthetic demand for remaining hours.':'Grid checks used synthetic demand.'));
        })}>
          <label>Vehicle<select name="vehicle" value={vehicleId} onChange={e=>{setVehicleId(e.target.value);setBay('');}} required>
            <option value="">Select vehicle</option>{data.vehicles.map(v=><option key={v.id} value={v.id}>{v.model} · {v.plate}</option>)}
          </select></label>
          <label>Arrival (IST)<input type="datetime-local" value={at} onChange={e=>{setAt(e.target.value);setOccupied([]);setBayStates({});}} required aria-describedby="ev-arrival-hint" /><small id="ev-arrival-hint">Choose a future time from 08:00 to 22:00 India time.</small></label>
          <label>Energy from grid (kWh)<input name="energy" type="number" min="0.01" step="any" value={energy} onChange={e=>setEnergy(e.target.value)} required aria-describedby="ev-energy-hint" /><small id="ev-energy-hint">Enter the energy to draw from the charger, including charging losses.</small></label>
          <label>Allocate a compatible bay automatically<input type="checkbox" checked={automaticBay} onChange={e=>{setAutomaticBay(e.target.checked);setBay('');}} /></label>
          {!automaticBay&&<label>Charging bay<select value={bay} required onChange={e=>setBay(e.target.value)}>
            <option value="">Select a bay</option>
            {station?.bays.map((b,index)=><option key={b.id} value={b.id} disabled={!stationId||!station.enabled||occupied.includes(b.id)||(selectedVehicle&&selectedVehicle.connector!==b.connector)}>Bay {index+1} · {b.connector} · {b.kw} kW{occupied.includes(b.id)?' · Reserved':''}</option>)}
          </select></label>}
          <button className="btn btn-primary" disabled={busy || !stationId || !station?.enabled ||
            (automaticBay?!station.bays.some(item=>item.connector===selectedVehicle?.connector):!compatible||occupied.includes(bay))}>Reserve bay</button>
        </form>
        <div className="ev-fields">
          <label>Trip distance (km)<input type="number" min="0" value={distance} onChange={event=>setDistance(event.target.value)}/></label>
          <label>Estimated consumption (Wh/km)<input type="number" min="1" value={consumption} onChange={event=>setConsumption(event.target.value)}/></label>
          <button type="button" className="btn btn-secondary" disabled={!selectedVehicle||Number(distance)<=0||Number(consumption)<=0} onClick={()=>{
            const tripKwh=Number(distance)*Number(consumption)/1000;
            const deficit=tripKwh+selectedVehicle.capacity*0.15-selectedVehicle.capacity*selectedVehicle.soc/100;
            const maximum=selectedVehicle.capacity*(1-selectedVehicle.soc/100);
            if (deficit>maximum) {setError('This trip needs more than the battery can hold with a 15% arrival reserve. Plan a charging stop.');return;}
            setError('');
            setEnergy(deficit>0?String(Math.floor(deficit/0.9*100)/100):'');
            setNotice(deficit>0?'Trip estimate uses your current battery, a 15% arrival reserve and 90% charging efficiency.':'Your current battery covers this trip and a 15% arrival reserve.');
          }}>Use trip energy estimate</button>
        </div>
        {selectedBay && <p>{selectedBay.id} · {selectedBay.connector} · {selectedBay.kw} kW{selectedVehicle && !compatible && ' · Connector incompatible'}</p>}
        {estimatedKw>0 && Number(energy)>0 && <p className="callout">Estimated charging time {Math.ceil(Number(energy)/estimatedKw*60)} min · ₹{(Number(energy)*station.tariff).toFixed(2)}</p>}
        {stationId && station && <p>{station.locality} · ₹{station.tariff}/kWh · {station.grid} kW grid · {station.load} kW synthetic demand baseline
          {station.forecastMapping?' · Mapped FedAvg is used only for hours covered by the trained dataset.':''}</p>}
      </section>
      {['My Reservations','Charging History'].includes(section) && <section className="ev-panel stack-md"><h2>{section}</h2>
        {section==='My Reservations' && <StationDirectory picker simulation={data.stations}
          initialStation={data.bookings[0]?.station??stationId} bookings={data.bookings} onBook={chooseStation}/>}
        {!data.bookings.some(b=>section==='Charging History' ? ['COMPLETED','DEPARTED'].includes(b.state) : !['COMPLETED','DEPARTED'].includes(b.state)) && <p>No entries yet.</p>}
        {data.bookings.filter(b=>section==='Charging History' ? ['COMPLETED','DEPARTED'].includes(b.state) : !['COMPLETED','DEPARTED'].includes(b.state)).map(b=><article key={b.id} className="callout">
          <div>{b.bay} · {dateTime.format(b.starts)} IST · {bookingStage(b).replaceAll('_',' ')}</div>
          <div>{Number(b.delivered).toFixed(2)} / {b.energy} kWh · ₹{(b.delivered*b.tariff).toFixed(2)} delivered cost</div>
          {b.state==='CONFIRMED' && Boolean(b.gate_required) && !b.authorized_at && <button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>perform(async()=>{
            const pass=await api('/bookings/'+b.id+'/pass','POST');
            const {default:qr}=await import('qrcode');
            setEntryPass({...pass,booking:b.id,image:await qr.toDataURL(pass.token,{width:240,margin:3})});
          })}>Generate entry pass</button>}
          {entryPass?.booking===b.id && b.state==='CONFIRMED' && <div className="stack-sm">
            <img src={entryPass.image} alt="Booking entry QR code" width="240" height="240"/>
            <code style={{overflowWrap:'anywhere'}}>{entryPass.token}</code>
            <a href={entryPass.image} download="fedgrid-entry-pass.png">Download QR</a>
            <p>Use at the booked station during the reserved arrival window. Generating a new pass invalidates the previous one.</p>
          </div>}
          {b.state==='CONFIRMED' && b.starts>Date.now() && <button className="btn btn-ghost" disabled={busy} onClick={()=>perform(async()=>{await api('/bookings/'+b.id+'/cancel','POST');await refresh();})}>Cancel reservation</button>}
        </article>)}
      </section>}
      {section==='Overview' && <section className="ev-panel stack-md"><h2>Trip energy estimate</h2>
        <TripEstimate vehicles={data.vehicles} onFindStations={()=>setSection('Find Stations')} />
      </section>}
    </div>}
    {canAdmin && admin && data && <div className="ev-content stack-md">
      {section==='Charging Network' && canManageNetwork && <StationDirectory simulation={data.stations}
        onRefresh={()=>api('/directory/refresh','POST',{})}
        onActivate={async(id,settings)=>{await api('/directory/'+id+'/simulation','POST',settings);await refresh();}} />}
      {user.superAdmin && section==='Overview' && <section className="ev-panel stack-md">
        <h2>Administrator access</h2>
        <button type="button" className="btn btn-secondary" onClick={()=>perform(async()=>setStaff(await api('/admin/staff')))}>View access and audit log</button>
        {staff && <>
          <form className="ev-fields" onSubmit={submit(async fields=>{
            await api('/admin/staff','POST',{...fields,revoke:false});
            setStaff(await api('/admin/staff'));
          })}>
            <label>Administrator Gmail address<input name="email" type="email" required /></label>
            <label>Station<select name="station" required>{data.stations.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            <label>Permission<select name="permission"><option value="view">View station and bookings</option><option value="manage">Manage station</option><option value="gate">Authorize gate entry</option></select></label>
            <button className="btn btn-primary" disabled={busy}>Invite verified Google account</button>
          </form>
          {staff.grants.map(grant=><p key={JSON.stringify(grant)}>{grant.email} · {grant.station} · {grant.permission}{' '}
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>perform(async()=>{
              await api('/admin/staff','POST',{...grant,revoke:true});
              setStaff(await api('/admin/staff'));
            })}>Revoke</button></p>)}
          <h3>Administrative audit log</h3>
          {staff.audit.map(entry=><p key={entry.seq}>{dateTime.format(entry.at)} · {entry.action} · {entry.target}</p>)}
        </>}
      </section>}
      {section==='Overview' && <section className="ev-panel ev-overview"><div className="stack-md"><h2>Network operations</h2>
        <dl className="ev-metrics"><div><dt>Reservations</dt><dd>{data.totals.bookings}</dd></div>
          <div><dt>Delivered energy</dt><dd>{Number(data.totals.energy).toFixed(2)} kWh</dd></div>
          <div><dt>Simulated revenue</dt><dd>₹{Number(data.totals.revenue).toFixed(2)}</dd></div></dl>
      </div><img src={stationVisual} alt="" /></section>}
      {section==='Ledger' && <section className="ev-panel stack-md"><h2>Ledger integrity</h2><button className="btn btn-secondary" disabled={busy} onClick={()=>perform(async()=>{
          const response=await fetch('/api/ledger/verify');
          if(!response.ok) throw new Error('Ledger verification unavailable.');
          const result=await response.json();
          setNotice(result.valid?'Research ledger integrity verified.':'Research ledger verification failed.');
        })}>Verify research ledger</button></section>}
      {section==='Bookings' && <section className="ev-panel stack-md"><h2>Bookings</h2>
        <label>Station view<select value={station?.id??''} onChange={event=>setStationId(event.target.value)}>
          {data.stations.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {station && <ReservationStation station={station} bookings={data.bookings} />}
        {!data.bookings.length && <p>No bookings yet.</p>}
        {data.bookings.map(b=><p key={b.id}>{b.bay} · {dateTime.format(b.starts)} IST · {bookingStage(b).replaceAll('_',' ')} · {Number(b.delivered).toFixed(2)} kWh</p>)}
      </section>}
      {section==='Stations' && <section className="ev-panel stack-md"><h2>Station management</h2>
        {data.stations.map(s=><div key={s.id} className="stack-sm"><form className="ev-fields" onSubmit={submit(async fields=>{
          await api('/admin/stations/'+s.id,'PATCH',{tariff:Number(fields.tariff),enabled:fields.enabled==='on'});
          await refresh();setNotice('Station settings saved.');
        })}>
          <h3>{s.name}</h3><p>{s.bays.length} bays · {s.grid} kW grid · {s.load} kW configured demand</p>
          <label>Tariff (₹/kWh)<input name="tariff" type="number" min="0" max="1000" step="any" defaultValue={s.tariff} required /></label>
          <label><input type="checkbox" name="enabled" defaultChecked={Boolean(s.enabled)} /> Accept new reservations</label>
          <button className="btn btn-primary" disabled={busy||!(user.superAdmin||user.role==='admin'||user.grants.some(g=>g.station===s.id&&g.permission==='manage'))}>Save station</button>
        </form>
        {canManageNetwork&&<details><summary>Map research forecast</summary>
          <form className="ev-fields" onSubmit={submit(async fields=>{
            await api('/admin/stations/'+s.id+'/forecast','PUT',fields);
            await refresh();setNotice('Forecast mapping saved.');
          })}>
            <label>Research dataset ID<input name="dataset" defaultValue={s.forecastMapping?.dataset??''} maxLength={120}/></label>
            <label>Research site ID<input name="node" defaultValue={s.forecastMapping?.node??''} maxLength={160}/></label>
            <button className="btn btn-secondary" disabled={busy}>Save forecast mapping</button>
          </form>
        </details>}</div>)}
      </section>}
    </div>}
  </main>;
}
