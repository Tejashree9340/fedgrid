import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import QRCode from 'qrcode';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { chromium }=await import(process.env.FEDGRID_TEST_PLAYWRIGHT
  ? pathToFileURL(process.env.FEDGRID_TEST_PLAYWRIGHT).href : 'playwright');
const dir=await mkdtemp(join(tmpdir(),'fedgrid-browser-test-'));
const evidence='data/verification/bengaluru';
await mkdir(evidence,{recursive:true});
const email='operator@example.test';
const password=randomBytes(20).toString('hex');
const server=spawn(process.execPath,['server.ts'],{env:{...process.env,
  HOST:'127.0.0.1',PORT:'0',NODE_ENV:'production',FEDGRID_DB_PATH:join(dir,'test.sqlite'),
  LEDGER_PATH:join(dir,'legacy.json'),FEDGRID_EV_ADMIN_EMAIL:email,FEDGRID_EV_ADMIN_BOOTSTRAP:password},
  stdio:['ignore','pipe','inherit']});
let browser;
let cameraBrowser;
async function writeCameraVideo(file,token) {
  const {modules}=QRCode.create(token,{errorCorrectionLevel:'M'});
  const size=384, unit=Math.floor(size/(modules.size+8));
  const offset=Math.floor((size-modules.size*unit)/2);
  const yuv=Buffer.alloc(size*size*3/2,128);
  yuv.fill(235,0,size*size);
  for(let row=0;row<modules.size;row++) for(let col=0;col<modules.size;col++){
    if (!modules.get(row,col)) continue;
    for(let line=0;line<unit;line++){
      const start=(offset+row*unit+line)*size+offset+col*unit;
      yuv.fill(16,start,start+unit);
    }
  }
  const frame=Buffer.concat([Buffer.from('FRAME\n'),yuv]);
  await writeFile(file,Buffer.concat([Buffer.from(`YUV4MPEG2 W${size} H${size} F8:1 Ip A1:1 C420jpeg\n`),...Array(16).fill(frame)]));
}
try {
  let base;
  base=await new Promise((resolve,reject)=>{
    server.once('exit',code=>reject(new Error('Test server exited '+code)));
    server.stdout.on('data',chunk=>{
      const match=String(chunk).match(/running on (http:\/\/127\.0\.0\.1:\d+)/);
      if(match) resolve(match[1]);
    });
  });
  assert.ok(base);
  browser=await chromium.launch({args:['--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1440,height:1040}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.stack??error.message));
  page.on('console',message=>{if(message.type()==='error') console.error('Chromium:',message.text());});
  page.on('requestfailed',request=>{if(/\/map\//.test(request.url())) console.error(request.url(),request.failure());});
  await page.goto(base+'/ev');
  await page.getByRole('button',{name:'Register',exact:true}).click();
  await page.locator('[name=name]').fill('Browser Test Operator');
  await page.locator('[name=email]').fill(email);
  await page.locator('[name=password]').fill(password);
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await page.getByRole('button',{name:'Find Stations',exact:true}).waitFor();
  const response=await page.request.get(base+'/api/ev/directory');
  assert.equal(response.status(),200);
  const {stations}=await response.json();
  assert.ok(stations.length>1000);
  const chosen=stations.find(site=>site.category==='Mall'&&site.name.length>4);
  const second=stations.find(site=>site.category==='Residential'&&site.mappedFeatures>0&&site.name.length>4)
    ??stations.find(site=>site.category==='IT park'&&site.mappedFeatures>0&&site.name.length>4);
  assert.ok(chosen&&second);
  await page.getByRole('button',{name:'Find Stations',exact:true}).click();
  await page.getByText(new RegExp(stations.length.toLocaleString()+' imported locations')).waitFor();
  await page.locator('.ev-directory-map[data-map-ready=true] canvas').waitFor({timeout:25000});
  await page.getByLabel('Access',{exact:true}).selectOption('public');
  const publicCount=stations.filter(site=>site.access==='public').length;
  await page.getByText(new RegExp(publicCount.toLocaleString()+' matches')).waitFor();
  await page.getByLabel('Access',{exact:true}).selectOption('');
  await page.getByLabel('Minimum rated power',{exact:true}).selectOption('100');
  const highPower=stations.filter(site=>site.power>=100).length;
  await page.getByText(new RegExp(highPower.toLocaleString()+' matches')).waitFor();
  await page.getByLabel('Connector',{exact:true}).selectOption('ccs2');
  await page.getByRole('button',{name:'Fit to results'}).click();
  await page.getByLabel('Minimum rated power',{exact:true}).selectOption('');
  await page.getByLabel('Connector',{exact:true}).selectOption('');
  await page.getByRole('button',{name:'Reset map'}).click();
  await page.waitForFunction(()=>{
    const map=document.querySelector('.ev-directory-map');
    return Number(map?.dataset.visibleStreets)>0 && Number(map?.dataset.visibleClusters)>0;
  },{},{timeout:15000}).catch(async error=>{
    console.error('Map state:',await page.locator('.ev-directory-map').evaluate(node=>({...node.dataset})),
      await page.locator('.ev-map-panel').innerText(),errors);
    throw error;
  });
  const mapProvider=await page.locator('.ev-directory-map').getAttribute('data-map-source');
  await page.locator('.station-discovery').screenshot({path:evidence+'/directory-map.png',timeout:20000});
  const search=page.getByRole('searchbox');
  await search.fill('no matching station 68426');
  await page.getByText('No stations match these filters.').waitFor();
  await search.fill(chosen.name);
  await page.getByLabel('Category',{exact:true}).selectOption(chosen.category);
  await page.getByRole('button',{name:'List view'}).click();
  assert.equal(await page.locator('.ev-directory-map').count(),0);
  await page.getByRole('heading',{name:chosen.name,exact:true}).waitFor();
  const preview=page.locator('.station-discovery .ev-station-view');
  await preview.locator('canvas').waitFor({timeout:15000});
  const first=await preview.screenshot({path:evidence+'/mall-preview.png'});
  await search.fill(second.name);
  await page.getByLabel('Category',{exact:true}).selectOption(second.category);
  await page.getByRole('heading',{name:second.name,exact:true}).waitFor();
  await preview.locator('canvas').waitFor({timeout:15000});
  const other=await preview.screenshot({path:evidence+'/second-site-preview.png'});
  assert.notDeepEqual(first,other);
  await page.goto(base+'/admin');
  await page.getByRole('button',{name:'Charging Network',exact:true}).click();
  await page.getByRole('searchbox').fill(chosen.name);
  await page.getByLabel('Category',{exact:true}).selectOption(chosen.category);
  await page.getByRole('heading',{name:chosen.name,exact:true}).waitFor();
  await page.locator('[name=count]').fill('2');
  await page.locator('[name=kw]').fill('50');
  await page.locator('[name=grid]').fill('150');
  await page.locator('[name=load]').fill('30');
  await page.locator('[name=tariff]').fill('18');
  await page.getByRole('button',{name:'Enable simulated booking'}).click();
  await page.getByText(/Virtual bays configured/).waitFor();
  await page.goto(base+'/ev');
  await page.getByRole('button',{name:'My Vehicles',exact:true}).click();
  await page.locator('#ev-vehicle-model').fill('Tata Nexon EV 45');
  await page.locator('#ev-vehicle-plate').fill('KA01AB1234');
  await page.locator('#ev-vehicle-kw').fill('50');
  await page.locator('#ev-vehicle-capacity').fill('40');
  await page.locator('#ev-vehicle-soc').fill('30');
  await page.getByRole('button',{name:'Register vehicle',exact:true}).click();
  await page.getByText('Vehicle registered.').waitFor();
  await page.getByRole('button',{name:'Find Stations',exact:true}).click();
  await page.getByRole('searchbox').fill(chosen.name);
  await page.getByRole('button',{name:'Reserve a simulated bay'}).click();
  await page.locator('select[name=vehicle]').selectOption({index:1});
  const future=new Date(Date.now()+2*86400000).toISOString().slice(0,10);
  await page.locator('input[type=datetime-local]').fill(future+'T12:00');
  await page.getByLabel('Charging bay').selectOption({index:1});
  await page.locator('input[name=energy]').fill('8');
  await page.getByRole('button',{name:'Reserve bay',exact:true}).click();
  await page.getByText(/Reservation confirmed\./).waitFor();
  await page.getByRole('button',{name:'My Reservations',exact:true}).click();
  await page.getByRole('searchbox').fill(chosen.name);
  await page.getByText(/Take the vehicle ramp down to the basement/).waitFor();
  await page.getByRole('button',{name:/QR|entry pass/i}).click();
  await page.getByRole('img',{name:/booking|entry/i}).waitFor();
  await page.screenshot({path:evidence+'/imported-site-qr.png',fullPage:true});
  const token=await page.locator('article code').innerText();
  const booking=(await (await page.request.get(base+'/api/ev/bookings')).json()).find(row=>row.station===chosen.id);
  assert.ok(booking);
  const db=new DatabaseSync(join(dir,'test.sqlite'));
  try {
    const duration=booking.ends-booking.starts;
    const arrival=Date.now()-1000;
    db.prepare('UPDATE ev_bookings SET starts=?,ends=? WHERE id=?').run(arrival,arrival+duration,booking.id);
    const video=join(dir,'qr-camera.y4m');
    await writeCameraVideo(video,token);
    cameraBrowser=await chromium.launch({args:['--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader',
      '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-video-capture='+video]});
    const gate=await cameraBrowser.newPage({storageState:await page.context().storageState(),permissions:['camera']});
    await gate.goto(base+'/chargepass');
    await gate.locator('select[name=station]').selectOption(chosen.id);
    await gate.getByText(/WAITING AT GATE/).waitFor();
    await gate.getByRole('button',{name:'Scan with camera'}).click();
    await gate.getByText(/Pass read. Confirm the station/).waitFor();
    assert.equal(await gate.locator('[name=token]').inputValue(),token);
    await gate.getByRole('button',{name:'Validate and authorize entry'}).click();
    await gate.getByText(/Entry authorized for bay/).waitFor();
    await gate.getByText(/· ARRIVING ·/).waitFor();
    await gate.screenshot({path:evidence+'/camera-entry.png',fullPage:true});
    await gate.getByText(/· CHARGING ·/).waitFor({timeout:35000});
    await gate.screenshot({path:evidence+'/camera-charging.png',fullPage:true});
    const end=Date.now()-47000;
    db.prepare('UPDATE ev_bookings SET starts=?,ends=? WHERE id=?').run(end-duration,end,booking.id);
    db.prepare('UPDATE ev_entry_passes SET redeemed=? WHERE booking=?').run(end-duration,booking.id);
    await gate.getByText(/· COMPLETED ·/).waitFor();
    await gate.screenshot({path:evidence+'/camera-departure.png',fullPage:true});
    await page.goto(base+'/ev');
    await page.getByRole('button',{name:'Charging History',exact:true}).click();
    await page.getByText(/DEPARTED/).waitFor();
    const completed=(await (await page.request.get(base+'/api/ev/bookings')).json()).find(row=>row.id===booking.id);
    assert.equal(completed.delivered,8);
    await page.screenshot({path:evidence+'/camera-settled.png',fullPage:true});
  } finally {db.close();}
  const selfServe=stations.find(site=>site.simulationEligible&&site.category==='Residential'&&site.id!==chosen.id&&site.name.length>8&&site.locality);
  assert.ok(selfServe);
  await page.getByRole('button',{name:'Book Charging',exact:true}).click();
  await page.getByRole('button',{name:'Change station',exact:true}).click();
  await page.getByRole('searchbox').fill(selfServe.name);
  await page.getByLabel('Category',{exact:true}).selectOption(selfServe.category);
  await page.getByRole('heading',{name:selfServe.name,exact:true}).waitFor();
  await page.getByRole('button',{name:'Reserve a simulated bay'}).click();
  await page.getByRole('button',{name:'Change station',exact:true}).waitFor();
  await page.getByText(selfServe.name+' · '+selfServe.locality,{exact:true}).waitFor();
  assert.equal(await page.getByLabel('Charging bay').locator('option').count(),4);
  await page.screenshot({path:evidence+'/self-service-station.png',fullPage:true});
  await page.getByRole('button',{name:'Find Stations',exact:true}).click();
  await page.getByRole('button',{name:'List view'}).click();
  const categories=new Map();
  const eligible=stations.filter(site=>site.simulationEligible&&site.name.length>4);
  for(const candidate of eligible) if(!categories.has(candidate.category)) categories.set(candidate.category,candidate);
  const previewSites=[...new Set([...categories.values(),...eligible])].slice(0,15);
  for(const entry of previewSites) {
    await page.getByRole('searchbox').fill(entry.name);
    await page.getByLabel('Category',{exact:true}).selectOption(entry.category);
    const matching=page.getByRole('button',{name:new RegExp('^'+entry.name.replace(/\s+/g,' ').replace(/[.*+?^$${}()|[\]\\]/g,'\\$&'))}).first();
    await matching.click();
    await page.getByRole('heading',{name:entry.name,exact:true}).waitFor();
    await page.locator('.station-discovery .ev-station-view canvas').waitFor();
    await page.getByRole('button',{name:'Reserve a simulated bay'}).waitFor();
  }
  assert.equal(previewSites.length,15);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({stations:stations.length,mapProvider,chosen:chosen.name,comparison:second.name,previewSites:previewSites.length,passed:true}));
} finally {
  await cameraBrowser?.close();
  await browser?.close();
  if (server.exitCode===null&&server.signalCode===null) {
    const exited=new Promise(resolve=>server.once('exit',resolve));
    server.kill();
    await exited;
  }
  await rm(dir,{recursive:true,force:true});
}
