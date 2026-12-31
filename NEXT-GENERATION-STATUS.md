# Next-generation implementation checkpoint

| Requirement | Status | Evidence |
|---|---|---|
| Cinematic and protected dependencies | VERIFIED WORKING (source comparison) | Git diff against the original baseline returned no changes within the intro component, scene modules, utilities, styles and shipped assets. Browser playback comparison is blocked by unavailable local browser access. |
| Workspace chooser and Research Studio | VERIFIED WORKING (build and research regression) | Existing route wiring remains. The research integration suite exercises upload, FedAvg, bidding, simulation and ledger persistence. |
| Customer accounts and vehicles | VERIFIED WORKING (API) | SQLite users, scrypt password hashing, persistent expiring HTTP-only sessions, logout, role checks and owner-scoped vehicles. Model suggestions require user-entered specs. Password reset and a verified spec catalogue are pending. |
| Bengaluru stations and reservations | VERIFIED WORKING (API) | Three clearly labeled simulation stations, three bays per station, IST hours, rated power, fixed building loads, tariffs, conflict checks, cancellation, idempotency and capacity checks. Localities reflect geographic inspiration. Exact coordinates and operator verification are pending. |
| Customer and admin UI | IMPLEMENTED BUT NOT VERIFIED | Customer booking form, trip calculator and polling history. Admin sees booking rows and delivered revenue, and can change tariffs or close inventory to new bookings. Browser testing was unavailable. |
| 3D station view | IMPLEMENTED BUT NOT VERIFIED | Selectable bay surfaces with existing models, orbit camera and a conventional form. Availability polling shows reservations covering the selected arrival instant. The backend validates the full duration on submit. |
| Booking simulation and ledger | PARTIALLY IMPLEMENTED | The backend advances timestamped states without browsers and settles SOC and delivered energy. Completion writes one scenario-tagged ledger record in the settlement transaction. The 3D preview does not animate the lifecycle or vehicles along roads. |
| Forecast-aware reservation coordination | NOT IMPLEMENTED | Reservation feasibility currently uses station-specific configured demand and a 5 kW reserve. Research FedAvg and negotiation remain separate. |
| Advanced admin controls | NOT IMPLEMENTED | Configurable bays and electrical parameters, waitlists, audit trails, forecasts, and administrator queue controls are pending. |

## Local verification

1. Run `npm run build`.
2. Start the app with `npm run dev`. To enable an administrator account on a local installation, configure `FEDGRID_EV_ADMIN_EMAIL` and a strong `FEDGRID_EV_ADMIN_BOOTSTRAP` password through the backend environment before first registration. Register that exact email and password through the customer page, then sign in to `/admin`. Remove the bootstrap password after provisioning.
3. At `/ev`, register a customer and add an EV with registration KA01AB1234, CCS2, 50 kW, 40 kWh, and 30% battery. The test ratings are scenario inputs.
4. Pick Orion, a future arrival from 08:00 to 22:00 IST, CCS2 bay 1, and 8 kWh. Book and compare the customer history with the admin booking list.
5. Use a second account and compatible vehicle to request the same bay and time. Confirm PORT_OCCUPIED. At Mantri, try two overlapping CCS2 bookings on separate bays to exercise its lower headroom limit.
6. For a quick lifecycle demo, reserve a short session starting shortly in the future and close all portal tabs. Reopen afterward and confirm delivered energy, increased SOC, departure and the scenario-tagged ledger entry.
7. Open `/?intro=1`, play the original sequence, and use its existing Enter control. Confirm that the workspace chooser opens.

Automated checks use `node scripts/verify-ev-reservations.mjs` and `node scripts/verify-live-grid.mjs`.

## Next implementation task

Bind each Bengaluru simulated station to a stable, explicitly selected dataset and site. Use the latest persisted model for that mapping to compute a forecast for every interval the reservation touches. Extract the deterministic allocation logic to accept that snapshot without mutating the active Research Studio dataset. Test a reservation whose result changes as the forecast changes. Then drive the 3D vehicle from persisted lifecycle events.

Geographical references: [Mantri Square](https://www.mantrisquare.com/) and [Bengaluru locality directory](https://www.bengaluru.directory/listing-category/shopping-malls-in-rajajinagar).

## Google sign-in

Implemented customer-only Google authorization code sign-in with PKCE, a single-use browser-bound state, and FedGrid session issuance. The isolated tests verify provider configuration, authorization redirect, forged callback rejection, and state consumption. A real Google account round-trip requires a configured OAuth client. Setup is documented in README.md.

## Bengaluru ecosystem checkpoint

Five workspaces now share navigation. EV Connect issues a downloadable QR pass for new confirmed bookings. ChargePass accepts a pass token and can read a QR image on browsers with native QR detection. Existing administrators authorize entry for a selected station. The reservation worker requires redemption for new bookings, records no-shows, and settles charging independently of the portals. Older bookings retain their original behavior.

The Comparison Lab runs two reactive scheduling baselines over the same research load data and seeded simulated arrivals. It exports JSON. Local and federated forecast-based modes, side-by-side playback, and decision visualization remain pending.

The three existing simulated stations remain available. Bengaluru-wide source ingestion, station-specific 3D scenes, the complete vehicle catalogue, location-linked forecast scheduling, live camera scanning, and Super Admin delegation remain pending. No live account was provisioned. The browser connection was unavailable, so the new UI and cinematic playback were not visually verified. Tracked cinematic files, styles, scenes and public assets matched the available Git baseline.

The isolated reservation suite exercises ownership, pass rotation, station binding, entry window, replay rejection, restart and ledger settlement. For a local manual test, generate a confirmed booking at an enabled station, issue its QR in EV Connect, open ChargePass under an existing admin session, select the booked station, and enter the token during the reservation window. Check entry and eventual settlement in the booking history and Control Centre.

## Bengaluru continuation

- Google-verified Super Admin bootstrap is now supported with a singleton database record. The Control Centre can assign and revoke station-scoped View, Manage and Gate permissions for verified Gmail identities, and display a persistent administrative audit log. Invitations authorize the specified account on sign-in. The app does not send invitation emails. Existing legacy administrators retain their prior permissions and cannot manage staff.
- ChargePass has native QR camera capture where BarcodeDetector and camera APIs are available, with image and manual token fallback. The server filters gate activity by station permission. ChargePass and Control Centre poll the same persisted bookings, and EV Connect shows the current customer's bookings. The representative sedan preview visualizes gate wait, entry, assigned bay, charging and departure using those records. The three simulated sites have illustrative visual variations, not surveyed geometry.
- Added a source-attributed, searchable charging directory and a bounded Overpass importer. Run node scripts/import-bengaluru-osm.mjs, or pass the path to an official Overpass JSON response as the first argument. This replaces the directory snapshot only after validation. Overpass requests returned DNS errors, HTTP 406 or HTTP 504 in this environment. Actual imported locations 0 and footprints 0. No station specifications or availability were inferred. The directory links to each mapped location and does not affect reservations. OCM needs an authorized API key and source-specific license attribution. BEE EV Yatra, BESCOM, government and operator connectors remain pending.
- Added seven manufacturer-listed variants across Tata, Hyundai, Mahindra and BYD. The trip calculator uses the registered usable capacity and current battery and suggests consumption when a certified range is available. Nominal pack specifications are informational. Catalogue coverage, exact vehicle meshes, and published variant-specific usable capacities and charge limits remain incomplete.
- The Comparison Lab uses existing regularized regression and sample-weighted FedAvg on identical, contiguous held-out hours for four independent methods. The two ML methods use model predictions for admission, with actual headroom enforced for every method. Side-by-side charging previews share playback time and controls. Forecast evaluation, charging metrics and decision inputs are visible with CSV/JSON export. Research negotiation integration, persisted experiment logs, and per-building or vehicle decision inspection remain pending.

### Reproduced benchmark results

The same infrastructure and seeded arrivals were used within each experiment. Each method completed 30 of 30 sessions and respected the tested grid ceiling. Seed 42 delivered 548 kWh and seed 43 delivered 541 kWh across both datasets.

| CityLearn scenario | Local MAE / RMSE (kW) | FedAvg MAE / RMSE (kW) | Mean wait, seed 43 (FIFO / Capacity / Local / FedAvg, min) |
| --- | --- | --- | --- |
| Residential | 5.40 / 7.99 | 6.00 / 8.68 | 0.30 / 0.37 / 0.37 / 0.37 |
| Commercial | 9.37 / 11.90 | 10.13 / 12.60 | 0.23 / 0.93 / 0.93 / 0.57 |

Local forecasts were more accurate in both tested scenarios. FedAvg improved waiting over local ML in commercial seed 43, while conventional FIFO waited less.

### Google configuration

1. In Google Auth Platform, configure the consent screen and create a Web application OAuth client. If the consent screen is in Testing, add the intended account and any staff testers as test users.
2. Add http://localhost:3027/api/ev/auth/google/callback as an authorized redirect URI for local use. Open the application on http://localhost:3027 so the OAuth state cookie belongs to the same origin. For deployment, configure the exact HTTPS callback instead.
3. In the private backend environment, set FEDGRID_GOOGLE_CLIENT_ID and FEDGRID_GOOGLE_CLIENT_SECRET to the values from that client, FEDGRID_GOOGLE_REDIRECT_URI to the exact authorized URI, and FEDGRID_EV_SUPER_ADMIN_EMAIL=tejuanitha014@gmail.com. Restart the application when applying the configuration.
4. Open Control Centre and continue with Google using the configured account. The first successful verified sign-in creates the singleton grant. Remove the bootstrap email environment variable after verifying the new account. An existing password-only account for that email needs an explicit identity-linking operation, which this release does not provide.

No live privileged account or credentials were provisioned. Automated checks use fixture accounts in temporary SQLite databases. Native browser access was unavailable and headless Chrome and Edge produced no screenshots. Camera, WebGL rendering and actual Google sign-in still require live browser verification.

Verification passed: TypeScript lint, production build, EV reservations with staff permission tests, Live Grid with both CityLearn datasets, SQLite persistence, original research imports, and charging integration. The protected cinematic paths matched the original Git baseline. Playwright discovery also failed because the npm registry could not be resolved. No new browser screenshots were produced.

## Bengaluru charging-network repair

The previous server on port 3027 returned HTTP 404 and JSON "API endpoint not found" for /api/ev/directory while /api/ev/stations returned 200. The workspace SQLite database had three legacy simulation stations, two bookings, and no directory table. A missing upstream snapshot was a second issue. The application no longer makes browser calls to Overpass or an operator API.

The public ODbL snapshot includes 1,334 deduplicated source-listed charging locations in the Bengaluru regional bounding box, eligible for discovery and explicit simulation configuration. There are 763 public, 13 restricted, and 558 with unreported or ambiguous access. Power is unreported for 483. Site categories are inferred from source names where possible. 1,165 remain unclassified. The snapshot links 750 distinct mapped building footprints and 507 distinct road geometries to 81 sites. Sources were the EV Charge India compilation (including operator, BESCOM, Open Charge Map and OpenStreetMap records) and a direct Overpass export of 55 OpenStreetMap station records. The two feeds are a point-in-time snapshot and do not indicate operational status or live availability.

SQLite ev_directory_sites and ev_directory_snapshot retain the last successful import. A refresh validates a prepared snapshot and replaces source records in a transaction, retaining records linked to simulated reservations. Run python scripts/build-bengaluru-directory.py --download to fetch new inputs with retries, then use Control Centre → Charging Network → Reload prepared snapshot. The same parser also accepts three explicit local files in order: merged CSV, Overpass station JSON and optional Overpass geometry JSON. The source downloads used https://github.com/reclaimchennai/india-ev-charging-dataset and https://maps.mail.ru/osm/tools/overpass/api/interpreter. Other Overpass mirrors returned HTTP 406 and 504 on the station query. No API credentials are needed for local use of the packaged snapshot.

Control Centre legacy network admins and Super Admins can enable an imported location using explicitly specified virtual bays, connector, per-bay power, grid limit, background load and simulated tariff. Existing station, booking and gate behavior uses the same reservation system. The live database still has three enabled legacy simulation stations and two preserved bookings. Test activations and reservations use isolated SQLite files. Find Stations shows both the directory and ready-to-book simulation sites and offers a simulation-only filter.

The 3D view uses category-specific illustrative assets and mapped contextual geometry where available. Unclassified sites without geometry or a virtual configuration show their source coordinates and details. They have no verified building layout. No sources provide audited operator booking availability.

API and isolated SQLite verification passed for listing, geometry lookup, denied customer configuration, duplicate activation, booking, QR token issuance, and invalid-source/restart recovery. Research and cinematic baseline checks are separate from the imported network tests.

Chromium verification used the actual discovery page and a disposable database. The test exercised search, source category, connector, public-access and power filters, the map and list views, contrasting GT World Mall and LVS apartment EV 1 previews, activation of two virtual CCS2 bays at the mall, customer booking, QR issuance, gate authorization, vehicle arrival state and completed charging settlement. The suite advances the disposable reservation clock to test settlement without waiting for the scheduled date. Screenshots are in data/verification/bengaluru. Type checking, production build, reservation regression and Live Grid regression also passed. The protected cinematic files matched the Git baseline.

## Map, booking and demand integration

- Find Stations now uses MapLibre with clustered source locations, a paginated list, synchronized selection, fit/reset, fullscreen, and opt-in geolocation. The cached map serves OpenStreetMap geography locally and has 16,548 main-road ways, 417 mapped water polygons, 554 parks and 750 mapped building polygons. The optional live style uses OpenFreeMap Liberty. Credits appear on the map. Refresh geography with scripts/build-bengaluru-basemap.py and a licensed Overpass export. The regional package is not a complete street or building census.
- Audited 1,334 records and merged the two Ather records for Achyutha Arcade because their operator, address prefix, site name and positions agreed. The 1,333 canonical locations retain stable IDs and source provenance. Category comes from published names or an enclosing categorized OpenStreetMap footprint where available. 1,162 sites remain Unknown. Missing connector or power specifications stay unreported.
- All locations are searchable from Book Charging. Source-listed public locations can enter a labelled virtual charging scenario without administrator setup. Restricted and unverified-access locations need a separately configured simulation and retain their source access label. Creating a scenario uses the same persistent station ID for booking, QR validation, station preview and charging settlement.
- Reservation allocation checks compatibility, vehicle overlap, bay conflicts, charging power, grid headroom and opening hours in a transaction. Automatic allocation selects the first feasible compatible bay and proposes a later checked time if appropriate. The customer can estimate charging energy from trip distance, use the 3D bay selector, or supply required energy directly.
- A network administrator can link a station to a research dataset and site ID. The scheduler uses the current trained FedAvg model only when that mapping and chronological lag observations cover the requested hour. Uncovered hours use the synthetic baseline. The booking records its demand source. No imported location has an assumed real electricity profile.
- Added seeded landscaping, category buildings, focused OpenStreetMap context, top-down and perspective views, explicit zoom and pan, fullscreen, and persistent booking colors in the selected station scene. Models represent procedural layouts. There are no surveyed internal parking layouts.
- Isolated backend tests exercised 15 imported locations through automatic allocation, QR issuance and gate authorization, charging settlement and restart. A separate synthetic research fixture exercised the mapped FedAvg path. Two simultaneous submissions from different vehicles produced one success and one conflict. The cinematic paths matched the original Git baseline.

The live server at http://127.0.0.1:3027 now reports 1,333 imported locations, 762 eligible for on-demand virtual setup, and three enabled legacy configurations. Test locations and bookings were created only in isolated databases. Chromium verified that cached streets and counted clusters render, the station handoff carries the selected ID, and the GT World Mall booking reaches settlement through ChargePass. Local MapLibre build assets include a separate worker. Cache rebuild and attribution references are the OpenStreetMap Overpass export, https://www.openstreetmap.org/copyright and https://openfreemap.org/quick_start/. The browser test uses the manual pass token in ChargePass. A physical camera scan and the optional live tiles were not part of the verified run.

Final Chromium verification passed with 1,333 source records, the cached geographic basemap, 15 selectable station previews, a self-service station handoff, and one complete browser booking-to-settlement flow at GT World Mall. The 15-site API lifecycle test, mapped FedAvg fixture, concurrent bay conflict test, SQLite persistence, Live Grid regressions, charging integration, type checking and production build passed independently. Final audit found zero invalid coordinates, 12 missing or identifier-only names, nine missing localities, 32 missing operators, 470 missing connector specifications and 482 missing power specifications.
