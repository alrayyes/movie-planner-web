# movie-planner-web

[![CI](https://github.com/alrayyes/movie-planner-web/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/alrayyes/movie-planner-web/actions/workflows/ci.yml)
[![coverage](https://codecov.io/gh/alrayyes/movie-planner-web/graph/badge.svg)](https://codecov.io/gh/alrayyes/movie-planner-web)
[![release](https://img.shields.io/github/v/release/alrayyes/movie-planner-web?sort=semver)](https://github.com/alrayyes/movie-planner-web/releases/latest)
[![licence](https://img.shields.io/badge/licence-GPL--3.0--or--later-blue.svg)](LICENSE)
[![production](https://img.shields.io/website?url=https%3A%2F%2Fmovie-planner.ryankes.eu&label=production)](https://movie-planner.ryankes.eu)

A public web client for
[movie-planner](https://github.com/alrayyes/movie-planner) (the
command-line tool that logs the movies you've watched and syncs them to
a CalDAV calendar). Point
it at your own CalDAV server and browse, log, and edit your watch history
from any browser — no install, no account with this service. It's a fully
static site: your browser talks straight to your CalDAV server, with
nothing in between. There's no shared database and no server, of any
kind, that ever sees your credentials — not even in transit. You can
verify this claim yourself: `src/lib/credentials/store.ts` is the only
place credentials are held (the visitor's own browser storage), and
`src/lib/caldav/client.ts`/`src/lib/omdb/client.ts`/`src/lib/tmdb/client.ts`
are the only places they're ever sent anywhere — straight to the
CalDAV/OMDb/TMDb URLs you configured, with no server-side code in this
repo's build output at all
(there's no `src/pages/api/` any more — the build is fully static, see
`astro.config.mjs`). WebMCP tools this app can register for a compatible
in-browser agent (`src/lib/webmcp/`, off by default) run the same way —
in your own page, calling those same `caldav`/`omdb`/`tmdb` clients,
never a new server; see `/docs/webmcp/` on your own deployment, or
locally via `bun run dev`. Only tested against
[Baikal](https://sabre.io/baikal/) so far — other CalDAV servers may or
may not work.

![The calendar overview in light mode](docs/screenshots/overview-light.png)
![The calendar overview in dark mode](docs/screenshots/overview-dark.png)

Using the app itself (connecting your CalDAV server, logging a viewing,
the overview's filters, import/export, keyboard shortcuts) is covered at
`/docs` on your own deployment, or locally via `bun run dev` — this
README is the developer-facing setup, not the usage guide.

**Status:** credentials, the calendar overview, logging (with an optional
room type such as IMAX), editing, bulk
CSV/JSON import and export, and location management (media/venue
picklists) are all built — see
[`openspec/changes/archive/2026-09-04-add-movie-planner-web-app/`](openspec/changes/archive/2026-09-04-add-movie-planner-web-app/)
for the full design. The import/export JSON shape is documented as a
[JSON Schema](public/schemas/movie-viewings.schema.json) — movie-planner's
own canonical field names, so a file either tool produces is readable
by the other. The `/changelog` page's own data shape — parsed from
`CHANGELOG.md`, not a separate file to maintain — has its own
[JSON Schema](public/schemas/changelog.schema.json) too.

## Requirements

- **[bun](https://bun.sh) 1.4 or newer.** It's the package manager, the
  runner for every script below, and the [lefthook](https://lefthook.dev)
  that runs the git hooks.
- Your own **CalDAV calendar** (Baikal or otherwise) to point the app at —
  this project doesn't provision one. **It has to send CORS headers
  permitting this app's origin**, since your browser talks to it directly
  ([which servers work](https://movie-planner.ryankes.eu/docs/connecting/#which-servers-work)
  lists what's been tried):

  ```text
  Access-Control-Allow-Origin: *
  Access-Control-Allow-Methods: GET, PUT, DELETE, REPORT, PROPFIND, OPTIONS
  Access-Control-Allow-Headers: Authorization, Content-Type, Depth
  ```

  Optionally add `Access-Control-Expose-Headers: Retry-After`. When your server
  answers a bulk import with 429 or 423, the browser can then read how long to
  wait. Without it the import still backs off on its own schedule.

  Baikal (and sabre/dav generally) doesn't send these by default — add them
  at whatever sits in front of it (a reverse proxy like Caddy or nginx). A
  request without `Authorization` in the allowed headers, or without a
  preflight `OPTIONS` response answered _before_ it reaches your CalDAV
  server (which would otherwise reject the credential-less preflight
  request with a 401), fails before your credentials are ever checked.
  `test/integration/Caddyfile` in this repo is a complete, tested Caddy
  example fronting a real Baikal instance. For nginx:

  ```nginx
  location / {
      if ($request_method = OPTIONS) {
          add_header Access-Control-Allow-Origin "https://your-movie-planner-web-origin" always;
          add_header Access-Control-Allow-Methods "GET, PUT, DELETE, REPORT, PROPFIND, OPTIONS" always;
          add_header Access-Control-Allow-Headers "Authorization, Content-Type, Depth" always;
          add_header Access-Control-Max-Age 3600 always;
          add_header Content-Length 0;
          return 204;
      }

      add_header Access-Control-Allow-Origin "https://your-movie-planner-web-origin" always;
      add_header Access-Control-Allow-Methods "GET, PUT, DELETE, REPORT, PROPFIND, OPTIONS" always;
      add_header Access-Control-Allow-Headers "Authorization, Content-Type, Depth" always;

      proxy_pass http://your-baikal-backend;
  }
  ```

  Two nginx-specific gotchas, confirmed against a real deployment: without
  the `if ($request_method = OPTIONS) { return 204; }` block, nginx
  proxies the preflight straight through to sabre/dav, which rejects it
  (browsers never send credentials on a preflight) — the request fails
  before your credentials are ever checked, and the browser reports it as
  a plain CORS failure with no further detail. And `add_header` only
  attaches to 2xx/3xx responses without `always`, so an actual request
  that comes back as anything else (like an unreachable-origin 5xx) still
  fails CORS on top of whatever else was wrong.

  If Baikal runs in Docker behind **Traefik** (common with an image like
  `ckulka/baikal`, which bundles its own internal nginx you don't
  otherwise edit), attach a CORS middleware to the router instead of
  touching any nginx configuration directly:

  ```yaml
  labels:
    - "traefik.http.middlewares.baikal-cors.headers.accessControlAllowMethods=GET,PUT,DELETE,REPORT,PROPFIND,OPTIONS"
    - "traefik.http.middlewares.baikal-cors.headers.accessControlAllowHeaders=Authorization,Content-Type,Depth"
    - "traefik.http.middlewares.baikal-cors.headers.accessControlAllowOriginList=https://your-movie-planner-web-origin"
    - "traefik.http.middlewares.baikal-cors.headers.accessControlMaxAge=3600"
    - "traefik.http.middlewares.baikal-cors.headers.addVaryHeader=true"
    - "traefik.http.routers.<your-baikal-router>.middlewares=baikal-cors"
  ```

  Once `accessControlAllowOriginList`/`accessControlAllowMethods` are set
  on a router's middleware, Traefik answers the preflight `OPTIONS`
  request itself and never forwards it to the backend — the same
  short-circuit the preceding nginx `if` block does by hand, without adding a
  second reverse proxy in front of the one already there.

  **Your calendar also has to accept `VJOURNAL` components** — location
  management (the venue/medium picklists this app remembers alongside your
  viewings) stores them in one, and a calendar that rejects the type fails
  every one of those writes with a `403`. On Baikal, this is the "Notes"
  checkbox on the calendar's own settings (ticked by default when creating
  one through Baikal's own "New calendar" form, but easy to miss on a
  calendar you already had, or one set up some other way). Confirmed
  directly: a PUT of this app's own picklist sidecar against a Baikal
  calendar with Notes off returns a `403`,
  `Sabre\CalDAV\Exception\InvalidComponentType`. The viewing itself is still
  saved. The app says on screen that your venue or medium list failed to save,
  keeps the change, and sends it again with the next list save. Reload the
  page before one succeeds and the change is gone.
  `test/integration/provision-baikal.sh` in this repo sets `data[notes]=1` for
  exactly this reason.

- An **[OMDb API key](https://www.omdbapi.com/apikey.aspx)**, optional —
  the optional keys and checkboxes sit under "Optional integrations" on
  the connect form and settings screen. Without a key, logging and
  editing still work, just with no poster/ratings/cross-links. OMDb's
  free tier caps you at 1,000 requests a day; the "Pause OMDb lookups"
  checkbox skips every OMDb call without clearing the stored key, for
  when you're logging or importing a large batch and want to stay under
  that limit, then refresh deliberately once you're done.
- A **[TMDb API key](https://www.themoviedb.org/settings/api)**, also
  optional — enriches an already-matched viewing further (trailer,
  collection, certification, keywords, budget, popularity). TMDb only
  ever runs once OMDb has resolved an IMDb ID for a viewing; without a
  TMDb key, or without an OMDb key set alongside it, nothing changes.

## Installation

```sh
git clone https://github.com/alrayyes/movie-planner-web.git
cd movie-planner-web
bun install
```

## Usage

Build, run and test commands are in [CONTRIBUTING.md](CONTRIBUTING.md). This
section covers what that doesn't: how pages get their data, and where the site
deploys.

Pages that need the whole history (most of them) render from a copy of the
viewings kept in the browser's IndexedDB, then refresh from the CalDAV
server in the background (`src/lib/caldav/viewings-source.ts`). A refresh
asks only for what changed (`sync-collection`, RFC 6578), and reads the
whole calendar where the server can't do that. The copy is keyed by a hash
of the CalDAV URL and username, never holds the password, and is updated by
this app's own writes. Export and import's duplicate check always read
everything from the server.
Settings has a button that clears the copy and the service worker's cache
(`src/lib/cache/purge.ts`), for a device that shows stale data. A separate
"Danger zone" button deletes every viewing on the calendar after a typed confirmation
(`src/lib/caldav/purge-calendar.ts`).

`bun run build` writes a plain static site to `dist/`, nothing specific to
any one host, and no account is needed to build, run, or test this repo.
This deployment happens to run on a Cloudflare Worker (`wrangler.jsonc`'s
static-assets mode), whose own GitHub integration builds and deploys on
every push (preview builds per pull request, production on `main`),
independent of the [release job](.github/workflows/release.yml), which
only tags versions — but that's this repo's own hosting choice, not a
requirement of the app itself. Point any static host at `dist/` and it
works the same way.

The build also writes a content security policy, `nosniff` and a referrer
policy into `dist/_headers`. Cloudflare reads that file. On another host, send
the same headers yourself. The policy lets the app reach any HTTPS server, and
runs only its own scripts.

The site has no analytics unless you ask for it. If you serve it through
Cloudflare with [Web Analytics](https://developers.cloudflare.com/web-analytics/)
on, build with `CLOUDFLARE_WEB_ANALYTICS=true`. That lets Cloudflare's script
run and says so on `/privacy`.

## Screenshots

Every page except the four the footer links to (About, Disclaimer, Privacy,
and the changelog), plus the log-a-viewing wizard, which is a dialog. Each
comes in light and dark. They're drawn from demo
data and regenerated for each release, so they match the version you're
reading.

<details>
<summary>All pages</summary>

<!-- screenshots:start -->

### Connect a calendar

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/connect-dark.png">
  <img
    src="docs/screenshots/pages/connect-light.png"
    alt="Connect a calendar"
    width="640">
</picture>

### Overview

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/overview-dark.png">
  <img
    src="docs/screenshots/pages/overview-light.png"
    alt="Overview"
    width="640">
</picture>

### Log a viewing wizard

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/wizard-dark.png">
  <img
    src="docs/screenshots/pages/wizard-light.png"
    alt="Log a viewing wizard"
    width="640">
</picture>

### Log a viewing

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/log-dark.png">
  <img
    src="docs/screenshots/pages/log-light.png"
    alt="Log a viewing"
    width="640">
</picture>

### Movie details

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/movie-dark.png">
  <img
    src="docs/screenshots/pages/movie-light.png"
    alt="Movie details"
    width="640">
</picture>

### Calendar

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/calendar-dark.png">
  <img
    src="docs/screenshots/pages/calendar-light.png"
    alt="Calendar"
    width="640">
</picture>

### Activity

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/activity-dark.png">
  <img
    src="docs/screenshots/pages/activity-light.png"
    alt="Activity"
    width="640">
</picture>

### Venues

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/venues-dark.png">
  <img
    src="docs/screenshots/pages/venues-light.png"
    alt="Venues"
    width="640">
</picture>

### Venue

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/venue-dark.png">
  <img
    src="docs/screenshots/pages/venue-light.png"
    alt="Venue"
    width="640">
</picture>

### Mediums

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/mediums-dark.png">
  <img
    src="docs/screenshots/pages/mediums-light.png"
    alt="Mediums"
    width="640">
</picture>

### Medium

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/medium-dark.png">
  <img
    src="docs/screenshots/pages/medium-light.png"
    alt="Medium"
    width="640">
</picture>

### Directors

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/directors-dark.png">
  <img
    src="docs/screenshots/pages/directors-light.png"
    alt="Directors"
    width="640">
</picture>

### Director

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/director-dark.png">
  <img
    src="docs/screenshots/pages/director-light.png"
    alt="Director"
    width="640">
</picture>

### Actors

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/actors-dark.png">
  <img
    src="docs/screenshots/pages/actors-light.png"
    alt="Actors"
    width="640">
</picture>

### Actor

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/actor-dark.png">
  <img
    src="docs/screenshots/pages/actor-light.png"
    alt="Actor"
    width="640">
</picture>

### Genres

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/genres-dark.png">
  <img
    src="docs/screenshots/pages/genres-light.png"
    alt="Genres"
    width="640">
</picture>

### Genre

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/genre-dark.png">
  <img
    src="docs/screenshots/pages/genre-light.png"
    alt="Genre"
    width="640">
</picture>

### Movie countries

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/movie-countries-dark.png">
  <img
    src="docs/screenshots/pages/movie-countries-light.png"
    alt="Movie countries"
    width="640">
</picture>

### Movie country

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/movie-country-dark.png">
  <img
    src="docs/screenshots/pages/movie-country-light.png"
    alt="Movie country"
    width="640">
</picture>

### Movie languages

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/movie-languages-dark.png">
  <img
    src="docs/screenshots/pages/movie-languages-light.png"
    alt="Movie languages"
    width="640">
</picture>

### Movie language

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/movie-language-dark.png">
  <img
    src="docs/screenshots/pages/movie-language-light.png"
    alt="Movie language"
    width="640">
</picture>

### Ratings

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/rated-dark.png">
  <img
    src="docs/screenshots/pages/rated-light.png"
    alt="Ratings"
    width="640">
</picture>

### Rating

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/rating-dark.png">
  <img
    src="docs/screenshots/pages/rating-light.png"
    alt="Rating"
    width="640">
</picture>

### Keywords

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/keywords-dark.png">
  <img
    src="docs/screenshots/pages/keywords-light.png"
    alt="Keywords"
    width="640">
</picture>

### Keyword

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/keyword-dark.png">
  <img
    src="docs/screenshots/pages/keyword-light.png"
    alt="Keyword"
    width="640">
</picture>

### Released years

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/released-years-dark.png">
  <img
    src="docs/screenshots/pages/released-years-light.png"
    alt="Released years"
    width="640">
</picture>

### Released year

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/released-year-dark.png">
  <img
    src="docs/screenshots/pages/released-year-light.png"
    alt="Released year"
    width="640">
</picture>

### Released months

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/released-months-dark.png">
  <img
    src="docs/screenshots/pages/released-months-light.png"
    alt="Released months"
    width="640">
</picture>

### Released month

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/released-month-dark.png">
  <img
    src="docs/screenshots/pages/released-month-light.png"
    alt="Released month"
    width="640">
</picture>

### Room types

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/room-types-dark.png">
  <img
    src="docs/screenshots/pages/room-types-light.png"
    alt="Room types"
    width="640">
</picture>

### Room type

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/room-type-dark.png">
  <img
    src="docs/screenshots/pages/room-type-light.png"
    alt="Room type"
    width="640">
</picture>

### Missing data

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/missing-data-dark.png">
  <img
    src="docs/screenshots/pages/missing-data-light.png"
    alt="Missing data"
    width="640">
</picture>

### Import

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/import-dark.png">
  <img
    src="docs/screenshots/pages/import-light.png"
    alt="Import"
    width="640">
</picture>

### Shared viewings

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/shared-dark.png">
  <img
    src="docs/screenshots/pages/shared-light.png"
    alt="Shared viewings"
    width="640">
</picture>

### Settings

<!-- biome-ignore format: inline HTML -->
<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/screenshots/pages/settings-dark.png">
  <img
    src="docs/screenshots/pages/settings-light.png"
    alt="Settings"
    width="640">
</picture>

<!-- screenshots:end -->

</details>

## More documentation

- [User guide](https://movie-planner.ryankes.eu/docs/): connecting a server,
  logging, import and export, and the rest, as built from `src/content/docs/`.
- [Architecture](ARCHITECTURE.md) and the [decision records](docs/adr/): how
  the system fits together, and why it is built that way.
- [Calendar schema](docs/calendar-schema.md): what this app reads and writes on
  the CalDAV calendar, and how it lines up with the command-line tool's.
- [Design references](docs/design/README.md): the Stitch screens used for the
  October 2026 UI audit tickets.

## Reports

CI publishes the latest green `main` run's reports:
[coverage](https://apis.ryankes.eu/movie-planner-web/reports/coverage/)
([Cobertura XML](https://apis.ryankes.eu/movie-planner-web/reports/coverage/coverage.xml))
and the JUnit XML for the
[unit](https://apis.ryankes.eu/movie-planner-web/reports/tests/unit.xml) and
[end-to-end](https://apis.ryankes.eu/movie-planner-web/reports/tests/e2e.xml)
tests, and the
[Lighthouse reports](https://apis.ryankes.eu/movie-planner-web/reports/lighthouse/)
for the home page and the docs.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the toolchain, the hooks, and how
a change gets reviewed and released.

CI runs the browser tests in a prebuilt Playwright image, so a Playwright
bump has to move the image tag in the workflows too. CONTRIBUTING.md has the
detail.

## Licence

[GPL-3.0-or-later](LICENSE).
