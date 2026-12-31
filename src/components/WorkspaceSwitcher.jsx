import React, { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowUpRight, BatteryCharging, Check, ChevronDown, FlaskConical, Grid2X2, Network, QrCode, SlidersHorizontal, Zap } from 'lucide-react';
import './workspaceSwitcher.css';

const destinations = [
  {id:'research', to:'/research', name:'Research Studio', description:'Federated learning and smart grid simulation.', Icon:Network},
  {id:'ev', to:'/ev', name:'EV Connect', description:'Vehicle registration and charging reservations.', Icon:BatteryCharging},
  {id:'admin', to:'/admin', name:'Control Centre', description:'Administrator and charging network management.', Icon:SlidersHorizontal},
  {id:'gate', to:'/chargepass', name:'ChargePass', description:'Booking passes and station entry.', Icon:QrCode},
  {id:'lab', to:'/comparison', name:'Comparison Lab', description:'Compare charging policies on identical workloads.', Icon:FlaskConical},
  {id:'all', to:'/workspaces', name:'All Workspaces', description:'Return to workspace selection.', Icon:Grid2X2},
];

export default function WorkspaceSwitcher({ workspace }) {
  const current = destinations.find(({id})=>id===workspace);
  const [open,setOpen] = useState(false);
  const root=useRef(null);
  const trigger=useRef(null);
  const list=useRef(null);
  const id=useId();
  const location=useLocation();
  useEffect(()=>setOpen(false),[location.key]);
  useEffect(()=>{
    if (!open) return;
    function outside(event) {
      if (!root.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown',outside);
    return ()=>document.removeEventListener('pointerdown',outside);
  },[open]);

  function handleKey(event) {
    if (event.key==='Escape' && open) {
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (!open || !['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
    const links=Array.from(list.current?.querySelectorAll('a') ?? []);
    const currentIndex=links.indexOf(document.activeElement);
    const next=event.key==='Home'?0:event.key==='End'?links.length-1:
      currentIndex<0?(event.key==='ArrowDown'?0:links.length-1):
      (currentIndex+(event.key==='ArrowDown'?1:-1)+links.length)%links.length;
    event.preventDefault();
    links[next]?.focus();
  }

  return <div className="workspace-switch" ref={root} onKeyDown={handleKey}
    onBlur={(event)=>{if(!event.currentTarget.contains(event.relatedTarget)) setOpen(false);}}>
    <span className="workspace-switch-logo" title="FedGrid Agents"><Zap size={17} aria-hidden="true" /><span className="workspace-switch-sr">FedGrid Agents</span></span>
    <button ref={trigger} type="button" className="workspace-switch-trigger" aria-expanded={open}
      aria-controls={id} onClick={()=>setOpen(!open)}>
      <current.Icon size={16} aria-hidden="true" /><span>{current.name}</span><ChevronDown size={14} aria-hidden="true" />
    </button>
    <nav id={id} ref={list} hidden={!open} className="workspace-switch-popover" aria-label="Switch workspace">
      {destinations.map(({id:destination,to,name,description,Icon})=>{
        const active=destination===workspace;
        return <Link key={destination} to={to} aria-current={active?'page':undefined}
          onClick={(event)=>{setOpen(false);if(active){event.preventDefault();trigger.current?.focus();}}}>
          <Icon size={18} aria-hidden="true" />
          <span><strong>{name}</strong><small>{description}</small></span>
          {active ? <Check size={16} aria-hidden="true" /> : <ArrowUpRight size={15} aria-hidden="true" />}
        </Link>;
      })}
    </nav>
  </div>;
}
