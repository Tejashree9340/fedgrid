# FedGrid Agents

[Open the live FedGrid application](https://fedgrid-agents-omega.vercel.app/) · [Live Grid](https://fedgrid-agents-omega.vercel.app/simulation) · [Datasets](https://fedgrid-agents-omega.vercel.app/upload) · [Control Centre](https://fedgrid-agents-omega.vercel.app/admin)

FedGrid Agents is a research and demonstration platform for data-driven energy forecasting, grid coordination, and simulated EV charging. EV Connect reservations and ChargePass entries are for simulated charging bays.

This root project combines the React application and Express API on one origin. The nested [Docker implementation](fedgrid-agents/README.md) has its own frontend, FastAPI service and Java ledger. The root app runs independently of it.

## Technology stack

| Area | Technology and purpose |
| --- | --- |
| Interface | React 19, React Router, Vite, Tailwind CSS, Lucide and Recharts power the workspaces, dashboards and charts. |
| 3D and maps | Three.js, React Three Fiber, Drei, GLB assets and GSAP render the opening cinematic and interactive charging environments. MapLibre GL renders the Bengaluru directory with OpenStreetMap-derived data. |
| API and storage | Node.js 24, TypeScript, Express, Multer and native `node:sqlite` handle uploads, persistent datasets, models, accounts, bookings and ledger records. Docker packages the full runtime. |
| Authentication | Google OAuth with PKCE and Firebase Authentication verify Google identities. FedGrid issues its own session cookie and checks administrator and operator access on the server. |
| Machine learning | A custom linear demand forecaster trains locally per site. Sample-weighted FedAvg aggregates local weights and bias. Chronological holdouts provide MAE and RMSE, and model versions are persisted. |
| Agent coordination | Deterministic scheduling applies cost, renewable energy and battery policies within grid, charger and energy constraints. Optional Gemini 2.5 Flash generates explanations when configured. Allocation and validation run without Gemini. |
| EV booking and audit | SQLite transactions protect booking state and bay allocation. ChargePass uses QR codes for simulated entry and a backend worker advances charging sessions. The research and charging ledger is a centralized SHA-256 hash chain. |
| Deployment | Vercel serves the built frontend. Same-origin `/api/*` requests are forwarded over HTTPS through Tailscale Funnel to the persistent Express backend. Firebase provides Google sign-in on its Spark plan. |

## Live deployment

The public deployment depends on the backend computer, Tailscale and the FedGrid process staying online. SQLite lives on the backend computer. Vercel serves static build files and does not store application records.

To reproduce the deployment, build with `npm run build`, publish only the `dist` output to Vercel, and configure `/api/:path*` as the first rewrite to `<funnel-origin>/api/:path*`. Use `/index.html` as the fallback for frontend routes. Run the Express backend on a dedicated loopback port and point Funnel at that port. Set `FEDGRID_PUBLIC_DEPLOYMENT=1` and use a persistent `FEDGRID_DB_PATH`.

Set Google and Firebase credentials on the backend using the names in [.env.example](.env.example). Authorize the production hostname in Firebase and register the exact callback `https://fedgrid-agents-omega.vercel.app/api/ev/auth/google/callback` on the Google OAuth client. Keep secrets and SQLite files outside the Vercel artifact and Git. Administrator access is assigned on the server.

The live verification covered Google administrator sign-in, loading the bundled `sample_energy.csv` through Datasets, and opening the generated Live Grid. The demo contains 1,488 observations across seven sites.

## Run locally

Use Node.js 24 and npm. Run these commands in the root project.

```powershell
npm ci
npm run dev
```

Open [FedGrid Agents](http://127.0.0.1:3000/) and check [API health](http://127.0.0.1:3000/api/health). The bundled sample loads at startup. The deterministic coordinator runs without a key. To try Gemini explanation text, put a real `GEMINI_API_KEY` in a root `.env` file. The deterministic scheduler owns allocation and validation in both modes.

For a production build, run `npm run build`, set `NODE_ENV=production`, then run `npm start`. The server defaults to loopback. `HOST` and `PORT` override the bind address and port.

## Dataset and units

Use `node_id,timestamp,kwh,node_type` or map the equivalent columns in Datasets. Timestamps represent hourly UTC intervals. Zone-less ISO timestamps are interpreted as UTC, and power in kW should be converted to energy per interval before upload. The importer skips blank and negative readings, duplicate site timestamps and inconsistent site types. A valid sub-hour timestamp is rejected so a sub-hour reading cannot silently be treated as a full hour.

The city uses measured building demand and a derived planning limit of 115% of observed aggregate peak, with a 120 kW minimum. The EV scenario uses synthetic vehicles. Dispatch subtracts each hour’s historical peak building demand from the grid limit, then applies any supplied live headroom cap. Dispatch reports kWh per one-hour slot, while live charger and grid load use kW. Each simulated vehicle integrates delivered kWh over its simulated charging time.

The root runtime uses the native SQLite module in Node.js 24. The active simulation remains in the browser, while datasets, training state, schedules, charging checkpoints and the ledger persist in SQLite. Model update blocks hold hashes and metrics. The chain provides a local audit and tamper-detection demonstration.

### Original research files

The Datasets page detects the original OPSD hourly household CSV, UCI Electricity Load Diagrams semicolon TXT or complete ZIP, and Caltech ACN session JSON. Energy imports offer a UTC date window of up to 90 days and up to 15 sites. Use Preview selection to see validation for a new window before importing. Standard hourly CSV mapping is still available.

- OPSD grid-import columns become hourly site observations by differencing cumulative registers. Gaps and decreasing readings are skipped. Residential meters map to the residential asset and other meters use the generic asset. Solar and equipment feeds are outside the site load import.
- UCI clients use the generic category. Four valid quarter-hour readings are integrated into one hourly observation after converting Lisbon time to UTC. Transition days with padded or merged values are excluded. A ZIP must include the complete directory and an intact UCI data member. The uploader limits files to 720 MiB and validates the expanded member size and CRC.
- ACN saves session observations and any measured current samples separately from the active energy dataset. No hourly consumption, battery capacity, or state of charge is inferred. Retrieve saved imports through GET /api/dataset/charging-imports and GET /api/dataset/charging-imports/:id.

Run the research import checks with 'node scripts/verify-research-import.mjs'. With a complete official UCI archive, pass its path as the first argument to additionally test the original full archive. Local research fixtures are listed in TECHNICAL_AUDIT.md.

### Dataset-driven city and verification

Each unique valid site gets a typed building on its own generated parcel. The two streets extend to meet the generated lots. Coordinates, when supplied, guide site ordering on the streets. The data-only view contains no charging plaza. Simulated EV mode uses an explicitly configurable shared plaza with one to eight bays and a per-bay power rating. A normalized upload with provided charger counts can seed the bay count up to eight. Site-level counts remain scheduling inputs.

Uploads with the bundled sample filename open in Simulated EV Scenario mode. Other uploads open in Data-Driven Only mode so the recorded demand stands on its own. Enable the synthetic EV scenario explicitly to model additional charging headroom. The importer cannot infer whether the building readings include EV demand. Gaps remain visible in the analysis counts and are excluded from training windows that need three contiguous prior readings.

An upload activates a new dataset ID and retains earlier datasets and ledger records. Reopen an earlier run from Saved datasets on the Datasets page. Repeated uploads have separate run IDs and matching content hashes. A process restart restores the active dataset, policies, global model, round metrics, decisions and ledger. The app starts with the bundled sample if there is no active snapshot.

Run the isolated integration checks from the root:

```powershell
node scripts/verify-live-grid.mjs
npm run lint
npm run build
```

The integration script starts the root Express API on a loopback ephemeral port, uses a temporary ledger, restarts the server to check persistence, and applies deliberate tampering only to that temporary chain.

### Live charging and historical replay

In Live Grid, enable **Simulated EV Scenario**, run **Negotiate**, and use **Next authorized slot** to seek to a later approved hour. Charging pauses for unapproved hours, depleted hourly budgets, or insufficient grid power. The hourly allocation is enforced across the shared simulated fleet. Per-site allocations are not individual vehicle assignments. Each completion has a run-scoped session ID in the simulated ledger, so retrying the same completion returns the original block.

Choose **ACN replay** in Live Grid to open a saved charging import. Bays represent recorded parking spaces, with station identifiers as a fallback. Their geographic layout and vehicle approach/departure movements are illustrative. The replay clock and session totals use recorded observations. Available current samples are shown in amperes. Replay never turns those samples into inferred energy or logs historical sessions as new transactions.

Run the charging and layout checks with 'node scripts/verify-charging-integration.mjs'.

## SQLite storage

The default SQLite database is 'data/fedgrid.sqlite'. Set 'FEDGRID_DB_PATH' to override it. When 'LEDGER_PATH' is explicitly set and no database override is given, the database path is the ledger path followed by '.sqlite'. The legacy ledger and its '.datasets' directory are migration inputs only. On the first run, the importer backs them up to an adjacent '.backup-*' directory, imports and compares their records in one transaction, and preserves historical block hashes. The originals stay in place. If legacy storage exists at a different path, select it explicitly before the first start of the target database.

Data is scoped to dataset IDs. SQLite foreign keys link sites and hourly observations, policies, federated rounds and metrics, local updates, global versions, negotiations and allocations. Imported ACN sessions have their own station and bay inventories. Simulated sessions have a separate lifecycle, with completion and its ledger record written in the same transaction. Browser teardown, dataset switches and backend startup interrupt unfinished runs. Energy is checkpointed when a session crosses a whole kWh, so an abrupt interruption may leave an unrecorded fraction. Interrupted runs never resume automatically. Completed sessions are retained and a retry returns the existing block.

Run the SQLite rollback and recovery checks with 'node scripts/verify-sqlite-persistence.mjs'. Use a separate database/ledger for deliberate tamper tests. Legacy snapshots retain their last global weights and all saved round metrics. Earlier global vectors and transient local updates absent from those snapshots cannot be reconstructed.

## Judge demo

Start the server with a disposable ledger before rehearsing the tamper step. This setting uses a separate sibling SQLite file.

```powershell
$env:LEDGER_PATH = 'data/judge-demo-chain.json'
npm run dev
```

1. Open `/?intro=1`. The real-time introduction follows a driver from arrival through charging and the title reveal. Replay the sequence or enter Live Grid from the preview.
2. Open **Datasets** and show the sample's 1,488 hourly readings across seven sites, demand statistics and generated environment.
3. On **Live Grid**, follow a vehicle from approach or queue to a numbered bay. Inspect charger power, delivered energy and state of charge. Let a session complete to generate an audit event.
4. Run two rounds on **Federated Learning**. Show participating sites, holdout errors, and the hashes attached to the first two model versions of a fresh session.
5. Change one site's policy. Run **Coordination** and compare requested, allocated and deferred energy. Show hourly slot totals and the capacity validation.
6. On **Live Grid**, run **Negotiate** to apply the coordinated hourly ceiling to the charging plaza. Playback pauses EV power in hours with no allocation.
7. Open **Ledger** and verify the chain. Tamper with a model or decision block in the disposable ledger. Verify again and point out the first invalid block, then reset the disposable chain.

## Rehearsal results

The sample validated 1,488 rows and seven sites. The two-round FedAvg run produced distinct model hashes and 11.17 kWh holdout MAE in round two. The centralized and local-only baselines were 9.04 and 9.53 kWh. A constrained dispatch with 10.16 kW of headroom peaked at 10.1 kWh in a one-hour slot. The rehearsal verified ledger restart persistence, deliberate tamper detection after restart, and reset. The simulated fleet exercised all eight lifecycle states.

`npm run lint` and `npm run build` check the application. Vite reports a large lazy-loaded 3D chunk.

## Visual assets

The opening preview uses a real-time 3D scene, a GSAP driving and camera timeline, and synthesized vehicle audio. The existing six-second drive and park lead into the animated driver exit, charging interaction, stylized electrical gag and title. Original reference images are kept in `design-references/intro` outside the public web directory.

- Car Kit, City Kit (Commercial), and City Kit (Suburban) by Kenney, CC0. [Car Kit](https://kenney.nl/assets/car-kit) · [Commercial](https://kenney.nl/assets/city-kit-commercial) · [Suburban](https://kenney.nl/assets/city-kit-suburban)
- EV Hatchback and DC Fast Charger by vinish.dev, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The hatchback has a runtime paint treatment. The live-grid charger is scaled and rendered with a simulated status overlay. [Model collection](https://vinish.dev/free-3d-models/electric-cars-and-chargers)
- Casual Female by Quaternius, CC0, from the Ultimate Animated Character Pack. The live-grid pedestrians use the rigged model. [Original pack](https://quaternius.com/packs/ultimatedanimatedcharacter.html) · [GLB distribution](https://app.cinevva.com/guides/free-character-animations-rigging)

- Male Casual by Quaternius, CC0 1.0, from the Animated Men Pack. [Original pack](https://quaternius.com/packs/animatedmen.html) · [GLB conversion](https://huggingface.co/datasets/codepawl/quaternius-glb)

## Firebase-backed Google sign-in

1. In the approved Firebase project, open **Authentication → Sign-in method**, enable **Google**, and select a project support email. Add the hostname serving FedGrid under **Authentication → Settings → Authorized domains**, including `localhost` for local testing.
2. In the Google Cloud project backing that Firebase project, use the Google **Web application** OAuth client associated with the Firebase Google provider. Register the exact FedGrid callback as an authorized redirect URI. For local port 3027, register `http://localhost:3027/api/ev/auth/google/callback` and open the app at `http://localhost:3027/ev`. Keep the hostname consistent so the browser returns the sign-in cookie. If the consent screen is in Testing, add the intended Google accounts as test users.
3. Set the following values in private server configuration and restart FedGrid after approval.

   - `FEDGRID_GOOGLE_AUTH_MODE=firebase`
   - `FEDGRID_FIREBASE_API_KEY` from the Firebase project's Web API configuration
   - `FEDGRID_GOOGLE_CLIENT_ID` and `FEDGRID_GOOGLE_CLIENT_SECRET` from that Google Web OAuth client
   - `FEDGRID_GOOGLE_REDIRECT_URI` matching the registered callback exactly

FedGrid uses Firebase's Identity Toolkit API for Google identity verification and issues its own sessions. Existing Google-linked accounts keep their records. New Google identities typically create customer accounts. To link an existing administrator, configure `FEDGRID_EV_ADMIN_EMAIL` and `FEDGRID_EV_FIREBASE_LINK_ADMIN_EMAIL` to the same approved address. Linking requires a verified Firebase-backed Google sign-in and an existing administrator record. For a fresh deployment, `FEDGRID_EV_FIREBASE_SUPER_ADMIN_EMAIL` can designate the single verified Google identity eligible to bootstrap Super Admin. Existing installations can retain direct Google OAuth with `FEDGRID_GOOGLE_AUTH_MODE=direct`.

[Firebase Google provider setup](https://firebase.google.com/docs/auth/web/google-signin) · [Firebase Auth REST API](https://firebase.google.com/docs/reference/rest/auth#section-sign-in-with-oauth-credential)
