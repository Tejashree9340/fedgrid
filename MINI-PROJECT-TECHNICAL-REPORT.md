# FedGrid Agents — mini-project technical report

## Abstract

FedGrid Agents is a full-stack EV charging and energy coordination simulator. It imports electricity-demand or historical charging data, renders sites in 3D, trains building-demand models, allocates simulated charging under grid constraints, and records important events in a tamper-evident ledger. The customer portal adds vehicle registration, reservations and QR-controlled entry. This is a simulation and research application. The imported Bengaluru locations and source-labelled access information do not establish actual charger availability or create real reservations.

## Which version runs?

The deployed entry point is the **root** Node.js 24 application. `Dockerfile` builds the React frontend with Vite and runs `docker-start.mjs` followed by `server.ts`. The startup wrapper initializes permissions on Railway’s mounted storage and drops privileges before opening SQLite. Express serves the built frontend and same-origin REST API. `fedgrid-agents/` is a separate, earlier FastAPI / Spring Boot / React implementation. Its Docker Compose services are not part of the root Railway runtime. Its sample CSV is still used by the root app.

## Technology stack

| Layer | Technology and purpose |
|---|---|
| Frontend | React 19, JSX/TypeScript, React Router, React context, Vite, CSS/Tailwind tooling, Lucide icons, Recharts charts. Motion and Axios are package dependencies. |
| 3D and cinematic | Three.js, React Three Fiber and Drei for WebGL scenes and cameras. GSAP for intro timing and transitions. GLB files for geometry, materials and skeletal assets. Web Audio and procedural sound code for the intro. |
| GIS | MapLibre GL JS with GeoJSON clustering; OpenStreetMap geometry, cached regional basemap and optional OpenFreeMap tiles. ODbL directory derived from listed open sources, including EV Charge India. |
| Backend | Node.js and Express 4, TypeScript, Multer uploads, dotenv, native fetch, native Node cryptography and compression. |
| Storage | Native `node:sqlite`, SQLite WAL, foreign keys, transactional writes, dataset IDs and indexes. Production SQLite lives on the Railway volume at `/storage/fedgrid.sqlite`. |
| ML | Custom L2-regularized linear regression and sample-weighted FedAvg in the root TypeScript server. No Python training service is needed to run this version. |
| Generative AI | Optional Google Gemini through `@google/genai`. It writes a negotiation explanation after the deterministic solver finishes. |
| Identity and access | Local email/password and sessions, optional Google OAuth 2.0 / OpenID Connect with PKCE, optional Firebase Auth REST verification, and database-backed authorization. |
| QR | `qrcode` generates booking passes. `jsQR` decodes webcam frames or images. The server validates the resulting token and operator station permissions. |
| Deployment and tests | Docker multi-stage build, GitHub, Railway HTTPS and mounted storage. Node integration scripts and Playwright Chromium browser tests. |

## Machine learning, agentic AI and generative AI

| Question | Answer |
|---|---|
| Is there real machine learning? | Yes. The root application fits numerical weights and a bias to predict the next hour of energy consumption. |
| Is it federated learning? | Yes, by simulated federation. Site partitions perform separate local updates in the same backend process. FedAvg aggregates the updates by sample count. There is no deployment across independent physical devices and no differential privacy or secure aggregation layer. |
| Is there agentic AI? | The project uses **rule-based multi-agent coordination**. Each site has a policy and generates a bid. A coordinator schedules bids and validates constraints. This is a bounded agent simulation. There is no autonomous LLM agent, tool-use loop or agent framework. |
| Is there an LLM or generative AI? | Yes, optionally. The root model defaults to `gemini-2.5-flash` and can be changed via `GEMINI_MODEL`. It generates a human-readable rationale, not the forecast, schedule, authorization or ledger result. |
| Are Firebase or the map AI? | No. Firebase verifies identity, MapLibre renders geospatial data, and the 3D scenes use procedural geometry and supplied assets. |

### Forecasting algorithm

**Input:** Hourly site energy in kWh. A valid example uses three contiguous previous hourly observations. The target is the next hourly site observation. For a one-hour interval, kWh divided by one hour gives average kW.

**17 input features:** Previous-hour normalized energy, normalized mean of the previous three hours, sine and cosine of UTC hour, weekend indicator, and 12 category interaction features. Each of apartment, office, mall and charging station contributes three interactions with sine, cosine and weekend. Other categories leave all 12 interaction features zero.

**18 learned parameters:** 17 feature weights plus one bias. The model predicts `ŷ = w·x + b` in normalized units and transforms back to kWh, clipping a negative prediction to zero. Per-site normalization uses training history, with standard deviation floored at 1.0. Evaluation uses a chronological holdout of about 22%, with small-sample safeguards.

**Training:** Full-batch gradient descent on squared error with L2 weight shrinkage. The root code uses L2 coefficient **0.02**, initial zero weights/bias for a fresh model, default **8 epochs** per federated round and default learning rate **0.08**. Accepted epochs are **1–100** and learning rate is **(0,1]**. The intercept is not L2-penalized.

**FedAvg:** Start local models from the current global parameters. For site i with nᵢ training examples, train its local model, then calculate `global = Σ(nᵢ × localᵢ) / Σnᵢ`, independently for every weight and the bias. The server persists per-site updates, global versions, round metadata and metrics. Root baseline evaluation includes persistence, local-only and pooled centralized training.

The multi-round endpoint defaults to **5 rounds** and accepts **1–30**. See `demandFeatures`, `buildNodeDataset`, `trainLocalGd`, `evaluateModel` and `executeFlRound` in `server.ts`, and `aggregateFedAvg` in `src/fedAvg.ts`.

**Metrics:** MAE is the mean absolute prediction error. RMSE is the square root of mean squared prediction error. Research rounds compute held-out metrics per site and summarize across sites. The Comparison Lab also evaluates aggregate demand forecasts over shared holdout hours. Live inference requires a trained model and three contiguous observations at the forecast origin. Booking uses a mapped site’s prediction only when the dataset and requested hour match; otherwise it uses explicitly synthetic demand.

### Agent policies and allocation

A site sends its site ID, building type, policy, requested energy, preferred slots, battery discharge offer, FL participation flag, priority and reason. Rules are heuristics:

| Policy | Priority | Preferred hours | Request / battery rule |
|---|---:|---|---|
| Cost first | 0.78 | 02:00, 03:00, target hour | Baseline request; offers 35% of available battery budget. |
| Green first | 0.88 | 12:00, 13:00, target hour | 92% of baseline; offers 25% of battery budget. Midday is a proxy, not measured solar output. |
| Battery preserving | 0.68 | Target, following hour, 04:00 | 55% of baseline; offers 5% of budget capped at 6 kWh; FL flag requires at least 120 samples. |

Base request is the smaller of `chargers × 7.2` and `max(12, average hourly energy × 0.55)`. Initial battery budget uses `capacity × battery level × 0.45`. The coordinator sorts by descending priority with a site-ID tie-break, computes per-slot grid headroom, tries preferred then alternative slots, and allocates feasible quantities greedily. A constraint check evaluates the deterministic result. This is not a proof of global optimality. The reported battery offers are simulation outputs.

**Gemini parameters:** Server requires a real `GEMINI_API_KEY` and the request must prefer Gemini. The prompt includes target hour, effective grid capacity, bids and resolved totals. Output is requested as JSON with an `explanation` string. No explicit temperature, top-p or maximum output tokens are set in the root code. When absent or unsuccessful, the deterministic explanation is used. Configuring Firebase Google sign-in does not configure Gemini. The older Python version has separate settings, including an explicit temperature of 0.2.

## Algorithms by feature

| Feature | Implementation |
|---|---|
| CSV ingestion | Parse headers, suggest mappings, validate timestamps and nonnegative consumption, reject/report invalid records, normalize site categories and partition by site. |
| OPSD | Difference cumulative grid-import readings for contiguous hourly observations. Skip missing values and decreasing registers; avoid deriving load across gaps. |
| UCI | Parse semicolon TXT or complete ZIP; support decimal comma; integrate four quarter-hour kW readings into hourly kWh. Handle Lisbon-to-UTC conversion and transition-day ambiguity. ZIP parser checks member, size and CRC-32. |
| ACN | Parse historical session JSON, preserve station, bay, dates, delivered kWh and optional current measurements; store/replay separately from building demand. |
| Grid and scene layout | Derive load summaries and nominal capacity from observed aggregate peak (minimum 120, otherwise peak × 1.15). Use supplied coordinates where supported and deterministic layout/geometry generation for display. |
| Bengaluru discovery | Filter by name/locality, category, connector, access and power; use MapLibre zoom clustering; deduplicate and normalize source records; keep last valid snapshot in SQLite. Use sourced footprints/roads where available. Show inferred layouts and unverified arrival guidance explicitly. |
| Booking | Evaluate vehicle ownership, station state, connectors, battery headroom, bay/vehicle time overlap and hourly grid headroom. Automatic choice tests compatible bays in power order, then returns a feasible option or checks later times. SQLite transactions prevent simultaneous claims. |
| Booking parameters | CCS2 uses 75% of the lower of vehicle/bay rated power; the other supported connector uses the lower rating directly. The system models 90% charging efficiency, a 5 kW grid margin, a 20-second entry/parking allowance, a 60-second departure buffer and an 08:00–22:00 IST simulated operating window. |
| QR and lifecycle | Generate opaque random tokens, store a hash, verify authorization and booking window, redeem once. The worker advances gate-authorized reservations through arrival, parking, charging, completion and departure. Unredeemed reservations may become no-shows. Simulation records energy and updates battery, then releases the bay. |
| Live Grid simulation | Discrete updates of a vehicle state machine with seeded or configured arrivals, waiting queues, occupied bays, charging power caps, travel paths and completion events. Historical ACN and traffic replay are separate from new bookings. |
| Comparison Lab | One seeded arrival workload for four methods: conventional first-come-first-served, capacity-aware, local forecast and FedAvg forecast. Uses a linear congruential random generator, per-minute stepping and actual headroom to bound EV power. Local training uses 36 epochs; FedAvg uses six rounds of six local epochs, both at learning rate 0.08. Uses up to 24 shared contiguous holdout hours. Reports delivery, wait, queue, peak demand, utilization, cost, completion, MAE, RMSE and Jain fairness. |
| Ledger | Genesis block, authorized validator identifiers, canonical JSON ordering, SHA-256 hashes and previous-hash references. Verification recomputes integrity and linkage. Research model updates, negotiation decisions and simulated energy transactions can be recorded. This is a centralized tamper-evident hash chain. There is no distributed consensus protocol or cryptocurrency. |
| Authorization | Scrypt for local password storage, random session credentials with hashed storage, expiry and HttpOnly cookies, one-time OAuth state/PKCE, verified provider identity, optional Firebase assertion, role/station checks and scoped Super Admin bootstrap. Public mode restricts research APIs and disables demo ledger mutation routes. |

## Database and evidence

- Core SQLite groups include datasets, sites, observations and policies; FL rounds, local model updates, global models and metrics; negotiations and allocations; historical and simulated charging tables; ledger and energy transactions.
- EV tables cover accounts, sessions, Google links, vehicles, stations, bays, bookings, event history, QR passes, forecasts and demand provenance, station access grants and administrative audit.
- Local regression evidence includes weighted FedAvg, input validation, replay, queue/power limits, competing reservations, restart persistence and authorization checks. The browser previously verified 15 imported station previews and a GT World Mall QR lifecycle using a prerecorded video feed. A physical camera/phone test was not verified.
- Earlier reproducible CityLearn results: residential MAE/RMSE **5.40/7.99 kW** local versus **6.00/8.68 kW** FedAvg; commercial **9.37/11.90** local versus **10.13/12.60** FedAvg. This is evidence from specific experiments, not a claim FedAvg always improves forecasting.
- GitHub main contains the release and subsequent SQLite startup fix. Railway returned HTTP 200 for the health endpoint and served the FedGrid HTML. The live provider endpoint reported Google sign-in unavailable. Real Firebase authentication, Super Admin access, and a complete deployed-workflow or deployed-restart test were not verified.
- This audit rechecked the deployed health endpoint (200), provider status (`google:false`) and unauthenticated research access (401). [Deployed app](https://fedgrid-production.up.railway.app) · [Published code](https://github.com/Tejashree9340/fedgrid)
- Source data completeness varies. The directory snapshot contains 1,333 unique imported points after deduplication; source-reported power, connectors, categories and access are missing for many. Mapped geometry and procedural station scenes do not represent surveyed parking layouts.

## Suggested viva explanation

“My project combines demand prediction and EV charging scheduling. The machine-learning model is regularized linear regression. FedAvg combines site-level model updates by sample count. Policy agents propose charging requests, and a deterministic coordinator checks grid and charger constraints. Gemini can generate the explanation, while scheduling remains deterministic. SQLite persists the simulation, and a SHA-256 hash chain records audit events. QR passes control simulated vehicle entry.”

## Folder and entry-point guide

| Path | Responsibility |
|---|---|
| `server.ts` | Main backend, API routes, ingestion dispatch, environment generation, FL, agent coordination, ledger, server configuration. |
| `src/main.tsx`, `src/App.jsx`, `src/context/`, `src/api/` | App bootstrap, route definitions, shared state and HTTP client. |
| `src/evReservations.ts`, `src/evDirectory.ts`, `src/firebaseGoogle.ts` | EV accounts, bookings and lifecycle, directory snapshots, Firebase identity checks. |
| `src/fedGridStore.ts`, `src/fedAvg.ts`, `src/researchImport.ts` | SQLite schema and persistence, weighted averaging, format-specific validation and normalization. |
| `src/pages/` | Workspace chooser, Research Studio screens, EV and Control Centre screens, QR scanner, comparison, replay and maps. Includes vehicle specifications and sourced arrival notes. |
| `src/components/`, `src/styles/` | Shared layout, navigation, intro overlay, boundaries, notifications, typography and design tokens. |
| `src/scene/`, `src/utils/` | Intro/city scenes, simulation movement, procedural textures/layout, lighting, animation articulation and audio. |
| `public/assets/`, `design-references/`, `.aistudio/` | GLB meshes, textures, attribution, reference imagery and project artifacts. Assets are not runtime ML weights. |
| `data/` | Packaged directory, geospatial files and font; local generated databases, test evidence and research input files may exist here and are excluded from the release when private. |
| `scripts/` | Python import/basemap/benchmark utilities, mascot builder, Node integration tests and Chromium verification. |
| `fedgrid-agents/frontend/` | Older separate React/Vite frontend and Three.js scene source. |
| `fedgrid-agents/ml-service/` | Older FastAPI/Pydantic service, pandas/NumPy preprocessing and SQLite storage. Local gradient updates plus FedAvg; differs from root features and split. Uses roughly 70% training, local Ridge baseline alpha 0.05 and centralized Ridge alpha 1.0. |
| `fedgrid-agents/ledger-service/` | Older Maven/Spring Boot Java 17 service for block models, REST controller, hashing, verification and its tests. |
| `fedgrid-agents/sample-data/` | Synthetic sample CSV and generator. |
| Root build and deploy files | `package.json` and lockfiles, Vite/TypeScript settings, HTML entry points, environment example, Docker build, startup wrapper and deployment ignore files. |

## Repository inventory

The list below is generated from the published Git tree. It includes code, configuration, tests and shipped assets. Installed dependencies, build output, private SQLite files and downloaded research inputs are outside the tracked-file inventory.

```text
.aistudio/artifacts/brain/df7ea9e2-7abc-4612-9d2e-eae8a1d89d28/.tempmediaStorage/media_1796225336509_e43cd478.pdf
.dockerignore
.env.example
.gitignore
.railwayignore
Dockerfile
FIREBASE-DEPLOYMENT-PLAN.md
NEXT-GENERATION-STATUS.md
README.md
TECHNICAL_AUDIT.md
bun.lock
data/bengaluru-basemap.geojson.gz
data/bengaluru-directory.json
data/bengaluru-map-font.pbf
design-references/intro/character-reference.png
design-references/intro/charging-at-dusk.png
design-references/intro/charging-district.png
design-references/intro/ev-reveal.png
design-references/intro/mascot-approved-reference.png
design-references/intro/mascot-proportions-and-fabric.png
design-references/intro/review-assets/fedgrid-mascot.glb
design-references/intro/vehicle-reference.png
docker-start.mjs
fedgrid-agents/.env.example
fedgrid-agents/README.md
fedgrid-agents/docker-compose.yml
fedgrid-agents/frontend/index.html
fedgrid-agents/frontend/package-lock.json
fedgrid-agents/frontend/package.json
fedgrid-agents/frontend/src/App.jsx
fedgrid-agents/frontend/src/api/client.js
fedgrid-agents/frontend/src/components/EmptyState.jsx
fedgrid-agents/frontend/src/components/Layout.jsx
fedgrid-agents/frontend/src/components/NodeDetailPanel.jsx
fedgrid-agents/frontend/src/components/Skeleton.jsx
fedgrid-agents/frontend/src/components/ToastContainer.jsx
fedgrid-agents/frontend/src/context/AppContext.jsx
fedgrid-agents/frontend/src/main.jsx
fedgrid-agents/frontend/src/pages/FederatedPage.jsx
fedgrid-agents/frontend/src/pages/LedgerPage.jsx
fedgrid-agents/frontend/src/pages/NegotiationPage.jsx
fedgrid-agents/frontend/src/pages/PoliciesPage.jsx
fedgrid-agents/frontend/src/pages/SimulationPage.jsx
fedgrid-agents/frontend/src/pages/UploadPage.jsx
fedgrid-agents/frontend/src/scene/AggregatorTower.jsx
fedgrid-agents/frontend/src/scene/CityBuilding.jsx
fedgrid-agents/frontend/src/scene/CityCanvas.jsx
fedgrid-agents/frontend/src/scene/CityEnvironment.jsx
fedgrid-agents/frontend/src/scene/EvTraffic.jsx
fedgrid-agents/frontend/src/scene/NetworkFlows.jsx
fedgrid-agents/frontend/src/scene/SkyAndLighting.jsx
fedgrid-agents/frontend/src/scene/proceduralTextures.js
fedgrid-agents/frontend/src/styles/global.css
fedgrid-agents/frontend/src/styles/tokens.css
fedgrid-agents/frontend/vite.config.js
fedgrid-agents/ledger-service/pom.xml
fedgrid-agents/ledger-service/src/main/java/com/fedgrid/ledger/LedgerApplication.java
fedgrid-agents/ledger-service/src/main/java/com/fedgrid/ledger/controller/LedgerController.java
fedgrid-agents/ledger-service/src/main/java/com/fedgrid/ledger/model/Block.java
fedgrid-agents/ledger-service/src/main/java/com/fedgrid/ledger/model/BlockType.java
fedgrid-agents/ledger-service/src/main/java/com/fedgrid/ledger/model/ChainResponse.java
fedgrid-agents/ledger-service/src/main/java/com/fedgrid/ledger/model/CreateBlockRequest.java
fedgrid-agents/ledger-service/src/main/java/com/fedgrid/ledger/model/VerificationResponse.java
fedgrid-agents/ledger-service/src/main/java/com/fedgrid/ledger/service/BlockchainService.java
fedgrid-agents/ledger-service/src/main/java/com/fedgrid/ledger/service/HashUtil.java
fedgrid-agents/ledger-service/src/main/resources/application.properties
fedgrid-agents/ledger-service/src/test/java/com/fedgrid/ledger/LedgerServiceTests.java
fedgrid-agents/ml-service/app/__init__.py
fedgrid-agents/ml-service/app/config.py
fedgrid-agents/ml-service/app/db.py
fedgrid-agents/ml-service/app/main.py
fedgrid-agents/ml-service/app/models/__init__.py
fedgrid-agents/ml-service/app/models/schemas.py
fedgrid-agents/ml-service/app/routers/__init__.py
fedgrid-agents/ml-service/app/routers/dataset.py
fedgrid-agents/ml-service/app/routers/environment.py
fedgrid-agents/ml-service/app/routers/fl.py
fedgrid-agents/ml-service/app/routers/negotiation.py
fedgrid-agents/ml-service/app/services/__init__.py
fedgrid-agents/ml-service/app/services/environment_builder.py
fedgrid-agents/ml-service/app/services/fl_engine.py
fedgrid-agents/ml-service/app/services/ingestion.py
fedgrid-agents/ml-service/app/services/ledger_client.py
fedgrid-agents/ml-service/app/services/negotiation_agents.py
fedgrid-agents/ml-service/requirements.txt
fedgrid-agents/ml-service/tests/test_stage1.py
fedgrid-agents/ml-service/tests/test_stage2.py
fedgrid-agents/ml-service/tests/test_stage3_integration.py
fedgrid-agents/sample-data/generate_sample.py
fedgrid-agents/sample-data/sample_energy.csv
fedgrid-agents/scene.html
index.html
mascot-review.html
mascot-review.js
metadata.json
package-lock.json
package.json
public/assets/aistudio/FedGrid_Agents_Product_Requirements_Document_6c51344b.pdf
public/assets/aistudio/image_1f90db72.png
public/assets/aistudio/image_2f31512a.png
public/assets/aistudio/image_57cf3ed8.png
public/assets/aistudio/image_5c491ce8.png
public/assets/aistudio/image_9e46e597.png
public/assets/aistudio/image_bd7e71dd.png
public/assets/models/buildings/LICENSE.txt
public/assets/models/buildings/Textures/colormap.png
public/assets/models/buildings/building-type-a.glb
public/assets/models/buildings/building-type-e.glb
public/assets/models/buildings/commercial/LICENSE.txt
public/assets/models/buildings/commercial/Textures/colormap.png
public/assets/models/buildings/commercial/building-a.glb
public/assets/models/buildings/commercial/building-i.glb
public/assets/models/buildings/commercial/building-skyscraper-a.glb
public/assets/models/characters/LICENSE.txt
public/assets/models/characters/casual-character.glb
public/assets/models/characters/intro-driver.glb
public/assets/models/chargers/LICENSE.txt
public/assets/models/chargers/dc-fast-charger.glb
public/assets/models/vehicles/LICENSE.txt
public/assets/models/vehicles/Textures/colormap.png
public/assets/models/vehicles/hatchback-sports.glb
public/assets/models/vehicles/intro-ev-hatchback.glb
public/assets/models/vehicles/sedan-sports.glb
public/assets/models/vehicles/sedan.glb
public/assets/models/vehicles/suv.glb
public/assets/models/vehicles/van.glb
scripts/build-bengaluru-basemap.py
scripts/build-bengaluru-directory.py
scripts/build-citylearn-benchmarks.py
scripts/build-mascot.mjs
scripts/import-bengaluru-osm.mjs
scripts/preprocess-research.py
scripts/verify-bengaluru-browser.mjs
scripts/verify-charging-integration.mjs
scripts/verify-ev-reservations.mjs
scripts/verify-firebase-google.mjs
scripts/verify-live-grid.mjs
scripts/verify-research-import.mjs
scripts/verify-sqlite-persistence.mjs
server.ts
src/App.jsx
src/api/client.js
src/components/AssetBoundary.jsx
src/components/CinematicIntro.jsx
src/components/EmptyState.jsx
src/components/Layout.jsx
src/components/NodeDetailPanel.jsx
src/components/Skeleton.jsx
src/components/ToastContainer.jsx
src/components/WorkspaceSwitcher.jsx
src/components/workspaceSwitcher.css
src/context/AppContext.jsx
src/evDirectory.ts
src/evReservations.ts
src/fedAvg.ts
src/fedGridStore.ts
src/firebaseGoogle.ts
src/main.tsx
src/pages/BengaluruMap.jsx
src/pages/ChargePass.jsx
src/pages/ComparisonLab.jsx
src/pages/EvPortal.jsx
src/pages/FederatedPage.jsx
src/pages/HistoricalCharging.jsx
src/pages/LedgerPage.jsx
src/pages/NegotiationPage.jsx
src/pages/PoliciesPage.jsx
src/pages/ReservationStation.jsx
src/pages/SimulationPage.jsx
src/pages/StationDirectory.jsx
src/pages/TrafficReplay.jsx
src/pages/UploadPage.jsx
src/pages/WorkspaceHome.jsx
src/pages/compareCharging.js
src/pages/evCatalogue.js
src/pages/evPortal.css
src/pages/ledgerPage.css
src/pages/stationAccess.js
src/researchImport.ts
src/scene/CarModel.jsx
src/scene/ChargerUnit.jsx
src/scene/ChargingPerformance.jsx
src/scene/ChargingPlaza.jsx
src/scene/CinematicCharacter.jsx
src/scene/CinematicSet.jsx
src/scene/CityBuilding.jsx
src/scene/CityCanvas.jsx
src/scene/CityEnvironment.jsx
src/scene/EvVehicles.jsx
src/scene/IntroCanvas.jsx
src/scene/NetworkFlows.jsx
src/scene/Pedestrians.jsx
src/scene/RiggedCharacter.jsx
src/scene/SceneModel.jsx
src/scene/SceneReadiness.jsx
src/scene/SkyAndLighting.jsx
src/scene/cinematicArticulation.js
src/scene/cinematicMascot.js
src/scene/cinematicStory.js
src/scene/cityLayout.js
src/scene/evSimulationEngine.js
src/scene/historicalCharging.js
src/scene/proceduralTextures.js
src/scene/trafficReplay.js
src/styles/cinematic.css
src/styles/global.css
src/styles/tokens.css
src/utils/cinematicDriveAudio.js
src/utils/introAudio.js
tsconfig.json
vite.config.ts
```
