import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Line, OrbitControls } from '@react-three/drei';
import SceneModel from '../scene/SceneModel';
import { SceneErrorBoundary } from '../scene/SceneReadiness';
import { Object3D, Shape } from 'three';

const demoLayouts={
  orion:{building:'commercial/building-a',width:11,height:4,roof:'#67716a',offset:0},
  mantri:{building:'commercial/building-i',width:8,height:5.5,roof:'#555f6c',offset:-2},
  lulu:{building:'commercial/building-skyscraper-a',width:7,height:7.5,roof:'#68605a',offset:2},
};
const mappedLayouts={
  Mall:{width:13,height:4,roof:'#67716a',offset:0},
  Residential:{width:9,height:8,roof:'#556535',offset:-2},
  'IT park':{width:10,height:7,roof:'#546777',offset:1},
  Office:{building:'commercial/building-i',width:8,height:7,roof:'#554a57',offset:-2},
  Hospital:{building:'commercial/building-i',width:11,height:5,roof:'#6a7776',offset:0},
  Hotel:{building:'commercial/building-skyscraper-a',width:6,height:8,roof:'#795842',offset:2},
  'Fuel station':{width:0,height:0,roof:'#8a6552',offset:0},
  'Charging hub':{width:0,height:0,roof:'#6f7962',offset:0},
  Parking:{width:0,height:0,roof:'#4e6066',offset:0},
};

function ArchitecturalBlock({x,width,height,depth,facade='#6a757a',floors=3,bays=5}) {
  const columns=Array.from({length:bays},(_,index)=>(index-(bays-1)/2)*width/(bays+0.5));
  return <group position={[x,0,-6.9]}>
    <mesh position={[0,height/2,0]} castShadow receiveShadow>
      <boxGeometry args={[width,height,depth]} /><meshStandardMaterial color={facade} roughness={0.8}/>
    </mesh>
    <mesh position={[0,height,0]}>
      <boxGeometry args={[width+0.25,0.2,depth+0.25]} /><meshStandardMaterial color="#b0b6ad" />
    </mesh>
    {Array.from({length:floors},(_,floor)=>columns.map((column,index)=><mesh key={floor+'-'+index}
      position={[column,(floor+0.65)*height/(floors+0.1),depth/2+0.025]}>
      <boxGeometry args={[width/(bays+2),height/(floors*2.2),0.05]} />
      <meshStandardMaterial color={(floor+index)%3===0?'#6e9899':'#23444e'} roughness={0.32} metalness={0.25}/>
    </mesh>))}
  </group>;
}

function SiteArchitecture({category}) {
  if (category==='Mall') return <group>
    <ArchitecturalBlock x={-4.3} width={5} height={3.4} depth={3.4} facade="#a29275" floors={2} bays={4}/>
    <ArchitecturalBlock x={0} width={4.4} height={4.5} depth={3.8} facade="#6f756c" floors={3} bays={3}/>
    <ArchitecturalBlock x={4.3} width={5} height={3.4} depth={3.4} facade="#a29275" floors={2} bays={4}/>
    <mesh position={[0,0.95,-4.94]}><boxGeometry args={[1.8,1.9,0.12]}/><meshStandardMaterial color="#233d45"/></mesh>
  </group>;
  if (category==='Residential') return <group>
    <ArchitecturalBlock x={-3.8} width={3.2} height={8} depth={2.9} facade="#a69c7e" floors={7} bays={3}/>
    <ArchitecturalBlock x={0} width={3.2} height={6.8} depth={2.9} facade="#827864" floors={6} bays={3}/>
    <mesh position={[2.8,0.06,-6.2]} receiveShadow><boxGeometry args={[2.3,0.14,3.6]} /><meshStandardMaterial color="#4a5a37" /></mesh>
  </group>;
  if (category==='IT park') return <group>
    <ArchitecturalBlock x={-3} width={4.2} height={6.5} depth={3.5} facade="#59757b" floors={5} bays={4}/>
    <ArchitecturalBlock x={2.8} width={4.6} height={8.6} depth={3.5} facade="#48636d" floors={7} bays={4}/>
  </group>;
  return null;
}

function Landscaping({identifier,width}) {
  const placements=useMemo(()=>{
    let seed=2166136261;
    for (const character of identifier) seed=Math.imul(seed^character.charCodeAt(0),16777619);
    return Array.from({length:8},(_,index)=>{
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      return [(index<4?-1:1)*(width/2-0.75),0,-4+index%4*2.3,(seed%60)/100+0.55];
    });
  },[identifier,width]);
  const crowns=useRef(null);
  const trunks=useRef(null);
  useEffect(()=>{
    const transform=new Object3D();
    placements.forEach(([x,,z,scale],index)=>{
      transform.position.set(x,0.48,z);transform.scale.set(0.11,0.96,0.11);transform.updateMatrix();
      trunks.current?.setMatrixAt(index,transform.matrix);
      transform.position.set(x,1.37,z);transform.scale.setScalar(scale);transform.updateMatrix();
      crowns.current?.setMatrixAt(index,transform.matrix);
    });
    for (const ref of [crowns,trunks]) if (ref.current) ref.current.instanceMatrix.needsUpdate=true;
  },[placements]);
  return <group>
    <instancedMesh ref={trunks} args={[null,null,placements.length]} castShadow>
      <boxGeometry args={[1,1,1]}/><meshStandardMaterial color="#554737"/>
    </instancedMesh>
    <instancedMesh ref={crowns} args={[null,null,placements.length]} castShadow>
      <icosahedronGeometry args={[0.9,1]}/><meshStandardMaterial color="#4d704d" roughness={0.95}/>
    </instancedMesh>
  </group>;
}

function MappedContext({geography}) {
  const features=useMemo(()=>{
    const scaled=([lat,lon])=>[(lon-geography.lon)*15500,(geography.lat-lat)*15900];
    return (geography.geometry??[]).slice(0,100).map(feature=>{
      const points=feature.points.map(scaled);
      if (feature.type==='road') return {...feature,points:points.map(([x,z])=>[x,0.035,z-22])};
      const shape=new Shape();
      points.forEach(([x,z],index)=>index?shape.lineTo(x,-z):shape.moveTo(x,-z));
      shape.closePath();
      return {...feature,shape};
    });
  },[geography]);
  return <group>
    <mesh position={[0,-0.16,-21.5]} receiveShadow>
      <boxGeometry args={[38,0.2,29]} /><meshStandardMaterial color="#20282a" roughness={1} />
    </mesh>
    {features.map(feature=>feature.type==='road'?
    <Line key={feature.id} points={feature.points} color="#8a9290" lineWidth={2.6}/>:
    <mesh key={feature.id} rotation={[-Math.PI/2,0,0]} position={[0,0,-22]}>
      <extrudeGeometry args={[feature.shape,{depth:0.6,bevelEnabled:false}]} />
      <meshStandardMaterial color="#303b3d" roughness={0.93} />
    </mesh>)}</group>;
}

export function bookingStage(booking, now=Date.now()) {
  if (booking.previewStage) return booking.previewStage;
  if (booking.state==='CONFIRMED' && booking.starts<=now && booking.gate_required && !booking.authorized_at) return 'WAITING_AT_GATE';
  return booking.state;
}

function StationVehicle({booking, target, waitingIndex}) {
  const vehicle=useRef(null);
  useFrame(()=>{
    const now=Date.now();
    const stage=bookingStage(booking,now);
    const entranceX=-7-3.6*Math.min(waitingIndex,3);
    const entranceZ=4.8;
    const progress=Math.min(1,Math.max(0,(now-(booking.authorized_at??booking.starts))/10000));
    let x=target,z=0.75,rotation=0;
    if (stage==='WAITING_AT_GATE') {x=entranceX;z=entranceZ;rotation=Math.PI/2;}
    if (stage==='ARRIVING') {
      x=entranceX+(target-entranceX)*Math.min(1,progress*2);
      z=entranceZ-(entranceZ-0.75)*Math.max(0,2*progress-1);
      rotation=progress<0.5?Math.PI/2:0;
    }
    if (stage==='COMPLETED') {
      const departing=Math.min(1,Math.max(0,(now-booking.ends-45000)/15000));
      x=target+(7-target)*Math.max(0,departing*2-1);
      z=0.75+4.05*Math.min(1,departing*2);
      rotation=departing>0.5?Math.PI/2:Math.PI;
    }
    vehicle.current.position.set(x,0.04,z);
    vehicle.current.rotation.y=rotation;
  });
  return <group ref={vehicle}><SceneModel url="/assets/models/vehicles/sedan.glb" width={1.65} height={1.3} depth={3.2} /></group>;
}

export default function ReservationStation({ station, occupied=[], bayStates={}, compatibleConnector, bay, onSelect, bookings=[], geography }) {
  const [view, setView] = useState(0);
  const [topDown,setTopDown]=useState(false);
  const [inspected,setInspected]=useState(null);
  const [cameraActive,setCameraActive]=useState(false);
  const stage=useRef(null);
  const [mapped,setMapped]=useState(null);
  const controlsId=useId();
  useEffect(()=>{
    if (geography||!station.id.includes('-')||demoLayouts[station.id]) return;
    const controller=new AbortController();
    fetch('/api/ev/directory/'+encodeURIComponent(station.id),{signal:controller.signal}).then(response=>response.ok?response.json():null)
      .then(site=>{if(!controller.signal.aborted)setMapped(site);}).catch(()=>{});
    return ()=>controller.abort();
  },[station.id,geography]);
  const site=geography??(mapped?.id===station.id?mapped:null);
  const layout=site?(mappedLayouts[site.category]??{width:0,height:0,roof:'#67716a',offset:0}):demoLayouts[station.id]??demoLayouts.orion;
  const width=Math.max(18,station.bays.length*3+4)+8;
  const active=bookings.filter(booking=>booking.station===station.id &&
    ['WAITING_AT_GATE','ARRIVING','PARKED','CHARGING','COMPLETED'].includes(bookingStage(booking)));
  const camera=topDown?[0,width*1.3,0.1]:[width*0.55,width*0.42,width*0.66];
  return <div className="stack-sm">
    <p id={controlsId}>Drag to orbit. Enable zoom and pan to operate the camera with the scroll wheel or right mouse button. {onSelect&&'Use the form to select a bay with the keyboard.'}</p>
    <div ref={stage} className="ev-station-view" role="region" aria-label="Simulated charging station preview" aria-describedby={controlsId}>
    <div className="ev-scene-toolbar">
      <button className="btn btn-secondary" type="button" onClick={()=>{setView(view+1);setTopDown(false);}}>Reset view</button>
      <button className="btn btn-secondary" type="button" onClick={()=>{setView(view+1);setTopDown(!topDown);}}>{topDown?'Perspective':'Top down'}</button>
      <button className="btn btn-secondary" type="button" aria-pressed={cameraActive} onClick={()=>setCameraActive(!cameraActive)}>Zoom and pan</button>
      {Boolean(document.fullscreenEnabled)&&<button className="btn btn-secondary" type="button" onClick={()=>{
        if(document.fullscreenElement) void document.exitFullscreen().catch(()=>{});
        else void stage.current?.requestFullscreen().catch(()=>{});
      }}>Fullscreen</button>}
    </div>
    <SceneErrorBoundary>
      <Canvas key={view} shadows camera={{position:camera,fov:43}} fallback={<p>3D preview requires WebGL.</p>}>
        <color attach="background" args={['#171b19']} />
        <hemisphereLight intensity={2.5} args={['#fafff1','#50594d']} />
        <directionalLight position={[3,8,4]} intensity={2} castShadow />
        <mesh position={[0,-0.15,0]} receiveShadow><boxGeometry args={[width,0.25,14]} /><meshStandardMaterial color="#292c2b" roughness={0.95} /></mesh>
        {site?.geometry?.length>0&&<MappedContext geography={site}/>}
        {site&&<SiteArchitecture category={site.category}/>}
        {site&&<Landscaping identifier={station.id} width={width}/>}
        {layout.building&&<group position={[layout.offset,0,-6]}>
          <SceneModel url={`/assets/models/buildings/${layout.building}.glb`} width={layout.width} height={layout.height} depth={3} />
        </group>}
        <mesh position={[0,0.01,-2.5]} receiveShadow><boxGeometry args={[11,0.13,1.4]} /><meshStandardMaterial color="#666963" /></mesh>
        {[-5,0,5].map(x=><group key={x} position={[x,0,4.8]}>
          <mesh position={[0,0.02,0]}><boxGeometry args={[1.9,0.03,0.08]} /><meshStandardMaterial color="#eae8d8" /></mesh>
          <Line points={[[0.55,0.04,-0.28],[0.95,0.04,0],[0.55,0.04,0.28]]} color="#eae8d8" lineWidth={2} />
        </group>)}
        <mesh position={[0,3,-1.8]}><boxGeometry args={[Math.max(10,station.bays.length*3),0.15,2.8]} /><meshStandardMaterial color={layout.roof} /></mesh>
        <Line points={[[-7,0.04,3.6],[-7,0.04,5.95]]} color="#eaff60" lineWidth={3} />
        <Line points={[[7,0.04,3.6],[7,0.04,5.95]]} color="#80b7e4" lineWidth={3} />
        <mesh position={[0,2.93,-0.37]}><boxGeometry args={[10,0.055,0.05]} /><meshStandardMaterial color="#eaff60" emissive="#b0d10e" emissiveIntensity={0.8} /></mesh>
        {[-4.8,4.8].map(x=><mesh key={x} position={[x,1.5,-2.65]}><boxGeometry args={[0.17,3,0.22]} /><meshStandardMaterial color="#77827a" /></mesh>)}
        {station.bays.map((item,index)=>{
          const x=(index-(station.bays.length-1)/2)*3;
          const reserved=occupied.includes(item.id);
          const status=bayStates[item.id];
          const incompatible=compatibleConnector&&compatibleConnector!==item.connector;
          const charging=status==='charging'||active.some(booking=>booking.bay===item.id&&bookingStage(booking)==='CHARGING');
          const color=!station.enabled?'#919894':charging?'#5eb9ff':bay===item.id||status==='your-reservation'?'#ecd052':
            reserved||incompatible?'#e56860':'#60c686';
          return <group key={item.id} position={[x,0,0]}>
            <mesh position={[0,0.01,0.75]} onClick={()=>{setInspected({...item,index});if(station.enabled&&!reserved&&!incompatible&&!charging) onSelect?.(item.id);}}>
              <boxGeometry args={[2.65,0.04,4.5]} /><meshStandardMaterial color="#3c413d" />
            </mesh>
            {[-1.29,1.29].map(side=><mesh key={side} position={[side,0.036,0.75]}>
              <boxGeometry args={[0.07,0.016,4.45]} /><meshStandardMaterial color={color} />
            </mesh>)}
            <mesh position={[0,0.045,2.95]}><boxGeometry args={[2.6,0.02,0.08]} /><meshStandardMaterial color={color} /></mesh>
            <Line points={[[0.22,1,-2],[0.48,0.2,-1.8],[0.38,0.14,-1.63],[0.22,0.65,-1.78]]} color="#151716" lineWidth={3} />
            <group position={[0,0,-2]}><SceneModel url="/assets/models/chargers/dc-fast-charger.glb" width={0.6} height={1.4} depth={0.65} /></group>
          </group>;
        })}
        {active.map((booking,index)=><StationVehicle key={booking.id} booking={booking} waitingIndex={index}
          target={(station.bays.findIndex(item=>item.id===booking.bay)-(station.bays.length-1)/2)*3}/>)}
        <OrbitControls enableZoom={cameraActive} enablePan={cameraActive} target={[0,0.5,site?.geometry?.length&&!topDown?-7:0]} maxPolarAngle={Math.PI/2.1} />
      </Canvas>
    </SceneErrorBoundary>
    {onSelect && <p className="ev-view-legend">Green available · Gold yours · Blue charging · Red unavailable · Grey offline<br/>Entry and exit follow the marked access lane.</p>}
    </div>
    {inspected&&<p role="status">Bay {inspected.index+1} · Virtual {inspected.connector} · {inspected.kw} kW rated</p>}
  </div>;
}
