# flama-ai-plugins

Optional pieces of [Flama](https://github.com/JordiParraCrespo/flama-ai) that
the starter deliberately does not ship, packaged so a project can add them back.

```bash
# in your Flama project
pnpm plugin:list
pnpm plugin:add    cli
pnpm plugin:remove cli
```

| Plugin | What it adds |
|---|---|
| `cli` | `apps/cli` — the `flama` command-line interface, driven by scoped API tokens (requires `api-tokens`) |
| `mcp` | `apps/mcp` — the MCP server (stdio + Streamable HTTP), and the API's OAuth provider for MCP clients with its consent screen (requires `admin-api`, which its admin tools call, and `api-tokens`) |
| `runner` | `apps/runner` + `packages/go/*` — the Go service template (REST + WS, API keys) the API delegates long-lived work to, with its own CI workflow, compose service and Helm deployment |
| `docs` | `apps/docs` — the Docusaurus site |
| `helm` | `helm/` — the Kubernetes chart, with the deployments and hosts of the plugins already installed |
| `api-tokens` | `apps/api/src/api-tokens` — `/v1/tokens`, the personal access tokens a script, the CLI or the MCP server acts with, and the consumer module and queries over them; the API's scoped credential, bound to the kernel's `SCOPED_CREDENTIAL` |
| `feature-flags` | `apps/api/src/feature-flags` — flags declared in code, targeted in the database and evaluated on the server: `@RequireFlag`, `GET /v1/feature-flags`, the targeting and audit API, `pnpm check:flags`, and the `useFeatureFlag` hooks, from a module each app loads in its `lib/feature-flags.ts` |
| `admin-api` | `apps/api/src/admin` — `/v1/admin/users`, the user-administration API over Better Auth's `admin` plugin |
| `admin-web` | `apps/admin-web` — the Vite control plane for users, roles and permissions (requires `admin-api`) |
| `admin-mobile` | `apps/admin-mobile` — the Expo control plane (requires `admin-api`) |
| `web-showcase` | `apps/web-showcase` — the Next.js gallery of the web design system, and how to rebuild it after `/design-export-port` |
| `mobile-showcase` | `apps/mobile-showcase` — the Expo gallery of the mobile design system |
| `posthog` | PostHog analytics — the web and mobile adapters behind the kernel's analytics port, each app's own `lib/posthog.ts` passed to `FlamaApp.create({ analytics })`, with their env vars and the origins the web image's CSP admits |
| `revenuecat` | RevenueCat in the mobile app: `apps/mobile/purchases.ts`, configured at launch from per-store keys |
| `sentry` | Sentry in the mobile app: `apps/mobile/sentry.ts`, initialised at launch from `EXPO_PUBLIC_SENTRY_DSN`, reporting the errors the app logs (which is where the kit's error boundaries put what they catch), with the Expo config plugin that uploads source maps and Sentry's Metro factory that stamps each bundle's debug ID |
| `qa` | `qa/` — the scenario-driven Playwright QA pack (requires `admin-web` and `organizations`) |
| `billing` | `apps/api/src/billing` — Stripe subscriptions: checkout, customer portal, webhooks, revenue metrics |
| `bull-board` | `apps/api/src/bull-board` — `BullBoardModule`, the Bull Board dashboard over the API's queues at `/admin/queues`, behind HTTP Basic auth and mounted only when `BULL_BOARD_USERNAME` and `BULL_BOARD_PASSWORD` are set |
| `storage-s3` | The S3-compatible storage driver (AWS, Hetzner Object Storage, MinIO) with presigned reads: `apps/api/src/config/s3-storage.service.ts`, in the API's storage drivers as `STORAGE_PROVIDER=s3`, with its `s3` config section, its `S3_*` settings and the `s3_storage` capability |
| `oauth` | Google and GitHub sign-in: each app's `lib/social-providers.ts` (id, name, capability and brand icon per provider) passed to `FlamaApp.create({ socialProviders })`, their Better Auth settings in its own version of the API's `oauth-providers.config.ts`, the `oauth` config section, the `google_oauth` and `github_oauth` capabilities and their `GOOGLE_*` / `GITHUB_*` settings; each provider is a part of its own, so a project keeps one by deleting the other's |
| `email` | Email delivery: the SMTP (nodemailer) and Resend drivers beside the kernel's console one, `apps/api/src/config/nodemailer-email.service.ts` and `resend-email.service.ts`, in the API's email drivers as `EMAIL_PROVIDER=nodemailer` or `resend`, each with its own config section and settings, and the `email_delivery` capability. Each is separable: a project keeping one deletes the other's files and lines |
| `remote-config` | Remote config in the mobile app: `apps/mobile/lib/remote-config.ts`, the app's tunables under the kernel's `ConfigManager`, cached in MMKV and refreshed from the JSON document at `EXPO_PUBLIC_CONFIG_URL`, read with `useConfig()` (requires `mobile`) |
| `extension` | `apps/extension` — a Manifest V3 Chrome extension to build yours on: popup, side panel, options page and service worker over the consumer product, with sign-in (password and two-factor) against the API's session cookie kept in step across every page, typed messaging and storage over `chrome.*`, a reload-on-save dev loop, a reproducible store zip and a Playwright suite in Chromium (needs the web design system and kit, which ship with `web`) |
| `organizations` | Multi-tenancy — organizations, members, invitations, workspaces, access grants and onboarding. Ships in the starter; this is how a project that pruned it gets it back |
| `agent-audits` | `.agents/skills/frontend-audit` + `.agents/skills/hexagon-audit` — report-only `/frontend-audit` and `/hexagon-audit` review skills over the starter's frontend and API rules; they change no code and open nothing |

## The idea

Flama prunes. `scripts/starter/prune.mjs` ships every app the starter knows how
to build and takes out what a project does not want. A plugin is that in
reverse, and the two halves are deliberately the same machine:

- A plugin **is** a feature entry. Installing writes it into `features.json`,
  the starter's own manifest, marked `"plugin": true`. There is one catalog, so
  from that moment the honesty check covers the plugin and
  `starter:prune --without <id>` removes it.
- **Removal is the pruner.** `plugin:remove` shells out to `prune.mjs`. There is
  no second implementation of "take this feature out" to keep in step, so the
  uninstall path is as tested as the prune path has always been.
- Plugins are **generated, not written**. `scripts/extract.mjs` runs a real
  prune against a scratch copy of the starter, and whatever the prune removed
  *is* the plugin. Nothing is transcribed by hand, so nothing drifts.

Installed source becomes your code. There is no npm package, no version range
and no upgrade command — Flama's own packages are all `private: true`, and a
plugin is the same deal as the starter itself.

`list` and `add` fetch this repository themselves — a depth-1 clone into a
temporary directory, discarded when the command ends — so a project needs no
checkout of it sitting alongside:

```bash
pnpm plugin:add cli --ref v0.3.0              # a branch, a tag or a commit
pnpm plugin:add cli --repo <url>              # a fork
pnpm plugin:add cli --from ../flama-ai-plugins # a checkout you already have
```

`--from` is what this repo's own harnesses use, and the offline route.
`plugin:remove` fetches nothing: it is the pruner, running against the project.

## What a plugin holds

```
plugins/cli/
├── plugin.json              the feature entry, the files, the blocks
├── files/…                  every path the feature owned, copied whole
└── blocks/
    ├── _env_example.txt     a marked block, verbatim, fences included
    └── co-owned/…           blocks shared with features that stay behind
```

Three kinds of thing, because a feature is three kinds of thing:

**Files** are copied whole — `apps/cli`, its docs page. Directories stay
directories and symlinks stay symlinks (every `CLAUDE.md` in Flama is a link to
the `AGENTS.md` beside it).

**Blocks** are the lines a feature contributes to files it does not own: its
`.env.example` section, its entry in the docs sidebar. They are stored verbatim,
fences and indentation included, and inserted immediately above a
`# flama:plugins <slot>` anchor in the host repo. Verbatim because the comment
syntax and indentation belong to the file the block lands in; reconstructing
them would mean guessing, and guessing wrong is a diff that looks like the
plugin edited code it does not own.

**Co-owned blocks** are the awkward ones. `flama:begin mcp|cli` belongs to both
features: it survives while either remains, and the pruner narrows the spec to
whoever is left. So the plugin cannot delete and restore it — it widens the
fence of the block already there, and where no owner is left it puts the body
it carries back as its own. Those bodies are read from the starter by
`scripts/shared-bodies.mjs`; for a block whose owners have all become plugins —
`cli` and `mcp` share two — each plugin's copy is read from the other's, and
`--check` fails when they disagree.

## Proving a plugin

```bash
node scripts/roundtrip.mjs            # every plugin
node scripts/roundtrip.mjs cli --repo ../flama-ai
```

For each plugin, against a scratch copy of a real Flama checkout:

1. Run the host repo's checks on the starter as it ships.
2. `plugin:add` — then run them again, now covering the plugin.
3. `plugin:remove`.
4. **Require the tree to be byte-identical to step 1.**

That last assertion is the whole test. A missing file, a block one line off, an
anchor that drifted, a manifest entry that reformatted the file it landed in —
all of them show up as a diff, and none of them need a working `node_modules`
to catch. The heavier checks (`tsc`, `vitest`, `pnpm build`) belong to the host
repo's CI, which runs them on the plugin's files once installed.

A plugin whose feature the starter still ships — `organizations` — runs one
more step first. There the starter is the source and the plugin a copy of it,
so the copy is held to it: prune the feature from the full starter, install the
plugin, and the tree has to be the starter again, byte for byte, but for the
`"plugin": true` flag on the installed entry. When the starter changes the
feature, this fails until the plugin is extracted again — the same command that
made it:

```bash
node scripts/extract.mjs organizations --repo ../flama-ai
```

Then the ordinary round trip runs from the pruned state, into every shape.

Such a feature leaves no `flama:plugins` anchors in the starter: its fences
are the only mark it makes. So the plugin carries the starter's copy of each
file it has blocks in (`snapshots/`), and the installer merges the blocks onto
the project's copy with `git merge-file` — a project that has edited the file
since still takes them, and one that edited the same lines stops the install.
A plugin whose feature the starter does not ship needs no snapshots — every
block it has sits at a slot — but for a file it `replaces`. The starter ships
its own version of that file, and the feature's is the same lines with the
feature's blocks fenced among them. The starter's prune takes those out whole,
leaving no fence, so the plugin carries its version as a snapshot and the same
merge makes it the project's; removing the plugin gives the starter's back.

Files the feature keeps inside another's tree are skipped by an install into a
project without it: `filesNeed` names the feature (its screens in `apps/web`),
`filesNeedPath` the shared path (its module in `packages/frontend/consumer`).
The other way round — a path inside this plugin's tree that another feature
owns, as the MCP server's organization tools belong to `organizations` — is the
same two keys: the path is a `files` entry of its own with `filesNeed` naming
its owner, and the feature's `json` edit puts it back on the owner's entry.
The owner's plugin, extracted from a starter without that tree, carries the
same files from the plugin that holds them (`filesNeed` naming the holder),
and replays that plugin's files carrying its fences, so either can be added
after the other.

A feature that leaves after plugins reached into its tree works the same way
round. The Helm chart is where the docs site, the runner and the control planes
keep a deployment of their own and a line at the chart's slots; installed
without the chart, they skipped those. So the chart carries them: each file
installed only beside its plugin and put back on that plugin's entry by a
`json` edit, each block woven into the chart's own files at its slot, where the
install trims it for a plugin the project lacks.

Three things are excluded from the comparison, deliberately and visibly:
`.changeset/`, `pnpm-lock.yaml` and `scripts/duplication-budget.json`. The
pruner rewrites a changeset's frontmatter to drop a removed package, and a
plugin restoring that would be rewriting release history it does not own. The
duplication budget is set to the tree as it stands by every prune and every
`plugin:add`, so it follows the project's shape, like the lockfile.

## Adding a plugin

```bash
node scripts/extract.mjs <feature-id> --repo ../flama-ai
node scripts/roundtrip.mjs <feature-id> --repo ../flama-ai
```

The feature has to exist in the starter's `features.json` first — extraction
reads the manifest entry and derives the rest. If a block it removes has no
`flama:plugins` anchor after it, extraction stops and says so: the installer
would otherwise have nowhere to put the block back.

## Known limits

- **A failed install is not undone.** Installing copies files, inserts blocks
  and then widens; a failure at the last step leaves the earlier ones in
  place. `plugin:remove` cleans up, but nothing rolls back on its own.
- **Prose is not restored.** The pruner rewrites config, not sentences; a
  README table or an architecture paragraph naming a plugin is edited by hand
  in the starter, as it always was.
- **Migrations are never reverted.** No plugin ships one yet; when one does,
  `plugin:remove` will warn rather than pretend.
