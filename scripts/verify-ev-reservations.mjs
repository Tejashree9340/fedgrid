import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

const directory = await mkdtemp(join(tmpdir(), 'fedgrid-ev-test-'));
const snapshot=join(directory,'bengaluru-directory.json');
await copyFile('data/bengaluru-directory.json',snapshot);
let server;
let base;
async function start() {
  server = spawn(process.execPath, ['server.ts'], {
    env: { ...process.env, HOST:'127.0.0.1', PORT:'0', NODE_ENV:'production',
      FEDGRID_DB_PATH:join(directory,'test.sqlite'), LEDGER_PATH:join(directory,'legacy.json'),
      FEDGRID_EV_DIRECTORY_SNAPSHOT:snapshot,
      FEDGRID_GOOGLE_CLIENT_ID:'test-client', FEDGRID_GOOGLE_CLIENT_SECRET:'test-secret',
      FEDGRID_GOOGLE_REDIRECT_URI:'http://localhost:3027/api/ev/auth/google/callback',
      FEDGRID_EV_SUPER_ADMIN_EMAIL:'owner@example.com',
      FEDGRID_EV_ADMIN_EMAIL:'admin@example.com', FEDGRID_EV_ADMIN_BOOTSTRAP:'Local-test-password-42' },
    stdio:['ignore','pipe','inherit'],
  });
  for await (const line of server.stdout) {
    const address=String(line).match(/running on (http:\/\/127\.0\.0\.1:\d+)/);
    if(address) {base=address[1]; return;}
  }
  throw new Error('Test server failed to start.');
}
async function stop() {
  if (!server || server.exitCode !== null) return;
  const exited=once(server,'exit');
  server.kill();
  await exited;
}
async function request(path,{method='GET',body,cookie,status=200}={}) {
  const response=await fetch(base+'/api/ev'+path,{method,headers:{
    ...(body&&{'Content-Type':'application/json'}),...(cookie&&{Cookie:cookie}),
  },body:body&&JSON.stringify(body)});
  const data=await response.json();
  assert.equal(response.status,status,JSON.stringify(data));
  return {data,cookie:response.headers.get('set-cookie')?.split(';')[0]};
}
const password='Local-test-password-42';
try {
  await start();
  assert.deepEqual((await request('/auth/providers')).data,{google:true});
  const google = await fetch(base+'/api/ev/auth/google',{redirect:'manual'});
  assert.equal(google.status,302);
  const authorization = new URL(google.headers.get('location'));
  assert.equal(authorization.origin,'https://accounts.google.com');
  assert.equal(authorization.searchParams.get('code_challenge_method'),'S256');
  assert.match(google.headers.get('set-cookie'),/HttpOnly; SameSite=Lax/);
  const forged = await fetch(base+'/api/ev/auth/google/callback?state=invalid&code=test',{redirect:'manual'});
  assert.equal(forged.headers.get('location'),'/ev?google=failed');
  const flowCookie = google.headers.get('set-cookie').split(';')[0];
  const state = authorization.searchParams.get('state');
  await fetch(base+'/api/ev/auth/google/callback?state='+state+'&error=access_denied',
    {headers:{Cookie:flowCookie},redirect:'manual'});
  const dbCheck = new (await import('node:sqlite')).DatabaseSync(join(directory,'test.sqlite'));
  assert.equal(dbCheck.prepare('SELECT COUNT(*) AS count FROM ev_google_flows').get().count,0);
  dbCheck.close();
  const a=(await request('/auth/register',{method:'POST',body:{name:'Customer A',email:'a@example.com',password}})).cookie;
  const b=(await request('/auth/register',{method:'POST',body:{name:'Customer B',email:'b@example.com',password}})).cookie;
  const admin=(await request('/auth/register',{method:'POST',body:{name:'Admin',email:'admin@example.com',password}})).cookie;
  await request('/auth/register',{method:'POST',body:{name:'Spoofed owner',email:'owner@example.com',password},status:403});
  await request('/admin/staff',{cookie:admin,status:403});
  const {DatabaseSync}=await import('node:sqlite');
  const rolesDb=new DatabaseSync(join(directory,'test.sqlite'));
  const ownerId=(await request('/me',{cookie:b})).data.id;
  rolesDb.prepare('INSERT INTO ev_super_admin VALUES(?,1)').run(ownerId);
  const grant={email:'a@gmail.com',station:'orion',permission:'manage',revoke:false};
  await request('/admin/staff',{method:'POST',cookie:b,body:grant});
  const customerId=(await request('/me',{cookie:a})).data.id;
  rolesDb.prepare('UPDATE ev_accounts SET email=? WHERE id=?').run(grant.email,customerId);
  await request('/admin',{cookie:a,status:403});
  rolesDb.prepare('INSERT INTO ev_google_accounts VALUES(?,?)').run('fixture-verified-google-subject',customerId);
  assert.deepEqual((await request('/admin',{cookie:a})).data.stations.map(s=>s.id),['orion']);
  await request('/admin/stations/mantri',{method:'PATCH',cookie:a,body:{enabled:false,tariff:10},status:403});
  await request('/admin/staff',{method:'POST',cookie:a,body:{...grant,permission:'gate'},status:403});
  await request('/admin/staff',{method:'POST',cookie:b,body:{...grant,revoke:true}});
  await request('/admin',{cookie:a,status:403});
  assert.equal((await request('/admin/staff',{cookie:b})).data.audit.length,2);
  rolesDb.prepare('DELETE FROM ev_google_accounts WHERE owner=?').run(customerId);
  rolesDb.prepare('UPDATE ev_accounts SET email=? WHERE id=?').run('a@example.com',customerId);
  rolesDb.prepare('DELETE FROM ev_super_admin WHERE owner=?').run(ownerId);
  rolesDb.close();
  await request('/admin',{cookie:a,status:403});
  await request('/auth/login',{method:'POST',body:{email:'a@example.com',password:'incorrect-password'},status:401});
  const vehicle={model:'Tata Nexon EV',plate:'KA01AB1234',kw:50,capacity:40,soc:30,connector:'CCS2'};
  const va=(await request('/vehicles',{method:'POST',cookie:a,body:vehicle,status:201})).data.id;
  const invalid=(await request('/vehicles',{method:'POST',cookie:a,body:{...vehicle,plate:'TEST1234'},status:422})).data;
  assert.deepEqual(Object.keys(invalid.fields),['plate']);
  assert.match(invalid.fields.plate,/KA01AB1234/);
  const vb=(await request('/vehicles',{method:'POST',cookie:b,body:{...vehicle,plate:'KA02AB1234'},status:201})).data.id;
  const at=new Date(Date.now()+86400000).toISOString().slice(0,10)+'T06:30:00Z';
  const booking={vehicle:va,bay:'orion-1',at,energy:8,key:'test-a'};
  const post=(body,cookie,status)=>request('/bookings',{method:'POST',body,cookie,status});
  const first=(await post(booking,a,201)).data;
  const passPath='/bookings/'+first.id+'/pass';
  await request(passPath,{method:'POST',cookie:b,status:404});
  const oldPass=(await request(passPath,{method:'POST',cookie:a})).data;
  const pass=(await request(passPath,{method:'POST',cookie:a})).data;
  assert.notEqual(oldPass.token,pass.token);
  const redeem=(cookie,status,station='orion',token=pass.token)=>request('/gate/redeem',{method:'POST',cookie,status,body:{station,token}});
  await redeem(a,403);
  await redeem(admin,404,'mantri');
  await redeem(admin,404,'orion',oldPass.token);
  await redeem(admin,409);
  await request('/vehicles/'+va,{method:'DELETE',cookie:b,status:404});
  await request('/vehicles/'+va,{method:'DELETE',cookie:a,status:409});
  assert.equal((await post(booking,a,201)).data.id,first.id);
  assert.match((await post({...booking,vehicle:vb,key:'test-b'},b,409)).data.message,/PORT_OCCUPIED/);
  assert.match((await post({...booking,bay:'orion-3',key:'bad-connector'},a,409)).data.message,/CONNECTOR_INCOMPATIBLE/);
  assert.match((await post({...booking,bay:'orion-2',key:'same-car'},a,409)).data.message,/VEHICLE_ALREADY_BOOKED/);
  await post({...booking,vehicle:va,key:'ownership'},b,422);
  await post({...booking,vehicle:vb,bay:'orion-2',key:'second-bay'},b,201);
  const otherAt=at.replace('06:30','07:30');
  const mantri={...booking,at:otherAt,bay:'mantri-1',key:'mantri-a'};
  await post(mantri,a,201);
  assert.match((await post({...mantri,vehicle:vb,bay:'mantri-2',key:'mantri-b'},b,409)).data.message,/GRID_CAPACITY_INSUFFICIENT/);
  await stop();
  await start();
  assert.equal((await request('/me',{cookie:a})).data.name,'Customer A');
  assert.equal((await request('/bookings',{cookie:a})).data.length,2);
  assert.equal((await request('/admin',{cookie:admin})).data.totals.bookings,3);
  await request('/admin/stations/lulu',{method:'PATCH',cookie:a,body:{enabled:false,tariff:21},status:403});
  await request('/admin/stations/lulu',{method:'PATCH',cookie:admin,body:{enabled:false,tariff:21}});
  assert.equal((await request('/stations')).data.find(s=>s.id==='lulu').tariff,21);
  const db = new (await import('node:sqlite')).DatabaseSync(join(directory,'test.sqlite'));
  const arrival=Date.now()-1000;
  db.prepare('UPDATE ev_bookings SET starts=?,ends=? WHERE id=?').run(arrival,arrival+(first.ends-first.starts),first.id);
  assert.equal((await redeem(admin,200)).data.booking,first.id);
  await redeem(admin,409);
  const pastEnd=Date.now()-70000;
  const pastStart=pastEnd-(first.ends-first.starts);
  db.prepare('UPDATE ev_bookings SET starts=?,ends=? WHERE id=?').run(pastStart,pastEnd,first.id);
  db.prepare('UPDATE ev_entry_passes SET redeemed=? WHERE booking=?').run(pastStart,first.id);
  db.close();
  const deadline=Date.now()+7000;
  let departed=false;
  while(Date.now()<deadline){
    const saved=(await request('/bookings',{cookie:a})).data.find(row=>row.id===first.id);
    if(saved.state==='DEPARTED'){assert.equal(saved.delivered,8);departed=true;break;}
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  assert.ok(departed);
  const ledger=await (await fetch(base+'/api/ledger/chain')).json();
  assert.equal(ledger.blocks.filter(block=>block.payload?.booking_id===first.id).length,1);
  assert.equal((await (await fetch(base+'/api/ledger/verify')).json()).valid,true);
  assert.ok(Math.abs((await request('/vehicles',{cookie:a})).data[0].soc-48)<1e-6);
  const scheduled=(await request('/bookings',{cookie:a})).data.find(row=>row.id!==first.id);
  await request('/bookings/'+scheduled.id+'/cancel',{method:'POST',cookie:a});
  await request('/vehicles/'+va,{method:'DELETE',cookie:a});
  assert.deepEqual((await request('/vehicles',{cookie:a})).data,[]);
  assert.ok((await request('/bookings',{cookie:a})).data.some(row=>row.id===first.id));
  await post({...booking,key:'removed-vehicle'},a,422);
  const snapshotBefore=(await request('/directory')).data;
  assert.ok(snapshotBefore.stations.length>1000);
  const mapped=snapshotBefore.stations.find(site=>site.mappedFeatures>2);
  assert.ok(mapped);
  assert.ok((await request('/directory/'+mapped.id)).data.geometry.length>2);
  const activation='/directory/'+mapped.id+'/simulation';
  const settings={grid:130,load:35,tariff:18,bays:[{connector:'CCS2',kw:50}]};
  await request(activation,{method:'POST',cookie:b,body:settings,status:403});
  await request(activation,{method:'POST',cookie:admin,body:settings,status:201});
  await request(activation,{method:'POST',cookie:admin,body:settings,status:409});
  const importedBooking=(await post({...booking,vehicle:vb,bay:mapped.id+'-1',at:otherAt,key:'imported'},b,201)).data;
  const importedPass=(await request('/bookings/'+importedBooking.id+'/pass',{method:'POST',cookie:b})).data;
  assert.equal(importedPass.station,mapped.id);
  assert.equal(importedPass.token.length,43);
  await writeFile(snapshot,'{"stations":[]}');
  await request('/directory/refresh',{method:'POST',cookie:admin,body:{},status:503});
  await stop();
  await start();
  const restored=(await request('/directory')).data;
  assert.equal(restored.stations.length,snapshotBefore.stations.length);
  assert.equal(restored.importedAt,snapshotBefore.importedAt);
  assert.ok(restored.stations.find(site=>site.id===mapped.id).simulationEnabled);
  assert.ok((await request('/bookings',{cookie:b})).data.some(row=>row.id===importedBooking.id));
  console.log('PASS Bengaluru directory, station activation, booking, QR token and last-successful import recovery',restored.stations.length);
  const selectSites=new Map();
  const discoverable=restored.stations.filter(site=>site.simulationEligible);
  for (const site of discoverable) if(!selectSites.has(site.category)) selectSites.set(site.category,site);
  const batch=[...new Set([...selectSites.values(),...discoverable])].slice(0,15);
  assert.equal(batch.length,15);
  const locked=restored.stations.find(site=>site.access==='restricted'&&!site.simulationEnabled);
  await request('/directory/'+locked.id+'/scenario',{method:'POST',cookie:b,body:{},status:403});
  const lifecycleDb=new DatabaseSync(join(directory,'test.sqlite'));
  try {
    for (const [index,site] of batch.entries()) {
      const created=(await request('/directory/'+site.id+'/scenario',{method:'POST',cookie:b,body:{}})).data;
      assert.equal(created.id,site.id);
      const when=new Date(Date.now()+(index+3)*86400000).toISOString().slice(0,10)+'T06:30:00Z';
      const saved=(await post({vehicle:vb,station:site.id,at:when,energy:0.5,key:'network-'+index},b,201)).data;
      assert.equal(saved.station,site.id);
      assert.equal(saved.bay,site.id+'-1');
      const entry=(await request('/bookings/'+saved.id+'/pass',{method:'POST',cookie:b})).data;
      const duration=saved.ends-saved.starts;
      const arrival=Date.now()-1000;
      lifecycleDb.prepare('UPDATE ev_bookings SET starts=?,ends=? WHERE id=?').run(arrival,arrival+duration,saved.id);
      const authorized=await request('/gate/redeem',{method:'POST',cookie:admin,body:{station:site.id,token:entry.token}});
      assert.equal(authorized.data.booking,saved.id);
      const end=Date.now()-70000;
      lifecycleDb.prepare('UPDATE ev_bookings SET starts=?,ends=? WHERE id=?').run(end-duration,end,saved.id);
      lifecycleDb.prepare('UPDATE ev_entry_passes SET redeemed=? WHERE booking=?').run(end-duration,saved.id);
    }
  } finally {lifecycleDb.close();}
  await new Promise(resolve=>setTimeout(resolve,2500));
  await stop();
  await start();
  const networkBookings=(await request('/bookings',{cookie:b})).data.filter(row=>batch.some(site=>site.id===row.station));
  assert.equal(networkBookings.length,15);
  assert.ok(networkBookings.every(row=>row.state==='DEPARTED' && Math.abs(row.delivered-0.5)<1e-8));
  console.log('PASS 15 imported sites, self-service eligibility, automatic bay allocation, QR authorization, settlement and restart',
    batch.map(site=>site.category).join(', '));
  const forecastStation=batch[0].id;
  const target=new Date(new Date(Date.now()+3*86400000).toISOString().slice(0,10)+'T06:00:00Z');
  const rows=Array.from({length:96},(_,index)=>
    'forecast-office,'+new Date(target.getTime()+(index-90)*3600000).toISOString()+',60,office,0,0');
  const form=new FormData();
  form.set('file',new Blob([['node_id,timestamp,kwh,node_type,x,z',...rows].join('\n')]),'synthetic-forecast-test.csv');
  const upload=await fetch(base+'/api/dataset/upload',{method:'POST',body:form});
  assert.equal(upload.status,200);
  const {environment}=await upload.json();
  const training=await fetch(base+'/api/fl/round',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(training.status,200);
  await request('/admin/stations/'+forecastStation+'/forecast',{method:'PUT',cookie:admin,
    body:{dataset:environment.dataset_id,node:'forecast-office'}});
  const forecastBooking=(await post({vehicle:vb,station:forecastStation,at:target.toISOString(),energy:0.5,key:'forecast-mapped'},b,201)).data;
  assert.equal(forecastBooking.demand_source,'fedavg');
  console.log('PASS booking uses the trained FedAvg forecast for an explicitly mapped, covered hour');
  const secondVehicle=(await request('/vehicles',{method:'POST',cookie:a,body:{...vehicle,plate:'KA02AB4567'},status:201})).data.id;
  const contested={at:new Date(target.getTime()+3600000).toISOString(),energy:0.5,bay:forecastStation+'-1'};
  const submissions=await Promise.all([[a,secondVehicle],[b,vb]].map(([cookie,vehicle],index)=>
    fetch(base+'/api/ev/bookings',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},
      body:JSON.stringify({...contested,vehicle,key:'concurrent-'+index})})));
  assert.deepEqual(submissions.map(response=>response.status).sort(),[201,409]);
  console.log('PASS concurrent requests from different vehicles cannot double-book a virtual bay');
  await request('/logout',{method:'POST',cookie:a});
  await request('/me',{cookie:a,status:401});
  console.log('PASS registration, login rejection, role and ownership checks, compatibility, reservation conflicts, capacity, restart, unattended settlement and logout');
} finally {
  await stop();
  await rm(directory,{recursive:true,force:true});
}
