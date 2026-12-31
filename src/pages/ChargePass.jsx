import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import WorkspaceSwitcher from '../components/WorkspaceSwitcher';
import ReservationStation, { bookingStage } from './ReservationStation';
import './evPortal.css';

async function qrReader() {
  const {default:decode}=await import('jsqr');
  const canvas=document.createElement('canvas');
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  return (image,width,height)=>{
    if (!width||!height||!ctx) return null;
    const scale=Math.min(1,960/Math.max(width,height));
    canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
    const value=decode(pixels.data,pixels.width,pixels.height)?.data;
    return /^[A-Za-z0-9_-]{43}$/.test(value??'')?value:null;
  };
}

export default function ChargePass() {
  const [session,setSession]=useState(undefined);
  const [googleAvailable,setGoogleAvailable]=useState(null);
  const [stations,setStations]=useState([]);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [token,setToken]=useState('');
  const [stationId,setStationId]=useState('');
  const [activity,setActivity]=useState([]);
  const [camera,setCamera]=useState(false);
  const preview=useRef(null);
  const operatorStations=stations.filter(station=>session?.superAdmin||session?.role==='admin'||
    session?.grants?.some(grant=>grant.station===station.id&&grant.permission==='gate'));
  const isOperator=session?.superAdmin||session?.role==='admin'||session?.grants?.some(grant=>grant.permission==='gate');
  const station=operatorStations.find(item=>item.id===stationId);
  useEffect(()=>{
    if (!stationId || !isOperator) return;
    let current=true;
    async function refresh() {
      try {
        const response=await fetch('/api/ev/gate/bookings/'+encodeURIComponent(stationId));
        if (!response.ok) throw new Error('Station activity is unavailable.');
        const bookings=await response.json();
        if (current) setActivity(bookings);
      } catch (failure) {
        if (current) {setActivity([]);setMessage(failure.message);}
      }
    }
    void refresh();
    const timer=setInterval(refresh,2000);
    return ()=>{current=false;clearInterval(timer);};
  },[stationId,isOperator]);
  const canScan=Boolean(navigator.mediaDevices?.getUserMedia);
  useEffect(()=>{
    if (!camera || !isOperator || !canScan) return;
    const video=preview.current;
    let stream, timer, stopped=false;
    async function start() {
      stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
      if (stopped) {
        stream.getTracks().forEach(track=>track.stop());
        return;
      }
      video.srcObject=stream;
      await video.play();
      const read=await qrReader();
      async function scan() {
        if (stopped) return;
        try {
          const pass=video.readyState>=2&&read(video,video.videoWidth,video.videoHeight);
          if (pass) {
            setToken(pass);
            setMessage('Pass read. Confirm the station before authorizing entry.');
            setCamera(false);
            return;
          }
          timer=setTimeout(scan,250);
        } catch {
          if (!stopped) {setMessage('QR scanning failed. Try a pass image or enter the token.');setCamera(false);}
        }
      }
      void scan();
    }
    start().catch(error=>{
      if (stopped) return;
      setMessage(error.name==='NotAllowedError'?'Camera access was denied. Allow camera access or use the pass token.':'Camera unavailable. Try a QR image or enter the pass token.');
      setCamera(false);
    });
    return ()=>{
      stopped=true;clearTimeout(timer);
      stream?.getTracks().forEach(track=>track.stop());
      if (video) video.srcObject=null;
    };
  },[camera,isOperator,canScan]);
  useEffect(()=>{
    fetch('/api/ev/me').then(r=>r.ok?r.json():null).then(setSession).catch(()=>setSession(null));
    fetch('/api/ev/auth/providers').then(r=>r.ok?r.json():null).then(result=>{
      if (typeof result?.google==='boolean') setGoogleAvailable(result.google);
    }).catch(()=>{});
    fetch('/api/ev/stations').then(r=>r.json()).then(setStations).catch(()=>setMessage('Station inventory unavailable.'));
  },[]);
  async function readQr(event) {
    const file=event.target.files?.[0];
    if (!file) return;
    let image;
    try {
      if (file.size>8*1024*1024) throw new Error('Choose a QR image smaller than 8 MB.');
      image=await createImageBitmap(file);
      const read=await qrReader();
      const pass=read(image,image.width,image.height);
      if (!pass) throw new Error('No FedGrid pass found in this image.');
      setToken(pass);
      setMessage('Pass read. Select its station to validate entry.');
    } catch (error) {
      setMessage(error.message || 'Could not read this image. Enter the pass token manually.');
    } finally {
      image?.close();
      event.target.value='';
    }
  }
  async function redeem(event) {
    event.preventDefault();
    const payload=Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);setMessage('');
    try {
      const response=await fetch('/api/ev/gate/redeem',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      const result=await response.json();
      if (response.ok) setToken('');
      setMessage(response.ok?`Entry authorized for bay ${result.bay}.`:result.message);
    } catch {setMessage('The station service could not be reached.');}
    finally {setBusy(false);}
  }
  return <main className="ev-portal stack-lg">
    <header className="stack-sm"><WorkspaceSwitcher workspace="gate"/><h1>ChargePass</h1></header>
    <section className="ev-panel stack-md">
      {session===undefined && <p>Checking session…</p>}
      {session!==undefined && !isOperator && <><h2>Operator access required</h2><p>Sign in with an account that already has gate access for the booked station.</p>
        {googleAvailable&&<a className="btn btn-secondary" href="/api/ev/auth/google?switch=1">Choose an operator Google account</a>}
        {googleAvailable===false&&<p>Google sign-in is unavailable on this server because OAuth is not configured.</p>}
        <Link to="/admin">Open Control Centre sign-in</Link></>}
      {isOperator && <><h2>Authorize station entry</h2>
        {canScan && <button type="button" className="btn btn-secondary" onClick={()=>setCamera(value=>!value)}>{camera?'Stop camera':'Scan with camera'}</button>}
        {camera && <video ref={preview} playsInline muted width="360" aria-label="QR scanner camera preview" />}
        <form className="ev-fields" onSubmit={redeem}>
        <label>Station<select name="station" value={stationId} onChange={event=>{setStationId(event.target.value);setActivity([]);}} required><option value="">Select station</option>
          {operatorStations.map(station=><option key={station.id} value={station.id}>{station.name}</option>)}
        </select></label>
        <label>Read QR pass image<input type="file" accept="image/*" onChange={readQr}/></label>
        <label>Booking pass token<input name="token" autoComplete="off" pattern="(?:[A-Za-z0-9_]|-){43}" value={token} onChange={event=>setToken(event.target.value)} required /></label>
        <button className="btn btn-primary" disabled={busy}>Validate and authorize entry</button>
      </form><p>Paste the token shown under the customer's QR pass.</p>
      {station && <><ReservationStation station={station} bookings={activity} />
        {activity.map(booking=><p key={booking.id}>{booking.bay} · {bookingStage(booking).replaceAll('_',' ')} · {Number(booking.delivered).toFixed(2)} kWh</p>)}</>}
      </>}
      {message && <p role="status" className="callout">{message}</p>}
    </section>
  </main>;
}
