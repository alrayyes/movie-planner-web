# Contributing

This file is for whoever changes this codebase. The [README](README.md) is
for whoever runs it.

## Getting set up

- **[bun](https://bun.sh) 1.4 or newer.** Runtime, test runner, package
  manager for the linter, and the [lefthook](https://lefthook.dev) that
  runs the git hooks.
- **[Docker](https://docs.docker.com/get-docker/)** for the prose style check
  and the integration tests (`bun run test:integration:up`). The hooks run
  `scripts/vale.sh`, which runs Vale in a
  [container image](https://github.com/alrayyes/vale) that carries both style
  packages, so there's nothing else to install. `.github/vale/Dockerfile` is the
  one place the image is pinned, and Dependabot bumps it there. In an older
  clone, delete anything untracked that's left under `styles/`.

  `ltex-cli-plus` and ShellCheck run from images pinned under `.github/ltex/` and
  `.github/shellcheck/`, so you need Docker and nothing else; the first run pulls
  the image. The pre-push hook checks only the Markdown in your push, and all of
  it when `.ltex.json`, `scripts/lint-mechanics.sh` or the LTeX pin changed, so
  a push with no prose never starts the JVM. CI, and `bun run lint:mechanics` by
  hand, check every document.

One command installs the linter, the git hooks, and their dependencies:

```sh
bun install
```

An uninstalled hook silently does nothing, which is worse than not having
one, so the `prepare` script runs `lefthook install` for you. You find out
at the pipeline otherwise, not at the commit.

`lefthook install` failing (no `.git` directory, no network) doesn't fail
`bun install` itself — Cloudflare's own build runs `bun install` too, and
a hook-installation failure there has no business blocking a deploy. Real
contributors always have a `.git` checkout, so this never bites locally.

## Everyday commands

Every one of these is what a hook or CI runs — see `lefthook.yml` and
`.github/workflows/*.yml` for exactly which.

```sh
bun run dev
bun run build
bun run check                # astro check (.astro, .ts), then svelte-check (.svelte)
bun run test                 # test:unit then test:e2e
bun run test:unit            # bun test, against a mocked fetch
bun run test:e2e             # playwright, against a build served through wrangler,
                             # in a loopback-only network namespace (see CLAUDE.md)

bun run lint                 # biome check ., the check-only form
bun run lint:tailwind        # oxlint, the @shadcn/lint Tailwind rules
bun run format                # biome check --write ., the fixer

bun run format:check         # biome format (md/yml) and prettier --check (.astro), add --write to fix
bun run lint:md
bun run lint:prose           # vale
bun run lint:mechanics       # ltex-cli-plus, every document (the pre-push hook checks only the pushed ones)
bun run lint:claude          # cclint on CLAUDE.md and .claude/settings*.json
bun run mutation             # Stryker over all of src/lib: about nine minutes, scores about 50
bun run lighthouse           # Lighthouse's cache, latency, render-blocking and unused-JavaScript audits against a running `bun run preview`; add `--out <dir>` to keep the reports
bun run screenshots          # every page's README picture, light and dark, into docs/screenshots/pages/
```

The pre-push hook starts no browser: it runs the unit tests, and CI runs the
Playwright specs. Run `bun run test:e2e` yourself when your change can break
them. CI fails a test that passed only on retry and names it, so fix the flake
instead of rerunning the job. `scripts/e2e-ci.sh` runs the suite a second time
only when its web server stopped answering. The specs run in UTC and `en-US`
whatever your machine is set to.

A job only runs when a file it covers changed. CI's `changes` job and the
pre-push hook's `glob:` values both read their lists from
`scripts/changed-groups.ts`, and its test fails when they drift. A job skipped
that way reports success, so a docs-only pull request still merges. A change
to `ci.yml` itself wakes every job, and a push to `main` runs them all.

Branch protection requires three checks: `ci-status`, `check` and `secrets`.
`ci-status` passes when every other job in `ci.yml` passed or was skipped, so
a red `audit`, `security` or `integration` blocks a merge too. `check` is the
pull request title lint and `secrets` is the `gitleaks` scan. Both live in their
own workflows, which `ci-status` can't wait on, so they stay required beside
it.

The `audit` job runs `alrayyes/advisory-scan` in gate mode on pull requests: it
audits the base and the head and fails only on advisories the pull request
adds, so a new advisory never turns an unrelated pull request red. Everything
already on `main` lives in one open `Dependency advisories` ticket, which the
`advisory-scan` workflow keeps current daily, on lock file pushes, and on demand
(`gh workflow run advisory-scan.yml`). Nothing is ignored: an advisory with no
patched release stays in that ticket until one ships.

## Mutation testing

Stryker mutates `src/lib` and checks that a test fails for each change. A
mutant that survives means no test pins that line. CI runs it on pull requests
only, over the lines the pull request changed
(`scripts/stryker-changed-lines.ts` turns the diff into `file:start-end`
ranges), and `thresholds.break` is 100: a surviving mutant in code you wrote
blocks the merge, and the survivors in code you didn't touch don't. A change
with no `src/lib` source line skips the job. It isn't in the pre-push hook,
because it would add minutes to every push for a check CI already runs.

To try your own change before pushing:

```sh
bunx stryker run --mutate "src/lib/ui/heatmap.ts:70-90"
```

`src/lib/ui/classes.ts` is left out: it's Tailwind class strings, and no unit
test can tell a mutated one from the original. The inherited survivors are
still being worked down, which is why CI mutates only changed lines. The
runner is `@hughescr/stryker-bun-runner`, which collects per-test coverage
through bun's inspector, and Stryker itself needs Node 22 or newer.

## Integration tests

`bun run test:unit` mocks every outbound CalDAV call; it proves the client
code is internally consistent, not that it actually speaks CalDAV
correctly to a real server. `test/integration/` closes that gap — real
Baikal and a Caddy TLS terminator, in containers:

```sh
bun run test:integration:up     # docker compose up, then runs Baikal's install wizard
bun run test:integration        # the actual tests, against that real instance
bun run test:integration:down   # tear down
```

Run it as often as you like against the same containers. A test that needs a
starting state sets it up itself, and the others work with whatever is already
there, so nothing has to be reset in between.

Not part of `bun run test` or the default pre-push hook — it needs Docker,
which the rest of the suite doesn't, and CI runs it as its own `integration`
job. See `test/integration/compose.yaml`'s header comment for why
this layer exists at all, and `provision-baikal.sh`'s comment for why
provisioning is a scripted form-post replay rather than an API call —
Baikal has no non-interactive install path.

`cli-import.integration.test.ts` is the cross-tool half of this layer: a
real `movie-planner` command-line tool container
(`ghcr.io/alrayyes/movie-planner:latest`, a public image — no registry
auth needed) importing a file shaped like this app's own "Export as
JSON", against the same Baikal instance. Needs nothing beyond what's
already documented earlier — `bun run test:integration` pulls the image
itself the first time it runs.

## How it fits together

[ARCHITECTURE.md](ARCHITECTURE.md) is the one-page map, with the decision records
in `docs/adr/` behind it. The rest of this section is the contributor's view.

There's no server-side app code — `astro.config.mjs` builds a
fully static site. `src/lib/caldav/client.ts` and `src/lib/omdb/client.ts`
run in the browser and call the visitor's own CalDAV/OMDb servers
directly, using whatever credentials the visitor entered (held only in
their own browser's IndexedDB, per `src/lib/credentials/`). This means any
CalDAV server a visitor points the app at has to send CORS headers
permitting this app's origin — README.md documents the exact headers, and
`test/integration/Caddyfile` is a real, tested example. See
`openspec/specs/` for the capability specs this app was built against
(`openspec/changes/archive/` holds the completed change that shipped
them). [`docs/calendar-schema.md`](docs/calendar-schema.md) lists every
iCalendar property this app reads and writes, and how it differs from
what the command-line tool writes.

Lint also fails on a function over cognitive complexity 15, a thrown
non-error, a skipped test and an export from a test file. The functions that
were already over the limit carry a `biome-ignore` comment, counted in
`scripts/lint-config.test.ts`. That count only goes down: split a function, then
delete its comment and lower the number.

Biome only lints a `.astro` file's frontmatter script, not the template below
it — a frontmatter import or prop used only in the template reads as unused
unless that line carries a `// biome-ignore` comment (see any page under
`src/pages/`, or `src/layouts/Layout.astro`). `public/` is scoped off Biome
entirely — Prettier (with `prettier-plugin-astro`) formats `.astro` files, and
`astro check` is what actually type-checks them, template included. It skips
`.svelte` files, so `svelte-check` runs after it and fails on warnings too.
`tests/smoke.spec.ts` demonstrates the Playwright pattern against the built
output rather than the dev server — see `playwright.config.ts`'s comment for
why `wrangler dev` serves it instead of `astro preview`.

CI runs the two jobs that drive a browser (`test` in `ci.yml` and `screenshots`)
in [`ghcr.io/alrayyes/ci-playwright`](https://github.com/alrayyes/ci-playwright),
an image that already holds the Playwright browsers, so no job downloads
Chromium. Each of those jobs still installs the bun that `package.json` pins,
because the image's own copy lags it. The image tag must equal the
`@playwright/test` version exactly, and it is pinned by digest as well.
`scripts/playwright-image.test.ts` fails when a workflow's image tag,
`package.json` and `bun.lock` disagree, or when one of those jobs stops
installing the pinned bun, so a Playwright bump changes all of them together.
Locally the suite uses the browser you installed once with
`bunx playwright install chromium`.

Dependabot can't edit the image pin, so
`.github/workflows/pin-playwright-image.yml` does it. When a Dependabot pull
request changes the `@playwright/test` version, the workflow runs
`bun scripts/pin-playwright-image.ts`, which reads the `@playwright/test`
version, asks `docker buildx imagetools inspect ghcr.io/alrayyes/ci-playwright:<version>`
for the digest, rewrites the image in every workflow and pushes one commit to
the branch. It pushes with `RELEASE_TOKEN`, since a push made with
`GITHUB_TOKEN` starts no CI. Only the push step gets that token, and the job
checks out the head SHA, so a push in between fails rather than racing.
Dependabot's runs read Dependabot secrets, so `RELEASE_TOKEN` must exist as one
too: `gh secret set RELEASE_TOKEN --app dependabot`. The job fails with that
hint when it is empty. A bump that leaves `@playwright/test` alone skips the
job, so a registry blip can't fail it.

Once the job has pushed, Dependabot stops updating that pull request, because
the branch has a commit it didn't make. If the branch falls behind or conflicts,
comment `@dependabot recreate`; the job pins the image again on the fresh branch.

A tag only exists once the `ci-playwright` repo has built that Playwright
version, and the job fails if it hasn't. Wait for that build, then re-run the
job. The tag moves whenever the image rebuilds, which is why the digest is pinned
too. If the job can't run, do the same by hand: set the image to the new tag and
digest in both `ci.yml` and `screenshots.yml`, and check the image has what the
jobs need, such as `gpg` for `codecov-action`:
`docker run --rm --entrypoint sh <image> -c 'command -v gpg'`.

## Keeping docs and the about page current

`src/content/docs/docs/*.md` (the `/docs/*` site) and `src/pages/about.astro`
both describe specific, current app behaviour — a new page, a changed
workflow, a UI feature worth a screenshot. Update whichever of them your
change actually affects in the same pull request, the same rule as the
README: a docs page or the about page that's gone stale costs the next
visitor (or agent) more than the two extra lines would have.

## README screenshots

`bun run screenshots` takes one picture of every page, light and dark, from
demo data (`tests/support/demo.ts`) with the browser's clock fixed, and
`bun scripts/readme-gallery.ts` rewrites the README's gallery from the same
list in `scripts/page-gallery.ts`. Normal test runs skip it, since it rewrites
tracked files. The README's top pair (`docs/screenshots/overview-*.png`) and the
About page's pictures (`public/screenshots/`) come from `tests/screenshots.spec.ts`
instead. You don't run any of it by hand for a release: the `screenshots`
workflow does it on release-please's pull request and pushes one commit to
it, so merging the release ships the new pictures.

A page you add under `src/pages/` needs an entry in `scripts/page-gallery.ts`,
or a place on its footer list if the footer links to it. A unit test fails
until it has one.

## Dead code

[Knip](https://knip.dev) runs twice. `bun run knip` fails on an unused file,
export or dependency, in the pre-push hook and in CI. `bun run knip:production`
leaves the tests out, so it also lists code that only a test reaches. It runs
in CI only and never fails on a finding. Read a finding before you delete
anything: an export a test imports may still be used inside its own file.

The findings that were there when the check arrived are listed in
`.knip-suppressions.production.json`. Don't add to it. In `knip.jsonc`, a
trailing `!` marks what counts as production.

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org/):
`type(scope): description`, types `feat`/`fix`/`docs`/`style`/`refactor`/
`perf`/`test`/`build`/`ci`/`chore`/`revert`. Subject under 50 characters,
lowercase, no trailing full stop. commitlint enforces the shape at
commit-msg and again in CI; the length and case rules are tighter than what
it checks, so hold to them anyway.

## Branching, review, and release

Every change goes through a pull request — nothing is pushed straight to
`main`, including the bootstrapping that built this repo. The default
branch is protected, so a direct push is rejected, not just discouraged.

The pull request **title** has to be a valid Conventional Commit too —
`pr-title.yml` checks it. commitlint only ever reads commit objects, and a
squash merge defaults its commit message to the pull request title, so this
is the only check standing between a badly titled pull request and a bad
message on `main`.

Once a pull request's checks are green, squash-merge it and delete the
branch. [release-please](https://github.com/googleapis/release-please)
reads the Conventional Commits on `main` and keeps a release pull request
open with the next version and changelog entry; merging that one tags the
release. Nobody picks a version by hand.

A release means the site changed: frontend code, or a production dependency.
A commit whose files are all under `.github/`, `docs/`, `openspec/`,
`scripts/`, `styles/`, `test/`, `tests/` or `.claude/` is skipped by
release-please (`exclude-paths` in `release-please-config.json`), whatever
its prefix. Dependabot's `bun` pull requests start as `chore(deps)`, and the
`dependabot-release-type` workflow changes the title to `fix(deps)` when the
pull request changes `dependencies` in `package.json`, so a dev-tooling bump
deploys without cutting a version.

Deploys are separate from all of this: Cloudflare's own GitHub integration
watches the repo and builds/deploys on every push (preview per pull
request, production on `main`), configured on the Cloudflare dashboard,
not in this repo's workflows.
