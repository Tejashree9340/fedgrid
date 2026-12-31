import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { mountDirectoryStore } from './evDirectory.ts';
import { verifyFirebaseGoogle } from './firebaseGoogle.ts';
import type { Express, Request, Response } from 'express';
import type { FedGridStore } from './fedGridStore.ts';

const derive = promisify(scrypt);
const hour = 3600000;
const departureBuffer = 60000;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const fail = (message: string, statusCode = 422) => Object.assign(new Error(message), { statusCode });

export function mountReservations(
  app: Express, store: FedGridStore,
  atomic: <T>(work: () => T) => T,
  recordCompletion: (payload: Record<string, unknown>) => void,
  forecastDemand: (dataset:string,node:string,interval:number)=>{kw:number;round:number}|null,
) {
  const db = store.db;
  store.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ev_accounts(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'customer');
      CREATE TABLE IF NOT EXISTS ev_tokens(token TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES ev_accounts(id), expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS ev_google_accounts(subject TEXT PRIMARY KEY, owner TEXT UNIQUE NOT NULL REFERENCES ev_accounts(id));
      CREATE TABLE IF NOT EXISTS ev_google_flows(state TEXT PRIMARY KEY, verifier TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS ev_vehicles(id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES ev_accounts(id), model TEXT NOT NULL, plate TEXT NOT NULL, connector TEXT NOT NULL, kw REAL NOT NULL, capacity REAL NOT NULL, soc REAL NOT NULL, UNIQUE(owner,plate));
      CREATE TABLE IF NOT EXISTS ev_removed_vehicles(vehicle TEXT PRIMARY KEY REFERENCES ev_vehicles(id));
      CREATE TABLE IF NOT EXISTS ev_stations(id TEXT PRIMARY KEY, name TEXT NOT NULL, locality TEXT NOT NULL, grid REAL NOT NULL, load REAL NOT NULL, tariff REAL NOT NULL, enabled INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS ev_bays(id TEXT PRIMARY KEY, station TEXT NOT NULL REFERENCES ev_stations(id), connector TEXT NOT NULL, kw REAL NOT NULL);
      CREATE TABLE IF NOT EXISTS ev_bookings(id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES ev_accounts(id), vehicle TEXT NOT NULL REFERENCES ev_vehicles(id), bay TEXT NOT NULL REFERENCES ev_bays(id), station TEXT NOT NULL REFERENCES ev_stations(id), starts INTEGER NOT NULL, ends INTEGER NOT NULL, kw REAL NOT NULL, energy REAL NOT NULL, tariff REAL NOT NULL, state TEXT NOT NULL, delivered REAL NOT NULL DEFAULT 0, request_key TEXT NOT NULL, UNIQUE(owner,request_key));
      CREATE INDEX IF NOT EXISTS ev_bookings_intervals ON ev_bookings(station, starts, ends);
      CREATE TABLE IF NOT EXISTS ev_booking_events(seq INTEGER PRIMARY KEY, booking TEXT NOT NULL REFERENCES ev_bookings(id), state TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS ev_entry_passes(booking TEXT PRIMARY KEY REFERENCES ev_bookings(id), token_hash TEXT UNIQUE, redeemed INTEGER, operator TEXT REFERENCES ev_accounts(id));
      CREATE TABLE IF NOT EXISTS ev_station_forecast(station TEXT PRIMARY KEY REFERENCES ev_stations(id), dataset TEXT NOT NULL, node TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ev_booking_demand(booking TEXT PRIMARY KEY REFERENCES ev_bookings(id), source TEXT NOT NULL, details TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ev_super_admin(owner TEXT PRIMARY KEY REFERENCES ev_accounts(id), singleton INTEGER UNIQUE CHECK(singleton=1));
      CREATE TABLE IF NOT EXISTS ev_staff_grants(email TEXT NOT NULL, station TEXT NOT NULL REFERENCES ev_stations(id), permission TEXT NOT NULL CHECK(permission IN ('gate','view','manage')), PRIMARY KEY(email,station,permission));
      CREATE TABLE IF NOT EXISTS ev_admin_audit(seq INTEGER PRIMARY KEY, actor TEXT NOT NULL REFERENCES ev_accounts(id), action TEXT NOT NULL, target TEXT NOT NULL, at INTEGER NOT NULL);
    `);
    for (const [id, name, locality, grid, load, tariff] of [
      ['orion', 'Orion Mall', 'Brigade Gateway', 160, 80, 18],
      ['mantri', 'Mantri Square Mall', 'Sampige Road, Malleshwaram', 120, 65, 16],
      ['lulu', 'LuLu Mall Bengaluru', 'Mysore Deviation Road, Gopalapura', 140, 75, 17],
    ] as const) {
      db.prepare('INSERT OR IGNORE INTO ev_stations(id,name,locality,grid,load,tariff) VALUES(?,?,?,?,?,?)').run(id,name,locality,grid,load,tariff);
      for (const [index, connector, kw] of [[1,'CCS2',50],[2,'CCS2',50],[3,'Type 2',11]] as const) {
        db.prepare('INSERT OR IGNORE INTO ev_bays VALUES(?,?,?,?)').run(id+'-'+index,id,connector,kw);
      }
    }
  });
  const directory=mountDirectoryStore(store);
  const router = app;
  router.use('/api/ev',(req,res,next)=>{
    if (!['GET','HEAD','OPTIONS'].includes(req.method) && req.get('Sec-Fetch-Site') === 'cross-site') return res.status(403).json({message:'Cross-site requests are disabled.'});
    next();
  });
  const cookie = (req: Request) => req.headers.cookie?.match(/(?:^|;\s*)fedgrid_ev=([a-f0-9]{64})(?:;|$)/)?.[1];
  function issueSession(req: Request, res: Response, owner: string) {
    const token = randomBytes(32).toString('hex');
    const previous = cookie(req);
    const now = Date.now();
    store.transaction(() => {
      if (previous) db.prepare('DELETE FROM ev_tokens WHERE token=?').run(digest(previous));
      db.prepare('DELETE FROM ev_tokens WHERE expires<=?').run(now);
      db.prepare('INSERT INTO ev_tokens VALUES(?,?,?)').run(digest(token),owner,now+24*hour);
    });
    res.cookie('fedgrid_ev',token,{httpOnly:true,sameSite:'strict',secure:req.secure||publicDeployment,path:sessionPath,maxAge:24*hour});
  }
  const publicDeployment=process.env.FEDGRID_PUBLIC_DEPLOYMENT==='1';
  const sessionPath=publicDeployment?'/':'/api/ev';
  const googleId = process.env.FEDGRID_GOOGLE_CLIENT_ID;
  const googleSecret = process.env.FEDGRID_GOOGLE_CLIENT_SECRET;
  const googleRedirect = process.env.FEDGRID_GOOGLE_REDIRECT_URI;
  const firebaseApiKey = process.env.FEDGRID_FIREBASE_API_KEY?.trim();
  const googleMode = process.env.FEDGRID_GOOGLE_AUTH_MODE?.trim() || (firebaseApiKey ? 'firebase' : 'direct');
  const useFirebase = googleMode === 'firebase';
  const googleLinkEmail = process.env.FEDGRID_EV_FIREBASE_LINK_ADMIN_EMAIL?.trim().toLowerCase();
  const bootstrapEmail = (useFirebase
    ? process.env.FEDGRID_EV_FIREBASE_SUPER_ADMIN_EMAIL
    : process.env.FEDGRID_EV_SUPER_ADMIN_EMAIL)?.trim().toLowerCase();
  const audit = (owner: string, action: string, target: string) =>
    db.prepare('INSERT INTO ev_admin_audit(actor,action,target,at) VALUES(?,?,?,?)').run(owner,action,target,Date.now());
  const googleEnabled = Boolean(googleId && googleSecret && googleRedirect &&
    (googleMode === 'direct' || (useFirebase && firebaseApiKey)));
  const flowCookie = {httpOnly:true,sameSite:'lax' as const,path:'/api/ev/auth/google/callback'};
  router.get('/api/ev/auth/providers', (_req,res) => { res.json({google:googleEnabled}); });
  router.get('/api/ev/auth/google', (req,res) => {
    if (!googleEnabled) throw fail('Google sign-in is not configured.',503);
    const state = randomBytes(32).toString('hex');
    const verifier = randomBytes(32).toString('base64url');
    const lifetime = 10*60*1000;
    db.prepare('DELETE FROM ev_google_flows WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO ev_google_flows VALUES(?,?,?)').run(digest(state),verifier,Date.now()+lifetime);
    res.cookie('fedgrid_google_flow',state,{...flowCookie,secure:req.secure||publicDeployment,maxAge:lifetime});
    const authorization = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authorization.search = new URLSearchParams({
      client_id:googleId!, redirect_uri:googleRedirect!, response_type:'code', scope:'openid email profile',
      state, code_challenge:createHash('sha256').update(verifier).digest('base64url'), code_challenge_method:'S256',
      ...(req.query.switch==='1'?{prompt:'select_account'}:{}),
    }).toString();
    res.set('Cache-Control','no-store').redirect(authorization.toString());
  });
  router.get('/api/ev/auth/google/callback', (req,res) => {
    void (async () => {
      res.set('Cache-Control','no-store').set('Referrer-Policy','no-referrer');
      res.clearCookie('fedgrid_google_flow',{...flowCookie,secure:req.secure||publicDeployment});
      const browserState = req.headers.cookie?.match(/(?:^|;\s*)fedgrid_google_flow=([a-f0-9]{64})(?:;|$)/)?.[1];
      if (!googleEnabled || !browserState || req.query.state !== browserState) throw fail('Invalid sign-in state.');
      const flow = db.prepare('DELETE FROM ev_google_flows WHERE state=? AND expires>? RETURNING verifier').get(digest(browserState),Date.now());
      if (!flow || typeof req.query.code !== 'string' || !req.query.code) throw fail('Missing or expired sign-in request.');
      const exchange = await fetch('https://oauth2.googleapis.com/token',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
        body:new URLSearchParams({code:req.query.code,client_id:googleId!,client_secret:googleSecret!,
          redirect_uri:googleRedirect!,grant_type:'authorization_code',code_verifier:String(flow.verifier)}),
      });
      if (!exchange.ok) throw fail('Google rejected the authorization code.');
      const {access_token,id_token} = await exchange.json();
      if (typeof access_token !== 'string' || !access_token) throw fail('Google did not return an access token.');
      const identity = await fetch('https://openidconnect.googleapis.com/v1/userinfo',{
        headers:{Authorization:'Bearer '+access_token},redirect:'error',signal:AbortSignal.timeout(10000),
      });
      if (!identity.ok) throw fail('Google could not verify the account.');
      const profile = await identity.json();
      if (typeof profile.sub !== 'string' || !profile.sub || profile.sub.length>255 || profile.email_verified!==true ||
          typeof profile.email!=='string' || !profile.email || profile.email.length>254) throw fail('A verified Google email is required.');
      const email = profile.email.toLowerCase();
      if (useFirebase && !await verifyFirebaseGoogle(firebaseApiKey!,googleRedirect!,id_token,{sub:profile.sub,email})) {
        throw fail('Firebase could not verify the Google account.');
      }
      const owner = store.transaction(() => {
        const linked = db.prepare('SELECT g.owner,a.email FROM ev_google_accounts g JOIN ev_accounts a ON a.id=g.owner WHERE g.subject=?').get(profile.sub);
        if (linked && linked.email!==email) return null;
        const existing = db.prepare('SELECT id,role FROM ev_accounts WHERE email=?').get(email);
        const approvedAdminLink = useFirebase && email === googleLinkEmail &&
          email === process.env.FEDGRID_EV_ADMIN_EMAIL?.trim().toLowerCase() && existing?.role === 'admin';
        const id = linked ? String(linked.owner) : approvedAdminLink ? String(existing.id) : randomUUID();
        if (!linked) {
          if (!approvedAdminLink) {
            if (email===process.env.FEDGRID_EV_ADMIN_EMAIL?.toLowerCase() || existing) return null;
            const name = typeof profile.name==='string' && profile.name.trim() ? profile.name.trim().slice(0,100) : email;
            db.prepare("INSERT INTO ev_accounts VALUES(?,?,?,'','customer')").run(id,email,name);
          } else {
            if (db.prepare('SELECT 1 FROM ev_google_accounts WHERE owner=?').get(id)) return null;
            audit(id,'GOOGLE_ADMIN_LINKED',email);
          }
          db.prepare('INSERT INTO ev_google_accounts VALUES(?,?)').run(profile.sub,id);
        }
        if (email===bootstrapEmail && db.prepare('INSERT OR IGNORE INTO ev_super_admin VALUES(?,1)').run(id).changes) {
          audit(id,'SUPER_ADMIN_BOOTSTRAPPED',email);
        }
        return id;
      });
      if (!owner) return res.redirect('/ev?google=existing');
      issueSession(req,res,owner);
      const staff=db.prepare('SELECT permission FROM ev_staff_grants WHERE email=?').all(email);
      const superAdmin=db.prepare('SELECT 1 FROM ev_super_admin WHERE owner=?').get(owner);
      const admin = db.prepare("SELECT 1 FROM ev_accounts WHERE id=? AND role='admin'").get(owner);
      res.redirect(admin||superAdmin||staff.some(row=>row.permission!=='gate') ? '/admin' : staff.length ? '/chargepass' : '/ev');
    })().catch(() => { if(!res.headersSent) res.redirect('/ev?google=failed'); });
  });
  function account(req: Request, admin = false) {
    const token = cookie(req);
    const user = token && db.prepare('SELECT a.id,a.name,a.role,a.email FROM ev_accounts a JOIN ev_tokens t ON t.owner=a.id WHERE t.token=? AND t.expires>?').get(digest(token),Date.now());
    if (!user) throw fail('Sign in first.',401);
    if (admin && user.role !== 'admin') throw fail('Administrator access required.',403);
    return user;
  }
  function access(req: Request) {
    const {id,name,role,email}=account(req);
    const grants=db.prepare(`SELECT station,permission FROM ev_staff_grants WHERE email=? AND EXISTS
      (SELECT 1 FROM ev_google_accounts WHERE owner=?)`).all(String(email),String(id));
    const superAdmin=Boolean(db.prepare('SELECT 1 FROM ev_super_admin WHERE owner=?').get(String(id)));
    return {id,name,role,grants,superAdmin};
  }
  router.get('/api/ev/admin/staff',(req,res)=>{
    if (!access(req).superAdmin) throw fail('Super Admin access required.',403);
    res.json({grants:db.prepare('SELECT * FROM ev_staff_grants ORDER BY email,station,permission').all(),
      audit:db.prepare('SELECT seq,action,target,at FROM ev_admin_audit ORDER BY seq DESC LIMIT 100').all()});
  });
  router.post('/api/ev/admin/staff',(req,res)=>{
    const user=access(req);
    if (!user.superAdmin) throw fail('Super Admin access required.',403);
    const {email,station,permission,revoke}=req.body ?? {};
    if (typeof email!=='string'||email.length>254||! /^[^\s@]+@gmail\.com$/i.test(email)||
        typeof station!=='string'||!['gate','view','manage'].includes(permission)||typeof revoke!=='boolean') {
      throw fail('Enter a Gmail address, station and valid permission.');
    }
    const address=email.toLowerCase();
    store.transaction(()=>{
      if (!db.prepare('SELECT 1 FROM ev_stations WHERE id=?').get(station)) throw fail('Station missing.',404);
      const statement=revoke?'DELETE FROM ev_staff_grants WHERE email=? AND station=? AND permission=?'
        :'INSERT OR IGNORE INTO ev_staff_grants VALUES(?,?,?)';
      if (db.prepare(statement).run(address,station,permission).changes) {
        audit(String(user.id),revoke?'ACCESS_REVOKED':'ACCESS_INVITED',`${address} · ${station} · ${permission}`);
      }
    });
    res.json({ok:true});
  });
  const loginAttempts = new Map<string,{ count: number; until: number }>();
  router.post('/api/ev/auth/:action', (req,res,next) => {
    void (async () => {
    const ip = req.ip || 'local';
    const now = Date.now();
    for (const [address, entry] of loginAttempts) if (entry.until <= now) loginAttempts.delete(address);
    const attempt = loginAttempts.get(ip) ?? {count:0,until:now+60_000};
    if (++attempt.count > 12) throw fail('Try again in one minute.',429);
    loginAttempts.set(ip,attempt);
    const { email, name, password } = req.body ?? {};
    if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof password !== 'string' || password.length < 10 || password.length > 128) throw fail('Enter a valid email and a password of 10–128 characters.');
    const normalized = email.toLowerCase();
    let user = db.prepare('SELECT * FROM ev_accounts WHERE email=?').get(normalized);
    if (req.params.action === 'register') {
      if (normalized===bootstrapEmail && googleEnabled) throw fail('Use Google sign-in for this account.',403);
      if (user) throw fail('Email already registered.',409);
      if (typeof name !== 'string' || !name.trim() || name.length > 100) throw fail('Enter your name.');
      const salt = randomBytes(16).toString('hex');
      const key = (await derive(password,salt,64)) as Buffer;
      const id = randomUUID();
      const adminEmail = process.env.FEDGRID_EV_ADMIN_EMAIL?.toLowerCase();
      const role = adminEmail === normalized ? 'admin' : 'customer';
      if (role === 'admin' && (!process.env.FEDGRID_EV_ADMIN_BOOTSTRAP || password !== process.env.FEDGRID_EV_ADMIN_BOOTSTRAP)) throw fail('Administrator bootstrap credentials required.',403);
      db.prepare('INSERT OR IGNORE INTO ev_accounts VALUES(?,?,?,?,?)').run(id,normalized,name.trim(),salt+':'+key.toString('hex'),role);
      user = db.prepare('SELECT * FROM ev_accounts WHERE id=?').get(id);
      if (!user) throw fail('Email already registered.',409);
    } else {
      if (req.params.action !== 'login') throw fail('Unknown action.',404);
      const [salt,key] = String(user?.password || '0000000000000000:'+ '0'.repeat(128)).split(':');
      const computed = (await derive(password,salt,64)) as Buffer;
      if (!timingSafeEqual(computed,Buffer.from(key,'hex')) || !user) throw fail('Incorrect credentials.',401);
    }
    issueSession(req,res,String(user.id));
    res.json({name:user.name,role:user.role});
    })().catch(next);
  });
  router.post('/api/ev/logout',(req,res)=>{
    const token=cookie(req);
    if(token) db.prepare('DELETE FROM ev_tokens WHERE token=?').run(digest(token));
    res.clearCookie('fedgrid_ev',{path:sessionPath,httpOnly:true,sameSite:'strict',secure:req.secure||publicDeployment}).json({ok:true});
  });
  router.get('/api/ev/me',(req,res)=>{ res.json(access(req)); });
  router.get('/api/ev/vehicles',(req,res)=>{ res.json(db.prepare('SELECT * FROM ev_vehicles WHERE owner=? AND id NOT IN (SELECT vehicle FROM ev_removed_vehicles)').all(String(account(req).id))); });
  router.post('/api/ev/vehicles',(req,res)=>{
    const owner=String(account(req).id);
    const {model,plate,connector,kw,capacity,soc}=req.body ?? {};
    const registration=typeof plate==='string' ? plate.replace(/\s|-/g,'').toUpperCase() : '';
    const fields: Record<string,string> = {};
    if (typeof model!=='string'||!model.trim()||model.length>80) fields.model='Enter a vehicle model up to 80 characters.';
    if (!/^(?:[A-Z]{2}\d{1,2}[A-Z]{1,3}\d{1,4}|\d{2}BH\d{4}[A-Z]{1,2})$/.test(registration)) fields.plate='Use a registration such as KA01AB1234 or 23BH1234AA.';
    if (!['CCS2','Type 2'].includes(connector)) fields.connector='Choose CCS2 or Type 2.';
    if (!Number.isFinite(kw)||kw<1||kw>350) fields.kw='Enter a charge limit from 1 to 350 kW.';
    if (!Number.isFinite(capacity)||capacity<1||capacity>300) fields.capacity='Enter a capacity from 1 to 300 kWh.';
    if (!Number.isFinite(soc)||soc<0||soc>100) fields.soc='Enter a battery percentage from 0 to 100.';
    const errors = Object.values(fields);
    if (errors.length) return res.status(422).json({
      message: errors.length === 1 ? errors[0] : 'Check the highlighted vehicle details.',
      fields,
    });
    const id = store.transaction(()=>{
      const previous=db.prepare('SELECT id FROM ev_vehicles WHERE owner=? AND plate=?').get(owner,registration);
      if (previous) {
        const archived=String(previous.id);
        if (!db.prepare('DELETE FROM ev_removed_vehicles WHERE vehicle=?').run(archived).changes) return null;
        db.prepare('UPDATE ev_vehicles SET model=?,connector=?,kw=?,capacity=?,soc=? WHERE id=?').run(model.trim(),connector,kw,capacity,soc,archived);
        return archived;
      }
      const newId=randomUUID();
      db.prepare('INSERT INTO ev_vehicles VALUES(?,?,?,?,?,?,?,?)').run(newId,owner,model.trim(),registration,connector,kw,capacity,soc);
      return newId;
    });
    if (!id) return res.status(409).json({message:'Vehicle already registered.',fields:{plate:'This registration is already in My Vehicles.'}});
    res.status(201).json({id});
  });
  router.delete('/api/ev/vehicles/:id',(req,res)=>{
    const owner=String(account(req).id);
    const id=req.params.id;
    store.transaction(()=>{
      if (!db.prepare('SELECT id FROM ev_vehicles WHERE id=? AND owner=?').get(id,owner)) throw fail('Vehicle not found.',404);
      if (db.prepare("SELECT id FROM ev_bookings WHERE vehicle=? AND state NOT IN ('CANCELLED','DEPARTED','NO_SHOW') LIMIT 1").get(id)) {
        throw fail('Cancel upcoming reservations or wait for charging and departure before removing this vehicle.',409);
      }
      db.prepare('INSERT OR IGNORE INTO ev_removed_vehicles VALUES(?)').run(id);
    });
    res.json({ok:true});
  });
  const stations=()=>db.prepare('SELECT * FROM ev_stations ORDER BY name').all().map(s=>({...s,id:String(s.id),
    forecastMapping:db.prepare('SELECT dataset,node FROM ev_station_forecast WHERE station=?').get(String(s.id))??null,
    bays:db.prepare('SELECT id,connector,kw FROM ev_bays WHERE station=? ORDER BY id').all(String(s.id))}));
  router.get('/api/ev/stations',(_req,res)=>{res.json(stations());});
  router.get('/api/ev/directory',(_req,res)=>{res.json(directory.list());});
  router.get('/api/ev/map/bengaluru',(_req,res)=>{
    res.set({'Content-Type':'application/geo+json','Content-Encoding':'gzip'});
    res.sendFile(resolve('data/bengaluru-basemap.geojson.gz'),{maxAge:'1d'});
  });
  router.get('/api/ev/map-font/:font/0-255.pbf',(_req,res)=>{
    res.type('application/x-protobuf').sendFile(resolve('data/bengaluru-map-font.pbf'),{maxAge:'7d'});
  });
  router.get('/api/ev/directory/:id',(req,res)=>{
    const site=directory.site(req.params.id);
    if (!site) throw fail('Directory station not found.',404);
    res.json(site);
  });
  router.post('/api/ev/directory/:id/scenario',(req,res)=>{
    account(req);
    const site=directory.site(req.params.id);
    if (!site) throw fail('Directory station not found.',404);
    store.transaction(()=>{
      const existing=db.prepare('SELECT enabled FROM ev_stations WHERE id=?').get(site.id);
      if (existing) {
        if (!existing.enabled) throw fail('This simulated site is offline.',409);
        return;
      }
      if (site.access!=='public') throw fail('Self-service scenarios require a source-listed public location.',403);
      db.prepare('INSERT INTO ev_stations VALUES(?,?,?,?,?,?,1)').run(site.id,site.name,site.locality||site.address||'Bengaluru region',150,45,18);
      const insert=db.prepare('INSERT INTO ev_bays VALUES(?,?,?,?)');
      insert.run(site.id+'-1',site.id,'CCS2',50);
      insert.run(site.id+'-2',site.id,'CCS2',50);
      insert.run(site.id+'-3',site.id,'Type 2',11);
    });
    res.json({id:site.id,demandSource:'synthetic'});
  });
  router.post('/api/ev/directory/refresh',(req,res)=>{
    const user=access(req);
    if (!user.superAdmin && user.role!=='admin') throw fail('Network administrator access required.',403);
    try { directory.refresh(); }
    catch (error) {
      console.error('Bengaluru directory refresh failed.',error instanceof Error?error.message:error);
      throw fail('The prepared source snapshot could not be imported. The previous directory remains available.',503);
    }
    res.json(directory.list());
  });
  router.post('/api/ev/directory/:id/simulation',(req,res)=>{
    const user=access(req);
    if (!user.superAdmin && user.role!=='admin') throw fail('Network administrator access required.',403);
    const site=directory.site(req.params.id);
    if (!site) throw fail('Directory station not found.',404);
    const {grid,load,tariff,bays}=req.body??{};
    if (!Number.isFinite(grid)||grid<=0||grid>10000||!Number.isFinite(load)||load<0||load>=grid||
        !Number.isFinite(tariff)||tariff<0||tariff>1000||!Array.isArray(bays)||!bays.length||bays.length>16||
        bays.some(b=>!b||!['CCS2','Type 2'].includes(b.connector)||!Number.isFinite(b.kw)||b.kw<=0||b.kw>350||b.kw>grid-load)) {
      throw fail('Configure a positive grid limit, lower background load, tariff, and 1–16 compatible virtual bays.');
    }
    store.transaction(()=>{
      if (db.prepare('SELECT 1 FROM ev_stations WHERE id=?').get(site.id)) throw fail('A simulation already exists for this site. Manage it under Stations.',409);
      db.prepare('INSERT INTO ev_stations VALUES(?,?,?,?,?,?,1)').run(site.id,site.name,site.locality||site.address||'Bengaluru region',grid,load,tariff);
      const insert=db.prepare('INSERT INTO ev_bays VALUES(?,?,?,?)');
      bays.forEach((bay,index)=>insert.run(site.id+'-'+(index+1),site.id,bay.connector,bay.kw));
      audit(String(user.id),'SIMULATION_STATION_CREATED',site.id);
    });
    res.status(201).json({id:site.id});
  });
  router.get('/api/ev/availability',(req,res)=>{
    const start=Date.parse(String(req.query.start));
    if(!Number.isFinite(start)) throw fail('Select a valid time.');
    res.json(db.prepare("SELECT bay FROM ev_bookings WHERE starts<=? AND ends>? AND state NOT IN ('CANCELLED','DEPARTED','NO_SHOW')").all(start,start-departureBuffer).map(row=>row.bay));
  });
  router.get('/api/ev/stations/:id/bay-states',(req,res)=>{
    const user=account(req);
    const start=typeof req.query.start==='string'?Date.parse(req.query.start):Date.now();
    if (!Number.isFinite(start)) throw fail('Enter a valid arrival time.');
    const rows=db.prepare(`SELECT bay,owner,state FROM ev_bookings WHERE station=? AND starts<=? AND ends>?
      AND state NOT IN ('CANCELLED','DEPARTED','NO_SHOW')`).all(req.params.id,start,start-departureBuffer);
    res.json(Object.fromEntries(rows.map(row=>[row.bay,row.state==='CHARGING'?'charging':row.owner===user.id?'your-reservation':'occupied'])));
  });
  const bookingFields='id,station,bay,starts,ends,state,delivered,tariff';
  const entryFields=',(SELECT redeemed FROM ev_entry_passes p WHERE p.booking=ev_bookings.id) AS authorized_at,'
    +'EXISTS(SELECT 1 FROM ev_entry_passes p WHERE p.booking=ev_bookings.id) AS gate_required,'
    +'(SELECT source FROM ev_booking_demand d WHERE d.booking=ev_bookings.id) AS demand_source';
  router.get('/api/ev/bookings',(req,res)=>{
    res.json(db.prepare('SELECT *'+entryFields+' FROM ev_bookings WHERE owner=? ORDER BY starts DESC').all(String(account(req).id)));
  });
  router.post('/api/ev/bookings',(req,res)=>{
    const owner=String(account(req).id);
    const {vehicle,bay,station,at,energy,key}=req.body ?? {};
    const validId=(value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=80;
    if (![vehicle,at,key,bay??station].every(validId)||!Number.isFinite(energy)||energy<=0) throw fail('Enter a vehicle, station or bay, time and requested energy.');
    const result=store.transaction(()=>{
      const old=db.prepare('SELECT * FROM ev_bookings WHERE owner=? AND request_key=?').get(owner,key);
      if(old) {
        if(old.vehicle!==vehicle||(bay?old.bay!==bay:old.station!==station)||old.starts!==Date.parse(at)||old.energy!==energy) throw fail('This request key belongs to a different booking.',409);
        return {...old,demand_source:db.prepare('SELECT source FROM ev_booking_demand WHERE booking=?').get(String(old.id))?.source};
      }
      const v=db.prepare('SELECT * FROM ev_vehicles WHERE id=? AND owner=? AND id NOT IN (SELECT vehicle FROM ev_removed_vehicles)').get(vehicle,owner);
      const start=Date.parse(at);
      if(!v||!Number.isFinite(start)||start<Date.now()) throw fail('Choose an owned vehicle and a future slot.');
      if(energy > Number(v.capacity)*(1-Number(v.soc)/100)/0.90+1e-6) throw fail('Requested energy exceeds remaining battery capacity.');
      const selection='SELECT b.*,s.grid,s.load,s.enabled,s.tariff FROM ev_bays b JOIN ev_stations s ON s.id=b.station ';
      const candidates=bay?db.prepare(selection+'WHERE b.id=?').all(bay):
        db.prepare(selection+'WHERE b.station=? ORDER BY b.kw DESC,b.id').all(station);
      if (!candidates.length) throw fail('This station has no configured virtual bays.',409);
      function evaluate(candidate: (typeof candidates)[number], time: number) {
        if(!candidate.enabled) return {reason:'STATION_CLOSED. Try another station.'} as const;
        if(v!.connector!==candidate.connector) return {reason:'CONNECTOR_INCOMPATIBLE. Choose a bay with '+v!.connector+'.'} as const;
        const power=Math.min(Number(v!.kw),Number(candidate.kw))*(candidate.connector==='CCS2'?0.75:1);
        const end=time+20000+Math.ceil(energy/power*hour);
        const localStart=new Date(time+5.5*hour);
        const utcMidnight=Date.UTC(localStart.getUTCFullYear(),localStart.getUTCMonth(),localStart.getUTCDate());
        if(localStart.getTime()<utcMidnight+8*hour||end+5.5*hour+departureBuffer>utcMidnight+22*hour) return {reason:'STATION_CLOSED. Choose a slot between 08:00 and 22:00 IST.'} as const;
        const overlaps=db.prepare("SELECT * FROM ev_bookings WHERE starts<? AND ends>? AND state NOT IN ('CANCELLED','DEPARTED','NO_SHOW') AND (station=? OR vehicle=?)").all(end+departureBuffer,time-departureBuffer,String(candidate.station),vehicle);
        if(overlaps.some(row=>row.vehicle===vehicle)) return {reason:'VEHICLE_ALREADY_BOOKED. Choose another time.'} as const;
        if(overlaps.some(row=>row.bay===candidate.id)) return {reason:'PORT_OCCUPIED. Choose another compatible bay or a later time.'} as const;
        const commitments=overlaps.filter(row=>row.station===candidate.station&&Number(row.starts)<end&&Number(row.ends)>time);
        const mapping=db.prepare('SELECT dataset,node FROM ev_station_forecast WHERE station=?').get(String(candidate.station));
        const hourly=new Map<number,{kw:number;round:number}|null>();
        const checkpoints=[time,...commitments.map(row=>Math.max(time,Number(row.starts)))];
        for (let interval=Math.floor(time/hour)*hour;interval<end;interval+=hour) {
          hourly.set(interval,mapping?forecastDemand(String(mapping.dataset),String(mapping.node),interval):null);
          if (interval>time) checkpoints.push(interval);
        }
        if(checkpoints.some(t=>{
          const predicted=hourly.get(Math.floor(t/hour)*hour)?.kw;
          const load=predicted==null?Number(candidate.load):Math.max(Number(candidate.load),predicted);
          return power+commitments.reduce((sum,row)=>sum+(Number(row.starts)<=t&&Number(row.ends)>t?Number(row.kw):0),0)>Number(candidate.grid)-load-5;
        })) {
          return {reason:'GRID_CAPACITY_INSUFFICIENT. Try a later slot or another station.'} as const;
        }
        const forecasts=[...hourly.values()].filter(value=>value!==null);
        return {candidate,power,end,demandSource:forecasts.length===0?'synthetic':forecasts.length===hourly.size?'fedavg':'mixed',
          demandDetails:{mapping,forecastHours:forecasts.length,checkedHours:hourly.size,round:forecasts[0]?.round}} as const;
      }
      const eligible=candidates.filter(candidate=>candidate.connector===v.connector);
      const evaluations=(eligible.length?eligible:candidates).map(candidate=>evaluate(candidate,start));
      const plan=evaluations.find(result=>'candidate' in result);
      if(!plan?.candidate) {
        const reason=evaluations[0]?.reason||'No feasible bay.';
        const next=[15,30,60,90,120,180,240].map(minutes=>start+minutes*60000)
          .find(time=>eligible.some(candidate=>'candidate' in evaluate(candidate,time)));
        const local=next?new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'}).format(next):null;
        throw fail(local?reason+' Next checked slot: '+local+' IST.':reason,409);
      }
      const {candidate,power,end}=plan;
      const id=randomUUID();
      db.prepare("INSERT INTO ev_bookings(id,owner,vehicle,bay,station,starts,ends,kw,energy,tariff,state,request_key) VALUES(?,?,?,?,?,?,?,?,?,?,'CONFIRMED',?)").run(id,owner,vehicle,String(candidate.id),String(candidate.station),start,end,power,energy,Number(candidate.tariff),key);
      db.prepare('INSERT INTO ev_booking_events(booking,state,at) VALUES(?,?,?)').run(id,'CONFIRMED',Date.now());
      db.prepare('INSERT INTO ev_entry_passes(booking) VALUES(?)').run(id);
      db.prepare('INSERT INTO ev_booking_demand VALUES(?,?,?)').run(id,plan.demandSource,JSON.stringify(plan.demandDetails));
      return {...db.prepare('SELECT * FROM ev_bookings WHERE id=?').get(id),demand_source:plan.demandSource};
    });
    res.status(201).json(result);
  });
  router.post('/api/ev/bookings/:id/cancel',(req,res)=>{
    const owner=String(account(req).id);
    store.transaction(()=>{
      if(!db.prepare("UPDATE ev_bookings SET state='CANCELLED' WHERE id=? AND owner=? AND state='CONFIRMED' AND starts>?").run(req.params.id,owner,Date.now()).changes) throw fail('No cancellable reservation.',409);
      db.prepare('INSERT INTO ev_booking_events(booking,state,at) VALUES(?,?,?)').run(req.params.id,'CANCELLED',Date.now());
    });
    res.json({ok:true});
  });
  router.post('/api/ev/bookings/:id/pass',(req,res)=>{
    const owner=String(account(req).id);
    const token=randomBytes(32).toString('base64url');
    const booking=store.transaction(()=>{
      const row=db.prepare("SELECT * FROM ev_bookings WHERE id=? AND owner=? AND state='CONFIRMED' AND ends>?").get(req.params.id,owner,Date.now());
      if (!row) throw fail('No confirmed reservation with an active entry pass.',404);
      if (!db.prepare('UPDATE ev_entry_passes SET token_hash=? WHERE booking=? AND redeemed IS NULL').run(digest(token),req.params.id).changes) {
        throw fail('This pass has already been redeemed or belongs to a legacy reservation.',409);
      }
      return row;
    });
    res.set('Cache-Control','no-store').json({token,station:booking.station,bay:booking.bay,starts:booking.starts,expires:booking.ends});
  });
  router.post('/api/ev/gate/redeem',(req,res)=>{
    const user=access(req);
    const {token,station}=req.body ?? {};
    if (typeof token!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(token)||typeof station!=='string') throw fail('Enter a valid station and pass token.');
    if (!user.superAdmin && user.role!=='admin' && !user.grants.some(g=>g.station===station && g.permission==='gate')) throw fail('Gate access for this station is required.',403);
    const operator=String(user.id);
    const entry=store.transaction(()=>{
      const row=db.prepare(`SELECT b.*,p.redeemed FROM ev_entry_passes p JOIN ev_bookings b ON b.id=p.booking WHERE p.token_hash=?`).get(digest(token));
      if (!row || row.station!==station) throw fail('This pass is invalid for the selected station.',404);
      if (row.redeemed!==null) throw fail('This pass has already been redeemed.',409);
      const now=Date.now();
      if (row.state!=='CONFIRMED'||now<Number(row.starts)||now>=Number(row.ends)-20000) throw fail('This reservation is outside its valid arrival window.',409);
      const infrastructure=db.prepare(`SELECT s.enabled,b.connector,b.kw AS bay_kw,v.connector AS vehicle_connector,v.kw AS vehicle_kw
        FROM ev_stations s JOIN ev_bays b ON b.station=s.id JOIN ev_vehicles v ON v.id=? WHERE s.id=? AND b.id=?`).get(String(row.vehicle),station,String(row.bay));
      if (!infrastructure?.enabled || infrastructure.connector!==infrastructure.vehicle_connector ||
        Number(row.kw)>Math.min(Number(infrastructure.bay_kw),Number(infrastructure.vehicle_kw))) throw fail('The assigned bay is unavailable. Contact station operations.',409);
      db.prepare('UPDATE ev_entry_passes SET redeemed=?,operator=? WHERE booking=?').run(now,operator,String(row.id));
      db.prepare("INSERT INTO ev_booking_events(booking,state,at) VALUES(?,'ENTRY_AUTHORIZED',?)").run(String(row.id),now);
      audit(operator,'ENTRY_AUTHORIZED',String(row.id));
      return {booking:row.id,bay:row.bay,station:row.station};
    });
    res.json(entry);
  });
  router.get('/api/ev/admin',(req,res)=>{
    const user=access(req);
    const ids=stations().filter(s=>user.superAdmin||user.role==='admin'||user.grants.some(g=>g.station===s.id && ['view','manage'].includes(String(g.permission)))).map(s=>s.id);
    if (!ids.length) throw fail('Administrator access required.',403);
    const filter='WHERE station IN (SELECT value FROM json_each(?))';
    const bookings=db.prepare('SELECT '+bookingFields+entryFields+' FROM ev_bookings '+filter+' ORDER BY starts DESC LIMIT 100').all(JSON.stringify(ids));
    const totals=db.prepare('SELECT COALESCE(SUM(delivered),0) AS energy,COALESCE(SUM(delivered*tariff),0) AS revenue,COUNT(*) AS bookings FROM ev_bookings '+filter).get(JSON.stringify(ids));
    res.json({stations:stations().filter(s=>ids.includes(s.id)),bookings,totals});
  });
  router.get('/api/ev/gate/bookings/:station',(req,res)=>{
    const user=access(req);
    const station=req.params.station;
    if (!user.superAdmin && user.role!=='admin' && !user.grants.some(g=>g.station===station && g.permission==='gate')) throw fail('Gate access for this station is required.',403);
    const bookings=db.prepare(`SELECT ${bookingFields}${entryFields} FROM ev_bookings
      WHERE station=? AND starts<=? AND state IN ('CONFIRMED','ARRIVING','PARKED','CHARGING','COMPLETED') ORDER BY starts LIMIT 50`).all(station,Date.now());
    res.json(bookings);
  });
  router.patch('/api/ev/admin/stations/:id',(req,res)=>{
    const user=access(req);
    if (!user.superAdmin && user.role!=='admin' && !user.grants.some(g=>g.station===req.params.id && g.permission==='manage')) throw fail('Station management permission required.',403);
    const {enabled,tariff}=req.body ?? {};
    if (typeof enabled!=='boolean'||!Number.isFinite(tariff)||tariff<0||tariff>1000) throw fail('Invalid station settings.');
    store.transaction(()=>{
      if (!db.prepare('UPDATE ev_stations SET enabled=?,tariff=? WHERE id=?').run(Number(enabled),tariff,req.params.id).changes) throw fail('Station missing.',404);
      audit(String(user.id),'STATION_SETTINGS_UPDATED',req.params.id);
    });
    res.json({ok:true});
  });
  router.put('/api/ev/admin/stations/:id/forecast',(req,res)=>{
    const user=access(req);
    if (!user.superAdmin&&user.role!=='admin') throw fail('Network administrator access required.',403);
    const {dataset,node}=req.body??{};
    if (!db.prepare('SELECT 1 FROM ev_stations WHERE id=?').get(req.params.id)) throw fail('Station missing.',404);
    if (typeof dataset!=='string'||typeof node!=='string'||dataset.length>120||node.length>160||Boolean(dataset)!==Boolean(node)) {
      throw fail('Supply both the research dataset ID and site ID, or clear both.');
    }
    store.transaction(()=>{
      if (dataset) db.prepare('INSERT OR REPLACE INTO ev_station_forecast VALUES(?,?,?)').run(req.params.id,dataset,node);
      else db.prepare('DELETE FROM ev_station_forecast WHERE station=?').run(req.params.id);
      audit(String(user.id),'STATION_FORECAST_MAPPING_UPDATED',req.params.id);
    });
    res.json({ok:true});
  });
  function tick() {
    const now=Date.now();
    const active=db.prepare(`SELECT b.*,p.booking AS pass_booking,p.redeemed FROM ev_bookings b LEFT JOIN ev_entry_passes p ON p.booking=b.id
      WHERE b.starts<=? AND b.state NOT IN ('CANCELLED','DEPARTED','NO_SHOW')`).all(now);
    if(!active.length) return;
    atomic(()=>{
      for(const b of active){
        if (b.pass_booking && b.redeemed===null) {
          if (now>=Number(b.ends)) {
            db.prepare("UPDATE ev_bookings SET state='NO_SHOW' WHERE id=?").run(String(b.id));
            db.prepare("INSERT INTO ev_booking_events(booking,state,at) VALUES(?,'NO_SHOW',?)").run(String(b.id),now);
          }
          continue;
        }
        const start=Math.max(Number(b.starts),Number(b.redeemed ?? 0));
        const end=Number(b.ends);
        const state=now>=end+departureBuffer?'DEPARTED':now>=end?'COMPLETED':now>=start+20000?'CHARGING':now>=start+10000?'PARKED':'ARRIVING';
        const delivered=Math.min(Number(b.energy),Math.max(0,now-start-20000)*Number(b.kw)/hour);
        db.prepare('UPDATE ev_bookings SET state=?,delivered=? WHERE id=?').run(state,delivered,String(b.id));
        const incremental = delivered-Number(b.delivered);
        if (incremental>0) db.prepare('UPDATE ev_vehicles SET soc=MIN(100,soc+?*90/capacity) WHERE id=?').run(incremental,String(b.vehicle));
        if(now>=end && b.state!=='COMPLETED') recordCompletion({
          scenario_id:'bengaluru-bookings', booking_id:b.id, station_id:b.station, bay_id:b.bay,
          delivered_kwh:delivered, completed_at:new Date(end).toISOString(),
        });
        if(state!==b.state) db.prepare('INSERT INTO ev_booking_events(booking,state,at) VALUES(?,?,?)').run(String(b.id),state,now);
      }
    });
  }
  setInterval(()=>{try {tick();} catch(err){console.error('EV simulation tick failed',err instanceof Error?err.message:'unknown error');}},2000).unref();
  return {access};
}
