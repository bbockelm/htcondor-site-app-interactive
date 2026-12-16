# Working on this app

This is a **site app** for an HTCondor access point: a static web app served by the access point's API server, to a named group of users, from a zip bundle an operator drops in place. This one is a front door to interactive sessions: it lists the caller's JupyterLab, VS Code, desktop and terminal sessions and starts new ones from site-defined profiles. It does not host any viewer itself; opening a session goes to the console's own page for it.

It started from [htcondor-site-app-template](https://github.com/bbockelm/htcondor-site-app-template). The build, lint, test and e2e scaffolding are the template's; the example submission pipelines were removed.

Read this before writing code. Most of what follows is not guessable from the source.

## The API

The app talks to the HTCondor HTTP API at `/api/v1/*` on its own origin. Every call it makes is in `web/src/lib/api.ts`; add to that file rather than calling `fetch` from a component.

**Do not invent endpoints.** Check `openapi.json` (a copy of the server's spec; `make openapi` refreshes it) and, where the spec is silent, the server's handlers in golang-htcondor. The spec does not describe `/interactive/terminal` at all.

**Three families of routes, which do not agree on anything.** Each was written at a different time:

| Kind | Routes | Id the console page takes | How it ends |
| --- | --- | --- | --- |
| JupyterLab | `/jupyter/instances`, `/jupyter/instances/{id}` | `instance_id` | `DELETE /jobs/{job_id}` |
| VS Code | `/apps` with `type: "code-server"` | app `id` | `DELETE /apps/{id}` |
| Desktop | `/apps` with `type: "desktop"` | app `id` | `DELETE /apps/{id}` |
| Terminal | `/interactive/terminal` (GET lists, POST creates) | `job_id` | `DELETE /jobs/{job_id}` |

`web/src/lib/sessions.ts` turns them into one `Session` and everything above it deals in that. The console pages are `/interactive/{jupyter,vscode,desktop,terminal}/{id}` (`webapi/frontend/src/app/interactive/` in golang-htcondor).

**`/auth/me`'s `interactive` field: absent and empty mean opposite things.** An empty list is a site that offers nothing. An absent field is a server too old to say, and every such server offered `jupyter`, `vscode` and `terminal`. `offeredKinds` handles both; do not "simplify" it to `?? []`, which hides everything from users of an older server. `desktop` is offered only when the server names it.

**Not offered is about starting, not about existing.** A kind the site turned off still lists, opens and stops its running sessions. So the session list asks all three families whatever `/auth/me` says; only the Start form is filtered.

**`POST /apps` drops fields it does not know without a word.** It decodes leniently and has no GPU field, so a `gpus` sent for VS Code or a desktop would start a session with no GPU and no error. The profile check refuses `gpus` on those kinds for that reason. Likewise a terminal takes no image (it runs on the execute node as it is).

**The app list does not probe; the single GET does.** `GET /apps` reports `running` as soon as the job runs. Only `GET /apps/{id}` connects into the job to see whether the server is listening, and only that can answer `starting`. The list shows "Running"; the progress view, which uses the single GET, is the one that says "Ready".

**JupyterLab's `connected` is not "ready".** It says the helper in the job dialed back. JupyterLab itself is ready when `<proxy_path>api/status` answers 200 (or a 4xx other than 401), which is what the console checks too. A 404 from `GET /jupyter/instances/{id}` usually means the server reaped the session because its job is gone, but see the next point.

**One failed read never ends a session.** A rolling restart of the API server makes requests fail for a while: network errors, 502/503, and 404s from the ingress or from a server still starting. A session is ended only when the server reports it so (an `ended` or `removed` app state, a job status of removed or completed), or when "not found" goes on: at least 3 in a row, spanning at least 20 s, with no answer in between (`lib/reconnect.ts`, `lib/watch.ts`). A session nothing has shown (an old or mistyped progress link: not launched here, not picked from the list, never read) ends sooner, after 2 of the API's own JSON 404s (or lists without it) at least 3 s apart; an HTML or plain-text 404 from something in front of the server keeps the long rule. Everything else is retried with backoff capped at about 10 s and jittered by a quarter either way, under a "Reconnecting to the server…" note; the server's own words appear only if it has not answered for a minute, or for a refusal (a 4xx other than 404/408/429). The list keeps the sessions a family last reported while that family is not answering. An app state this app does not know is not an end.

**A terminal is removed when its console page lets go of it.** Closing the browser terminal's websocket removes the job at once, and a terminal nobody ever attaches to ends itself after about two minutes. The progress view says so when a terminal is ready, and an e2e test that wants a terminal to outlive a visit must not visit it.

**Open is a new tab, and only ever a click.** Open goes to `consolePath(s) + '?frame=full'` with `target="_blank"`: the console's page without its navigation (servers that do not know `frame=full` show the ordinary page). Nothing opens a tab by itself, because a tab opened without a user gesture is a blocked popup; a ready session gets the focus on its Open button and a "Ready:" tab title instead.

**A name is `display_name`, and older servers refuse it.** Newer servers take an optional `display_name` on all three create routes and report it in list and get responses. `/jupyter/instances` and `/interactive/terminal` on older servers reject unknown fields with a 400 naming the field, so `launch` sends it only when there is one and, on that refusal, creates once more without it (`createNamed`). `/apps` drops it silently instead. Either way the browser keeps the name locally (`lib/labels.ts`), so the person who named it still sees it.

**Authentication is already done.** Same origin, session cookie, `credentials: 'include'`. A 401 means the session expired; `api.ts` redirects to `/login`.

## Profiles

Two sources, never merged. `GET /interactive/profiles` (newer servers) is the whole list when it lists any profile. An empty list is what a server nobody has configured profiles on answers; a 404, or the console's HTML page with a 200 (what older servers answer an unknown `/api/v1/` path with), is a server without the feature. In both cases the bundle's `web/public/profiles.json` is used. Any other failure is shown, not fallen back from (`lib/profileSource.ts`); one a restarting server gives (5xx, no answer) is also asked again until it answers. Custom is the bundle's `allow_custom` either way.

A server profile launches as `{"profile": "<id>"}` (plus `type` on `/apps`, which is how that route tells a desktop from VS Code). It must not carry image, resources, GPUs or submit lines: the server fills them in and answers 400 if they are sent. Its fields are optional, so the form shows only what it sets.

The bundle file is the site's to edit; README.md documents its fields. `web/src/lib/profiles.ts` is the one checker: `vite.config.ts` runs it at build start, so `make bundle` refuses a broken file, and the app runs it again when it loads and leaves out what fails. Keep the two the same function. The checker is strict on purpose: an unknown key is an error, because a misspelt `memory` would otherwise start every session with the server's default. `profiles.ts` must not import anything that touches `window`; the build loads it in Node.

## Settings

`app.yaml` declares the settings (`settings:` list); the operator sets `HTTP_API_SITE_APP_<ID>_<NAME>`; the page reads the ones that are set from `window.__HTCONDOR_APP__.settings`, raw strings, absent on older servers. `lib/settings.ts` parses them and builds the Start form's menu (`resolveEntries`). Rules:

- **A bad value is the built-in default**, with a `console.warn`. An `APPS` entry this server cannot serve is left out with a `console.info`. Nothing about either reaches the page.
- **Declare what you read.** The server passes only declared names. `settings.test.ts` fails when `app.yaml` and `SETTING_NAMES` disagree.
- **Older servers refuse an `app.yaml` with `settings:`** (they decode it strictly). `make bundle` keeps the block, and so do releases; `MANIFEST_SETTINGS=no` drops it, with `scripts/stamp-manifest.py --drop-settings`.

## The interface

- **Number fields keep what was typed.** The console's number inputs clamp on every keystroke, so clearing a field to type "12" gives "1" and then something else. Here they are `type="text"` with `inputMode`, the text is parsed when the form is sent, and a bad value is explained under its field. `StartForm.test.tsx` fails if a field starts rewriting its value.
- **Poll gently, and not at all when hidden.** `lib/poll.ts`: one tick at a time, none while `document.visibilityState` is hidden, one at once when the tab comes back. The list polls every 10 s, the progress view every 3 s, backing off to 10 s while the server is not answering.
- **Order is newest first and total.** None of the list routes promises an order and the list is polled; ties are broken by key so rows do not swap under the cursor.
- **Routing is a query parameter** (`?session=<kind>:<id>`), built from `app.base`, so a reload of the progress view asks for the same `index.html`.
- **Step times come from the job.** `GET /jobs/{id}` is read once per step for `QDate` and `JobCurrentStartDate` (and, for a terminal, `JobCurrentStartExecutingDate`, which is when it is ready); that is what keeps the clocks right across a reload. When JupyterLab, VS Code or a desktop began answering is known only to the browser that saw it, and is kept in its storage. A step whose start or end nobody knows is left out (`lib/stages.ts`).
- **A wait is normal.** Say "Waiting for a slot" and for how long. A hold says why in the server's words. Never show a raw `HoldReasonCode`.
- **Code 16 is submitting, not a hold.** An API submit spools its input files, and the job sits held (JobStatus 5, HoldReasonCode 16) until they arrive. That is phase `submitted` with `spooling` set, shown as "Sending the session's files…", and its time counts toward the wait -- but only for 15 minutes from `StageInStart`, else `QDate`. The schedd runs no periodic expressions on that hold and aborts it only after 12 hours, so an upload that died (the API server restarted mid-upload) would read as sending all that time; past the window it is a hold, "The session's files never finished uploading." The jupyter and terminal summaries carry `hold_reason_code`; the app routes never do (and older servers may leave it out), so `settleHold` reads `HoldReasonCode` from `GET /jobs/{id}` for a hold whose code it does not know. Newer servers report this as waiting themselves; the check stays for older ones.

## Platform constraints

These are properties of the server, not preferences. Violating one produces a page that works in `make dev` and breaks when deployed.

- **`Content-Security-Policy: default-src 'self'`.** No CDN scripts, no Google Fonts, no external images, no `eval`. Vendor everything into `web/src/`. The e2e suite records CSP violations (`e2e/fixtures/csp.ts`) and fails on any.
- **Build with a relative base.** `base: './'` in `web/vite.config.ts`. Never hardcode `/site/<id>/`. `profiles.json` is fetched by a relative URL for the same reason.
- **Read `window.__HTCONDOR_APP__.base` for routing**, via `web/src/lib/htcondor.ts`.
- **The server's bar sits above the page** and sets `--htcondor-shell-height`; `main` is padded by it. Anything fixed-position must clear it.
- **`app.yaml` must not contain a `groups` key.** Who may see this app is the operator's decision (`HTTP_API_SITE_APP_<ID>_GROUPS`).
- **Nothing in this repository is secret.** The bundle is served to every member of its groups.

## The loop

```
make check    # lint, typecheck, unit tests, build (which checks profiles.json)
make e2e      # real server in Docker; run for anything touching the API
make bundle   # the deliverable: dist/<app>.zip plus its sha256
```

The demo pool `make e2e` starts has no container runtime: terminals really start there, while JupyterLab and VS Code really wait for a slot forever. The suite uses both. Desktops do not exist on servers before the desktop app type, so the desktop test stands in `/auth/me` and the `/apps` answers with the agreed contract.

**Do not add a dependency without saying why in the commit message.** Every one ships to users inside the bundle and has to satisfy the CSP.

## Shape of the repository

```
app.yaml                     name, description, declared settings. No groups, no id.
web/public/profiles.json     the site's profiles
web/src/lib/api.ts           typed API client -- extend this, don't bypass it
web/src/lib/sessions.ts      one Session from three families; open, stop, watch, launch
web/src/lib/kinds.ts         the kinds and what each create route takes (no imports: the build reads it)
web/src/lib/profiles.ts      the profile checker, and the custom form's parsing
web/src/lib/settings.ts      the site's settings, and the Start form's menu
web/src/lib/poll.ts          visibility-aware polling
web/src/lib/reconnect.ts     riding out a server restart: the gone rule, what is transient, backoff
web/src/lib/watch.ts         one session watched across restarts, for the progress view
web/src/components/          StartForm, SessionList, Progress, StopButton
web/src/app.tsx              the shell: identity, the two views
e2e/                         playwright against a real server
scripts/e2e.sh               starts the server, deploys the bundle, runs the suite
```
