# Interactive sessions

A site app for an HTCondor access point that gives people one place to start and get back to interactive sessions — JupyterLab, VS Code, a desktop, a terminal — in the spirit of a JupyterHub front page.

- **Your sessions:** every running or pending session of yours, of every kind, newest first: waiting for a slot (and for how long), starting, running, or held (and why). **Open** goes to the session; **Stop** ends it, after asking.
- **Start a session:** choose the app (only those this access point offers), then one of the profiles your site set up for it, or **Custom** to pick the image and resources yourself (and, under **Advanced**, add submit file lines). A name is optional and shows in the list.
- **Progress:** after starting, a page follows it from submitted to waiting for a slot to starting to ready, with a clock on the step it is in and how long each finished step took, then offers **Open**. While it waits for a slot, **Why is this taking a while?** asks the access point how many slots in the pool could run it, and says what to change when none can.

Opening a session opens a new tab at the access point's own page for it (`/interactive/jupyter/<id>`, `/interactive/vscode/<id>`, `/interactive/desktop/<id>`, `/interactive/terminal/<job>`), full-frame (`?frame=full`), which hosts the viewer. This app holds no viewer of its own. Each session's job links to its page in the console (`/jobs/<cluster.proc>`).

It is built from [htcondor-site-app-template](https://github.com/bbockelm/htcondor-site-app-template).

```
make dev      # dev server on :5173, proxying to an API server
make check    # lint, typecheck, test, build
make bundle   # dist/<name>.zip + .sha256 — the thing you deploy
make e2e      # the real API server in Docker, driven through a browser
```

## Profiles

The access point's own profiles take precedence. When `GET /api/v1/interactive/profiles` answers, its list is the whole list: the bundle's `profiles.json` is not used, and an empty list means no profiles. They are set in the access point's configuration:

```
HTTP_API_INTERACTIVE_PROFILES = qgis, jupyter_gpu
HTTP_API_INTERACTIVE_PROFILE_QGIS_TYPE = desktop
HTTP_API_INTERACTIVE_PROFILE_QGIS_LABEL = QGIS desktop
HTTP_API_INTERACTIVE_PROFILE_QGIS_IMAGE = docker://hub.osg-htc.org/bbockelm_public/qgis-desktop-poc:20261214
```

Each profile also takes `_DESCRIPTION`, `_CPUS`, `_MEMORY` (MB), `_DISK` (MB), `_GPUS`, `_GROUPS` and `_EXTRA_SUBMIT`. See golang-htcondor's [`docs/operator/interactive.md`](https://github.com/htcondor/golang-htcondor/blob/main/docs/operator/interactive.md) for the details. The server lists only the profiles the caller may use, in its order. The Start form shows each profile's image and resources read-only and launches it by id; the server fills in the rest.

If the access point predates server profiles, the bundle's `profiles.json` is used instead. Such a server answers the endpoint with a 404, or with its web console's HTML page. Any other failure is shown on the page; the app does not fall back. The **Custom** choice follows the bundle's `allow_custom` in every case.

### The bundled fallback: `profiles.json`

For servers without server profiles, what the Start form offers is in **`web/public/profiles.json`**. Edit it for your site, then `make bundle`. The build checks the file and refuses to produce a bundle from one with mistakes in it, naming each one:

```
public/profiles.json has problems:
  profile "qgis-desktop": unknown key "memory"
  profile "vscode": the API takes no GPU request for VS Code sessions; remove "gpus"
```

The file:

```json
{
  "allow_custom": true,
  "profiles": [
    {
      "id": "qgis-desktop",
      "type": "desktop",
      "label": "QGIS desktop",
      "description": "A Linux desktop with QGIS, in your browser.",
      "image": "docker://hub.osg-htc.org/bbockelm_public/qgis-desktop-poc:20261214",
      "cpus": 2,
      "memory_mb": 8192,
      "disk_mb": 30000
    }
  ]
}
```

| Field | | |
| --- | --- | --- |
| `allow_custom` | optional | `true` adds a **Custom** choice under every offered app, where the user types the image, CPUs, memory, disk and (where the app takes them) GPUs. Default `false`. |
| `profiles[].id` | required | Unique; lower-case letters, digits and hyphens. |
| `profiles[].type` | required | `jupyter`, `vscode`, `desktop` or `terminal`. |
| `profiles[].label` | required | What the user picks, and what the session is called in the list afterwards. |
| `profiles[].description` | optional | One line under the label: what it is for. |
| `profiles[].image` | optional | The container image. Not for `terminal`, which runs on the machine as it is. Left out, the access point's default is used. For VS Code an administrator may pin one, and then this is ignored. |
| `profiles[].cpus` | required | 1 to 64. |
| `profiles[].memory_mb` | required | 256 to 262144. |
| `profiles[].disk_mb` | required | 256 to 1048576. |
| `profiles[].gpus` | optional | 0 to 16, for `jupyter` and `terminal` only. The routes for VS Code and desktops take no GPU request, so a profile asking for one there is refused rather than silently started without it. |
| `profiles[].submit_lines` | optional | Extra submit-file lines, one per line, such as `+ProjectName = "smith_lab"`. The access point checks them and refuses ones that would change what the session is. |

Any other key is an error, so a misspelling cannot quietly fall back to a default.

A profile for an app this access point does not offer is not shown. In particular, `desktop` profiles stay hidden until the access point offers desktops, so one bundle works on servers with and without them. An app is listed only if it has at least one profile, or `allow_custom` is on.

The shipped examples: JupyterLab, JupyterLab with a GPU, QGIS desktop, VS Code and a terminal. Delete the ones you do not want. Name images by a pinned tag where you can, and start each one once before shipping it: a wrong image name holds the session with a transfer error that does not mention the image.

The app reads the file again when it loads, so a hand-edited copy inside a bundle is checked too; profiles that fail are left out and listed at the bottom of the page.

## Settings

An administrator can change what the Start form offers without rebuilding the app, in the access point's configuration. Each setting is `HTTP_API_SITE_APP_<ID>_<NAME>`, where `<ID>` is the app's id upper-cased with hyphens as underscores (for `interactive.zip`, `INTERACTIVE`):

```
HTTP_API_SITE_APP_INTERACTIVE_APPS = qgis, jupyter, terminal
HTTP_API_SITE_APP_INTERACTIVE_JUPYTER_MEMORY = 8
```

Settings need an access point with site-app settings. An older one passes none, and the app behaves as if none were set. A value that cannot be used is ignored and the built-in default is used instead; the browser's console says which and why.

| Setting | What it does | Format | Built-in default |
| --- | --- | --- | --- |
| `APPS` | Which entries the Start form's menu has, in that order. An entry is an app (`jupyter`, `vscode`, `desktop`, `terminal`) or the id of one of the access point's profiles; an app not listed is not offered for new sessions (its running sessions still show). A profile named here gets an entry of its own and is not repeated under its app. An entry this access point cannot serve (an app it does not offer, a profile it does not have) is left out, and the console says so. | Names separated by commas or spaces | Every app the access point offers, in its order: `jupyter, vscode, desktop, terminal` |
| `<APP>_IMAGE` | The container image the Custom form starts with. `JUPYTER`, `VSCODE`, `DESKTOP`. | One image name | JupyterLab: the first JupyterLab profile's, else `quay.io/jupyter/scipy-notebook:latest`. VS Code and desktop: the first profile's, else blank (the access point's own) |
| `<APP>_CPUS` | CPUs the Custom form starts with. All four apps. | Whole number, 1 to 64 | The first profile's, else JupyterLab 2, VS Code 1, desktop 2, terminal 1 |
| `<APP>_MEMORY` | Memory the Custom form starts with. All four apps. | GB, decimals allowed, 0.25 to 256 | The first profile's, else JupyterLab 4, VS Code 4, desktop 8, terminal 1 |
| `<APP>_DISK` | Disk the Custom form starts with. All four apps. | GB, decimals allowed, 0.25 to 1024 | The first profile's, else JupyterLab 4, VS Code 10, desktop 20, terminal 8 |
| `<APP>_GPUS` | GPUs the Custom form starts with. `JUPYTER` and `TERMINAL` only: the other apps take no GPU request. | Whole number, 0 to 16 | The first profile's, else 0 |
| `<APP>_SUBMIT_LINES` | Additional submit file lines the Custom form's Advanced section starts with. All four apps. | Text; `\n` separates lines | None |

`<APP>` is `JUPYTER`, `VSCODE`, `DESKTOP` or `TERMINAL`. The `_IMAGE` to `_SUBMIT_LINES` settings only fill in the Custom form, which the user can still change; they do not touch profiles. Memory and disk are in GB here, as on the form, while server profiles (`HTTP_API_INTERACTIVE_PROFILE_*`) take MB.

Every setting is declared in `app.yaml`, with its description and default, because the access point passes the page only the settings an app declares. Access points from before site-app settings refuse a bundle whose `app.yaml` has a `settings` key, so `make bundle` leaves the declarations out unless told otherwise: `make bundle MANIFEST_SETTINGS=yes` keeps them, and such a bundle then needs an access point with site-app settings.

### A custom app

A custom app, such as a QGIS desktop with its own image, is a server profile. Define it in the access point's configuration (see [Profiles](#profiles)), then put it in the menu, on its own, with `APPS`:

```
HTTP_API_INTERACTIVE_PROFILES = qgis
HTTP_API_INTERACTIVE_PROFILE_QGIS_TYPE = desktop
HTTP_API_INTERACTIVE_PROFILE_QGIS_LABEL = QGIS desktop
HTTP_API_INTERACTIVE_PROFILE_QGIS_IMAGE = docker://hub.osg-htc.org/bbockelm_public/qgis-desktop-poc:20261214

HTTP_API_SITE_APP_INTERACTIVE_APPS = qgis, jupyter, terminal
```

The menu then reads "QGIS desktop", "JupyterLab", "Terminal". A profile id is matched only when it is not also an app's name.

## Deploying

```
make bundle APP=interactive
scp dist/interactive.zip dist/interactive.zip.sha256 ap.example.edu:/etc/condor/webapps/
```

The bundle's **file name is the app's id**: `interactive.zip` is served at `/site/interactive/`. Without `APP=` the name is the repository's directory name.

The operator then names who may see it, once, in the access point's configuration:

```
HTTP_API_SITE_APP_INTERACTIVE_GROUPS = smith_lab
```

A bundle nobody has named groups for is not served at all. Publishing a GitHub release builds the bundle and attaches it (`.github/workflows/release.yml`).

`make bundle` is reproducible: the same source, profiles included, gives the same bytes and digest.

## What it needs from the access point

- Its profiles, from `GET /api/v1/interactive/profiles`, where it has them (see [Profiles](#profiles)).
- The interactive apps it offers, from `GET /api/v1/auth/me` (`interactive`). A server too old to report this is taken to offer JupyterLab, VS Code and terminals, which is what such servers did.
- Session names need a server that stores `display_name`. An older one refuses the field on JupyterLab and terminals; the app starts the session without it, says so, and shows the name in that browser only.
- Opening full-frame needs a console that knows `?frame=full`; an older one shows its ordinary page.
- [Settings](#settings) need a server with site-app settings.
- Desktops need a server with the `desktop` app type and the console page `/interactive/desktop/<id>`. Against an older server they are simply not offered.
- The same session limits, images and policy as the console: everything goes through the same API routes, so the operator's defaults and overrides apply.

## Checks

`make check` runs lint, typecheck, the unit tests (the API client, the session model, the profile checker and the Start form, all against a stubbed `fetch`) and the build. `make e2e` runs the bundle on a real API server in demo mode in Docker; see `AGENTS.md` for what that pool can and cannot start.

## Layout

| Path | What it is |
|---|---|
| `app.yaml` | Name, description and the settings it reads. Not groups, not id. |
| `web/public/profiles.json` | **The bundled profiles**, for servers without their own. |
| `web/src/lib/api.ts` | Typed API client for the interactive routes. |
| `web/src/lib/sessions.ts` | One session model over the three families of routes. |
| `web/src/lib/profiles.ts` | The profile checker, and the reader for the server's profiles. |
| `web/src/lib/profileSource.ts` | Chooses the server's profiles or the bundle's. |
| `web/src/lib/settings.ts` | Reads the site's settings, and builds the Start form's menu. |
| `web/src/components/` | The Start form, the session list, the progress view. |
| `e2e/` | Playwright, against a real server. |
| `AGENTS.md` | Read before changing code, by a person or an assistant. |
