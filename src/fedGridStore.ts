import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';

const json = (value: unknown) => JSON.stringify(value);
const decode = (value: unknown) => JSON.parse(String(value));
const UUID = /^[a-f0-9-]{36}$/i;

export class FedGridStore {
  readonly db: DatabaseSync;
  private inTransaction = false;

  constructor(filename: string) {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;');
    const version = Number(this.db.prepare('PRAGMA user_version').get()!.user_version);
    if (version > 1) throw new Error('FedGrid database schema is newer than this application.');
    if (!version) this.transaction(() => this.db.exec(`
      CREATE TABLE store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE datasets (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, content_hash TEXT, provenance TEXT, metadata TEXT NOT NULL
      );
      CREATE INDEX datasets_by_content ON datasets(content_hash);
      CREATE TABLE active_dataset (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), dataset_id TEXT NOT NULL REFERENCES datasets(id)
      );
      CREATE TABLE sites (
        dataset_id TEXT NOT NULL REFERENCES datasets(id), site_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL, category TEXT NOT NULL, metadata TEXT NOT NULL,
        PRIMARY KEY(dataset_id,site_id), UNIQUE(dataset_id,ordinal)
      );
      CREATE TABLE policies (
        dataset_id TEXT NOT NULL, site_id TEXT NOT NULL, policy TEXT NOT NULL,
        PRIMARY KEY(dataset_id,site_id), FOREIGN KEY(dataset_id,site_id) REFERENCES sites(dataset_id,site_id)
      );
      CREATE TABLE observations (
        dataset_id TEXT NOT NULL, site_id TEXT NOT NULL, timestamp TEXT NOT NULL, kwh REAL NOT NULL CHECK(kwh>=0), category TEXT NOT NULL,
        PRIMARY KEY(dataset_id,site_id,timestamp), FOREIGN KEY(dataset_id,site_id) REFERENCES sites(dataset_id,site_id)
      );
      CREATE INDEX observations_by_time ON observations(dataset_id,timestamp);
      CREATE TABLE fl_rounds (
        dataset_id TEXT NOT NULL REFERENCES datasets(id), run_id TEXT NOT NULL, round_number INTEGER NOT NULL,
        model_hash TEXT NOT NULL, details TEXT NOT NULL, PRIMARY KEY(dataset_id,run_id,round_number)
      );
      CREATE TABLE local_model_updates (
        dataset_id TEXT NOT NULL, run_id TEXT NOT NULL, round_number INTEGER NOT NULL, site_id TEXT NOT NULL,
        weights TEXT NOT NULL, bias REAL NOT NULL, training_samples INTEGER NOT NULL CHECK(training_samples>0),
        PRIMARY KEY(dataset_id,run_id,round_number,site_id),
        FOREIGN KEY(dataset_id,run_id,round_number) REFERENCES fl_rounds(dataset_id,run_id,round_number),
        FOREIGN KEY(dataset_id,site_id) REFERENCES sites(dataset_id,site_id)
      );
      CREATE TABLE global_models (
        dataset_id TEXT NOT NULL, run_id TEXT NOT NULL, round_number INTEGER NOT NULL,
        weights TEXT NOT NULL, bias REAL NOT NULL, PRIMARY KEY(dataset_id,run_id,round_number),
        FOREIGN KEY(dataset_id,run_id,round_number) REFERENCES fl_rounds(dataset_id,run_id,round_number)
      );
      CREATE TABLE forecasting_metrics (
        dataset_id TEXT NOT NULL, run_id TEXT NOT NULL, round_number INTEGER NOT NULL, site_id TEXT NOT NULL,
        mae REAL NOT NULL, rmse REAL NOT NULL, training_samples INTEGER NOT NULL, test_samples INTEGER NOT NULL,
        PRIMARY KEY(dataset_id,run_id,round_number,site_id),
        FOREIGN KEY(dataset_id,run_id,round_number) REFERENCES fl_rounds(dataset_id,run_id,round_number),
        FOREIGN KEY(dataset_id,site_id) REFERENCES sites(dataset_id,site_id)
      );
      CREATE TABLE negotiations (
        dataset_id TEXT NOT NULL REFERENCES datasets(id), id TEXT NOT NULL, timestamp TEXT NOT NULL,
        details TEXT NOT NULL, PRIMARY KEY(dataset_id,id)
      );
      CREATE INDEX negotiations_by_time ON negotiations(dataset_id,timestamp);
      CREATE TABLE charging_allocations (
        dataset_id TEXT NOT NULL, negotiation_id TEXT NOT NULL, site_id TEXT NOT NULL, slot TEXT NOT NULL, kwh REAL NOT NULL CHECK(kwh>=0),
        PRIMARY KEY(dataset_id,negotiation_id,site_id,slot),
        FOREIGN KEY(dataset_id,negotiation_id) REFERENCES negotiations(dataset_id,id),
        FOREIGN KEY(dataset_id,site_id) REFERENCES sites(dataset_id,site_id)
      );
      CREATE TABLE acn_imports (id TEXT PRIMARY KEY, imported_at TEXT NOT NULL, metadata TEXT NOT NULL);
      CREATE TABLE historical_stations (
        import_id TEXT NOT NULL REFERENCES acn_imports(id), site_id TEXT NOT NULL, station_id TEXT NOT NULL,
        PRIMARY KEY(import_id,site_id,station_id)
      );
      CREATE TABLE historical_bays (
        import_id TEXT NOT NULL REFERENCES acn_imports(id), site_id TEXT NOT NULL, bay_id TEXT NOT NULL,
        PRIMARY KEY(import_id,site_id,bay_id)
      );
      CREATE TABLE historical_sessions (
        import_id TEXT NOT NULL REFERENCES acn_imports(id), site_id TEXT NOT NULL, session_id TEXT NOT NULL,
        station_id TEXT, bay_id TEXT, connected_at TEXT NOT NULL, disconnected_at TEXT NOT NULL, delivered_kwh REAL NOT NULL,
        details TEXT NOT NULL, PRIMARY KEY(import_id,site_id,session_id),
        FOREIGN KEY(import_id,site_id,station_id) REFERENCES historical_stations(import_id,site_id,station_id),
        FOREIGN KEY(import_id,site_id,bay_id) REFERENCES historical_bays(import_id,site_id,bay_id)
      );
      CREATE INDEX historical_by_time ON historical_sessions(import_id,connected_at);
      CREATE TABLE simulated_stations (
        dataset_id TEXT NOT NULL REFERENCES datasets(id), station_id TEXT NOT NULL, PRIMARY KEY(dataset_id,station_id)
      );
      CREATE TABLE simulated_bays (
        dataset_id TEXT NOT NULL, station_id TEXT NOT NULL, bay_id TEXT NOT NULL, charger_id TEXT NOT NULL, rated_kw REAL CHECK(rated_kw>0),
        PRIMARY KEY(dataset_id,station_id,bay_id),
        FOREIGN KEY(dataset_id,station_id) REFERENCES simulated_stations(dataset_id,station_id)
      );
      CREATE TABLE simulated_sessions (
        dataset_id TEXT NOT NULL REFERENCES datasets(id), session_id TEXT NOT NULL, run_id TEXT,
        vehicle_id TEXT NOT NULL, station_id TEXT, bay_id TEXT, negotiation_id TEXT,
        arrived_at TEXT, started_at TEXT, completed_at TEXT, departed_at TEXT, interrupted_at TEXT,
        authorized INTEGER NOT NULL DEFAULT 0 CHECK(authorized IN (0,1)),
        delivered_kwh REAL NOT NULL DEFAULT 0 CHECK(delivered_kwh>=0),
        status TEXT NOT NULL CHECK(status IN ('arrived','assigned','charging','completed','departed','interrupted')),
        PRIMARY KEY(dataset_id,session_id),
        FOREIGN KEY(dataset_id,station_id,bay_id) REFERENCES simulated_bays(dataset_id,station_id,bay_id),
        FOREIGN KEY(dataset_id,negotiation_id) REFERENCES negotiations(dataset_id,id)
      );
      CREATE INDEX simulated_by_run ON simulated_sessions(dataset_id,run_id,status);
      CREATE TABLE ledger_entries (hash TEXT PRIMARY KEY, block TEXT NOT NULL);
      CREATE TABLE ledger_chain (
        position INTEGER PRIMARY KEY, hash TEXT NOT NULL REFERENCES ledger_entries(hash), override_block TEXT
      );
      CREATE TABLE energy_transactions (
        block_hash TEXT PRIMARY KEY REFERENCES ledger_entries(hash), dataset_id TEXT REFERENCES datasets(id),
        session_id TEXT, delivered_kwh REAL, timestamp TEXT NOT NULL,
        FOREIGN KEY(dataset_id,session_id) REFERENCES simulated_sessions(dataset_id,session_id),
        UNIQUE(dataset_id,session_id)
      );
      PRAGMA user_version=1;
    `));
  }

  transaction<T>(work: () => T): T {
    if (this.inTransaction) return work();
    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  activeId() {
    return this.db.prepare('SELECT dataset_id FROM active_dataset WHERE singleton=1').get()?.dataset_id as string | undefined;
  }

  activate(id: string) {
    this.db.prepare('INSERT INTO active_dataset VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET dataset_id=excluded.dataset_id').run(id);
  }

  listDatasets() {
    return this.db.prepare('SELECT id,name,content_hash FROM datasets ORDER BY rowid DESC').all();
  }

  saveDataset(snapshot: any, activate = true) {
    const { datasetId, datasetName, dataProvenance, nodes, partitions, playbackFrames: _frames,
      flRounds, globalWeights, globalBias, negotiations, ...metadata } = snapshot;
    const id = datasetId;
    const exists = Boolean(this.db.prepare('SELECT 1 FROM datasets WHERE id=?').get(id));
    this.db.prepare(`INSERT INTO datasets VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      name=excluded.name,content_hash=excluded.content_hash,provenance=excluded.provenance,metadata=excluded.metadata`)
      .run(id, datasetName, dataProvenance?.upload_sha256 ?? null, json(dataProvenance ?? null), json({ ...metadata, partitionOrder: partitions.map(([site]: [string]) => site), negotiationOrder: negotiations.map((decision: any) => decision.id) }));
    const putSite = this.db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)');
    const putPolicy = this.db.prepare('INSERT INTO policies VALUES(?,?,?) ON CONFLICT(dataset_id,site_id) DO UPDATE SET policy=excluded.policy');
    for (const [i, site] of nodes.entries()) {
      const { policy, ...details } = site;
      if (!exists) putSite.run(id, site.id, i, site.node_type, json(details));
      putPolicy.run(id, site.id, policy);
    }
    if (!exists) {
      const put = this.db.prepare('INSERT INTO observations VALUES(?,?,?,?,?)');
      for (const [site, rows] of partitions) {
        for (const row of rows) put.run(id, site, row.timestamp, row.kwh, row.node_type);
      }
    }
    for (const round of flRounds) this.saveRound(id, metadata.trainingRunId, round);
    if (flRounds.length) this.saveGlobal(id, metadata.trainingRunId, flRounds.at(-1).round_number, globalWeights, globalBias);
    for (const decision of negotiations) this.saveNegotiation(id, decision);
    if (activate) this.activate(id);
  }

  saveRound(id: string, run: string, round: any, updates: { site: string; w: number[]; b: number; samples: number }[] = []) {
    const inserted = this.db.prepare('INSERT OR IGNORE INTO fl_rounds VALUES(?,?,?,?,?)')
      .run(id, run, round.round_number, round.model_hash, json(round));
    if (!inserted.changes) return;
    const metrics = this.db.prepare('INSERT INTO forecasting_metrics VALUES(?,?,?,?,?,?,?,?)');
    for (const [site, values] of Object.entries<any>(round.per_node_error ?? {})) {
      metrics.run(id, run, round.round_number, site, values.mae, values.rmse, values.train_samples, values.test_samples);
    }
    const put = this.db.prepare('INSERT INTO local_model_updates VALUES(?,?,?,?,?,?,?)');
    for (const update of updates) put.run(id, run, round.round_number, update.site, json(update.w), update.b, update.samples);
  }

  saveGlobal(id: string, run: string, round: number, weights: number[], bias: number) {
    this.db.prepare('INSERT OR IGNORE INTO global_models VALUES(?,?,?,?,?)').run(id, run, round, json(weights), bias);
  }

  private saveNegotiation(id: string, decision: any) {
    const inserted = this.db.prepare('INSERT OR IGNORE INTO negotiations VALUES(?,?,?,?)')
      .run(id, decision.id, decision.timestamp, json(decision));
    if (!inserted.changes) return;
    const put = this.db.prepare('INSERT INTO charging_allocations VALUES(?,?,?,?,?)');
    for (const item of decision.schedule ?? []) {
      for (const [slot, kwh] of Object.entries<number>(item.allocations_kwh ?? {})) put.run(id, decision.id, item.node_id, slot, kwh);
    }
  }

  readDataset(id: string) {
    const dataset = this.db.prepare('SELECT * FROM datasets WHERE id=?').get(id);
    if (!dataset) return undefined;
    const { partitionOrder, negotiationOrder, ...metadata } = decode(dataset.metadata);
    const nodes = this.db.prepare(`SELECT s.metadata,p.policy FROM sites s JOIN policies p USING(dataset_id,site_id)
      WHERE s.dataset_id=? ORDER BY ordinal`).all(id).map((row) => ({ ...decode(row.metadata), policy: row.policy }));
    const partitions = new Map<string, any[]>(nodes.map((node) => [node.id, []]));
    const frames = new Map<string, Record<string, number>>();
    for (const row of this.db.prepare('SELECT * FROM observations WHERE dataset_id=? ORDER BY timestamp,site_id').iterate(id)) {
      const timestamp = String(row.timestamp);
      const site = String(row.site_id);
      partitions.get(site)!.push({ timestamp, kwh: Number(row.kwh), node_type: row.category });
      if (!frames.has(timestamp)) frames.set(timestamp, Object.create(null));
      frames.get(timestamp)![site] = Number(row.kwh);
    }
    const flRounds = this.db.prepare('SELECT details FROM fl_rounds WHERE dataset_id=? AND run_id=? ORDER BY round_number')
      .all(id, metadata.trainingRunId).map((row) => decode(row.details));
    const model = this.db.prepare('SELECT weights,bias FROM global_models WHERE dataset_id=? AND run_id=? ORDER BY round_number DESC LIMIT 1')
      .get(id, metadata.trainingRunId);
    const decisions = new Map(this.db.prepare('SELECT id,details FROM negotiations WHERE dataset_id=?').all(id)
      .map((row) => [row.id, decode(row.details)]));
    return { ...metadata, datasetId: id, datasetName: dataset.name, dataProvenance: decode(dataset.provenance),
      nodes, partitions: partitionOrder.map((site: string) => [site, partitions.get(site)]), playbackFrames: [...frames].map(([timestamp, loads]) => ({ timestamp, loads })),
      flRounds, globalWeights: model ? decode(model.weights) : Array(17).fill(0), globalBias: model?.bias ?? 0,
      negotiations: negotiationOrder.map((key: string) => decisions.get(key)),
    };
  }

  saveAcn(record: any) {
    const { sessions, ...metadata } = record;
    this.db.prepare('INSERT INTO acn_imports VALUES(?,?,?)').run(record.import_id, record.imported_at, json(metadata));
    const putStation = this.db.prepare('INSERT OR IGNORE INTO historical_stations VALUES(?,?,?)');
    const putBay = this.db.prepare('INSERT OR IGNORE INTO historical_bays VALUES(?,?,?)');
    const putSession = this.db.prepare('INSERT INTO historical_sessions VALUES(?,?,?,?,?,?,?,?,?)');
    for (const item of sessions) {
      const site = item.site_id ?? '';
      if (item.station_id) putStation.run(record.import_id, site, item.station_id);
      if (item.space_id) putBay.run(record.import_id, site, item.space_id);
      putSession.run(record.import_id, site, item.session_id, item.station_id ?? null, item.space_id ?? null,
        item.connected_at, item.disconnected_at, item.delivered_kwh, json(item));
    }
  }

  listAcn() {
    return this.db.prepare('SELECT metadata FROM acn_imports ORDER BY imported_at DESC').all().map((row) => decode(row.metadata));
  }

  readAcn(id: string) {
    const record = this.db.prepare('SELECT metadata FROM acn_imports WHERE id=?').get(id);
    if (!record) return undefined;
    return { ...decode(record.metadata), sessions: this.db.prepare('SELECT details FROM historical_sessions WHERE import_id=? ORDER BY rowid')
      .all(id).map((row) => decode(row.details)) };
  }

  saveBlock(position: number, block: any) {
    const original = json(block);
    this.db.prepare('INSERT OR IGNORE INTO ledger_entries VALUES(?,?)').run(block.hash, original);
    const stored = this.db.prepare('SELECT block FROM ledger_entries WHERE hash=?').get(block.hash)!.block;
    this.db.prepare(`INSERT INTO ledger_chain VALUES(?,?,?) ON CONFLICT(position) DO UPDATE SET
      hash=excluded.hash,override_block=excluded.override_block`)
      .run(position, block.hash, stored === original ? null : original);
  }

  replaceChain(blocks: any[]) {
    this.db.prepare('DELETE FROM ledger_chain').run();
    for (const [index, block] of blocks.entries()) this.saveBlock(index, block);
  }

  readChain() {
    return this.db.prepare(`SELECT COALESCE(c.override_block,e.block) AS block FROM ledger_chain c
      JOIN ledger_entries e USING(hash) ORDER BY c.position`).all().map((row) => decode(row.block));
  }

  session(dataset: string, id: string) {
    return this.db.prepare('SELECT * FROM simulated_sessions WHERE dataset_id=? AND session_id=?').get(dataset, id);
  }

  interrupt(dataset?: string, run?: string) {
    this.db.prepare(`UPDATE simulated_sessions SET status='interrupted',interrupted_at=? WHERE status IN ('arrived','assigned','charging')
      AND (? IS NULL OR dataset_id=?) AND (? IS NULL OR run_id=?)`)
      .run(new Date().toISOString(), dataset ?? null, dataset ?? null, run ?? null, run ?? null);
  }

  updateSession(dataset: string, id: string, input: any) {
    const existing = this.session(dataset, id);
    if (existing?.status === 'departed' || existing?.status === 'interrupted' ||
        (existing?.status === 'completed' && input.status !== 'departed')) return existing;
    const ranks = ['arrived', 'assigned', 'charging', 'completed', 'departed'];
    if (existing && ranks.indexOf(input.status) < ranks.indexOf(String(existing.status))) return existing;
    const station = input.station_id || existing?.station_id || null;
    const bay = input.bay_id || existing?.bay_id || null;
    if (station) this.db.prepare('INSERT OR IGNORE INTO simulated_stations VALUES(?,?)').run(dataset, station);
    if (station && bay) this.db.prepare(`INSERT INTO simulated_bays VALUES(?,?,?,?,?) ON CONFLICT(dataset_id,station_id,bay_id)
      DO UPDATE SET rated_kw=COALESCE(excluded.rated_kw,simulated_bays.rated_kw)`)
      .run(dataset, station, bay, input.charger_id ?? bay, input.rated_kw ?? null);
    this.db.prepare(`INSERT INTO simulated_sessions
      (dataset_id,session_id,run_id,vehicle_id,station_id,bay_id,negotiation_id,arrived_at,started_at,
      completed_at,departed_at,authorized,delivered_kwh,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(dataset_id,session_id) DO UPDATE SET station_id=excluded.station_id,bay_id=excluded.bay_id,
      negotiation_id=excluded.negotiation_id,arrived_at=excluded.arrived_at,started_at=excluded.started_at,
      completed_at=excluded.completed_at,departed_at=excluded.departed_at,authorized=excluded.authorized,
      delivered_kwh=excluded.delivered_kwh,status=excluded.status`)
      .run(dataset, id, input.run_id ?? existing?.run_id ?? null, input.vehicle_id, station, bay,
        input.negotiation_id || existing?.negotiation_id || null,
        existing?.arrived_at ?? (input.status === 'arrived' ? input.timestamp : null),
        existing?.started_at ?? (input.status === 'charging' ? input.timestamp : null),
        existing?.completed_at ?? (input.status === 'completed' ? input.timestamp : null),
        existing?.departed_at ?? (input.status === 'departed' ? input.timestamp : null),
        input.negotiation_id || existing?.authorized ? 1 : 0,
        Math.max(Number(existing?.delivered_kwh ?? 0), Number(input.delivered_kwh ?? 0)), input.status);
    return this.session(dataset, id);
  }

  transactionBlock(dataset: string, session: string) {
    const row = this.db.prepare(`SELECT e.block FROM energy_transactions t JOIN ledger_entries e ON e.hash=t.block_hash
      WHERE t.dataset_id=? AND t.session_id=?`).get(dataset, session);
    return row ? decode(row.block) : undefined;
  }

  addEnergyTransaction(block: any, dataset: string | null, session: string | null) {
    this.db.prepare('INSERT INTO energy_transactions VALUES(?,?,?,?,?)')
      .run(block.hash, dataset, session, block.payload.delivered_kwh ?? block.payload.energy_kwh ?? null, block.timestamp);
  }

  migrateLegacy(ledgerPath: string, datasets: string) {
    if (this.db.prepare("SELECT 1 FROM store_meta WHERE key='json_migration'").get()) return;
    const names = fs.existsSync(datasets) ? fs.readdirSync(datasets).filter((name) =>
      name === 'active.json' || UUID.test(name.replace(/^acn-/, '').replace(/\.json$/, '')) && name.endsWith('.json')) : [];
    const hasLedger = fs.existsSync(ledgerPath);
    const backup = hasLedger || names.length ? fs.mkdtempSync(ledgerPath + '.backup-') : null;
    if (backup) {
      if (hasLedger) fs.copyFileSync(ledgerPath, path.join(backup, 'ledger.json'), fs.constants.COPYFILE_EXCL);
      for (const name of names) fs.copyFileSync(path.join(datasets, name), path.join(backup, name), fs.constants.COPYFILE_EXCL);
    }
    const load = (name: string) => decode(fs.readFileSync(path.join(backup!, name), 'utf8'));
    return this.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM store_meta WHERE key='json_migration'").get()) return;
      const report = { backup, datasets: 0, sites: 0, observations: 0, rounds: 0, negotiations: 0, historicalSessions: 0, blocks: 0 };
      for (const name of names.filter((name) => name !== 'active.json' && !name.startsWith('acn-'))) {
        const original = load(name);
        if (original.version !== 1 || original.datasetId + '.json' !== name) throw new Error('Invalid legacy dataset: ' + name);
        const converted = { ...original, trainingRunId: original.trainingRunId ?? 'legacy' };
        this.saveDataset(converted, false);
        const restored = this.readDataset(original.datasetId);
        // Canonicalize object ordering only; every stored number and timestamp remains unchanged.
        if (!isDeepStrictEqual(decode(json(restored)), decode(json(converted)))) throw new Error('Migrated dataset differs: ' + name);
        report.datasets++;
        report.sites += original.nodes.length;
        report.observations += original.partitions.reduce((sum: number, [, rows]: any) => sum + rows.length, 0);
        report.rounds += original.flRounds.length;
        report.negotiations += original.negotiations.length;
      }
      for (const name of names.filter((name) => name.startsWith('acn-'))) {
        const original = load(name);
        this.saveAcn(original);
        if (!isDeepStrictEqual(this.readAcn(original.import_id), original)) throw new Error('Migrated ACN import differs: ' + name);
        report.historicalSessions += original.sessions.length;
      }
      if (names.includes('active.json')) this.activate(load('active.json').dataset_id);
      if (hasLedger) {
        const raw = fs.readFileSync(path.join(backup!, 'ledger.json'), 'utf8');
        const blocks = raw.trim() ? decode(raw) : [];
        if (!Array.isArray(blocks)) throw new Error('Legacy ledger must be a block array.');
        this.replaceChain(blocks);
        if (!isDeepStrictEqual(this.readChain(), blocks)) throw new Error('Migrated ledger differs from original.');
        report.blocks = blocks.length;
        for (const block of blocks.filter((block: any) => block.type === 'ENERGY_TRANSACTION' && block.payload.event_type === 'CHARGING_SESSION_COMPLETED')) {
          const p = block.payload;
          const dataset = this.db.prepare('SELECT id FROM datasets WHERE id=?').get(p.dataset_id ?? '') ? p.dataset_id : null;
          const session = dataset && p.session_id ? String(p.session_id) : null;
          if (dataset && session) {
            if (this.transactionBlock(dataset, session)) continue;
            const negotiation = p.negotiation_id && this.db.prepare('SELECT 1 FROM negotiations WHERE dataset_id=? AND id=?').get(dataset, p.negotiation_id);
            this.updateSession(dataset, session, { ...p, status: 'completed', timestamp: p.simulated_timestamp || block.timestamp,
              negotiation_id: negotiation ? p.negotiation_id : null });
          }
          this.addEnergyTransaction(block, dataset, session);
        }
      }
      this.db.prepare("INSERT INTO store_meta VALUES('json_migration',?)").run(json(report));
      return report;
    });
  }
}
