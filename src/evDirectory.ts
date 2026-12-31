import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { FedGridStore } from './fedGridStore.ts';

export function mountDirectoryStore(store: FedGridStore) {
  const db=store.db;
  const snapshotPath=process.env.FEDGRID_EV_DIRECTORY_SNAPSHOT||'data/bengaluru-directory.json';
  db.exec(`
    CREATE TABLE IF NOT EXISTS ev_directory_sites (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, details TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ev_directory_snapshot (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), hash TEXT NOT NULL, metadata TEXT NOT NULL
    );
  `);
  function refresh() {
    const raw=readFileSync(snapshotPath,'utf8');
    const digest=createHash('sha256').update('directory-normalization-v2\n').update(raw).digest('hex');
    if (db.prepare('SELECT hash FROM ev_directory_snapshot WHERE singleton=1').get()?.hash===digest) return;
    const {stations,...metadata}=JSON.parse(raw);
    if (!Array.isArray(stations)||!stations.length||stations.length>15000||
        metadata.license!=='ODbL 1.0'||!metadata.timestamp||!Array.isArray(metadata.bounds)||
        stations.some(s=>!s||typeof s.id!=='string'||typeof s.name!=='string'||
          !Number.isFinite(s.lat)||!Number.isFinite(s.lon)||typeof s.source!=='string')) {
      throw new Error('Invalid Bengaluru directory snapshot.');
    }
    store.transaction(()=>{
      const upsert=db.prepare(`INSERT INTO ev_directory_sites VALUES(?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,details=excluded.details`);
      const ids=new Set<string>();
      for (const station of stations) {
        if (ids.has(station.id)) throw new Error('Duplicate station identifier in snapshot.');
        ids.add(station.id);
        const normalize=(value: unknown)=>typeof value==='string'&&value.trim()
          ?value.trim().replace(/\bbangalore\b/gi,'Bengaluru'):null;
        const name=normalize(station.name)||'Unnamed charging location';
        upsert.run(station.id,name,JSON.stringify({...station,name,
          locality:normalize(station.locality),address:normalize(station.address),
          category:station.category==='Unclassified'?'Unknown':station.category||'Unknown',
          categoryBasis:station.categoryBasis??(station.category&&station.category!=='Unclassified'?'inferred from published name':'unreported'),
        }));
      }
      db.prepare(`DELETE FROM ev_directory_sites WHERE id NOT IN (SELECT value FROM json_each(?))
        AND id NOT IN (SELECT id FROM ev_stations)`).run(JSON.stringify([...ids]));
      db.prepare('INSERT OR REPLACE INTO ev_directory_snapshot VALUES(1,?,?)').run(digest,
        JSON.stringify({...metadata,importedAt:new Date().toISOString()}));
    });
  }
  try {refresh();}
  catch (error) {console.error('Bengaluru directory import skipped; retaining the existing snapshot.',error instanceof Error?error.message:error);}
  function list() {
    const metadata=db.prepare('SELECT metadata FROM ev_directory_snapshot WHERE singleton=1').get();
    const roads=new Map();
    const stations=db.prepare(`SELECT d.details,s.enabled FROM ev_directory_sites d
      LEFT JOIN ev_stations s ON s.id=d.id ORDER BY d.name`).all().map(({details,enabled})=>{
      const {geometry,...station}=JSON.parse(String(details));
      for (const feature of geometry??[]) {
        if (feature.type==='road') roads.set(feature.id,feature.points);
      }
      return {...station,mappedFeatures:geometry?.length??0,simulationEnabled:Boolean(enabled),
        simulationEligible:enabled===null&&station.access==='public'};
    });
    return {...(metadata?JSON.parse(String(metadata.metadata)):{timestamp:null}),stations,roads:[...roads.values()]};
  }
  function site(id: string) {
    const row=db.prepare('SELECT details FROM ev_directory_sites WHERE id=?').get(id);
    return row?JSON.parse(String(row.details)):null;
  }
  return {refresh,list,site};
}
