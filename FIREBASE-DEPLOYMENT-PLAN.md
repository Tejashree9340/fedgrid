# FedGrid Firebase sign-in and deployment plan

## Project decision

Use **My First Project** as the first candidate for a private pilot. Google is already enabled there, which removes one project-wide configuration change. Before selecting it, confirm its exact project ID, owner approval, the purpose of the existing web app, Authentication mode and actual project quotas. Confirm that the other app can safely share the project’s identity directory. The existing one and two user counts and the reported absence of recent billable activity do not measure remaining quota. Apply the same checks to **Firebase app** if the first candidate is unsuitable.

Registering an additional Firebase web app or Hosting site does not isolate Firebase Authentication users, providers, or authorized domains. A successful first Firebase sign-in can add a user to that shared directory. Before approving reuse, check whether existing apps accept every Firebase-authenticated identity and whether they depend on shared provider or consent settings. If shared identities are unacceptable, pause cloud setup and resolve the project limit, or separately evaluate an Identity Platform tenant. Tenant support would require tenant-aware code, compatibility verification and explicit project approval.

[Firebase project sharing](https://firebase.google.com/docs/projects/dev-workflows/general-best-practices) · [Auth limits](https://firebase.google.com/docs/auth/limits)

## Pilot topology

Use Firebase Authentication on Spark with FedGrid running on one approved, always-on Node 24 host and its own persistent local disk. Serve the Vite production build and Express API under one HTTPS origin, for example `https://fedgrid-pilot.example.com`. The example domain is a placeholder. Terminate HTTPS with a trusted reverse proxy and keep the Node listener private. Expose the browser, the API and the Google callback on that same origin so the current cookies and relative API URLs work.

- Build from the repository root with `npm run build`, then start with `NODE_ENV=production` and `npm start`. Configure `HOST` and `PORT` according to the proxy topology. The root app is the deployment target. The nested `fedgrid-agents/docker-compose.yml` launches separate services and does not define this runtime.
- Include `dist/`, backend source and production dependencies. Include the packaged Bengaluru station snapshot, basemap and font under `data/`, and the bundled sample CSV under `fedgrid-agents/sample-data/`. Package public 3D assets through the production build. Exclude local environment files, live databases, private uploads and test evidence from deploy artifacts.
- Set `FEDGRID_DB_PATH` to a private writable path on persistent local disk. The database uses SQLite WAL, and the current research state and booking worker assume one process. Keep the worker running between requests. Avoid SQLite on network mounts or an ephemeral container filesystem. Use a fresh pilot database. If the user later approves migrating existing data, use a consistent SQLite backup, test restoring it separately and inventory the associated legacy dataset files before starting the deployment against it.
- Allow outbound HTTPS to Google OAuth, Google OpenID UserInfo and Firebase Identity Toolkit. Allow the app's browser assets and optional map service as required. A deployment proxy must allow the approved dataset upload size or present a clear lower limit. Camera use outside loopback requires HTTPS.
- Before any public launch, require FedGrid authorization for shared research data and writes, and disable or tightly isolate demo ledger mutation routes. Dataset activation and federated-learning reset currently lack route-level authorization. Google login for EV Connect alone leaves those research routes exposed. Keep the pilot behind an approved access restriction until these checks are implemented and tested.
- The current cookies use `req.secure`. Verify how Express detects HTTPS behind the chosen proxy and configure trust for that proxy only. Test Secure, HttpOnly and SameSite behavior and expired or replayed OAuth callbacks. Preserve the original intro and verify deployment assets against Git.

[SQLite WAL requirements](https://sqlite.org/wal.html) · [Cloud Run storage model](https://docs.cloud.google.com/run/docs/securing/security)

## Google and Firebase configuration after approval

1. Record the selected Firebase project ID and the existing app owner’s approval. Keep Spark and keep all existing web apps, sites, sign-in providers and OAuth clients in place. Check the Google provider and consent setup as read-only before deciding how to add FedGrid.
2. Add only the FedGrid pilot hostname to Firebase Authentication’s authorized domains. Add `localhost` only if approved for local testing. Prefer a dedicated FedGrid Web OAuth client if the existing Firebase Google provider accepts it without replacing another app’s client or modifying shared consent settings. Verify provider/client compatibility before changing anything. If compatibility requires a shared setting change, stop for specific approval.
3. Register the exact OAuth callback on the approved Web OAuth client. Local example `http://localhost:3027/api/ev/auth/google/callback`. Pilot example `https://fedgrid-pilot.example.com/api/ev/auth/google/callback`. Each is registered separately. The browser starts on the matching origin. The Firebase REST request uses that origin. The FedGrid callback path ends in `/api/ev/auth/google/callback`.
4. Use private server configuration for `FEDGRID_GOOGLE_AUTH_MODE=firebase`, `FEDGRID_FIREBASE_API_KEY`, `FEDGRID_GOOGLE_CLIENT_ID`, `FEDGRID_GOOGLE_CLIENT_SECRET`, and `FEDGRID_GOOGLE_REDIRECT_URI`. Do not commit or log values. Firebase accepts the Google credential, then FedGrid checks the same verified identity and issues its own session. Firebase mode does not grant operator or administrator access. A local password account is not linked by matching email alone.

[Firebase Google provider](https://firebase.google.com/docs/auth/web/google-signin) · [Authorized domains](https://firebase.google.com/docs/auth/faq-and-troubleshooting) · [Firebase Auth REST API](https://firebase.google.com/docs/reference/rest/auth)

## Billing and alternatives

| Option | Billing and compatibility |
| --- | --- |
| Firebase Auth on Spark with an existing external Node host | The pilot can stay on Spark for Google sign-in subject to the project’s actual authentication limits. Compute, persistent disk, backups, traffic and a domain are separate host costs. A pre-existing approved host may avoid a new service. |
| Firebase Hosting for static assets | Spark provides up to 10 GB of Hosting storage and 10 GB/month of transfer, shared across the project’s sites. The static build still needs a backend. The present app uses relative API URLs and same-origin cookies, so splitting it across separate public origins requires code and cookie-policy work. |
| Firebase App Hosting or Hosting rewrites to Cloud Run in the same project | App Hosting requires Blaze. Cloud Run use in that project requires billing. Hosting’s Cloud Run/Functions rewrites only forward the `__session` cookie, so the current `fedgrid_ev` and `fedgrid_google_flow` flow needs redesign before choosing this route. Cloud Run’s ephemeral storage and request-driven runtime do not satisfy this deployment’s SQLite and background-worker requirements as currently written. |

Do not infer price or headroom from the number of Firebase users. Obtain a host quote for the chosen region, uptime, disk, backup and transfer settings. If a billed option is approved later, set budget alerts before enabling it. Treat alerts as notifications, not spending caps. Do not upgrade a shared project purely to host FedGrid.

[Firebase pricing](https://firebase.google.com/pricing) · [Hosting limits](https://firebase.google.com/docs/hosting/usage-quotas-pricing) · [App Hosting costs](https://firebase.google.com/docs/app-hosting/costs) · [Hosting cookie behavior](https://firebase.google.com/docs/hosting/manage-cache) · [Spark and Blaze terms](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans)

## Pilot acceptance and rollback

1. Approve the Firebase project, sharing implications, host, domain and cost ceiling before changing cloud resources. Agree on a test Google identity and whether Firebase may add it to the shared Auth directory. Keep the existing apps and their login configuration intact.
2. Run the local build, lint and mocked Firebase tests. Verify the deployed app’s TLS, health endpoint, route reloads, intro, station map and 3D assets. Ensure unauthorized research and ledger actions are rejected before opening the pilot.
3. Verify a real Google sign-in, cancellation, account switching, callback replay rejection, logout, and persistence across restart. A customer must remain blocked from Control Centre and ChargePass. Check account collision handling and then run an authorized ChargePass lifecycle only with an already-approved test operator. Check that the existing Firebase app still signs in and review project usage.
4. Roll back by stopping or disabling the FedGrid pilot and reverting its deploy artifact and configuration. Clean up only FedGrid-specific domains or clients after verifying no other app uses them and obtaining approval. Treat Firebase user additions as separate changes. Do not bulk-delete users or reset providers. Restore databases only from an approved backup when needed.

This plan does not require installing a Firebase SDK or CLI. If the selected host later needs new software, obtain approval for the named software and its source first.
