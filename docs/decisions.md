# Decisions

Short log of choices made where the brief left room. Newest at the bottom of each section.

## Tooling

- **D1. `@cloudflare/vitest-plugin` instead of `@cloudflare/vitest-pool-workers`.** The
  latter is deprecated and renamed; the plugin is the same project (tests run in workerd
  against a real D1). Vitest is pinned to 4.1.x: plugin 1.4.0 fails to start with Vitest 5.
  Storage is shared by the tests of a file, so `test/setup.ts` empties every table before each test.
- **D2. Biome for lint and format.** One dev dependency instead of ESLint + typescript-eslint
  + Prettier. `noDangerouslySetInnerHtml` is an error.
- **D3. TypeScript 7 (native compiler).** Current stable; typechecks Hono JSX fine.
- **D4. Runtime types from `@cloudflare/workers-types`**, and `wrangler types --include-runtime=false`
  for the small generated `Env` (`worker-configuration.d.ts`, committed). Generating runtime
  types too would commit a 600 KB file.
- **D5. htmx is vendored from the `htmx.org` npm package** (dev dependency, `npm run vendor:htmx`),
  so the version is tracked and updatable, and nothing is loaded from a CDN.
- **D6. Accepted dev-only audit findings.** `npm audit` reports esbuild (via drizzle-kit) and
  sharp (via miniflare). Both are local tooling, never bundled into the Worker.

### Dependencies

| Package | Why |
| --- | --- |
| `hono` | Router + JSX server rendering (brief). |
| `drizzle-orm` | Typed queries and schema (brief). |
| `zod` | Validation of every form and import row (brief). |
| `jose` | Access JWT verification against the team JWKS (brief). |
| dev: `wrangler`, `drizzle-kit`, `typescript`, `vitest`, `@cloudflare/vitest-plugin`, `@cloudflare/workers-types` | Build, migrations, types, tests. |
| dev: `@biomejs/biome` | Lint + format (D2). |
| dev: `htmx.org` | Source of the vendored `htmx.min.js` (D5). |
| `lucide` | Icons (shadcn/ui's default set), rendered as inline SVG on the server (D85). |
| `tailwind-merge` | `cn()`: a caller's classes override a component's defaults, as in shadcn/ui (D86). |
| dev: `tailwindcss`, `@tailwindcss/cli` | Build `public/static/app.css` from `src/styles/app.css` (D81). |
| `@cloudflare/workers-oauth-provider` | OAuth 2.1 server for the MCP endpoint: client registration, PKCE, tokens, refresh, revocation, discovery metadata, grants in KV with hashed tokens and encrypted props (D115). Cloudflare's library, MIT. |
| `@modelcontextprotocol/server` | The official MCP TypeScript SDK (v2 server package): protocol, tool schemas from zod, a stateless HTTP handler for both protocol revisions (D115). Apache-2.0; depends only on zod and its own core package. |

## Data model

- **D10. Whole domain schema in the first migration.** The model is fully specified, so the first
  real deployment gets a stable database; later milestones add migrations only when needed.
- **D11. `moq_milli` and `pack_size_milli`.** The brief names them `moq`/`pack_size`; quantities
  are thousandths everywhere, so the columns say so. CSV columns stay `moq` and `pack_size`.
  `pack_size_milli = 0` means "no pack constraint".
- **D12. `updated_by` on every table** in addition to `created_by`, so the email is stored on
  every write, not only on creation.
- **D13. Timestamps are ISO-8601 UTC text, dates `YYYY-MM-DD` text.** Readable in exports and
  sortable as text.
- **D14. `cost_cents = NULL` means unknown cost.** Zero is a real cost (free parts); unknown
  makes roll-ups incomplete.
- **D15. Free-text columns are `NOT NULL DEFAULT ''`.** Simpler forms and comparisons.
- **D16. `builds.qty_milli`** (default 1 unit) so sub-assemblies can be pre-built in batches.
  A serial-tracked product is built one unit per build (enforced in M4).
- **D17. A build posts its `build_output` move exactly once**, enforced by a partial unique index
  on `stock_moves(ref_type, ref_id) WHERE reason = 'build_output'`. A double submit aborts the
  whole completion batch instead of double-counting.
- **D18. Part refs are case-sensitive, but a ref differing from an existing one only by case is
  rejected** (form and import), to avoid near-duplicates like `abc-1` / `ABC-1`.
  Supplier names are unique case-insensitively (checked in the app).
- **D19. Kind rules.** Only `buy` and `make` parts can be serial-tracked. A part with stock moves
  cannot become a `kit` or a `fee` (they are never stocked).
- **D20. Serial numbers are recorded, not inventoried (v1).** Serials are stored on moves and
  as-built lines and are searchable, but a build does not require the serial to be "in stock".
  The company can start without scanning every receipt.

## Assemblies

- **D21. Explosion and cost roll-up run in TypeScript over an in-memory graph** (`src/domain/assembly-graph.ts`),
  loaded once per request: easy to unit-test and to extend with per-line choices. Recursive CTEs are used
  where SQL is the natural fit: where-used and the cycle check on save (`src/domain/assemblies.ts`).
- **D22. Which assembly is used below the top level:** the part's active `std` variant, else its only active
  assembly, else the active assembly with the lowest id. Variants are chosen explicitly only for the top-level assembly
  (e.g. when planning a build).
- **D23. Active assemblies stay editable**, with a warning; archived assemblies are read-only. "New revision" copies the
  lines into a draft; activating it archives the previous active assembly of the same parent and code (one batch).
  Done builds keep their as-built record, so editing an assembly never rewrites history.
- **D24. Cycle checks cover draft and active assemblies** (archived ones are ignored), on every line added, when
  an archived assembly is activated or restored, and on import (whole resulting graph checked in memory).
- **D25. Costs are rolled up in millicents** (cents × 1000) so fractional quantities (0.35 m of cable)
  stay exact to a thousandth of a cent; display rounds half away from zero. A `make`/`kit` part without an
  active assembly falls back to its standard cost; any missing cost marks the result incomplete and names the parts.
- **D26. Exploded quantities round up** to the thousandth (never under-pick).
- **D27. `assemblies.csv` replaces the lines of each assembly it mentions**, grouped by (parent_ref, code, revision).
  Defaults: code `std`, revision `Rev1`, status `draft`. All rows of a group must share a status; an `active`
  group archives the previous active assembly of the same parent and code.
- **D28. The tree view shows the full structure** (no stock consumption); the exploded list can optionally
  take sub-assemblies from stock, as builds will.

## Stock

- **D50. One count engine** (`planCounts` in `src/domain/stock.ts`) for `stock.csv` and the count screen:
  the counted quantity becomes a `count` move for the difference with on-hand at commit time.
- **D51. Adjustments need a reason** (stored in the move's note) and refuse `kit`/`fee` parts. A serial on a
  serial-tracked part implies a quantity of ±1. Negative on-hand is allowed (the stock list flags it): the
  ledger records reality rather than blocking the shop floor.
- **D52. Every move snapshots `unit_cost_cents`** (standard cost for adjustments and counts, PO price for
  receipts), for later audits. Valuation itself uses current costs: buy parts at standard cost, make parts at
  their assembly roll-up (or standard cost without assembly), with an "as of" date that sums moves up to the end of that
  day (UTC). Missing costs are flagged and make the total understated.
- **D53. JSON backup = every table, in foreign-key order, with ids**, plus the last applied D1 migration.
  Restore is admin-only, shows the row counts first, refuses backups from another schema version, whitelists
  columns against the Drizzle schema, and replaces everything in one D1 batch (deferred foreign keys, multi-row
  inserts sized for D1's 100-parameter limit).

## Builds

- **D60. Pick-list choices and serials are plain form fields** (`choice:<path>`, `serial:<partId>:<n>`),
  like the import preview. Changing a "use stock / build now" choice re-renders the pick list (htmx GET with
  the form's values, or a Recalculate button without JavaScript). Completion never trusts client quantities:
  it re-explodes the build with current stock and the submitted choices, then validates.
- **D61. Completion rules:** every unit of a serial-tracked requirement (buy part, or make part taken from
  stock) needs a non-empty serial, no duplicates; a serial-tracked product needs its own serial and is built
  one unit at a time; a sub-assembly that must be built but has no active assembly blocks completion. The
  "picked" checkboxes are a shop-floor aid, not validated. Consuming below zero is allowed with a warning.
- **D62. One batch, fixed order:** consume moves → output move → as-built lines → status update
  (`WHERE status IN ('planned','in_progress')`). A second completion fails on the unique `build_output`
  index and the whole batch rolls back.
- **D63. The as-built record** has one line per serial for tracked parts (qty 1 each) and one aggregated line
  otherwise. Each line freezes the unit cost at completion; the output move freezes the build's unit cost
  including fees. Sub-assemblies "built now" inside a build are not recorded as lines: their components are.
- **D64. Serial traceability:** a component serial that was itself produced by a build links to that build
  (sub-assembly genealogy); the builds search also matches component serials ("where did LED X go?").
- **D65. Cancelling a build frees its serial** (the unique index ignores cancelled builds — migration 0001).
- **D66. Build numbers** are sequential `B-0001`, computed as max + 1 with one retry on a unique conflict.

## Purchasing

- **D70. Shortages = all planned and in-progress builds**, exploded in planned-date order with one shared
  availability map, so sub-assemblies in stock are allotted once. Only `buy` parts are netted:
  `need − on_hand − on_order`; make parts taken from stock are already covered, and make parts that must be
  built without an active assembly are listed apart. A buy part below zero is short of its deficit even when no
  build needs it.
- **D71. "On order" = remaining quantities of draft, sent and partly received POs.** Counting drafts means
  "create draft POs" can be clicked twice without ordering twice; cancelling a draft brings the shortage back.
- **D72. Draft POs** are created per selected supplier at the part's standard cost, rounded to MOQ and pack
  size, expected date = today + the longest lead time of their lines. Parts without supplier cannot be
  ordered until a supplier is set (`supplier_id` is required on a PO).
- **D73. Receiving** is allowed from draft, sent or partial POs (receiving a draft marks it sent). One batch
  posts the receipt moves at the PO price (one +1 move per serial when serials are entered; their count must
  match the quantity), increments `received_qty_milli` in SQL and recomputes the PO status from its lines.
  Over-delivery is accepted.
- **D74. Short shipments:** a sent or partial PO can be **closed** (status `received`) without moves; its
  remainder stops counting as on order. Cancelling is only possible before anything is received; deleting is
  for draft POs and admins only.
- **D75. Numbers** `PO-0001`… are sequential (max + 1, one retry on a unique conflict).

## CSV import / export

- **D30. Dialects.** Delimiter auto-detected (`,` `;` tab), decimals with `.` or `,`, UTF-8 with
  a fallback to Windows-1252 (Excel on Windows). Exports follow the UI language: French uses `;`
  and decimal commas, English `,` and points. Exports start with a UTF-8 BOM and neutralise cells
  that a spreadsheet would run as formulas.
- **D31. Upsert keeps absent columns.** Only `ref` (parts) / `name` (suppliers) is required in
  the header; columns missing from the file keep their current values. New rows still need
  `name` and `kind`.
- **D32. Unknown supplier in `parts.csv` is a row error**, not an automatic creation: typos would
  otherwise create duplicate suppliers. Import suppliers first.
- **D33. Stateless preview.** The preview page carries the CSV text in a hidden field; the commit
  re-parses and re-validates it against the current database, then writes everything in one D1
  batch. No server-side session or temporary storage.
- **D34. `stock.csv` sets on-hand to the counted quantity** via one `count` move for the
  difference (`ref_type = 'import'`). Serial rows (one per serial, qty 1) are accepted only for
  serial-tracked parts that have no stock yet; afterwards, use adjustments.

## Security & UI

- **D40. CSRF: every non-GET/HEAD/OPTIONS request needs an `Origin` equal to the app's origin.**
  A missing Origin is rejected too (all supported browsers send it on POST).
- **D41. Language:** `DEFAULT_LOCALE` from config, overridable per browser with a cookie set from
  the footer. No Accept-Language sniffing, so a shop-floor tablet behaves predictably.
- **D42. Plain forms + POST-redirect-GET; htmx only where it clearly helps** (live search,
  editors). No `hx-boost`; htmx history cache disabled so back/forward always re-fetches.
- **D43. Deploy config is generated** by `scripts/gen-wrangler-config.mjs`, which forces
  `ENVIRONMENT=production`, an empty `DEV_AUTH_EMAIL`, `workers_dev: false`,
  `preview_urls: false`, and refuses `*.workers.dev` hostnames.
- **D44. Money display** uses the `CURRENCY` var (default EUR) for the symbol; amounts are
  formatted from integers without floating point.

## UI refresh

- **D80. shadcn/ui as the design system, ported to Hono JSX.** The app stays server-rendered with htmx and
  a strict CSP, and every feature works as a plain form. shadcn components are React + Radix: they need
  client-side React and set inline styles, which would mean an SPA and a weaker CSP. Instead,
  `src/views/ui.tsx` ports their anatomy (`data-slot`), variants and Tailwind recipes, read from the
  registry with `npx shadcn@latest view @shadcn/<name>`. The official agent skill is not committed (third-party
  content): contributors install it with `npx skills add shadcn/ui` into the gitignored `.claude/skills/shadcn`,
  and `skills-lock.json` records the version used; there is deliberately no `components.json` (no React project for `shadcn init`/`add`).
- **D81. Tailwind CSS v4 as a build step.** `@tailwindcss/cli` compiles `src/styles/app.css` (shadcn neutral
  theme in OKLCH, `@theme inline` mapping, base layer) to `public/static/app.css`, still one static file under
  `style-src 'self'`. The output is gitignored and built by `npm run css`, chained in `dev`, `deploy` and
  `check`, run in CI and the deploy workflow, and declared as wrangler's `build` command (rebuilt on change
  during `wrangler dev`). Sources are listed explicitly (`source(none)` + `@source`), so class names must be
  literal. Every page now composes the components; the stylesheet keeps only value-keyed hooks
  (`.num`, `.kind-*`, `.status-*`).
- **D82a. Nested `<details>` chevrons use `[details[open]>summary_&]:rotate-90`**, not `group-open:`, which
  matches any open ancestor (a closed child under an open parent would show as open). Collapsible cards, the
  pick-list choice (radios styled as a segmented control) and the assembly tree all work without JavaScript.
- **D82. Theme and sidebar state are cookies set by plain links.** A client-side theme switch needs an inline
  pre-paint script to avoid a flash of the wrong theme, which the CSP forbids. `/theme/:mode` (system, light,
  dark) and `/sidebar/:state` set a cookie and redirect back to a local path, like `/lang`; the layout renders
  `class="dark"`/`"light"` and `data-sidebar` on `<html>`. "system" sets no class and follows
  `prefers-color-scheme` (the dark tokens are declared for `.dark` and for `:root:not(.light)` in a media
  query). app.js applies the change in place and calls the same URL in the background.
- **D83. Control sizes follow the pointer.** shadcn's dense 36px controls are kept for mouse users; on touch
  screens (`@media (pointer: coarse)`) `--control-h` is 48px, which keeps the tablet-first touch-target rule.
- **D84. Status colours are extra tokens** (`--success`, `--warning`, `--info`, light and dark) next to the
  neutral theme, for part kinds, statuses, stock alerts and the diagram. No raw palette colours in markup.
- **D85. Icons: the vanilla `lucide` package, rendered as inline SVG on the server** and imported by name
  (only the icons in `src/views/icons.tsx` are bundled). Lucide is shadcn's default icon set (ISC licence).
- **D86. `tailwind-merge` at runtime for `cn()`.** A few KB in the Worker, so `<Button class="w-full">` and
  similar overrides behave as in shadcn without hand-ordered class strings.
- **D87. The assembly diagram is server-rendered SVG.** Mermaid or D3 would need client code and inject `<style>`
  elements (CSP). `src/domain/tree-layout.ts` is a pure, unit-tested left-to-right layout (leaves on their own
  rows, parents centred on their children, so boxes never overlap); the SVG is styled with Tailwind
  `fill-*`/`stroke-*` classes and app.js adds zoom, fit and drag-to-pan. Like the tree view it shows the
  structure without stock: a part used in two places appears twice, each with its branch quantity. Depth and
  "sub-assemblies and kits only" are URL parameters, so every view is a link.
- **D88. Global search reuses each list's own filter** (parts, assemblies, builds with component serials, POs,
  suppliers) and includes archived and closed records, with an exact part reference first.
- **D89. The mobile sidebar is a native popover** (`popover="auto"` opened by `popovertarget`): off-canvas
  with a backdrop, light dismiss and Escape, without JavaScript. From the `lg` breakpoint CSS shows the same
  element as a sticky column, collapsible to icons.

## Pricing

- **D90. Several suppliers per part, one preferred.** Offers live in `part_suppliers` (one row per part and
  supplier: reference, price, MOQ, pack size, lead time, notes). The preferred supplier is still
  `parts.supplier_id`: a pointer, so "exactly one preferred" needs no flag or partial index. The old
  `parts.supplier_ref`, `moq_milli`, `pack_size_milli` and `lead_days` columns are deprecated, never read or
  written: dropping them would rebuild `parts` (a CHECK constraint covers them) under four child tables on
  the live D1, which an additive migration avoids. Migration 0002 copies them into one offer per part.
  An offer price can be unknown: PO lines then use the standard cost, so nothing changes until supplier
  prices are entered. `parts.csv` keeps its supplier columns, meaning the preferred offer;
  `part_suppliers.csv` loads the others.
- **D91. Valuation shows two methods side by side; the company has not chosen one.** *Standard*: on-hand ×
  the standard cost valid on the "as of" date (make parts at their roll-up with today's assembly structure).
  *Weighted average* (PMP): a pure replay of the ledger (`src/domain/costing.ts`) with a running quantity
  and value per part in integer millicents (no rounded average carried over). Receipts enter at the PO
  price and reset the average on empty or negative stock; build outputs enter at the average value of what
  the build consumed plus its fees (recorded output value − recorded consumption, so no schema change);
  other entries at the current average, else the move's recorded cost, else the standard cost. Each method
  flags its own incomplete rows. Old backups no longer restore after migration 0002 (D53).
- **D92. Price history is an append-only log** (`price_history`), written in the same batch as every change
  of a standard cost, an offer price or a selling price (from a form or an import), never updated or
  deleted. Prices actually paid are not copied: they are the receipt moves (at the PO price). The `po`
  source is reserved for a future hook that would update an offer from a receipt (not done: offers change
  only when someone edits or imports them). Before migration 0002
  nothing was recorded, so each cost's history starts with a seed row dated from the part's last update; an
  "as of" date before it falls back to that first value, and the valuation page says so.
- **D93. Selling prices: one per product, optionally overridden per assembly variant**
  (`parts.sale_price_cents`, `assemblies.sale_price_cents`; `assemblies.csv` gains an optional `sale_price` column, one
  value per assembly). Prices exclude VAT. Margins are shown as an amount, as a rate on the selling price
  (*taux de marque*) and as a markup on cost (*taux de marge*), in integer basis points. Planned margin uses
  the standard cost roll-up; actual margin uses completed builds valued at weighted average cost.
- **D94. Ordering from another supplier is a per-line choice on the shortage list.** Lines stay grouped by
  preferred supplier; a line moved to another supplier is re-rounded to that supplier's MOQ and pack size
  and priced at its offer, and lands on that supplier's draft PO. Manual PO lines default to the PO
  supplier's offer price, else the standard cost.
- **D95. Margins page.** "Low margin" means a rate on the selling price under 30 % (`LOW_MARGIN_BP`), a
  starting point to adjust with the company. The stat cards always count every sellable item; the filter
  (planned only = no completed build yet, built = at least one) narrows the table and its CSV. CSV
  percentages are plain numbers with one decimal (no `%`), for spreadsheets. A build's actual cost is
  flagged incomplete when it consumed units whose cost is unknown (they stay "tainted" in the average until
  the stock is used up or a priced receipt resets it).
- **D96. Valuation CSV names both methods.** Columns `standard_unit_cost`, `standard_value`,
  `standard_incomplete` (formerly `unit_cost`, `value`, `incomplete`, same positions) are followed by
  `average_unit_cost`, `average_value`, `average_incomplete`; the dashboard card says "at standard cost" and
  shows the weighted average as its hint. On the shortage list, lines without a preferred supplier can now
  be ordered once a supplier is chosen for them.
- **D97. Part page pricing.** The Purchasing card gave way to a Suppliers card (one row per offer, with the
  last price paid) and a Prices card (standard, planned and weighted average costs, selling price, planned
  margin); the preferred supplier's contact moved to Details. Offers are only for stocked parts (buy, make).
  Unticking "preferred" never leaves a part without one: switch by making another supplier preferred.
  "Use average as standard cost" (refused while the average is incomplete) and "Use preferred offer price
  as standard cost" write the history with a note in the user's language. The price chart is server-rendered
  SVG: standard cost as a step line, prices paid as dots.
- **D98. Margin history is derived, never stored.** *(Amended by D167: before a revision's own price history
  starts, its selling price is its variant's, from the revision active then.)* Each sellable item (`/margins/assemblies/:id`,
  `/margins/parts/:id`) replays the price history (`src/domain/margin-history.ts`, pure core): one planned
  point per day on which the standard cost of a component of its roll-up (buy and fee parts, make and kit
  parts without an active assembly; a rolled-up sub-assembly's own standard cost does not count) or its selling
  price changed, skipping days that did not move it (e.g. the part's price while a variant has its own).
  Same limits as the dated valuation (D91, D92): today's assembly structure, and costs before the history
  started use their first recorded value (flagged). Actual points are the completed builds at weighted
  average cost against the selling price valid on the day each was completed: there is no sales record.
  Snapshots were rejected: they would duplicate data the log already holds and drift from it. The chart
  is the price chart's step-line component, moved to `src/views/chart.tsx`.
- **D99. A supplier price can become the standard cost, on request.** Planned costs and margins follow the
  standard cost, not offer prices (D93), so a supplier going from 2.00 to 4.00 moves nothing until someone
  updates the standard cost. The offer form gains an unticked "Also use this price as the standard cost"
  and `part_suppliers.csv` an optional `set_standard_cost` column (one row per part at most; it needs a
  price). Off by default: the standard cost stays a deliberate choice (it may include freight, or be set
  yearly), and the change is one tick away. Both write the standard cost history with the offer's
  supplier as the note.

## Product images

- **D100. One image per part, in an optional R2 bucket.** D1 was ruled out on its limits: rows and BLOBs
  are capped at 2 MB, BLOBs come back as arrays of numbers, and the JSON backup is built in memory, so
  images would make backups fragile as the catalogue grows. The `IMAGES` binding is optional
  (`imagesBucket(env)`): existing deployments keep working untouched, the deploy workflow adds the binding
  only when `IMAGES_BUCKET` is set, and without it the UI hides image controls (admins see a hint).
  `parts.image_key` (migration 0003, additive) holds a content-addressed key
  (`parts/<id>/<sha256 prefix>.<ext>`), so `/parts/:id/image?v=<hash>` is cached privately for a year and
  a replaced image never shows stale. The object is written before the pointer; the previous object is
  deleted after it. Uploads are typed from their magic bytes: JPEG, PNG or WebP only (no SVG, which could
  carry script; no HEIC, which browsers do not display), at most 10 MB. With JavaScript, `app.js` shrinks
  photos to 1600 px (WebP, else JPEG on white) before upload; without it the server limit applies. Anyone
  can upload or replace (like editing a part); removing is admin-only. The JSON backup holds the keys, not
  the images (README); an image replaced after a backup is lost to that backup. The pages' security
  middleware keeps `Cache-Control: no-store` unless a handler set its own. The parts search now matches any
  supplier's reference on the offers (it still read the deprecated `parts.supplier_ref`, D90).

## Roles

- **D101. Four roles, decided by the app; Cloudflare Access only says who the user is.** `viewer` <
  `operator` < `planner` < `admin`, each able to do what the previous one can (`atLeast()` in
  `src/domain/users.ts`). Operators run the shop floor (builds, stock adjustments and counts, receiving POs);
  planners also edit the catalogue, assemblies, suppliers, offers, prices and POs and use Import / Export; admins
  also confirm imports, delete, archive, restore and manage users. Roles live in a `users` table (migration
  0004, additive, with `settings`), edited by admins at `/users`. Resolution order: `ADMIN_EMAILS` (always
  admin, cannot be demoted from the UI, so there is no "last admin" to protect and no lock-out), then the
  `users` row, else **viewer**: Access stays the only list of who may enter, and admins only promote people.
  Groups from the identity provider were ruled out: one-time PIN has none, and a small team does not need
  them. The role and the cost option are read in one query per request, after the database is set up.
- **D102. One default-deny access policy** *(replaced by D105)* (`accessPolicy` in `src/middleware/roles.tsx`) instead of a guard
  on each of the ~56 write routes: any write needs a planner unless its path is in `OPERATOR_WRITES`, and
  viewers never write, so a POST route added later is closed to operators until listed. Read rules close
  `/users` (admin), `/import/backup.json` (admin), the rest of `/import` (planner), the cost pages (D103)
  and the form pages (`/parts/new`, `/builds/new`, `/stock/adjust`…) to roles that could not submit them.
  `requireAdmin` stays on destructive routes. Pages hide the controls a role cannot use (`atLeast(role, …)`).
  Uploading a part image is now a planner action (editing a part), no longer anyone's (D100).
- **D103. Cost visibility is one admin switch, off by default.** Planners and admins always see costs (they
  edit prices and orders). Viewers and operators see them only when an admin ticks "Viewers and operators
  see costs" on `/users` (`settings.lower_roles_see_costs`); a per-user flag was not needed. Without it,
  pages drop cost columns, cards and sections (the stock value card, offer prices, price history, assembly and
  build costs, PO prices: an operator receives a PO without seeing them); `Money` and `CostView` render
  "Hidden" as a backstop; the moves and assembly explosion CSVs lose their cost columns; margins, valuation and
  the PO CSV are refused. `test/costs-hidden.test.ts` seeds distinctive amounts and checks every page and
  CSV an operator or a viewer can open; it was checked to fail when costs are forced visible.
- **D104. The JSON backup is admin-only** (it was open to any signed-in user, and is the whole database).
  `users` and `settings` are part of it: a restore brings roles back, `ADMIN_EMAILS` still apply. As with
  every migration, backups taken before 0004 are refused (D53).
- **D105. Permissions are named actions, so an API can reuse them** (planned: an MCP server whose OAuth
  scopes map to these names). `src/domain/permissions.ts` holds one table, `area.verb` → least role
  (`parts.edit`, `stock.adjust`, `purchasing.receive`, `costs.view`, `import.commit`, `users.manage`…), and
  `can({ role, seeCosts }, action)` works without HTTP. It replaces D102's path rules (`OPERATOR_WRITES`,
  `READ_RULES`, `requireAdmin`) and every role comparison in pages. The URL → action mapping is declared on
  the route (`requirePermission(action)`) rather than in a second, central path table: the declaration sits
  next to the handler, and `createApp()` refuses to start if a write route has none (Hono lists route
  middleware in `app.routes`), which replaces D102's role floor with a stronger net. Read-only gates are
  router-level (`/margins`, `/import`, `/users`) or route-level (valuation, PO export, form pages); the
  cost sweep (D103) guards them. `costs.view` keeps the admin option: its `min` is planner and lower roles
  get it when allowed; `seeCosts` is that check, computed once per request. Redaction is shared:
  `csvResponse` drops `MONEY_COLUMNS` from every CSV, and `redactCosts()` nulls amounts (`*Cents`,
  `*Millicents`, `rateBp`) in structured data for a future API. Pages are not run through `redactCosts`:
  they drop cost columns at render time, with `Money`/`CostView` as the backstop and the sweep as the proof.
  `test/permissions.test.ts` runs one request per action: refused just below its role, allowed from it.
  Images: the "not set up" hint now shows to whoever may edit parts, rather than to admins only (D100).

## History and undo

- **D106. Every change is a change set, recorded by SQLite triggers.** `change_sets` (who, when, source `ui` /
  `import` / `mcp` / `revert` / `migration`, MCP client name, summary, revertible, the change set an undo
  reverts) and `change_log` (table, row id, `insert` / `update` / `delete`, the full row before and after as
  JSON) are append-only once committed (migration 0005). `AFTER INSERT/UPDATE/DELETE` triggers on the ten
  catalogue and document tables (`HISTORY_TABLES` in `src/db/schema.ts`) copy each row change, cascades
  included, so no code path can forget to log, and the snapshots hold every column. They link rows to the
  change set through `change_context`, a one-row table that the first statements of a batch fill and its last
  statement empties: D1 runs a batch as one transaction and one batch at a time, so the row is never seen by
  another request, and a failed batch rolls it back (the opening statement also replaces a row that an
  interrupted manual script might have left). A write to a tracked table with no change set open is
  aborted (`RAISE(ABORT)`), which makes the history complete by construction: every page, CSV import, build,
  receipt and user change goes through `runChangeSet()` (`src/domain/history.ts`; pages use `saveChanges(c,
  summary, statements)`), which a future MCP tool calls with `source: "mcp"` and its client name; `mcp` is in
  the enum already, so that work needs no migration. Application-level logging was rejected: one missed call
  and a change is gone. A change set that changed nothing (e.g. "start" on a started build) is not kept. Rows that existed
  before 0005 get no backfilled "insert" entry: their later changes carry full before/after rows, so they
  can be undone all the same.
  The ledgers (`stock_moves`, `build_lines`) and `price_history` are not tracked: they are append-only
  already. Updates that only touch who/when (an assembly "touched" when a line changes) are not logged.
- **D107. The trigger SQL is generated from the Drizzle schema.** `npm run -s db:triggers`
  (`scripts/history-triggers.mjs`, Node 22.18+ type stripping, no new dependency) prints `DROP TRIGGER IF
  EXISTS` + `CREATE TRIGGER` for every tracked table; its output is appended to the migration. A column added
  to a tracked table therefore needs `npm run db:generate` then `npm run -s db:triggers >> migrations/<new>.sql`:
  `test/history.test.ts` fails otherwise, because it compares the columns of each table in the migrated
  database (`PRAGMA table_info`) with the columns its triggers capture, compares the triggers with the
  generator's output, and checks that every table is either tracked or listed as untracked. Data migrations
  that write to a tracked table must open a change set themselves (`source 'migration'`, see CLAUDE.md).
- **D108. `price_history` is rebuilt to accept the `revert` source.** SQLite cannot alter a CHECK
  constraint, and a revert must record the price it puts back (D109). It is the first table rebuild, allowed
  because nothing references `price_history` (dropping it deletes no other row). drizzle-kit's `PRAGMA
  foreign_keys=OFF/ON` is replaced by `PRAGMA defer_foreign_keys = on`: D1 runs a migration in a transaction,
  where `foreign_keys` is a no-op. Applied with `wrangler d1 migrations apply --local` to a database holding
  data from 0000–0004: price history rows, CHECK constraints and indexes survive.
- **D109. Undo writes a new change set that walks the old one backwards.** An update gets its old values
  back (signed and dated by whoever undoes it), an insert is deleted, a delete is re-inserted with its id and
  its original who/when (ids are never reused: AUTOINCREMENT). It is refused, changing nothing, when a row's
  data columns differ from what the change set left (who/when are ignored, so a later "touch" does not block),
  when a deleted row is used since (a stock move on a part, a line added to an assembly…), when a restored row
  points at a row that no longer exists, or when a restored unique value (a ref, a PO number) is taken. These
  are checked in TypeScript first, a few queries per table, so the message can name the row and who changed
  it; then the batch repeats them as guards (`UPDATE change_context SET conflict = 1 WHERE …` fails the
  `revert_conflict` CHECK) so that a change made in between rolls everything back. Foreign keys are deferred
  in the batch, so rows come back in any order; in-batch reference guards are only needed where a cascade
  would delete silently (lines of an assembly or PO, offers of a part). An undo is itself a change set, so undoing
  an undo re-applies the change. Undoing an import of thousands of rows is one batch of the same size as the
  import.
- **D110. Summaries are stored text, in the author's language, without amounts.** They come from the
  `history.summaries` dictionary at the time of the change ("Edit assembly LAMP-DESK std Rev3"), so the history
  reads like a log of what people did; an MCP client will write its own. Storing a message key with
  parameters and translating at read time was considered: more columns and a contract with API clients, for
  a mixed-language team that does not exist yet. Summaries never contain an amount: every role reads them.
- **D111. What cannot be undone is marked so.** A change set that writes a ledger row (build completion,
  receipts, adjustments, counts, `stock.csv`) is set non-revertible by a trigger on `stock_moves` and
  `build_lines`, so no future caller can forget: these are corrected with reverse moves, as before. Replacing
  or removing a product image deletes the previous file from R2, and so does deleting a part that has an image:
  those change sets are non-revertible too (an undo would point at a missing file). A restore is recorded as
  one non-revertible change set. Undo keeps the price history consistent: every price an undo changes back
  (standard cost, selling price of a part or assembly variant, offer price) is appended with source `revert` and
  the note `#<change set>`; a part or assembly that an undo deletes takes its price history with it, as deleting it
  from its page does.
- **D112. Anyone reads the history; undoing needs the edit rights of everything touched.** The Recent changes
  page and the History tabs are open to every role, with amounts in snapshots nulled by `redactCosts()` (which
  now also matches snake_case `*_cents` keys) and shown through `Money` ("Hidden"); the cost sweep covers the
  history pages and raw cent values. Undo is `POST /history/:id/revert`, declared `history.revert` (operator:
  the lowest role that can edit something), and `revertChangeSet()` also requires the edit action of each
  table touched (`TABLE_ACTIONS`: parts → `parts.edit`, offers → `prices.edit`, assembly lines → `assemblies.edit`, PO
  lines → `purchasing.order`, builds → `builds.plan`, users and settings → `users.manage`…). So an operator
  can undo the planning of a build but not a part edit. Undoing a creation deletes the row with the edit
  right, not the admin-only delete right: the deletion is logged and can itself be undone. D136 adds
  `parts.archive` when the undo changes a part's archived flag.
- **D113. Backups carry the history; a restore does not log its rows.** `change_sets` and `change_log` are in
  the JSON backup (`change_context` is not: it only exists inside a batch). A restore inserts a `suppress`
  context row first, so the triggers stay silent while every table is replaced, then appends one
  non-revertible change set saying who restored which backup. Backups taken before 0005 are refused (D53). The
  history is never pruned: each change stores the rows it touched as JSON (about 600 bytes for a part), which
  a small shop's D1 database holds for years; a pruning or archiving job can come later.
- **D114. History pages.** *Recent changes* (`/history`, in the sidebar for everyone) lists change sets with
  filters on source, user, dates and summary text, 50 per page; a change set's page shows every row it touched,
  field by field ("quantity: 1 → 3"), with names instead of ids, translated kinds, statuses and roles, and
  amounts through `Money`; who/when columns and the deprecated supplier columns of parts are not shown. Parts,
  suppliers, assemblies and POs have a History tab with their own rows and those of their offers or lines (found
  with `json_extract` on the snapshots). The Undo button shows only to those allowed (D112) on change sets
  that can be undone and are not undone already; a refused undo re-renders the page (409) with the reasons.
  The sidebar label lives in the `history` dictionary section (`NavItem.label`).

## MCP server

- **D115. An MCP server in the same Worker, stateless, on the official SDK v2.** AI assistants reach Kitting at
  `/mcp` (Streamable HTTP) on the same Worker and D1 as the app. `@modelcontextprotocol/server` 2.x is the
  current stable line of the official TypeScript SDK; its `createMcpHandler` builds a fresh `McpServer` per
  request, answers 2026-07-28 clients (per-request envelope, `server/discover`) and 2025-era clients (an
  `initialize` handshake served by its stateless fallback) from one factory, and needs no session, so no
  Durable Object. v1 (`@modelcontextprotocol/sdk`) was ruled out: a single package that depends on Express,
  cors, Hono and more, now superseded. The OAuth side is `@cloudflare/workers-oauth-provider` 1.x in its
  one-Worker form (`OAuthProvider`): dynamic client registration at `/register`, S256 PKCE only, `/token` for
  codes, refreshes and revocation, RFC 8414 and RFC 9728 metadata, everything in the `OAUTH_KV` namespace
  (tokens and secrets hashed, props encrypted). Like the images bucket (D100), the binding is optional: the
  config generator adds it only with `OAUTH_KV_ID`, and without it the app is unchanged. No migration: nothing
  of MCP lives in D1.
- **D116. A connection's scopes are a ceiling; the role decides on every request.** `src/domain/mcp-scopes.ts`
  maps each scope to its kind (read or write) and to the permission actions its tools perform (D105); a tool
  declares `{ scope, action? }`. A tool is listed and callable only when the token carries its scope AND the
  user's current access allows it: `/mcp` runs `resolveAccess(email)` on every request, so a demotion or a
  change of the cost option applies to the next call, and nothing about the role is stored in the token. The
  consent page offers only the scopes the role allows (a scope with actions needs one of them; reading needs
  none, as every page reads). This first part offers the four read scopes; write scopes (`catalog:write`,
  `prices:write`, `catalog:archive`, `stock:write`, `builds:write`, `purchasing:write`) are added later as
  table rows with their actions, without changing the checks. The server registers only the allowed tools
  (the SDK's own scope challenge keeps a tool listed, which the rule forbids). A call to a known tool outside
  the token's scopes gets the MCP step-up answer, `403 insufficient_scope` naming the granted scopes plus the
  missing one, so a client can ask again; one the role forbids gets a JSON-RPC error saying so. Never over MCP,
  now or later: user management, backup and restore, CSV import, the connections themselves
  (`NEVER_OVER_MCP`, checked by a test), and no tool deletes permanently or uploads images.
- **D117. Consent behind Access, with the provider's consent helpers.** `/authorize` is an ordinary page behind
  Access (accessAuth says who the user is, there is no second login). It shows the client's name (marked
  unverified, as dynamic registration lets a client pick any name), the redirect host, a warning for a
  loopback redirect, one checkbox per offered scope, Allow and Deny. `beginConsent()` binds the form handle to
  the browser with a cookie, single use, ten minutes; Allow re-filters the ticked scopes by role on the server
  before `approveConsent()`. Requested scopes are pre-ticked; a client that requests none (MCP clients take
  scopes from the challenge, and this server sets no required scope) gets the read scopes pre-ticked, never a
  write scope. The grant's props, encrypted, hold the email and the granted scopes; its clear metadata holds
  the email, client name and redirect host for the connected apps page; its user ID is the URI-encoded email
  (the provider forbids `:` in IDs). Two permission actions: `apps.connect` (every role: connect an assistant
  and revoke one's own) and `apps.manage` (admins: see and revoke everyone's). Errors follow the library's
  rule: redirect to the client only when `parseAuthRequest()` validated the redirect URI, else render locally.
- **D118. Only the OAuth paths skip Access, exactly.** `src/index.ts` sends `/mcp`, `/token`, `/register` and
  `/.well-known/oauth-*` to the provider, and only when `OAUTH_KV` is bound; every other path, `/authorize`
  and `/connected-apps` included, goes through the app's middleware as before (Access JWT, Origin check), so
  `/mcp/x` or `/tokens` still fail closed. Those paths are protected by OAuth instead: the provider rejects a
  missing or invalid bearer token with 401 and a `WWW-Authenticate` pointing at the resource metadata. The
  provider is built per origin and cached, because its canonical resource (`<origin>/mcp`, every token's
  audience) must be an absolute URL; the Worker only answers on its custom domain (D43), or on localhost.
  OAuth runs only over HTTPS or on a loopback host (the library refuses anything else), so `wrangler dev`
  needs `--local-upstream localhost:8787 --upstream-protocol http` (README).
- **D119. Read tools reuse the domain code and speak in references.** Eleven tools over the existing queries
  (`listParts`, `partAssemblySummary`, `whereUsed`, `explode`, `CostCalculator`, `listMoves`, `buildPickList`,
  `computeShortages`, `listPos`…), all annotated `readOnlyHint`. Inputs are what a person would say: part
  references (case-insensitive), an assembly by id or by the reference of the part it builds (+ variant code or
  revision), build and PO numbers; quantities as decimal strings or numbers, parsed by `parseMilli` (never
  floats); lists have a default and a maximum limit. zod validates every input; errors are sentences that say
  what to do next ("Use search_parts to find it"); unexpected errors are logged and returned without details.
- **D120. Results are redacted on the app's fields, then turned into decimals.** Tools return their data with
  the app's integer names (`*Milli`, `*Cents`, `*Millicents`, `rateBp`), so `redactCosts()` (D105) works on
  them unchanged; only then does `toWire()` turn quantities and amounts into decimal strings (`"1.5"`,
  `"12.30"`) with snake_case keys. For a user who may not see costs, amount fields are dropped rather than
  shown as null (null already means an unknown cost) and the result carries `costs_hidden: true`; the server
  instructions say so. A test sweeps every tool as a viewer and an operator for seeded amounts.
- **D121. One CSP exception: the consent form's redirect.** The consent form posts to `/authorize`, which
  redirects the browser to the client's registered redirect URI, and browsers apply `form-action` to that
  redirect. The consent page alone adds that origin (parsed by `URL`, never raw input) to `form-action`;
  everything else in the policy is unchanged, and every other page keeps `form-action 'self'`.
- **D122. Administrators list grants from the KV key layout.** The provider lists one user's grants only. To
  show admins every connection (viewers, who are not in the `users` table, can connect too), the page lists
  `grant:` keys and takes the user ID from `grant:{userId}:{grantId}`, the library's documented storage layout,
  then reads each user's grants through the provider. An admin revoke looks the grant's owner up the same way.
- **D123. Token lifetimes, and what Access removal does not do.** Access tokens last one hour; refresh tokens
  rotate and the grant expires 30 days after the code exchange however often it is used (not sliding), so a
  connection goes back through Access consent at least monthly; dynamically registered clients expire after
  90 days unused; a consent page after ten minutes. Because `/mcp` skips Access, removing someone from the
  Access policy does not stop their assistant until its grant expires: revoke it on the connected apps page
  (the README says so). Superseded in part by D130: only listed users may use MCP, and removing a user revokes
  their grants. Client ID Metadata Documents, which the 2026 authorization spec prefers to dynamic
  registration, are not enabled yet: they need the `global_fetch_strictly_public` compatibility flag, which
  changes every `fetch()` of the Worker; the provider logs a notice about it once per isolate.
- **D124. Testing MCP in workerd.** The vitest config adds an `OAUTH_KV` namespace; `test/mcp-helpers.ts`
  empties it before each test (storage is shared by a file's tests, like D1) and plays a real client:
  dynamic registration, the consent page with its binding cookie, the PKCE exchange, then JSON-RPC calls to
  `/mcp` (answers may be JSON or SSE). `{ OAUTH_KV: undefined }` checks the app without the binding, and
  `ENVIRONMENT: "production"` that every other route still needs the Access JWT.

## MCP write tools

- **D125. Archiving is its own permission.** `parts.archive` and `assemblies.archive` (admin, as before) are split from
  `parts.delete` and `assemblies.delete`: the part archive/unarchive routes and the assembly archive route declare them, and
  the `*.delete` actions now mean permanent deletes only (parts with their offers and images, suppliers, assemblies,
  POs). That lets `NEVER_OVER_MCP` list every `*.delete` action while `catalog:archive` offers archiving.
  `TABLE_ACTIONS` is unchanged: archiving is an UPDATE of `parts` or `assemblies`, undone with `parts.edit` or
  `assemblies.edit` like any edit (as D112 lets the edit right undo a creation); a planner could already bring an assembly
  back with "Set back to draft" or "Activate" (`assemblies.edit`). Amended by D136: undoing a change of a part's
  `archived` flag needs `parts.archive`; assemblies stay as described here.
- **D126. Write scopes are table rows with their actions.** `catalog:write` → `parts.edit`, `suppliers.edit`,
  `assemblies.edit`; `prices:write` → `prices.edit`; `catalog:archive` → `parts.archive`, `assemblies.archive`;
  `stock:write` → `stock.adjust`, `stock.count`; `builds:write` → `builds.plan`, `builds.complete`;
  `purchasing:write` → `purchasing.order`, `purchasing.receive`. As D116 planned, consent offers a scope when the
  role has at least one of its actions, and each tool declares one action of its scope (a test checks it), so an
  operator granted `purchasing:write` may `receive_po` but not `mark_po_sent`. The table is ordered by area for the
  consent page, where write scopes carry a warning badge and are pre-ticked only when the client asks for them.
  `NEVER_OVER_MCP` now also lists the permanent deletes and `history.revert`: undoing stays in the app, where its
  conflicts are shown.
- **D127. Each write tool is one change set through the pages' own rules.** A write tool builds the values its
  page would post and runs the same domain validation and statement builders. The route checks that lived in
  handlers moved to `src/domain` first (`checkPart`, `supplierNameTaken`, `newAssemblyErrors`, `componentError`,
  `archivedAssemblyCycles`, `buildPlanErrors`, `adjustmentErrors`, `planReceipts`, `offerFormStatements`), and the
  routes call them too. `saveChange()` (`src/mcp/kit.ts`) runs the statements with `runChangeSet()`: the user's
  email, source `mcp`, the client's name (kept in the grant's encrypted props at consent; grants made before
  show their client ID) and a summary from `history.summaries` in the deployment's `DEFAULT_LOCALE` (summaries
  are in their author's language, D110; an assistant has none), never an amount. Every result carries
  `change_set_id`, `revertible` (read back, since ledger triggers clear it), and when it can be undone
  `history_path` and `history_url` with a sentence saying how; a call that changes nothing records nothing and
  says so. Edits merge the given fields over the current values (`partToForm`, `offerToForm`, `supplierToForm`),
  so an omitted field never resets: `update_part` keeps prices and the preferred offer's terms. Refusals are
  English sentences built from the same error keys (`field: message`, every problem at once), and nothing is
  written. Inputs are references, names and numbers as people say them; decimals as strings or numbers, parsed
  by the forms' field builders. Annotations: `destructiveHint` when a tool overwrites, archives or removes data,
  or writes the stock ledger (no undo); `idempotentHint` when a second identical call changes nothing more.
  Price history rows keep the source `form`: `price_history.source` has a CHECK without `mcp`, and adding it
  would rebuild the table, which schema changes avoid on D1; the change set records the origin. Specific choices:
  `complete_build` takes serials per part and sub-assembly choices by reference (every place the part appears,
  found by exploding the assembly with no stock) or by the `path` that `get_build` now returns, and refuses serials
  the pick list would not use (the page cannot send them); `update_draft_po` sets a quantity per part (`0`
  removes the line), its expected date and notes work on any PO like its page, its lines only on drafts;
  `create_draft_pos` maps the shortage page's supplier checkboxes (`suppliers`) and "order from" selects
  (`order_from`), refusing an `order_from` the page would silently skip.
- **D128. Over MCP, assemblies change through draft revisions.** `set_assembly_lines` replaces every line at once, each
  checked like the editor's (known, not archived, whole units for serial-tracked parts, no cycle), nothing written
  if one fails. It never edits an active assembly: in one change set it creates the next revision (draft, the active
  one's notes, no copied lines since they are replaced) and inserts the lines (`assembly_id` by a subquery on parent,
  code and revision), and its result says the active assembly is unchanged. `activate_assembly` is the separate, explicit
  step; it archives the previous active revision, which can be activated again (re-checking cycles, as the page
  does). Archived assemblies are read-only (`new_assembly_revision` copies one). The pages still edit an active assembly line by
  line: a person sees each change, while an assistant's batch should be reviewed before builds use it.
- **D129. `list_recent_changes`.** On `catalog:read`, since every role reads Recent changes. Filters are the
  page's (source, user, text, dates) plus `before` for paging; each change set has its summary, source, client,
  undo state, page, and up to 50 row entries (table, operation, record name from `rowName()`, moved to the domain,
  and fields before/after). Snapshot columns are snake_case (`cost_cents`), which `toWire()` does not convert,
  so the tool formats them itself after `entryView()` redaction: decimals, names instead of ids, booleans, and an
  amount the user may not see as `{ field, hidden: true }` with no values. The cost sweep includes it, with a
  logged price change, and also looks for raw cent values.
- **D130. Offboarding: MCP needs a listed user, and removing one revokes their connections.** `/mcp` skips
  Access, so removing someone from Access left their assistant working until its grant expired (D123).
  `resolveAccess()` now also says whether the user is listed (a row on Users, or `ADMIN_EMAILS`); the consent
  page (before any consent transaction starts) and every `/mcp` request require it. The web app is unchanged:
  an unlisted person is still a viewer there, and the consent page explains why they cannot connect. `/mcp`
  answers 403 with a JSON-RPC error rather than 401, as re-authorizing would fail at consent too. Removing a user
  on the Users page revokes all their grants through the provider (when `OAUTH_KV` is bound and the origin can
  run OAuth). The README's offboarding steps: remove from Access, then from Users. Reversible: one condition in
  `mcpApiHandler` and one middleware on `/authorize`; dropping both restores D123. Known limits: undoing a
  "Remove user" restores the row, not the grants (the person reconnects); a users row removed another way (an
  undo of its creation, SQL) leaves grants that the per-call check refuses, and that would work again if the
  person were listed again before they expire (30 days at most).
- **D131. Server instructions for writes.** The instructions returned at `initialize` and `server/discover` now
  say to confirm with the user before any write, that assembly edits go through draft revisions activated
  separately, and that every change can be undone from Recent changes except stock and build ledger operations
  (corrected with reverse movements), which the assistant itself cannot undo. Tool descriptions repeat what
  matters for each tool.
- **D132. The know-how ships with the tools: a skill, in a plugin, in this repository.** `plugins/kitting` is a
  Claude plugin (`.claude-plugin/plugin.json`, the skill `skills/kitting/`, the connector `.mcp.json`), listed by
  `.claude-plugin/marketplace.json` (marketplace `kitting-plugins`, entry `kitting`, a relative source, no version
  of its own since `plugin.json`'s wins). The skill is a concise `SKILL.md` (domain primer, safety rules,
  workflows by tool name) with `references/` for what is only needed sometimes: `tools.md` (every tool: scope,
  permission, inputs, outputs, an example), `glossary.md` (English/French) and `examples.md` (conversations on the
  demo dataset only). Its frontmatter has only `name` and `description` (at most 1,024 characters, claude.ai's
  limit), so the same folder loads in Claude Code, Cowork, claude.ai and any Agent Skills client. The skill states
  what the code does, not what the tool descriptions hope: history links only when `revertible`, the several
  shapes of a refusal (a write's "Refused, nothing was changed", a failed lookup, a role or scope refusal answered
  before the tool runs), `set_assembly_lines` not copying lines into the new revision. Rejected: a skill without a
  plugin (no connector bundled, two installs); documenting the tools only in the README (not loaded when needed).
- **D133. Keeping the skill honest: tests, not review.** `test/plugin.test.ts` (Vitest, `?raw` imports, so it runs
  in workerd like the rest) fails when a registered tool is missing from `references/tools.md` (one section each,
  with its scope, permission action, every input field, an example call), when the skill or a reference uses a
  snake_case name that is neither a tool, an input field (read from the zod schemas) nor a listed result field,
  when `plugin.json`'s version or the server's reported version differs from `package.json`'s, when the
  marketplace entry drifts, or when the server instructions no longer point to the skill or exceed Claude Code's
  2,048 character cut. `plugins/kitting/evals/` holds three prompts with expected tool sequences in the
  `claude plugin eval` layout; they need a throwaway deployment with OAuth, so they are run by hand, not in CI.
  CLAUDE.md asks for `tools.md` and the workflows that use a tool to change with the tool.
- **D134. The plugin's connector URL comes from `KITTING_MCP_URL`.** `.mcp.json` declares
  `{ "type": "http", "url": "${KITTING_MCP_URL}" }`: no real domain in a public repository. Claude Code expands
  `${VAR}` in a plugin server's `url` (documented, and checked against a local server: it connects to the
  variable's URL, then starts the OAuth sign-in), and `claude plugin validate` passes. claude.ai and Cowork list a
  bundled remote server on the plugin's Connectors tab only for a fixed URL and do not expand variables, so
  there a company keeps a private copy of the plugin with its URL written in (the README explains it), or adds
  the connector by hand and uploads the skill zip. Rejected: `userConfig` with `${user_config.KEY}` (Claude Code
  would prompt for the URL, but chat ignores a server whose URL contains the reference and Cowork does not prompt);
  a placeholder host in the file (it would connect to the wrong place). The file holds no secret: access is
  decided by OAuth and the user's role.
- **D135. `npm run skill:zip` packs the skill with a small Node script, no dependency.** claude.ai wants a zip
  whose top level is the skill folder. `scripts/pack-skill.mjs` writes `dist/kitting-skill.zip` (gitignored) with
  `node:zlib` and fixed timestamps, so the same files give the same bytes, and it works wherever Node runs
  (Windows has no `zip`). Rejected: shelling out to `zip` (not everywhere), an archiving package (a dependency for
  forty lines). The README gives a manual fallback. The server instructions now end with a sentence pointing to
  the plugin and the skill zip, generic (no URL), so a client that only has the connector learns the skill exists.
- **D136. Undo cannot change a part's archived state without `parts.archive`.** D125 left `TABLE_ACTIONS` alone, so
  a planner (`parts.edit`) could open Recent changes and undo an admin's archive or unarchive, which flips the
  part's `archived` flag without the admin-only `parts.archive`. Rule: whoever may not archive may not change the
  archived state, including by undo. `COLUMN_ACTIONS` (in `src/domain/history.ts`: table → column → action,
  today `parts.archived` → `parts.archive`) lists columns that need an action on top of the table's. An undo of a
  change set that has an update entry whose old and new snapshots differ on such a column requires that action
  too: `revertChangeSet()` refuses with `forbidden` and `actions` naming it (`["parts.archive"]`), and nothing is
  written. The Undo button follows the same rule: `ChangeSetSummary.columnActions` (computed in SQL from the same
  map, with `json_extract` on the snapshots) feeds `missingActions()` in `canPressUndo`, so the list, the detail
  page and the History tabs hide it, and the refusal page says "Archiving parts". A change set that touches a
  part without changing `archived` still needs only `parts.edit`. Out of scope on purpose: assemblies. Planners can
  already restore an archived assembly ("Set back to draft", "Activate", `assemblies.edit`) and activating a revision
  archives the previous one, so assembly status changes keep using `assemblies.edit` through `TABLE_ACTIONS`. Adding another
  gated column is one line in `COLUMN_ACTIONS` (plus an `history.rights` label in both dictionaries).
- **D137. The dashboard is a main column and an alerts rail** (builds table amended by D175). Shortages, upcoming builds and open POs stack in a
  two-thirds column; stock alerts sit in a one-third rail beside them (from `xl`, single column below). Side-by-side
  rows left a void under whichever card was shorter (an empty shortage list next to ten alerts). The rail starts at
  `xl` because at `lg` with the sidebar open it is too narrow for a part reference; alert rows stack the quantity
  above the badge for the same reason. Below `xl` the alerts come after the open POs.
- **D138. A searchable dialog picks the part, the typed field stays.** The forms that take a part (assembly line, new assembly
  product, PO line, stock adjustment) kept a text input with a `<datalist>`: no search beyond the prefix, no photos,
  and the whole catalogue in the page. `PartPicker` (`src/views/part-picker.tsx`) keeps that field as the baseline
  (same name, validation and posts) and adds a "Browse" button that `app.js` reveals, while it drops the input's
  `list`. The button opens a native `<dialog>` placed after the form (a control inside it would belong to the form
  and submit it) whose results are loaded by htmx from `GET /parts/pick` (`src/routes/part-picker.tsx`, any
  signed-in user, no price or cost): `q` on reference and name (case-insensitive, `%`/`_` escaped), exact reference
  first then prefix then reference, 20 per page, page clamped to the last, one query for the page and one count
  (`src/domain/part-picker.ts`). The form's rules travel as parameters so the picker never offers a part the form
  refuses: `kinds` (`buy,make` for the PO line and the adjustment, as `isStocked`; `make,kit` for a new assembly) and
  `exclude` (an assembly's own product; cycles stay checked on save). The new assembly product is a `<select>` of part ids, not
  a text input (the MCP tool posts the same field): it stays one, and a pick sets its value from `data-pick-id`.
  The dialog's own kind filter is a radio group (`kind`) inside `kinds`, never a set of checkboxes, so clearing it
  cannot widen the form's set. Arrow-key navigation is left out: results are buttons, Tab and Enter work.

- **D139. The Users page shows what each role can do as a matrix generated from the permission table.** The old card
  of four one-line role descriptions could drift from the rules. The matrix lists every action of `PERMISSIONS`,
  grouped by resource in `PERMISSION_GROUPS` (`src/domain/permissions.ts`), and each cell is `can({ role, seeCosts },
  action)`, where `seeCosts` follows the page's "lower roles see costs" setting through `canSeeCosts()` (so the
  costs row changes with it). A test fails until a new action is placed in exactly one group, and `t.roles.actions`
  (typed `Record<Action, string>`) fails to compile without its label. The one-line role descriptions stay as the
  tooltip of each column header; a cell is a check or a dash with screen-reader text, and the table scrolls
  sideways on a phone.
- **D140. Bills of materials are called assemblies, everywhere.** "BoM" read as jargon to the people using the app,
  so the concept is an **assembly** (French **assemblage**): the components, variants and revisions of a make or kit
  part. The rename covers the interface, URLs (`/assemblies`), permission actions (`assemblies.edit`…), MCP tools
  (`get_assembly`, `explode_assembly`, `set_assembly_lines`…), the schema (`assemblies`, `assembly_lines`), the CSV
  import (`assemblies.csv`) and the backup format. Nothing had been deployed, so the migrations were edited in place
  rather than renamed by a new one; a local database from before needs a reset (version 0.2.0). "Sub-assembly" keeps
  its meaning: a make part used inside another assembly. Where a line would be named after its assembly (the history
  label, the import hint), it is a **component**, never an "assembly line" (French: composant, never "ligne
  d'assemblage"), which would read as a production line; the editor itself keeps "Lines".
  The skill and the MCP instructions still list "bill of materials", "BoM" and "nomenclature" as synonyms.
- **D141. Installers pin a release and keep only their settings: release bundle, deploy script, Terraform module.**
  A company that runs Kitting from its own private monorepo should not have to copy the code, and an upgrade
  should be a version number. Three pieces:
  - *The release bundle.* Pushing a `v*` tag (which must equal `v` + `package.json`'s version) runs `npm run check`
    and the migrations-in-sync check, then `scripts/build-release.mjs` builds `kitting-<version>.tar.gz` and its
    sha256: the Worker bundled by `wrangler deploy --dry-run --outdir` (`worker/index.js`, a single file; the build
    fails if wrangler emits more, or if the code embeds the build path), `public/` with `app.css` built,
    `migrations/*.sql`, the config template and generator, `deploy-release.mjs` and `release.json` (version and
    the exact wrangler version). It holds no setting of any installation (bindings and vars live in the generated
    `wrangler.jsonc`, not in the code). The archive is written by a small ustar writer in Node, so it is the same
    bytes whatever the machine's `tar`; no dependency. The release job extracts the archive in an empty folder and
    runs the deploy script with `--dry-run` as a smoke test. The release is published with `gh`, not a third-party
    action.
  - *The deploy script.* `scripts/deploy-release.mjs` reuses `buildConfig()` of `gen-wrangler-config.mjs` with
    `prebuilt: true`: `main` is `worker/index.js`, `no_bundle` is set and the `build` command is dropped, so wrangler
    uploads the file as is (checked: with a marker added to `worker/index.js`, the dry-run output is byte-identical)
    and nothing needs `node_modules`. The forced production settings are the same code path as the other deploys.
    It takes the Deploy workflow's variable names from the environment, or from a JSON file (`--settings`, the
    shape of the module's `deploy_env` output; the environment wins), applies the migrations, then deploys.
    wrangler runs through `npx` at the version recorded in `release.json`. `--dry-run` needs no credentials.
  - *The Terraform module.* `infra/terraform` (Cloudflare provider `~> 5.27.0`: the v5 schemas change between minor
    versions) creates the D1 database (`prevent_destroy`), the R2 bucket and the KV namespace behind booleans, the
    Access application on the hostname with an Allow policy (emails and/or email domains, ORed), and with
    `enable_mcp` the second application on `mcp`, `token`, `register` and `.well-known/*` with a Bypass policy
    (D115 and docs/mcp.md). The policies are reusable account-level policies attached with `policies`. The bucket
    also has `prevent_destroy`, because it holds photos; the KV namespace does not (tokens can be reissued). Outputs
    are what the deploy script reads, plus `deploy_env` in its exact names; `team_domain` comes from the
    `cloudflare_zero_trust_organization` data source, so the organization must already exist. The module creates no
    DNS record or Worker: the custom domain is attached at deploy time. `manage_access = false` leaves Access to the
    installer. The module is consumed with `source = "github.com/alc6/kitting//infra/terraform?ref=v<version>"`;
    upgrading is changing that ref and the release version of the CI job together (a step and a test check that
    they agree).
  - *Rejected: the "Deploy to Cloudflare" button.* Cloudflare's button needs a public repository with a Wrangler
    config, clones it into the user's own GitHub or GitLab account (the opposite of not copying the code) and runs
    its build and deploy commands there. Kitting's repository tracks no `wrangler.jsonc` on purpose (CLAUDE.md), the
    custom domain and Access application cannot come out of it, and the deployment would be unusable until Access
    is set up: the Worker answers 403 to every request without an Access token. Terraform plus a release does
    what the button cannot.
- **D142. Past prices can be entered as history, only before the current price of their series (amends D92).** A
  company starting on Kitting has prices from before it. Two ways write the same thing, a `price_history` row dated in
  the past: the "Add a past price" form on the part page (planners and admins, `prices.edit`) and `price_history.csv`
  (`ref,price,valid_from,supplier,note`, after `part_suppliers` in the import order, committed by admins like any
  import). Rules, shared by both in `src/domain/past-prices.ts`:
  - *Series.* A row is the standard cost (no supplier, kind `standard`) or one supplier's offer price (kind
    `purchase`; the supplier must exist but needs no offer for the part, since a past supplier may be gone; stocked
    parts only, like offers). A past price of the selling price is not covered.
  - *Date.* A real `YYYY-MM-DD` date strictly before today and strictly before the latest row of the same series, so a
    past price can never become the current one: the "current price" stays what the part and its offers say, and
    `parts.cost_cents`, offers and `parts.sale_price_cents` are never touched. A series without a row accepts any past
    date. A date already in the series is refused (two changes on the same day can exist from normal edits; entered
    history is not allowed to add to that). In a file, rows may come in any order and are compared with the database
    only, plus the duplicate check inside the file. The price is required, zero allowed; one wrong row refuses the file.
  - *Source.* `form` and `import`, like any entry from those places. A new source value ("backfill") was rejected: the
    source column has a CHECK constraint, so a new value means rebuilding `price_history` (done once, in migration
    0005) for a label that the dates already give: a row whose `valid_from` precedes the day it was created is a past
    price. No schema change.
  - *Readers already cope.* The part page, the dated valuation (D91) and margin history (D98) all order by
    `valid_from`, then `id`; a past row therefore lands before the existing ones whatever its id, and gives dates
    before the first recorded value their true cost instead of the fallback.
  - *No undo.* `price_history` is not a tracked table (D92: append-only, never deleted), so the change set holds no
    log entry to walk backwards, and undoing would mean deleting a row. These change sets are therefore saved with
    `revertible: false` (otherwise `runChangeSet()` drops a change set that logged nothing) and show "Cannot be
    undone"; their summary names the part, never an amount. The cost: a mistyped past price stays, and its date is
    taken. Fixing it takes a manual `DELETE` with `wrangler d1 execute` (untracked table, no change set needed); the preview of the CSV
    and the form's refusal messages are the guard. Tracking `price_history` and allowing deletes was left out: it
    would change D92 for the whole log.
  - Not available over MCP (no tool; adding one would need `prices.edit` and the same rules).
  - A mistyped row can now be deleted by an administrator (D143).
- **D143. An administrator can delete a wrong, non-current row of a part's price history (amends D92 and D142).**
  A typo in a past price (D142) stayed forever and kept its date taken. The price history stays append-only for
  everything the app does; the only exception is this correction. The part page's price history shows a bin button
  (confirm, plain POST form) on each standard cost and supplier price row to those who `can(access, "prices.delete")`
  (admin, listed under "Prices and costs"; the card is itself shown only with `costs.view`). Rules, in
  `src/domain/past-prices.ts`:
  - *Which rows.* The row must belong to the part in the URL (else 404), be a standard cost or a supplier price
    (selling prices are not covered, as no past selling price can be entered), and not be the latest row of its series
    (same part, kind and supplier, ordered by date then id like every reader). The latest row is the current value,
    which the part's form changes; it is refused with a flash saying so (`?err=price_is_current`). Two rows of the
    same day: only the higher id is current. The delete statement repeats the "a later row exists" condition, so a
    row that became current between the check and the batch is kept.
  - *Change set.* `runChangeSet()` with `revertible: false`, summary "Delete the {date} price of {ref}" (never the
    amount). `price_history` is still untracked (D92), so the deleted row is not restorable: the change set shows
    "Cannot be undone", like a past price. The confirm dialog says so.
  - *Effects.* The dated valuation (D91) and margin history (D98) replay the remaining rows, so the deleted value
    disappears from them (before the first remaining row the fallback applies again); the date can be added again as
    a past price. `parts.cost_cents`, offers and selling prices never change.
  - *Not over MCP.* `prices.delete` is in `NEVER_OVER_MCP`, with the other permanent deletes.
  - Tracking `price_history` row by row (to make this undoable) was left out, for the reason given in D142.
- **D144. `/health` is public.** Deploy tooling (a runner that checks a new version answers) and uptime monitors
  need a route that works without an Access session. `GET`/`HEAD /health` returns `ok` before any authentication and
  reveals nothing else; any other path or method stays behind Access. The Terraform module's bypass application
  (formerly MCP-only) now always covers `health`, plus the OAuth paths when MCP is on.

## In-house production

- **D145. Batch recipes: an assembly makes N units, any build quantity is proportional, needs round up per line.** A
  slicer gives the figures of a whole plate ("24 spacers, 260 g"), and 260/24 g cannot be stored in thousandths of a kg.
  `assemblies.batch_qty_milli` (migration 0006, `ALTER TABLE ADD COLUMN`, default 1000, so every existing assembly is
  unchanged) is the number of units of the parent one batch makes, and the lines are the quantities for the whole batch.
  It applies to any make or kit part.
  - *Any quantity.* A build of Q units takes line × Q / N of each component (like Odoo's BoM quantity): a partial plate
    is a normal build. Whole batches only was rejected: it forbids recording 10 spacers, and makes pre-building
    sub-assemblies rigid. The build forms (and `plan_build`) take the quantity in units or in batches of the chosen
    variant ("2 batches" = 48 units, `unitsToBuild()`); a build stores units.
  - *Rounding.* `lineNeed()` in `assembly-graph.ts`: `ceil(line × units / batch)` to the thousandth, computed exactly
    with a BigInt `mulDivCeil()`, once per line and per level, as D26 does: never under-pick. 1 spacer takes 11 g,
    24 take 260 g, 25 take 271 g. With a batch of 1 this is the previous `mulMilli`, so no figure moves. A
    serial-tracked component is rounded up to whole units (one serial per unit; a fractional rest "should not
    happen" in completion).
  - *Costs.* `CostCalculator.batch()` is the cost of the lines as written; `assembly()` divides it by the batch, rounded
    half away from zero to the millicent (D25): 5.20 per plate is 0.21667 per spacer. Every reader of the roll-up
    (part and assembly pages, valuation, margins, margin history) is per unit as before. A build's output cost is still
    what its explosion actually consumed divided by its quantity (D63), so rounding up shows in the as-built cost.
  - *Views.* The editor's footer shows the batch cost then the cost per unit; the tree, diagram and exploded list
    default to one batch (the slicer's figures, `?qty=` still overrides); "per parent" quantities and where-used show
    "/ 24" when the parent makes batches. Over MCP, `get_assembly`, `explode_assembly` and `get_part` return `batch`, and
    tree lines `parent_batch` when it is not 1; `get_assembly` keeps its default quantity of 1.
- **D146. Production settings belong to the revision.** *(Edit rule superseded by D153: they are edited with the lines.
  Amended by D166: a new revision also keeps the variant's own selling price, a new variant does not.)* Changing the batch changes what every line means, so it is
  edited in place only on a draft: the Production card of the assembly page (`POST /assemblies/:id/production`,
  `assemblies.edit`; the statement repeats `status = 'draft'`), read-only on an active or archived assembly with a hint
  to make a new revision. This is stricter than the lines of an active assembly, which stay editable (D23). New
  revisions and new variants copy the batch with the lines (`createAssemblyStatements`, by a subquery on the source).
  `assemblies.csv` has an optional `batch_qty`, one value per assembly like `sale_price` (`assembly_batch_mixed`), kept
  when the column is absent, 1 when empty everywhere; it refuses to change the batch of an assembly that is active in
  the database (`assembly_production_active`), while a new revision in the same file may have its own. Over MCP,
  `set_assembly_production` follows D128: a draft is changed in place, an active assembly gets the next draft revision
  with its lines and the new settings, an archived one is refused.
- **D147. Machine types carry the rate; machines are what the workshop owns.** A workshop often has several identical
  printers: a recipe that named one of them would pick it arbitrarily and pile the plan on it. So a recipe names a
  **machine type** (`machine_types`: name, `hourly_rate_cents`, notes; NULL = unknown, like a standard cost), and the
  **machines** (`machines`: name, type, status, notes) belong to a type. Both are tracked tables (migration 0007, new
  tables only), edited at `/machines` (sidebar, Catalogue) under one new action, `machines.edit` (planner, its own group
  on the Users matrix): types and their rate, machines, and retiring. A machine's status is `active` (in service),
  `maintenance` or `retired`; retiring is a status that nothing else depends on (recipes name types, plans only count
  machines in service), so it is not an admin "archive" (CLAUDE.md), and it can be set back from the form. There is
  no delete: undoing a creation removes a row, and the undo is refused while the row is used. Names are unique ignoring
  case, like suppliers. The rate is a cost: the column is `*_cents` (redacted by `redactCosts()` and `toWire()`),
  `hourly_rate` is a `MONEY_COLUMNS` header, and the pages drop it without `costs.view` (`test/costs-hidden.test.ts`
  seeds a distinctive rate and sweeps the machine pages, the clip's assembly, its done build and the rate change in the
  history). Not over MCP for writes yet (list in docs/plan.md): `list_machines` reads them.
- **D148. Machine time is one step per recipe, in whole minutes per batch, costed like a component.** `assemblies`
  gains `machine_type_id` and `machine_minutes` (migration 0007, `ALTER TABLE ADD COLUMN`, drizzle-kit wrote the foreign
  key inline: no rebuild). One step covers "one kind of part per plate"; a process on several machines is one
  sub-assembly per step for now (routings are in "After v1"). Minutes, because that is what slicers give; the form takes
  `3:10`, `3h10`, `3 h 10`, `3:10:00` (a spreadsheet time), `3.17h` or a plain number of minutes (`parseMinutes`,
  `field.duration()`), and pages show "3 h 10" (`formatMinutes`, rounded up to the minute). Like the batch, the
  machine time belongs to the revision (D146: the same Production card, drafts only, copied into new revisions).
  - *Needs.* `explode()` returns `machines` per type: minutes × units / batch, in thousandths of a minute, rounded up
    (`machineNeed`), for the root, every kit and every sub-assembly built now; a sub-assembly taken from stock needs
    none.
  - *Costs.* `CostCalculator.batch()` adds `rate × minutes / 60` (in millicents, `machineMillicents`) before dividing by
    the batch: 0.26 kg of PLA at 20.00 plus 3 h 10 at 1.50 is 9.95 per plate, 0.41 per clip. An unknown rate makes the
    roll-up incomplete and names the machine type (`Cost.missingMachines`). Valuation, planned margins, margin history
    and the frozen output cost all follow.
  - *As built.* Completion adds the machine cost to the output's unit cost (as fees, so the weighted average replay of
    D91 needs no change) and writes one `build_machine_times` row per type: the minutes and the rate of the day. It is a
    ledger table (append-only, its trigger marks the change set non-revertible, which completion already is); the done
    build's page and `get_build` show it.
- **D149. Machine rates have their own append-only history.** "Like any component" means a rate change must appear in
  the dated readers as a price change does. `price_history` could not hold it without a rebuild (`part_id` is NOT NULL
  and its CHECKs list the kinds), so `machine_rate_history` (type, rate, `valid_from`, source from `PRICE_SOURCES`, note)
  is written in the same batch as every rate change (`saveMachineTypeStatements`, form and import) and never updated.
  Undo appends the rate it restores with source `revert`, as D111 does for prices, and the history of a type goes with
  it when an undo deletes it. Readers: the "as of" valuation swaps in `machineRatesAt(date)` (the same `resolveCostsAt`
  as standard costs, with its fallback flag), and the margin history adds a point on the day a rate in its roll-up
  changed (`PlannedPoint.rateChanges`). Entering past rates as history (D142 for rates) is left for later.
- **D150. Plans show machine hours per type, with the machines in service.** *(The card is on the Builds page and counts whole runs since D156.)* `computeShortages` sums the machine time
  of the planned and in-progress builds per type with the same shared availability as parts (sub-assemblies in stock
  need no time), and counts the type's active machines: the shortages page's "Machine time needed" card shows the hours,
  the machines in service and the hours per machine; the machines page shows the same load per type; `get_shortages` and
  `list_machines` return it. It is a load, not a schedule: printer scheduling is out of scope.
- **D151. CSV for machines.** `machine_types.csv` (`name,hourly_rate,notes`) and `machines.csv` (`name,type,status,notes`)
  are upserts by name ignoring case, like `suppliers.csv`; columns absent keep their values; a rate change is appended to
  the rate history (source `import`); an unknown type in `machines.csv` is a row error (as D32 for suppliers). They come
  after past prices and before assemblies in the import order. `assemblies.csv` gains `machine` (a type name) and
  `machine_minutes` (whole minutes, an integer so that Excel never turns `3:10` into a time), one value per assembly like
  `batch_qty`, with the same rule for active assemblies. The exploded list's CSV lists machine time as rows of kind
  `machine` in hours.
- **D152. A finished build is recorded in one step: planned and completed in one change set.** A print run is always
  recorded after the fact, and planning then completing it was two steps for nothing. "Record a finished build"
  (`/builds/record`, a button on Builds) takes the new build form without a planned date: part, variant, a quantity
  in units or batches, a serial for a serial-tracked product, notes. The handler checks it as a new build
  (`buildPlanErrors`), builds the pick list from current stock with the default choices (sub-assemblies from stock
  when there are enough, the rest built now) and runs `recordStatements()`: `createBuildStatement` (planned for today)
  then `completionStatements`, which now accepts the build id as SQL (`SELECT id FROM builds WHERE number = ?`) for a
  build created earlier in the same batch. One change set, "Record build B-0042 of LAMP-CLIP", non-revertible like any
  completion (its ledger rows). It is refused, writing nothing, when the pick list has a problem (a sub-assembly to
  build without an active assembly) or a serial-tracked component needs serials, which only the build page asks for
  (`recordProblems`; plan, then complete, as before). Like a completion (D61), it may take stock below zero: the run
  happened, and the stock list flags the part. The route declares `builds.complete` and also checks
  `builds.plan` (both operator today), rather than a third action that would only be their union. Over MCP,
  `record_build` (`builds:write`, `builds.complete`, a ledger write) takes `plan_build`'s inputs without a date and
  returns the as-built record and the machine time; it shares `plan_build`'s checks (`checkBuildToPlan`). The MCP
  surface of this milestone (D145–D152) is therefore: `list_machines` (read), `set_assembly_production`,
  `record_build`, `batches` on `plan_build`, `batch`, `parent_batch` and `machine_time` in the read tools; creating or
  editing machines over MCP is left for later (docs/plan.md).

## Making flow

Making something in-house was spread over four pages and two forms: the part, its assembly (variant code, revision
and status asked first), a Production card with its own edit rule, the Machines page (a type, then each machine),
then New build or Record a finished build. The plan only said what to buy: sub-assemblies short were built silently
inside their parent's build. D153–D157 rework the flow as one whole, from the part outwards; the data model does not
change (no migration).

- **D153. Units per run and machine time are edited with the lines** (supersedes the draft-only rule of D146). They
  change what every line means, which is why D146 kept them on drafts; but the lines of an active assembly are
  editable in place (D23) and change what future builds take just as much, so two rules for one recipe only sent people
  through a new revision to fix a print time. The Production card becomes a bar at the top of the lines card
  ("Makes [24] pcs per run · machine type · time per run"), under the lines' rule: draft or active, never archived
  (`productionError`, and the statement repeats `status <> 'archived'`). `assemblies.csv` follows (its
  `assembly_production_active` refusal is gone). MCP keeps going through drafts for everything (D128):
  `set_assembly_production` is unchanged. (The labels quoted in D153–D157 were replaced by D158.)
- **D154. A made part's page shows how it is made.** A make or kit part opens with How it's made: the recipe builds
  use (`partRecipe()`: its default active assembly, else its newest draft), what one run uses, the machine time, the
  cost per unit (with `costs.view` only), the other active variants, and the actions that follow: record a build, plan
  one, open the diagram, edit. A part with none gets one button, "Set up how it's made" (`POST /parts/:id/recipe`,
  `assemblies.edit`), which creates the `std` `Rev1` draft and opens it, without the new assembly form; a second
  submit opens the existing one instead of creating another (two at once: the unique index keeps one). A part whose
  only recipe is archived shows it with what to do (reactivate or revise) rather than offering a new one; an archived
  part offers neither set-up nor builds. The variants and revisions table is shown only when there
  is more than one assembly; the suppliers card of a make part only when it has an offer (subcontracting).
- **D155. One form for a new build: already made, or to make.** New build and Record a finished build (D152) were two
  buttons and two pages for one question. `/builds/new` asks *when*: already made (recorded now, in one change set, as
  D152) or to make (planned, with its optional date). Recording cannot be undone, so it is selected only by the links
  that say so (Record a build, Made in To make, `when=done`); a plain New build plans. `POST /builds` plans unless
  `when=done`, which also needs `builds.complete` (checked in the handler, as `/builds/record` did) and refuses a typed
  date (`record_with_date`: a date means a plan, never silently dropped); focusing the date selects "to make"
  (`data-checks`). `/builds/record` redirects to the form (GET) and still records (POST). The part page's buttons and
  the To make list link to it prefilled (`part`, `assembly_id`, `qty`, `when`; one run for a part made in runs).
- **D156. What to make, before what to buy; planned builds are stock to come.** `computeShortages` returns `toMake`:
  every make node of the open builds' explosions that must be built (`toBuildMilli > 0`), per part, with its level
  (0 when made from bought parts and stock, else 1 + the level of the made parts it is built from: depth alone put a
  part before its own sub-parts when it sat at several depths), rounded up to whole runs of its default assembly (24 clips for 8 needed: printing a third of a plate is possible,
  but nobody does), the machine time of those runs, and the builds that need it. The Builds page lists it first,
  deepest first (print the clips, then assemble the arms), each row linking to the build form prefilled to plan or to
  record it; the machine hours card (D150) moves there from Purchasing, which links to it. Two engine changes go
  with it: the output of the open builds counts as available before exploding (planning 5 arms on their own used to
  leave the lamp builds building 5 more, so their tubes were counted twice), after filling any deficit of that part;
  what the rest of a rounded-up run uses is added to what to buy, so making the suggested quantity never takes stock
  below zero; and the machine load counts the time of what is to make in whole runs rather than the exact quantity
  inside the parent. The Builds page skips the plan for live-search requests (`HX-Request`), and a recipe cycle hides
  it rather than the page. The build page's pick list is
  unchanged: it sees real stock only, never planned output. Over MCP, `get_shortages` returns the list first as
  `to_make` (quantities, runs, assembly, machine time, builds), and the skill's planning workflow offers to plan or
  record those before ordering.
- **D157. A machine type and the machines owned, in one form.** Most workshops own one printer of a kind; creating
  the type, then the machine, was two forms for one thing. The new type form asks how many the workshop owns (1 by
  default, 0 to 20) and creates them in service in the same change set: one takes the type's name, several are
  numbered (`Laser 1`, `Laser 2`…); a name another machine has, or one longer than a machine name may be, refuses the
  form. Undo removes the type and its machines
  together. Editing a type does not ask again: machines are added from the Machines page.
- **D158. Manufacturing vocabulary on the pages.** The first labels of D153–D157 were plain phrases ("How it's made",
  "To make", "Already made: record it now", "Makes 24 per run", "How many do you own?"); the user found them childish.
  The pages now use the trade's words, in both languages: the part card is **Manufacturing** / *Fabrication*, with
  **Create assembly** / *Créer l'assemblage* when there is none; a recipe has a **Batch size** / *Taille de lot* and a
  **Machine time per batch** (English goes back to *batch*; *run* is gone); the build form asks for a **Status**,
  **Completed** or **Planned** / *Terminée* ou *Planifiée*; the Builds page lists **Production requirements** /
  *Besoins de fabrication* (Required, Available, Required by; Plan build, Record), next to **Purchase requirements**;
  a machine type asks for the **Number of machines**. Keys and behaviour are unchanged.

## Files

A part could carry one photo. The workshop also needs the files its parts and assemblies are made from: STEP models
and PDF drawings sent to suppliers, 3MF plates printed in-house, PDF assembly guides, datasheets of bought parts. They
lived in folders and chat threads, and nobody knew which version went with which part or revision. D159–D165 attach
them to parts and to assembly revisions.

- **D159. Files belong to a part or to one assembly revision.** `files` (migration 0008, a new table only) has one row
  per attachment: `part_id` or `assembly_id` (a CHECK allows exactly one), `name`, `kind`, `format`, `size_bytes`,
  `sha256`, `object_key`, `note`, `uploaded_at`, `uploaded_by` and the audit columns. A part's own files hold whatever
  its recipe (a bought part's drawing or datasheet); a revision's files describe that recipe (the 3MF of a plate, the
  assembly guide), so Rev2 of a printed part can have a new 3MF while Rev1 keeps its own. The **kind** is what the file
  is for, chosen by people: CAD model, print file, drawing, instructions, datasheet, other; the upload form defaults to
  "Automatic" (STEP → CAD model, 3MF/STL → print file, PDF/DXF → drawing, images → other), changed on the file's page.
  The **format** is what the file is, detected (D162); content type and extension are derived from it in code, never
  stored as text a client sent. `uploaded_at`/`uploaded_by` are the upload itself: a copy into a new revision keeps
  them (its audit columns say who attached it there), a replacement resets them. Files of an archived revision are
  read-only, like its lines (`assembly_archived`, repeated in the statements' WHERE: a revision archived while a file
  uploads gets nothing attached, and the page says why rather than "Saved"). Both owner keys cascade: deleting
  a part or an assembly (admin) deletes its file rows in the same change set, logged, so its undo brings them back.
  The table is tracked (`HISTORY_TABLES`, triggers, `TABLE_ACTIONS.files = files.edit`, History tabs of parts and
  assemblies); kinds and formats have CHECKs, which a later value would change by rebuilding this leaf table (as D108).
- **D160. One bucket, random immutable keys, objects never deleted by the app.** Files go in the optional `IMAGES` bucket
  under `files/`, so a deployment with photos has files with no new binding, setting or Terraform change, and one
  without has neither (every file control is hidden, existing rows are listed without links). Keys are
  `files/<uuid>`: a streamed upload (D161) must name its R2 multipart upload before the content is known, so the key
  cannot be the content's hash as for photos (D100); it is still never reused for other content. The SHA-256 is
  recorded instead, and an upload whose content is already stored (same hash, an object of the same size) points at
  that object and aborts its own. New revisions copy file rows, not objects (D164), so one object can serve several rows:
  **removing a file only deletes its row**, the object stays, and undoing the removal re-attaches it (change sets
  touching files stay revertible, unlike photos, D111). Replacing a file points its row at a new object; the old one
  stays for the undo. Unreferenced objects (removed files, aborted attempts that reached R2) are not purged yet: a
  purge of objects no row references, photos included, is in "After v1". The JSON backup holds the rows, not the
  objects (docs/administration.md).
- **D161. Uploads are streamed, up to 100 MB.** `request.formData()` holds the whole body in memory, briefly about
  twice, and a Worker isolate has 128 MB for every request it serves: a 100 MB file would not fit. `src/lib/multipart.ts`
  reads `multipart/form-data` as a stream (no dependency): `next()` moves to the next part, `text(max)` reads a field,
  `body()` yields a file's bytes as they arrive, holding one chunk plus the delimiter's length. The delimiter is found
  with the native `indexOf` of its first byte; headers are at most 8 KB a part, fields 16 KB, 20 parts, and the whole
  body is counted, so a body without Content-Length is cut off at the limit too. Filenames are UTF-8 with the HTML form
  escapes (`%22`, `%0D`, `%0A`), `filename*` accepted, paths dropped. `storeFile()` hashes the stream (native
  `DigestStream`), keeps its first 64 KiB and last 66 KiB for detection and sends it in 5 MiB parts (R2's minimum; it
  wants equal parts but the last) to an R2 multipart upload, which is not an object until completed: a refused file,
  or a body that fails half way, is aborted. Each part goes through a `FixedLengthStream` made of the chunks received,
  never a second copy, so an upload holds about one part: several at once fit in an isolate. A file smaller than one
  part is written only once recognised. The limit, `MAX_FILE_BYTES` = 100 MB, is checked on the
  Content-Length before the body is read (with 64 KiB of room for the form), then while reading; `app.js` checks the
  chosen file's size first, so a too large file never starts a long upload, and shows "Uploading…" on the button. 100
  MB is also Cloudflare's request limit on the Free and Pro plans, so a file within a few hundred bytes of it gets
  Cloudflare's 413 page rather than Kitting's message. Hashing and reading 100 MB take a few hundred milliseconds of
  CPU: nothing on Workers Paid (30 s), but over the 10 ms of Workers Free, where a large upload may fail with error 1102
  (docs/deploy.md). Rejected: buffering like photos (memory caps it near 25 MB), uploads straight to R2 from the
  browser (S3 credentials in the Worker, CORS, and no plain form), a multipart package (a dependency for 200 lines).
  The upload form puts the file last and has no `accept` attribute: iPadOS greys out extensions it does not know
  (.step, .3mf), and the server checks the content anyway.
- **D162. Formats are recognised from their content.** `detectFormat(head, tail, size)` (`src/domain/file-types.ts`):
  PDF (`%PDF-` in the first 1024 bytes), JPEG/PNG/WebP (`sniffImage`, D100), STEP (`ISO-10303-21;` after an optional
  BOM and blanks), 3MF (a ZIP whose central directory, read from the tail, ZIP64 included, lists `3D/3dmodel.model`;
  a directory larger than the tail is refused), binary STL (`84 + 50 × triangles` equals the size, checked before ASCII
  since some exporters start a binary header with `solid`), ASCII STL (`solid`, no NUL, and `facet` or `endsolid`),
  DXF (group code `0` then `SECTION`, after optional `999` comments, or the binary DXF sentinel), PDF last, since its
  marker may follow a few bytes and a text format may quote it. Anything else is refused (`file_type`), whatever its
  name: SVG, HTML, scripts, GIF, other ZIPs.
- **D163. Downloads are attachments; only PDFs and images open inline.** `/files/:id/download` answers with the format's
  content type (`model/step`, `model/3mf`, `model/stl`, `application/pdf`, `image/vnd.dxf`…), `Content-Length`,
  `Content-Disposition: attachment` with an ASCII `filename` and an RFC 5987 `filename*` (the name, plus the format's
  extension when it has none of its own), `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-cache` with an
  ETag naming the object and the row's last change (a rename changes the download name; 304 on match), and `Content-Security-Policy: default-src 'none'; sandbox`. `/files/:id/open`
  is inline for PDFs and images only (other formats redirect to the download), under `default-src 'none'; img-src
  'self'; object-src 'self'; frame-ancestors 'none'`: Chromium's PDF viewer needs `object-src` and no `sandbox`. The
  security middleware now keeps a policy a handler set (only these two routes do), as it keeps their Cache-Control. A
  row whose object is gone answers a 404 page saying so.
- **D164. New revisions copy their source's files by reference.** `copyFilesStatement()` inserts, in the batch that
  creates the revision, a copy of each row of the source revision (same object, name, kind, note and upload date and
  author), found by the new revision's (part, code, revision), and only from an assembly of the same part: a new
  assembly copied from another part's takes its lines, not that part's guide or print file. `createAssemblyStatements` calls it whenever there is a
  source: New revision, Copy as new variant, and over MCP `new_assembly_revision`, `create_assembly` with `copy_from`
  and `set_assembly_production` on an active assembly; `set_assembly_lines`, which creates its revision without a
  source (D128: new lines), calls it explicitly, as the files still describe the part. Only the files that change are
  then replaced on the new revision. A revision created by `assemblies.csv` starts without files (the file says
  nothing about them). Build pages, planned, in progress, done and the "Record a finished build" result alike, list
  the files of the revision being built then the part's own, as downloads, above the pick list (outside `#picklist`,
  which htmx swaps).
- **D165. Planners manage files; assistants only read them.** One new action, `files.edit` (planner, its own group on
  the Users matrix): attach, rename, change the kind or note, replace, remove. Removing is not an admin delete: it
  detaches an undoable row and destroys nothing (D160), and designers swap files on new revisions as part of their
  work. Downloads need no permission, like every page. Over MCP, `get_part` lists the part's own files, `get_assembly`
  the revision's, `get_build` both (`attached_to`), with `name`, `kind`, `format`, `size_bytes`, `uploaded_at`,
  `uploaded_by`, `note`, `download_path` and `download_url` (behind Access: a link for the person). `files.edit` is in
  `NEVER_OVER_MCP`: uploads and their edits stay in the app, like photo uploads.

## Variant prices across revisions

A variant's own selling price is stored on each revision, and Margins lists active variants only: a new revision that
started without the price made the product disappear from Margins once activated. D166 keeps it on every new revision;
D167 makes the margin history follow it across revisions.

- **D166. A new revision keeps the variant's selling price; a new variant does not** (amends D146). A variant's own
  price (`assemblies.sale_price_cents`, D93) is stored on each revision, and Margins lists active variants only, so a
  new revision that started without it silently dropped the product from Margins once activated. The price belongs to
  the variant (part and code), the lines and production settings to the revision: every new revision of a variant now
  starts with its source's price (`keptSalePrice`, passed to `createAssemblyStatements`): the assembly page's New
  revision, `new_assembly_revision`, and the draft revisions `set_assembly_lines` and `set_assembly_production` create
  from an active assembly. The new assembly form and `create_assembly` apply the same rule to their source: the same
  code under a new revision keeps the price; another code (Copy as new variant) or another part's assembly starts
  without one, because a different variant is a different sellable item: the part's price applies (Margins lists it at
  that price) until someone gives it its own. `assemblies.csv` follows its "without the column, prices are kept": a new
  revision takes the price of its variant's active revision, else of its newest; with the column, the file decides
  (empty: none). The price is written in the change set that creates the revision, with a `price_history` row (kind
  `sale`, the new assembly, source `form` or `import`) as for any new assembly with a price; undoing the creation
  removes both (the row cascades). MCP assembly results carry the variant's `sale_price`. Known limit, lifted by D167:
  the margin history of a revision replayed only its own price rows, so before the revision existed it showed the
  part's price, and a price change on the day it was created.
- **D167. Margin history follows the variant across its revisions** (amends D98 and D166). The planned series of a
  revision replayed only its own selling price rows, so a revision created by D166 with its variant's price showed the
  part's price before it existed, then a price change on its creation day that never happened. A revision's selling
  price on a day is now (`revisionSalePriceAt`, `src/domain/margin-history.ts`): from its first own price row on, its
  own as before (cleared: the part's, never an earlier revision's); before that row, the price of the variant's
  revision that was active that day, at that revision's level (its own price, else the part's). Which revision was
  active when is read from the change history: the `change_log` rows of the variant's assemblies whose status became
  `active` (`variantActivations`, dated by their change set, UTC days like `valid_from`). The price rows cannot tell,
  and the current status cannot either: a draft can be archived without ever being active, an archived revision can go
  back to draft.
  - *Kept prices.* A revision created with its variant's price shows no change; one created with another price
    (copied from a repriced draft, or repriced since) shows the change on the day of its first own row.
  - *Drafts.* A draft's price counts only from its activation, so repricing a draft moves nothing until it is
    activated; a draft never activated, even archived since, never counts in another revision's history. An older
    revision activated again counts again from that day.
  - *Revisions without a price.* An active revision without a price of its own (created before D166, or by an import
    with an empty `sale_price`) shows the part's price meanwhile, which is what Margins listed.
  - *Before the history.* Before the first logged activation, the first revision activated applies (as a cost before
    its history uses its first value, D98), so prices dated in the past (D142, or an import's rows) still follow the
    variant. A revision older than the change history (its first logged change is not its insert, or it has none)
    counts as active before it unless it was a draft then (its status before that first change, else today's): oldest
    first, the one active when the history started last. A draft archived before the history started cannot be told
    from a once-active one. With no activation at all, a revision's own rows apply as before. An activation before the
    series starts adds no point.
  - *Actual points are unchanged.* A build is priced by its own revision's rows on the day it was completed, and that
    revision existed by then, with its price row from its first day since D166 (before, the part's price, which
    applied to it). The history of a part sold without assembly is unchanged.
  - *Code.* The pure core takes the activations and the revisions' current prices (`Variant`); `marginHistory` loads
    them, one more query on `change_log` by row id.
  - *Rejected.* The revision a new one was copied from (not stored); the newest earlier revision by id or by status
    (an abandoned draft archived without activation would leak, and an older revision activated again would be
    missed); merging the rows of every once-active revision (a draft's repricing would show before its activation, and
    would hide a later change of the active one).

## Shipments

Once a PO is sent, the team asks where the goods are. The supplier's shipping notice (carrier, tracking number, often
a tracking link) arrived in one person's mailbox and was passed on by chat. D168 keeps it on the PO.

- **D168. Shipments are rows of their PO, entered by hand; Kitting never calls a carrier.** A new tracked table,
  `po_shipments` (migration 0009): the PO, `carrier`, `tracking_number`, `tracking_url`, `shipped_at`, `notes`.
  - *A list on the PO, not columns, not a module.* POs already arrive in several deliveries (`partial`), and a
    supplier that ships in two parcels gives two tracking numbers: three columns on `purchase_orders` would keep
    only the last. A Shipments area of its own (with its own pages, statuses, and parcels spanning several POs) would
    pay off for outgoing shipments, and Kitting has no sales orders. A parcel that carries two POs is entered on
    both.
  - *Where.* A Shipments card on the PO page, between the lines and the receive form, on sent, partly received
    and received POs (`SHIPPING_PO_STATUSES`; a draft has not reached the supplier, and a cancelled PO keeps what it
    had, read-only). Every role sees it; planners add, edit (`?shipment=<id>` fills the form, a plain link) and remove
    rows with `purchasing.order`, as they edit the PO itself. No new action: the buyer gets the notice, and operators
    receive what arrives. The PO list (and the dashboard's open POs) has a Tracking column, only when some listed PO
    has a shipment, with the last recorded one and how many more. Searching a tracking number (the PO list, the
    global search) finds its PO.
  - *One shipment per tracking number on a PO*, ignoring case (`shipmentRuleErrors`, and a unique index on `(po_id,
    lower(tracking_number))`, so an undo or a restore cannot bring back `pc1` next to `PC1`: the undo reports a
    duplicate). The form refuses a second one; `record_po_shipment` updates it instead (fields left out keep their
    value, an identical call changes nothing), as an assistant has no row id to edit by. The shipment's notes field is
    `shipment_notes` in the form, as the PO's own form on the same page has `notes`.
  - *Links.* `tracking_url` is optional and only `http://` or `https://` (`field.url()`): the page renders it as a
    link (new tab, `noopener noreferrer`), so `javascript:` and `data:` are refused. Building links from a carrier
    and a number would need each carrier's URL pattern, real domains this public repository cannot carry; a list of
    carriers with patterns, entered by an administrator, can come later. The carrier field suggests the names already
    used (a `<datalist>`).
  - *No carrier API, no delivery status.* Carrier APIs need accounts and keys per carrier, and the receipt already
    says what arrived. A shipment has no status: the PO's tells whether the goods came.
  - *History and MCP.* Shipments are in the PO's history (a child of the PO, as its lines), in backups, and undoable
    with `purchasing.order`. `get_purchase_order` and the PO write tools return `shipments`; `record_po_shipment`
    (`purchasing:write`, `purchasing.order`) adds or updates one. Removing one stays in the app.

## UI polish (October 2026)

A survey of every page (before/after mockups approved by the user, P0–P13) led to the changes below.

- **D169. Occasional forms open in a dialog from the card header.** Uploads (files, product image) were forms always
  shown under their card. They now open from a header button ("Add file", "Add image", like "New build") in `Dialog`
  (`src/views/ui.tsx`): shadcn's Dialog recipe on the Popover API (`popovertarget`, `popover="auto"`), so it opens,
  closes on Esc or outside click and escapes `overflow-hidden` cards with no script and no inline style. A page that
  must show it open (back from a refused upload) sets `data-open` and `app.js` calls `showPopover()`; the reason is
  repeated inside the dialog because the page alert sits under the backdrop, and without JavaScript the page alert is
  still there. A form whose errors are rendered inline next to its fields never goes in a dialog: without JavaScript
  they would stay hidden (those forms fold in place instead).
- **D170. Quiet secondary elements.** `CardEmpty` (nothing to show inside a card) is one muted line with a small icon:
  no dashed box, no icon tile, so a page of mostly empty cards (a new part: files, prices, builds, where used) stays
  calm. The full `EmptyState` stays where the empty list is the page's result: an empty Parts, Builds or PO list, a
  filtered stock list, the change log, margins, and the pages that explain a first step (title, hint, button).
  `CardEmpty large` keeps the old look for a titled card that is the main list (stock tabs, change log, margins);
  `BuildsTable` and `PoTable`, embedded in the dashboard and the part page, fall back to the quiet one (their pages
  guard the main lists before reaching them). The "Adjust" button repeated on each On hand row is an icon-only ghost
  button (`icon-sm`, so 48px on touch) with the same link, `aria-label` and `title`.
- **D171. Controls share the button radius.** Inputs, selects, textareas and the file input looked square beside the
  rounded buttons because Tailwind's preflight resets `border-radius` on them with an element selector, which beats
  the zero-specificity `:where()` block of the base layer. The radius now has its own `:is()` rule in `app.css`
  (classes in the utilities layer still win), and `::file-selector-button` is a small rounded secondary control
  (preflight resets it too, so the `file:` utilities never applied). The top search box follows, and its placeholder
  is just "Search" (it was cut off); the descriptive text moved to its `aria-label`.
- **D172. Filter bars stay on one line, and drop the redundant button with JavaScript.** Two dated inputs become one
  `DateRange` ("Dates", from - to, in a `fieldset` whose legend names it for screen readers); `SearchBar compact`
  gives a bar with a range narrower selects and search so that it fits at 1280px with the sidebar open (change log,
  stock moves). Every `SearchBar` is live (htmx on input and change), so its Search button is only needed without
  JavaScript: it is marked `data-live-submit`, and `app.js` hides it with the `hidden` attribute only when htmx has
  loaded (if the library is blocked, the button stays and the bar still submits).
- **D173. Stock alerts come from a minimum stock per part, not from the supplier's MOQ.** The dashboard rail and the stock
  list flagged "Below MOQ" (13 of the 23 demo parts), but the MOQ is the smallest quantity a supplier sells, not a level
  at which to reorder. `parts.min_stock_milli` (nullable, additive migration `0009_min_stock`) is the level the owner
  chooses: `belowMinimum()` (`src/domain/stock.ts`) is true for a buy or make part with a minimum set and on hand strictly
  under it, so a part without one never alerts (0 is a minimum: it alerts under zero stock). "Below zero" stays a
  separate alert, and a negative part is listed once on the dashboard, as below zero. The stock list filter
  `below_moq` becomes `below_min` ("Below minimum", also on the MCP `stock_on_hand`, with `min_stock` in place of `moq`)
  and its MOQ column shows the minimum. The field is on the part form (always shown, as no script may hide it by kind),
  in `parts.csv` (`min_stock`, empty means none, absent keeps the value), the part's page and the backup (generic over
  the columns), and `get_part`, `create_part` and `update_part` (`min_stock`, `null` removes it). A kit or a fee cannot
  have one (`min_stock_kind`, like `serial_kind`: an explicit refusal rather than a silent drop). There is no CHECK
  constraint, as SQLite cannot add one to `parts` without a table rebuild: `field.optionalQty()` refuses negatives. The
  two example datasets carry a few minimums so the alerts show on first launch.
- **D174. The margins table shows one cost group at a time.** Thirteen columns (price, then planned cost, margin, rate,
  markup, then builds, actual cost, margin, rate) did not fit: the actual group hid behind a sideways scroll, invisible on
  an iPad. A second `ToggleLinks` ("Planned cost" / "Actual cost", `?cost=actual`, default planned, any other value is
  planned) beside the row filter chooses the group, so the table has eight columns either way and fits at 820 px and at
  1280 px with the sidebar. The two controls are independent and every link keeps the other's value. The group header
  row is gone (the switch says which group it is). The CSV is unchanged: every column, whichever group is shown.
- **D175. The dashboard's builds table is a compact one** (amends D137). Beside the alerts rail the planned and
  in-progress builds table wrapped product names over four lines and cut "Planned for". `BuildsTable` takes `compact`
  for that dashboard card only: Number, Product (reference and name on one line, truncated, with the full text as a
  tooltip; it takes the room the other columns leave), Quantity, Status and Planned for. Assembly and Serial number are
  dropped there and stay on the build pages, the part page and the last-builds card. The card's own "New build" button
  is removed: the page header already has one (D137 kept both).
- **D176. The parts list shows an assembly roll-up where a made part has no standard cost.** Make and kit parts normally
  have no standard cost (their cost is their assembly's), so the Standard cost column said "unknown" for them although
  the cost was known. When `cost_cents` is NULL and the part has an active assembly, the cell now shows the roll-up of
  its default assembly (the cost the part page and the margins use, `CostCalculator.part()`), muted, titled "Assembly
  cost roll-up", with the usual `*` and missing-part list when incomplete, and a legend under the table when any row
  does. A part with a standard cost of its own keeps it; a made part with no active assembly (draft only) stays
  "unknown". `listRollupCosts()` (`src/domain/assemblies.ts`) computes the whole page in one pass: it loads the graph
  once (four queries), reuses one memoizing `CostCalculator`, and is skipped when no listed part qualifies or the role
  does not see costs. Never one query per row. The parts CSV still exports stored values only.
- **D177. Page headers keep the everyday actions; the rest goes in a "More actions" menu.** A red Delete next to Edit on
  every detail page made a destructive click as easy as the common one. `MoreMenu` (`src/views/ui.tsx`) is a "⋯" icon
  button (`aria-label` "More actions") and a shadcn DropdownMenu-style list on the same Popover API as `Dialog`: no
  script, Esc or an outside click closes it, and CSS anchor positioning (`position-area`, the invoker is the implicit
  anchor) places it under its button, with a small `app.js` fallback that computes the place for a browser without it.
  Entries are links or POST forms (`data-confirm` still asks first); non-destructive ones come first, then a
  separator and the destructive ones in the destructive colour. It is a plain popover of links and buttons reached with Tab, so it carries no ARIA
  menu roles (they would promise arrow-key navigation it does not have). Falsy entries are skipped and no entry renders
  nothing at all, so a role that may do none of them sees no button: the `can()` checks stay where the entries are
  built, and the routes keep their `requirePermission`. What moved: Archive/Unarchive and Delete (parts,
  assemblies), Delete (suppliers, purchase orders), Close and Cancel (purchase orders), Cancel build, Retire (machines),
  Remove (the file page). Staying in the header: Edit, Adjust stock, New revision, Copy as new variant, Activate,
  Start, Receive, Mark sent. Cancel build, Cancel PO, Delete and Remove are destructive; Archive, Close and Retire are
  not (they can be undone from the page or the history).
- **D178. Forms needed now and then fold open in place, not in a dialog, when they show errors inline.** `InlineEdit`
  (`src/views/ui.tsx`) is a native `<details>` whose `<summary>` stays visible and carries an Edit button (its label
  says "Close" while open): the form works as a plain form without JavaScript, and `open` starts it open when the page
  comes back from a refused post, with the errors next to the fields (the rule of D169). Used for the production
  settings of an assembly (the summary is one line: "Batch 1 pcs · Machine none · Machine time —"; the long help text
  stays in the form), the selling price of a variant (the summary is the price with its "own price" badge, or "product's
  price"), and "Add a past price" of a part, which became the price history card's header button. The posts, the
  validation and the redirects are unchanged. An htmx swap of the lines card closes the production form again, which is
  harmless because the line forms never need it.
- **D179. Supplier and machine pages are read views, like parts; editing has its own route.** They opened straight
  into the edit form with the name focused, so a visit to read a phone number put the keyboard in a form. Now
  `/suppliers/:id` shows the contact details (email and phone as `mailto:`/`tel:` links) and notes,
  `/machines/:id` its type, status and notes; the header has Edit for who may (`suppliers.edit`, `machines.edit`) leading
  to `/suppliers/:id/edit` and `/machines/:id/edit` (the same forms, saved by the same posts, Cancel returning to
  the page, no autofocus: only the "new" forms focus the name). A refused edit re-renders the edit form with its errors.
  A role that may not edit sees the same page without the button. Machine types keep their form on the page (their rate
  history lives below it).
- **D180. Import is one list in import order; a type's form opens in a dialog.** Eight importer cards made a page of
  nearly 3,000 px for a task done one type at a time. The page is now a numbered list (the order a dependent type
  needs) with, per row, the type, a one-line summary, Template, Export and "Import…". "Import…" opens that type's form
  (column list with required marks, file or pasted CSV, Preview) in a `Dialog`: unlike a form with inline errors
  (D169), this one never shows errors, because Preview posts to its own page where the file's problems are listed, so
  a dialog is safe, with or without JavaScript. The full help text of the type moved from the card to the dialog's
  description. Preview, confirm and the Backup card are unchanged.
- **D181. The part page's header carries the image, and the top of the overview fills its width.** The Image card took a
  third of the first row to show a placeholder most of the time. The image is now a 64 px thumbnail beside the title
  (`PageHeader` takes a `lead`): with an image it links to the full-size one; without one, for who may upload
  (`parts.edit`) and when the deployment has the `IMAGES` bucket, it is a dashed button opening the upload dialog
  (D169); otherwise nothing is drawn, so the "images are not set up" card and its hint are gone (the deployment docs
  cover the bucket). Replacing and removing live in the More menu (D177), whose entries may now open a dialog
  (`MenuItem.dialog`): "Replace the image" (who may upload) and, as a destructive entry, "Remove image" (admins, label
  changed from "Remove"). The dialog is in the header, so every tab offers it and a refused upload (`?err=image_type#image`,
  Overview) still reopens it. Details and Prices share one row (two equal columns from `lg`; Details alone when costs
  are hidden), so the supplier email and price notes stop wrapping; the figure cards are a wrapping flex row whose
  cards grow (`*:flex-1`), so one, two or three cards always fill the width.
- **D182. The part page is four tabs, each its own URL, and a tab that can never have content is not offered.** A bought
  part's overview reached about 2,800 px. Overview (figures, manufacturing, details and prices, files, where used,
  assemblies of the part) stays at `/parts/:id`; `/parts/:id/prices` ("Suppliers & prices": the offers and the price
  history with its past price form), `/parts/:id/stock` (stock moves and recent builds) and the existing
  `/parts/:id/history` are plain links, so no script is needed and deep links work. Each tab loads only its own data.
  Hidden rather than empty (a tab that explains why it is empty is noise): Stock for kits and fees (never stocked);
  Suppliers & prices for a kit or fee shows only the price history, so it is labelled "Prices" and is offered only to who
  sees costs (a kit or fee viewed without costs has Overview and History). Buy and make parts keep it whatever the role,
  because offers (supplier, MOQ, lead time) are not costs; the offers card is now shown on a make part too (offers are
  allowed for it) instead of only when it already has some. The URL of a hidden tab redirects to the overview. The
  History tab uses the same header as the others. Anchors and redirects followed their content: offer create, edit, prefer
  and delete, past price add and delete (and their refusals, `#price-history` kept) land on `/prices`; a stock adjustment
  lands on `/stock` (where its move is listed); `GET /parts/:id/offers` goes to `/prices`; standard cost shortcuts, edits,
  file and image redirects stay on the overview, where they show (`#files`, `#how-its-made`, `#image` still resolve).
  Flash messages and errors are shown above whichever tab the redirect lands on.

## Part options

A workshop builds a product whose 3D-printed front cover comes in several colours. A recipe line named one part, and
a stocked made part did not know which colour went into it, so every colour had to become a separate part at every
stocked level (cover, module, product), multiplied by every other variant: not maintainable. D183–D193 let a part come
in values that are counted apart in stock, while it stays one part in the catalogue and in recipes.

- **D183. Options are declared on a part; several per part; only stocked parts.** `part_options` (name, position) and
  `part_option_values` (name, position, `is_default`, one default per option by a partial unique index), migration 0011,
  new tables only, both tracked (`parts.edit`, the part's History tab). A part may have several options (Colour, Size):
  a record then holds one value of each. Only buy and make parts have options, like offers (D97): kits are phantoms and
  pass values through, fees are never stocked; a part with options cannot become a kit or a fee
  (`kind_has_options`). The word is *option* / *Option*, its *values* / *valeurs*: *variant* stays the assembly code
  (`std`, `warm`), so the build page shows Variant and Options side by side. Options are edited at `/parts/:id/options`
  (a card on the part page shows them with the stock per value): add an option (one value per line, the first is the
  default), rename it or its values, reorder, change the default, add values, remove an unused value or delete an
  unused option. Names may not contain `=`, `|` or `*` (the CSV syntax, D192). A shared catalogue of options was
  considered and left out: per-part options are what the workshop described, each part lists only the values it comes
  in, and parts match by name (D185).
- **D184. Records name values in a text key; integrity is checked by the app.** Every record that is "in some values"
  has a nullable `option_values` column (`stock_moves`, `build_lines`, `po_lines`, `builds`, `build_option_choices`,
  and `fixed_option_values` on `assembly_lines`): the value ids in ascending order, comma-separated (`"12,31"`), NULL
  for a part without options. Value ids are global, so the key also says which options it covers; renaming never touches
  it. On-hand is `SUM(qty_milli)` per part and key (`onHandByKey`, `stockByKey`); maps use `stockKey()` = `"7"` or
  `"7:12,31"`. One integer foreign key per record was the alternative for one option per part; several options needed a
  composite key, so a foreign key could not guard it. The checks a foreign key would make are in
  `src/domain/options.ts`: `OPTION_KEY_COLUMNS` lists every key column, `valuesInUse()` refuses removing a value or
  deleting an option a record names, and undo (`revert.ts`, `keyConflicts`) refuses deleting a value still named
  (`in_use`) or restoring a record whose value is gone (`parent_missing`), first in TypeScript, then as guards at the
  end of the batch. Matching a key in SQL casts the id (`keyNames`): D1 binds JavaScript numbers as reals, and
  `',' || 2.0 || ','` would never match.
- **D185. Values follow the build by option name.** A build stores the values of its product (`builds.option_values`,
  defaults pre-selected on the form). The explosion (`explode()`, pure) carries a context, option name → value name,
  from the root down every level, kits and sub-assemblies built now included. For each option of a component, a line's
  fixed value wins; else an option the line leaves to the build takes the value chosen when planning (D187, else the
  default); else it follows: the value of the same option name in the context, matched by value name (both trimmed,
  ignoring case), else the component's default when no ancestor has that option. A component's values then override the
  context for its own children. A follow that finds no such value (the cover has no "red") stands in with the default
  only to name the problem: planning and completion refuse it (`option_value_missing`), and the shortages list it apart
  and order nothing for it. Matching by name means renaming "Colour" on one part breaks the chain for that part: the
  editor and the pick list always show the resolved values.
- **D186. A recipe line's rule per option: follows, fixed, or chosen when planned.** `assembly_lines.fixed_option_values`
  (a key) and `chosen_option_ids` (option ids); every option named in neither follows the build. Follow is stored as the
  absence of a rule on purpose: when a parent gains an option later, its lines start following it, which is what
  "follows the build" means. The editor shows a select per option on each line of a component with options (Follows the
  build / Chosen when planned / Always <value>), saved on change; new revisions copy the rules with the lines.
- **D187. Values chosen per build are made when planning, and stored.** Without them the shortages could only assume
  defaults. `build_option_choices` (build, component part, key of the chosen options' values; tracked, `builds.plan`)
  holds one row per component part whose lines leave options to the build, wherever it sits in the structure. The new
  build form and the edit card of an open build ask for them (`pick:<part>:<option>`), defaults pre-selected; completion
  and recording use the stored values. Keyed by part rather than by line path: a path changes when lines are replaced,
  and one choice per component per build is what the shop floor makes. D60's "use stock / build now" stays a form field.
- **D188. Adding an option to a part that has stock or open records completes their keys with its default.** In the
  same change set: for each key with stock, an `adjust` move out of the old key and one into the new key (ref_type
  `part_options`, a note naming the option), and the open PO lines (not fully received) and open builds of the part get
  the default appended. A new value's id is larger than every existing one (AUTOINCREMENT), so appending keeps a key in
  order. Stock therefore never sits on an incomplete key, at the price of a non-revertible change (it moved stock; the
  form warns, and it also needs `stock.adjust`). No new move reason: `MOVE_REASONS` has a CHECK that a rebuild would be
  needed to change.
- **D189. Availability is per value; a sub-assembly taken from stock must exist in its value.** "Use stock" takes only
  what exists in the resolved key; the rest is built now. Forcing a made part with options from stock beyond its stock
  in that key is refused at completion (`option_stock_short`): the point of the feature is that a black module never
  stands in for a white one. Bought parts with options may still go below zero per value, flagged, as D61: filament
  and similar stock is approximate, and the ledger records what happened.
- **D190. Prices stay per part.** Standard cost, offers (price, MOQ, pack size, supplier reference), the price
  history, roll-ups, the weighted average replay and margins are unchanged: `CostCalculator` and `replayAverageCosts`
  stay keyed by part, and a build's cost does not depend on its values. Valuation shows one row per key with stock, at
  the part's unit cost; the weighted average value is shared out by quantity, the rounding on the last row, so the rows
  add up to the part's value. A per-value price or supplier reference is in "After v1".
- **D191. Purchasing per value.** `computeShortages` counts need, on hand, on order (`onOrderMap`), planned output
  and what to make per part and key; each build explodes in its values with its choices. A shortage line is a part in
  one values, rounded to the offer's MOQ and pack size on its own (suppliers sell per colour), and its "order from"
  choice is keyed by `stockKey`. PO lines carry the key (the add and edit forms ask for it, refreshed with htmx when the
  part changes, or shown by a refused submit), receipts copy it to their moves, and the PO page and its CSV name it.
  Production requirements are per key too, and their links prefill the values. The minimum stock of a part (D173) stays one
  figure per part and compares the total; a part negative in one value counts as below zero on the stock page, the
  dashboard and `stock_on_hand`.
- **D192. CSV: `part_options.csv` and an `options` text column.** A key is written `Colour=white|Size=L`; a bare
  `white` is accepted for a part with one option. `part_options.csv` (`ref,option,value,default`, one row per value in
  order) replaces the options of each part it names (a value in use cannot be removed), after `parts.csv` in the import
  order; adding an option to a stocked part follows D188. `assemblies.csv` gains `options` per line (`Colour=black`
  fixed, `Size=*` chosen when planned; options not named follow). `stock.csv` gains `options` (required for a part with
  options) and exports one row per key with stock. The moves, valuation, PO and exploded list exports end with an
  `options` column, so existing column positions stay. In `part_options.csv`, renaming a value is a removal and an
  addition (refused while the value is in use: rename it on the page), and without the `options` column a replaced
  `assemblies.csv` line keeps the rule of the same component's line it replaces, matched by occurrence.
- **D193. MCP: `options` as option name → value name.** Tools take and return `options: {"Colour": "white"}`
  (`toWire()` keeps the option names as they are). Read tools show options, defaults, stock per key, line rules and
  resolved values; `adjust_stock`, `count_stock`, `plan_build`, `record_build` (`options`, `choices`),
  `create_draft_pos`, `update_draft_po`, `receive_po` (lines matched by reference and options) and `set_assembly_lines`
  (`fixed`, `choose`) take them. Where `options` picks a record (a PO line, a serial's requirement, an `order_from`
  line), a partial set matches as a subset and an ambiguous match is refused naming the candidates. A
  `set_assembly_lines` line sent without `fixed` and `choose` keeps the rules of the same component's line it replaces,
  as `assemblies.csv` does without its `options` column; `"fixed": {}, "choose": []` resets them. `stock_on_hand`'s
  `below_zero` also catches a part below zero in one value. Defining options over MCP is left for later
  (docs/plan.md).

## Storage locations (M19)

- **D194. A drawn plan of rooms and storage units; bins follow from their size.** The workshop is a grid of half-metre
  squares. A storage unit (`storage_units`, tracked) is a rectangle on it with a short upper-case code, a kind and a
  front, the side people pick from. Racks and drawer cabinets have bins, levels × positions, which are not rows: `A-2-3`
  is unit A, level 2 counted from the floor, position 3 counted from the left when facing the front. A floor area is one
  place (`P`). Rooms, doors and landmarks are drawn for orientation and hold no parts; their code is made up from their
  name or kind when left empty (`STOC`, `DOOR2`), so nobody names a door. A room is walls around a rectangle: the units
  whose centre is inside belong to it (by geometry, no link, so moving a rack moves it between rooms) and their
  locations start with its name. Rooms may touch but not overlap; a door is a rectangle across a wall, drawn as an
  opening with its swing towards its front; once a room exists the plan's outline is no longer drawn as a wall.
  Storage units may not overlap each other; rooms, doors and landmarks may contain them. The plan is sized by what is
  drawn (at least 24 × 14 squares). Considered and left for later: an uploaded picture of the floor plan with pins (no
  levels or positions, goes stale when a rack moves); it can come back as a background under the grid.
- **D195. A home location per part, not stock per bin.** `part_locations` (tracked, one row per part) holds the unit,
  an optional level and position (`A-2` = any position on level 2, `A` = anywhere in the unit) and a note. Stock is
  still one figure per part and key: receipts, builds, counts and moves are unchanged. Counting stock per bin would put
  a bin on every move, form, import and MCP write, next to option values, and move Kitting toward a warehouse system
  (the README rules out multiple warehouses and scanning); the same units and bins can carry it later. A unit that
  holds parts or units cannot shrink under a used bin, lose its bins, become a room, door or landmark, or be deleted.
- **D196. Operators put parts away; planners draw the plan.** `storage.assign` (operator) sets a part's location,
  separate from `parts.edit`, which is why the location is its own table with its own undo action rather than columns
  on `parts`. `storage.plan` (planner) adds and edits units, rooms and doors; `storage.delete` (admin) removes an
  empty one.
- **D197. Where the location shows.** As a shelf label (a `--location` yellow token with dark text in both themes),
  the bin's own code, with "in A-3-3" when it stands in another unit: the part header, a Location figure card on the
  overview (the bin and where it is in words) that opens a Location tab of the part (the plan with the bin marked, the
  unit's front view, the change form; offered once a plan is drawn); a Locations page in the sidebar under Purchasing, at `/locations` (the plan, its search for a part or
  a bin, the units as a tree, the stocked parts without a location; first a Stock tab, moved out at the user's request);
  a unit page with its front view and an "Assign a part" form; a room page with its part of the plan, the units in it
  and every part kept there in walking order, with "Count this room" (the count's filter takes a room); doors and
  landmarks hold nothing and have no page (they open their editor for planners); the build pick list (a
  Location column, rows grouped by the unit drawn on the plan, room first, in code order; reference order one link
  away); the receipt form (a Put away column, lines in put-away order, Set for a part without one); the inventory count
  (a column and a filter by unit that includes the units standing in it, rows in bin order); global search (the bin of
  each part, and bins by code). The plan marks the bin on the plan that holds a location, labelled with the whole way
  (`A-3-3 › S1-2-1`); words read from the room inwards. Pages without any location drawn look as before. Units should
  be coded in walking order: the code order is the pick order.
- **D198. The plan editor is a form; dragging is an enhancement.** Column, row, width, depth and front are form fields
  and the source of truth. `app.js` draws the unit being edited from them and lets a mouse or a finger move it or
  resize it by its corner in whole squares, filling the fields. Without JavaScript the fields alone place it; the SVG
  is server-rendered with classes only (strict CSP).
- **D199. Units inside units.** A rack or a drawer cabinet can stand in a bin of another one instead of on the plan
  (`parent_unit_id`, `parent_level`, `parent_position` on `storage_units`): a drawer cabinet of screws on shelf A-3-3.
  It keeps its own code, the one on its label, so bin codes, `parseBin` and `part_locations` are unchanged; a location
  is read through the chain of bins that holds it (all units are loaded once and the chain resolved in memory, at most
  4 deep, never through itself). The chain gives the walking order (the cabinet's bins sort inside A-3-3), the bin to
  mark on the plan, the parent's front view (the bin shows the cabinet and opens it) and "Add a unit here" on a
  selected bin. A bin may hold parts and units together.
- **D200. The editor looks like the other forms.** One card titled with the unit, sections for the unit (its type as
  choice cards with a line of help), its placement (on the plan or in a bin, as a segmented control; the plan with the
  four numbers in one row under it; the front as a segmented control) and its bins (levels, positions and a live preview
  of the bins with the first and last codes); the unit being edited in the primary colour; other units link to their
  own editor. `SegmentedField` (shadcn ToggleGroup, as on the build page) and `ChoiceCards` (shadcn RadioGroup choice
  card) are in `ui.tsx`. Fields that do not apply to the type or the placement are hidden by `app.js`
  (`data-show-if="kind:rack,cabinet|placement:plan"`); without JavaScript they stay visible and the server ignores them.

## Purchase order charges and landed cost

An order of sheet-metal chassis and doors cost nearly as much to ship as the parts themselves, less a coupon. POs only
held lines, so the shipping went into the notes and the parts entered stock at about half what they cost to get to the
workshop. D201–D205 put the charges on the PO and, by default, into the receipts; D206 lets an assistant create a PO.

- **D201. Charges are three amounts on the PO.** `purchase_orders` gains `shipping_cents`, `duties_cents` (customs and
  duties) and `discount_cents` (a coupon or discount, stored positive and subtracted), all `NOT NULL DEFAULT 0`, and
  `charges_spread` (D202), migration 0013: plain `ADD COLUMN`s, no CHECK (adding one would rebuild the table under
  its lines and shipments); the form and `update_draft_po` validate (`poChargesInput`, amounts ≥ 0, and
  `chargeRuleErrors`: a discount cannot exceed lines + shipping + duties).
  - *Three fixed amounts, not a table of charges.* What the workshop meets is freight, customs and a coupon; a table
    of labelled charges (insurance, handling, bank fees...) would mean rows to add and remove on every PO for what
    is, in practice, one or two figures. Handling or insurance on an invoice goes into shipping.
  - *When.* Charges change while the PO is open (draft, sent, partly received: `CHARGES_PO_STATUSES`): the real
    freight is often known after sending, and customs after the first delivery. Received and cancelled POs keep
    theirs read-only, as their lines.
  - *Where.* A folded "Shipping and charges" card on the PO page (planners, `purchasing.order`, who always see
    costs), saved in its own change set ("Edit the charges of PO PO-0003", undoable). The lines' footer lists parts,
    each charge and the total; the Total figure, the PO list and `list_purchase_orders` total lines and charges.
    Charges are amounts: hidden with the other costs (`Money`, `_cents` in the history, `toWire()`).
- **D202. Spread by line value by default; receipts enter stock at the landed unit cost.** `charges_spread` is
  `value` (default), `qty` or `none`. The net charges (shipping + duties − discount) are split over the lines in
  proportion to their ordered value (quantity × price), or to their ordered quantity with `qty`, in whole cents that
  add up exactly to the charges (largest remainder, ties to the earlier line: `apportion()`, BigInt, in
  `src/domain/landed-cost.ts`). A line's landed unit cost is its price plus its share per ordered unit, rounded to
  the cent and never below zero (a discount larger than a line's value). `planReceipts()` values each receipt at it,
  so the move's `unit_cost_cents` carries it into the weighted average, valuation and actual margins with no change
  to `costing.ts`. With `none`, receipts stay at the line price and the charges are only recorded.
  - *Value by default*, because a PO with no charges then behaves exactly as before (existing POs migrate to `value`
    with zero charges), and the motivating order wants the landed cost without an extra choice. By quantity is offered
    for lines of similar parts; it means little across units (pieces and metres), which the hint does not hide.
    Weight would suit freight best, but parts have no weight.
  - *If every line is worth 0*, by value falls back to by quantity rather than leaving the charges out.
  - *Per-unit rounding.* Shares add up to the cent per line, but a unit cost is a whole number of cents: 1.00 over 7
    units posts 0.14 each, 0.98 in all. That is the precision of PO prices already; splitting a receipt into two moves
    at adjacent costs would make the sum exact at the price of a confusing ledger.
  - The PO page shows a Landed unit cost column when charges are spread, and the receive form says stock enters at
    the landed cost (no amount: operators who receive may not see costs).
- **D203. A receipt takes the charges as they are when it is posted; past receipts never change.** Stock moves are
  append-only, so:
  - *A partial receipt* takes its line's share per ordered unit × the quantity received: the share of what is still
    to come waits for it.
  - *Charges changed after a receipt* (customs invoiced after the first delivery, a corrected freight) reach only the
    quantities received afterwards, at the new landed cost; earlier receipts keep their cost. A cost correction move
    (value without quantity) does not exist in the ledger, and a pair of moves out and in would be valued at the
    average, not at the correction.
  - *A PO closed short* leaves the share of what never came out of stock value.
  - So that the gap is visible, the lines' footer adds "Charges in stock value" once something was received: what
    the receipt moves added above the line prices, read from the ledger (`chargesInStockCents`), so it is what
    valuation uses, rounding included. Changing the spread to `none` after a receipt works the same way.
- **D204. Prices paid keep the supplier's price.** A receipt move records the landed cost; the part's "Prices paid"
  list shows the PO line's price next to it (a Landed cost column once they differ), and the offers card's last
  price paid is the line price, comparable with the offers. Moves name their PO, not their line: `paidPrices()`
  takes the first line of the same part and option values. The price chart plots the landed cost, the cost that
  entered stock, beside the standard cost.
- **D205. MCP: `update_draft_po` sets the charges, the PO tools return them.** No new tool: `update_draft_po`
  already edits an open PO's header, and takes `shipping`, `duties`, `discount` (decimals, `"0"` clears) and
  `charges_spread`, on open POs only (`po_charges_closed`), with the page's validation and the PO's "Edit PO" change
  set. `get_purchase_order` and every PO write result return `lines_total`, `shipping`, `duties`, `discount`,
  `charges_spread`, `total` (lines and charges), `charges_in_stock` once something was received, and each line's
  `landed_unit_cost` when charges are spread; `receive_po` returns each receipt's `unit_cost`. All amounts are
  redacted for users who may not see costs. The PO CSV stays the supplier's order sheet (lines at their price), and
  backups carry the new columns as any other.
- **D206. `create_po`: a draft PO for any parts over MCP.** An assistant could draft only from the shortages
  (`create_draft_pos`) and edit existing drafts, so it could not order spares or parts the open builds do not need yet.
  `create_po` (`purchasing:write`, `purchasing.order` as the New PO page; not destructive, not idempotent) creates a
  draft for a supplier named as in the app, with optional lines, expected date, notes and charges (D201), in one change
  set ("Create PO PO-0007"): `newPoStatements` inserts the header and its lines, which find it by its number, and the
  number is retried once on a clash, as `create_draft_pos` does. A line is checked as the PO page checks a new line, now
  in `src/domain` (`poLinePartIssue`): a known, stocked (buy or make), not archived part, a value of every option, each
  part and values once, priced at the supplier's offer, else the standard cost, unless a price is given. Refusing
  archived parts is new on the page and in `update_draft_po` too: the page's part list already left them out, and
  ordering a part that is being retired is a mistake to stop, not a choice to offer.

## Storage locations in CSV files and over MCP (M19, finished)

The plan and the locations could only be drawn and set on the pages: a workshop moving from a spreadsheet had to type
every location again, and an assistant could not say where a part is. D207 puts them in the CSV files, D208 over MCP.

- **D207. The plan in `storage_units.csv`, locations in a `location` column of `parts.csv`.**
  - `storage_units.csv` (`code,name,kind,col,row,width,depth,front,levels,positions,parent_bin,notes`; `areas` added
    after `depth` by D211) is upserted by code and imported right before `parts.csv` (its locations need the units). Columns left out keep their values, as
    in the other files; nothing is deleted by an import.
  - *Checked in file order.* Each row passes the editor's rules (`checkUnitIn`, the pure core of `checkUnit`) against
    the plan as the rows before it leave it, so a unit can stand in a bin of a unit created earlier in the file; the
    insert finds that parent by its code in the same batch. A parent further down is refused (unknown unit) rather
    than sorted: the export lists each unit before the units standing in it (`unitTree`), so exported files import
    again, and a hand-written file reads top-down like the plan's tree.
  - *A code on every row, rooms and doors included.* The editor makes one up when left empty (`STOC`, `DOOR2`), but a
    file row without a code could only create, adding the same door at every import. The export writes the codes
    made up, so round-trips need nothing more.
  - `parts.csv` gains a last `location` column (the template and exports keep the earlier columns where they were):
    the bin code (`A-2-3`, `A-2`, `P`), checked as on the page (`resolveBinIn`, one read of the plan per import).
    *Empty leaves the location as it is*, so files written before the column, or with blanks, never undo what
    operators put away on the pages; clearing stays on the part's page. The file has no note column: a part moved by
    a file keeps its note. The export writes the bin's own code (`S1-1-1`), as on its label, not the path
    (`A-3-3 › S1-1-1`), which follows from the plan. Locations are written in the parts import's change set, so its
    undo restores them.
  - Locations are not refused for kits and fees in files, as on the page; the example puts none on them.
  - `examples/full` gains a plan (a stockroom and an assembly room with a door, racks A, B, D, a drawer cabinet C, a
    pallet area P, a cabinet of screw drawers S1 on shelf A-3-3) and a location for every stocked part but one, so
    the Locations page, pick lists and counts show them in a first look and in tests. Tests that draw their own plan
    load the demo with `loadDemo({ plan: false })` (no units, no location column).
- **D208. Over MCP: one read tool, `get_location`, and the location through `update_part`.** The server had 42
  tools and the user wanted the surface to grow as little as possible, so locations add one tool (43) and two fields,
  not a location on every read tool nor a tool per action.
  - `get_location` (`stock:read`, read-only) answers both questions with one `ref`: a part reference (tried first, as
    the plan's search box does) gives its location; a bin, unit or room code (or a room's name) gives what it holds;
    nothing gives the plan (rooms, the units that hold parts as a tree with the units in their bins and part counts)
    and the stocked parts without a location. A location reads `bin` (the label's code, `S1-2-1`), `path` (the way
    from the plan, `A-3-3 › S1-2-1`), `room`, `storage_unit` and `note`; parts come with `on_hand`, so "where is it"
    also says whether there is any. A bin lists the parts in exactly that bin, as the plan's search does (a part kept
    "anywhere on level 2" shows under `A-2`, not under `A-2-3`); a room lists every part in its units, in walking
    order. Doors and landmarks hold nothing and answer an error saying so.
  - `get_part` returns `location` (or null). `search_parts`, `stock_on_hand` and `get_build` do not, for now: an
    assistant asks `get_location` when it needs a place, and pick lists already carry the location in the app.
  - `update_part` takes `location: { bin, note }`, checked as on the part's Location page (`resolveBin`); `""` clears
    it, a note left out is kept, the same bin and note again record nothing. Only a location given: the part's row
    is not rewritten and the change is named after the location (`partLocationSet`, `partLocationClear`); with other
    fields, one "Edit part" change set holds both. It keeps its rule (`catalog:write`, `parts.edit`), so over MCP
    only planners set locations, where the app lets operators (`storage.assign`, D196): a separate write tool for
    operators would be one more tool, and putting away is done on the tablet anyway. Revisit if operators ask.
  - No tool draws or edits the plan: units and rooms are geometry, edited with the plan in view. `storage.delete`
    joins `NEVER_OVER_MCP`; `storage.plan` is not offered either, for now.
  - The skill has two workflows ("Where is it?", "Put it away"), two examples and two eval cases.

## The plan's square size and main area (M19, setting)

- **D209. The square's size and a fixed main area are settings of the plan, not constants.** A square was half a metre
  in the code and in the texts. A workshop with small racks wants finer squares, and one that knows its walls wants a
  plan of exactly that size.
  - Three rows of the existing tracked `settings` table, no migration: `plan_square_cm` (whole centimetres, 5 to 500,
    default 50), `plan_width` and `plan_depth` (squares, 1 to `planMaxSquares()`, D210). A missing row is the default, so a fixed area
    is removed by deleting its two rows (a side without the other is read as no area). Only changed rows are written,
    and a form that changes nothing opens no change set. `loadPlanSettings()` reads them; `planSize()` and
    `checkUnitIn()` take the settings, so every caller (six pages and the CSV import, which loads them once) states them.
  - **Changing the square rescales the units.** Units are stored in squares, so keeping them would halve every rack
    when the squares are halved. Every unit drawn on the plan (not those standing in a bin) has `col`, `row`, `width` and
    `depth` multiplied by old/new in the same change set, by one `UPDATE` (the history triggers still log each row). It
    is refused, on the square field, when a value would not be a whole number (50 to 100 works only if every value is
    even) or a unit would end up beyond the plan's limit (D210). The units never end up under one square, as a whole positive number
    stays at least 1. The minimum of the automatic plan was in squares (24 × 14); D210 made it 12 × 7 m.
  - **Main area.** Typed in metres (two decimals, `field.metres()`, no floats), read with the square size submitted in
    the same form, so the form holds the full state: the area shown is the current one in metres, and the result is the
    same as rescaling the area with the units. It must be a whole number of squares, both sides or none. With an area,
    `planSize()` is exactly that, and a unit on the plan must fit inside it (`storage_outside_area`, which states the
    size; the form and the import both show it, the import through the `vars` of its row issue). Saving an area smaller
    than the units (after any rescale) is refused with the size they need; no margin is required, unlike the
    automatic plan that keeps one square. Without an area nothing changes: the plan grows with its units up to 100 m (D210).
  - **Permission and undo.** The form is `/locations/plan-settings`, a planner's action (`storage.plan`, no new action:
    it is the same drawing of the plan). Undo follows the table: `TABLE_ACTIONS.settings` is `users.manage`, so only an
    administrator can undo a change of the plan's settings, and the undo restores the rows and the units together
    because they share the change set. We accept that rather than key undo by setting. The recent changes name the
    row by its key (`plan_square_cm`), which reads well enough without a label mechanism.
  - Texts show the configured size (`{size}` in `planHint` and `placeHint`, `formatMetres()`: "0.25 m", "0,25 m"); the
    CSV description and `docs/csv.md` say 0.5 m unless changed on the Locations page. No MCP tool or skill text mentions
    the size, so nothing there changes.

- **D210. The plan's limits and its drawing scale are in metres, not in squares.** D209 made the square settable, but
  kept limits counted in squares: at 10 cm the 200 squares of `PLAN_MAX` were 20 m, the automatic plan shrank to
  2.4 × 1.4 m, and the drawing (24 units per square) blew a 10 cm grid up five times against its labels. A 10 cm grid
  must still cover a 30 m workshop and look the same as a 50 cm one.
  - **Limits.** `PLAN_MAX_CM` is 100 m each way (`planMaxSquares(squareCm)` = `floor(10000 / squareCm)`: 200 at 50 cm,
    1000 at 10 cm, 2000 at 5 cm) and the automatic plan is at least `PLAN_MIN_CM` 12 × 7 m (`ceil(cm / squareCm)`
    squares, 24 × 14 at 50 cm, so nothing changes with the default). The bounds of a stored `plan_width`/`plan_depth`
    depend on the square stored beside them. Because the limit is the same real length whatever the square, a rescale
    can never push a unit beyond it (a unit's extent in cm does not change); that check in `rescaled()` stays as a
    guard. The error texts state the limit in metres ("100 m at most each way"), true for every square size, so they
    need no variable.
  - **Drawing.** The plan is drawn at 48 SVG units per metre (`PX_PER_M`; today's 24 units per 50 cm square), and
    `PlanSvg` takes `squareCm` and threads a `px(squares)` function (rounded to 0.01) to its shapes instead of a
    constant. Text sizes, strokes and paddings stay in units, so a unit of a given real size looks the same whatever the
    grid, and the plan's viewBox only depends on its size in metres. The scale bar is always 1 m = 48 units (it was
    wrong for any square but 50 cm). A cropped room keeps half a metre of margin. `data-square` carries the units per
    square (4.8 at 10 cm, not always whole: `app.js` snaps dragging to it) and `data-square-cm` the real size, for the
    "w × d m" label of the editor (it also assumed 50 cm).
  - **Grid.** A line every `gridStep()` squares: the smallest step that is at least 12 units apart and falls on a round
    distance (10, 20, 25, 50, 100, 200, 500 or 1000 cm), else just the smallest step that is 12 units apart. 50 cm:
    every square as before; 10 cm: every 50 cm. In the editor the strong lines are the metres when the square divides
    100 cm, else every second line. A 100 m plan thus has at most a few hundred lines.
  - **New units.** A new rack starts at 2 × 1 m, half a metre from the corner and from its neighbour, converted to
    squares (4 × 2 at 50 cm as before, 20 × 10 at 10 cm, not a 0.4 × 0.2 m speck).

## Rooms that are not rectangles (M19, shapes)

A room was one rectangle (D194): an L-shaped stockroom had to be drawn as two rooms, with a wall between them and two
names in the locations. D211 lets one room cover several rectangles.

- **D211. A room is its own rectangle plus up to seven areas.** `room_areas` (tracked, migration 0014: a new table, no
  change to `storage_units`) holds a room's other rectangles, in squares like a unit (`room_id`, `col`, `row`, `width`,
  `depth`). Considered: a second rectangle on the room's row (four columns, but L and T only, never U) and an outline of
  corner points (any shape, but new geometry, a corner editor in `app.js`, and coordinates typed into a text box
  without JavaScript, against D198). Rectangles keep the plain rectangle checks and the form-first editor.
  - **The room's own rectangle stays what it was** (`col`… of its `storage_units` row), not a box around the shape:
    existing rooms keep their meaning, the room is still dragged by it, and its name stays in its top left corner.
    Where the whole shape matters it is worked out: `rectsOf()` (the room's rectangle and its areas), `boundsOf()` for
    the room page's crop, `planSize()` and the rescale (D209) over every rectangle.
  - **Areas belong to the room.** Each touches the room's rectangle or another area along a stretch of wall, or overlaps
    it (`detachedAreas()`; a corner is not enough: that is two rooms). They may overlap each other. Every rectangle of
    a room stays clear of every rectangle of the other rooms, and inside the plan or its fixed area.
  - **Which room a unit is in** is the room whose rectangles hold its centre (`insideRects()`): a centre on the line
    where two rectangles of one room meet is inside, one on the outer walls is not, as before. Checked on the four
    points a quarter of a square around the centre (centres fall on half squares).
  - **Walls** are drawn around the rectangles taken together (`outlineOf()`): edges between covered and uncovered cells
    of the grid made by the rectangles' own edges (not squares: a 5 cm grid would be millions of cells), traced into
    closed loops. One SVG path, so a room still has one link and one hover. Two separate rooms that touch still show
    the wall twice, as before. Doors need nothing new.
  - **Loading.** Units are read with their areas (`loadUnits()`, `listUnits()`, `getUnit()`); the functions that draw
    the plan or name a unit's room take `ShapedUnit` (a unit with `areas`), so a loader that forgets them does not
    compile.
  - **Editor.** "Other areas of the room" lists each area's column, row, width and depth; "Add an area" (below the room,
    half its width) and the remove buttons post the form and only redraw it, nothing is saved before Save, and a hidden
    first button keeps Enter for Save. With JavaScript each area is a dashed shape dragged and resized like the room.
    Saving updates only the areas that changed (matched by order), in the room's change set; a room that becomes
    another kind loses its areas, and deleting a room deletes its areas first, so an undo restores both. Moving the
    room's rectangle does not move its areas: each rectangle is placed on its own (a moved L is refused until its areas
    follow). Area fields are ignored for any other kind, so hidden fields never block a save.
  - **Areas left on a unit that is not a room.** Undoing a change of kind to room, made in an earlier change set than
    the areas, leaves the areas on the unit: they are not drawn, not checked and not rescaled with the squares (the
    rescale only touches rooms' areas), and the unit's next save deletes them.
  - **CSV.** `storage_units.csv` gets an `areas` column after `depth`: `col,row,width,depth` per area, separated by
    semicolons (`0,6,4,4; 6,6,4,2`). Empty: none; left out of the file: unchanged. An area's error is reported on that
    column. The assembly room of `examples/full` is now an L. MCP is unchanged: `get_location` names rooms and their
    contents, not their shapes.
- **D212. With JavaScript, a room is drawn as one outline.** Adding areas one at a time (D211) took several posts and
  rectangles to line up; the room is one shape to the people drawing it. A prototype was tried before building it.
  - **Editing.** The room's editor shows its outline with a handle in the middle of each wall and one on each corner.
    Dragging a wall pushes it (its neighbours stretch), dragging a corner moves the two walls that meet there; a move
    that would make walls cross or leave the plan stops. Tapping a wall only selects it (it shows its length): "Cut a
    step" then moves the second half of that wall about a metre into the room, ready to be dragged, so an L or a U
    needs no "add area". Presets (rectangle, L, T, U) reshape the room's current box in one click; Undo steps back. A
    unit turned into a room starts at 6 × 4 m at least.
  - **Storage is unchanged.** `app.js` posts the outline (`outline`, "x,y x,y …" in squares) once it was changed; the
    server checks it (`validOutline`: walls along the grid, a turn at every corner, no crossing, on the plan), cuts it
    into horizontal bands merged by span (`rectsOfOutline`), and saves the largest as the room's rectangle and the
    others as its areas, through the same checks as the form (D211). Errors of the place fields are shown on the
    outline (`outlineErrors`), the only place field then on screen, and the posted outline is drawn again to fix it.
  - **Without JavaScript** the place fields and the area fields of D211 stay, as before; the tools are `hidden` until
    `app.js` shows them. A room whose rectangles enclose a hole (two outlines) keeps the fields too.

## The plan, drawn and edited in one place (M19, editor)

The plan read as a cartoon: walls 5 units wide that grew with the drawing (a 12 × 7 m plan on a wide screen doubled
them), white walls and a white "being edited" colour in the dark theme, rooms darker than the ground around them. And
arranging a workshop meant one long form per rack, room or door (type, code, the whole plan for one unit, four numbers,
bins, notes), saved one at a time; another unit on that form's plan was a link that left the page without saving.

- **D213. The plan is drawn with thin lines in its own colours.** Every stroke of the plan has
  `vector-effect: non-scaling-stroke` (one class on the `<svg>`), so line widths are screen pixels whatever the scale:
  walls 2.5 (1.25 on the small plan of a part), units 1, their front 3, the grid 1. A plan shown for reading is not
  blown up past 1.6 times its size (a `width` attribute and `max-w-full`), so its text does not grow either. Colours are
  five tokens beside `--location` (D197), in both themes: `--plan-ground` around the rooms, `--plan-floor` inside them
  (raised, lighter than the ground in the dark theme), `--plan-wall` (a dark or light grey, not the text colour),
  `--plan-unit` for racks and cabinets, and `--plan-accent`, a blue for what is selected or edited, where `primary` was
  near-white in the dark theme. While reading the plan the grid shows the metres only, faintly; editing it, every
  line. Room handles are sized in screen pixels too (`app.js` divides by the drawing's scale). A square door now runs
  across its front (east or west: in a wall from north to south), where it was always drawn in a wall running east to
  west; the door of `examples/full`, square and facing east, stood across the wall it was meant to open.
- **D214. One page edits the whole plan; the unit form keeps the details.** Locations › Edit plan
  (`/locations/plan`, `storage.plan`) shows the plan as a board, the tools to add a rack, drawer cabinet, floor area,
  room, door or landmark, and the units as a list. Select a unit (on the board or in the list) to see its code, name,
  front, levels and positions; drag it to move it, its corner to resize it, Rotate to turn it a quarter (its front
  turns with it); a selected room shows its walls and corners (D212) and moves as a whole, its areas included. Arrow
  keys nudge the selected unit (Shift: about a metre), Undo steps back, a unit added on the page can be removed again.
  New units land at a free place in view, clear of their own sort and not across a wall, with the next free letter as
  code; a new door goes across the nearest wall. Nothing is saved until Save, and leaving with changes asks first.
  - **Still a form (D198).** Each unit is a section of one form, its fields named `u<id>_col`… (`n<k>_kind`… for a unit
    added on the page, up to 40 per save, cloned by `app.js` from a `<template>` per kind). The board is drawn from
    those fields and dragging writes them; a room posts its outline (D212) once it differs from the saved one. Without
    JavaScript every section is open with its place in squares under a drawing of the plan, and new units go through
    the unit form.
  - **Checked against the plan as the edit leaves it.** `checkPlanEdit` reads each posted unit as the unit form would
    (its current values, the posted fields over them), applies every change, then checks each changed or new unit with
    `checkUnitIn` against that final plan: two racks can trade places in one save, which checking in order (as the
    import does) would refuse. A code must also be free before the save: the unique index would refuse a swap of
    codes inside the batch. Codes made up for rooms and doors are taken in order (`DOOR2`, `DOOR3`). Refusals come back
    on the unit (its section, open and in red, and the board), the units added on the page with them.
  - **One change set** ("Edit the workshop plan: A, B"), updates before inserts so that a new room's areas find it by
    its code, unchanged units left alone; one undo puts the whole arrangement back.
  - **Left to the unit form:** the kind, a unit standing in a bin (D199), notes, delete. The unit and room pages link to
    the editor with that unit selected (`?select=u12_`). The unit form keeps its own drawing for now.
  - The geometry of room outlines (`parseOutline`, `normOutline`, `validOutline`, `dragOutline`, `cutOutline`, the
    presets and the wall handles) is shared in `app.js` by the room editor of the unit form and the board.

## The Users and roles page

The Users page had grown into four things: the people listed, a form to give a role, the option letting viewers and
operators see costs, and the table of what each role can do (D139). It read as one long form: the form came before
the list, changing a role meant Edit, a jump back to that form and the email typed again (where a changed email added
a second person), the cost option was a lone card beside the form, the `ADMIN_EMAILS` rows put a sentence in the
Actions column, and the roles were explained only in tooltips that a tablet never shows.

- **D215. "Users and roles": the list first, roles changed in place, the cost option on the table it changes.**
  - **Name.** The sidebar item and the page are **Users and roles** (French **Utilisateurs et rôles**): the page
    gives people roles and says what each role may do. Not "Access", which the page itself contrasts with Cloudflare
    Access. The URL (`/users`), the permission action (`users.manage`) and the dictionary keys stay.
  - **The list.** Each person has an avatar letter (the shadcn Avatar, its fallback only: `Avatar` in `ui.tsx`), their
    email and "You"; the `ADMIN_EMAILS` come first with a lock and a line saying where they are set; a last row says
    that everyone else who signs in is a viewer and cannot connect an AI assistant (that was a sentence of the intro).
  - **Changing a role** is a small form per row: the email as a hidden field, the role select, Save, posted to the
    same upsert as before (`POST /users`). With JavaScript the Save button shows only once another role is picked
    (`form[data-save-when-changed]` in `app.js`), so the list is not a column of buttons; without it the button is
    always there. Changing a role does not submit on its own: a wrong pick in a list of admins would take effect at
    once. The `?edit=` link and its prefilled form are gone.
  - **Adding someone** is an `InlineEdit` above the list ("Add a user"), open when it comes back refused, so its
    errors stay next to its fields (not a Dialog, see `ui.tsx`).
  - **Roles beside the list.** A card names the four roles with their one-line description (`t.roles.help`, until
    now only column tooltips) and how many people have each (`ADMIN_EMAILS` counted with the administrators). It sits
    to the right of the list on wide screens, under it on a tablet.
  - **The cost option heads the table of what each role can do**, since ticking it changes that table's costs row;
    the row's hint no longer says "above".

## Customer deliveries (M21)

Products left the workshop without Kitting knowing: a finished lamp stayed in stock after shipping, and the only
way out was a stock adjustment, which says nothing of the customer and keeps no link from the serial to where it went.

- **D216. A delivery is a header and its stock moves.**
  - **Model.** `deliveries` (tracked: number `D-0001`, customer, customer reference, shipped on, carrier, tracking
    number, notes, status shipped or cancelled) and, as its lines, stock moves with the new reason `delivery`
    (`ref_type` `delivery`, `ref_id` the delivery, note its number), negative. No `delivery_lines` table: a line is
    exactly what a move holds (part, values, quantity, serial), and a second table would have to agree with the ledger
    forever. The moves are written in the same batch, referencing the new delivery by number (as a recorded build's
    moves do, D152).
  - **The customer is free text**, suggested from earlier deliveries, not a table: a workshop with a handful of
    customers gets the list and the search without a customers page, CSV and tools to maintain. A table can come
    later by grouping the names.
  - **Serials.** A serial-tracked part leaves by serial, one per unit, each in stock: the sum of that serial's moves
    holds a unit (a completed build's output, a receipt, a count, an adjustment). This is the first place Kitting
    checks a serial against stock (the backlog's "serial inventory"), because a delivery names one precise unit and a
    typo would send the wrong lamp's history to a customer; it is cheap since each serial carries its own moves. The
    unit leaves in the option values it is in stock in (the serial's moves say which), so the form asks no values
    for it. A serial already delivered is out of stock and refused; cancelling its delivery puts it back. The check
    is made twice: when planning (to name the serial in the refusal) and inside the batch, after the moves, where a
    guard fails the whole batch if a serial's balance in its values went below zero (another delivery or a count took
    it since the plan; the `revert_conflict` CHECK, as undo's guards, D109). The page and the tool then plan again,
    as they do when another user took the number (D66), and report the serial.
  - **Other parts** take a quantity, and values when they have options; they may go below zero, as an adjustment may
    (D51): the ledger records what left.
  - **Valued at the standard cost**, like an adjustment (D52). The weighted average replay (D91) needs nothing: an
    outflow leaves at the running average whatever its reason.
  - **Kinds.** Buy and make parts only (kits and fees are never stocked). An archived part can still leave: it may be
    the last of its stock.
- **D217. `stock_moves` is rebuilt to accept the `delivery` reason** (migration 0015): SQLite cannot alter a CHECK.
  Allowed for the same reason as `price_history` (D108): nothing references `stock_moves`, so dropping it deletes no
  other row. Rows keep their ids (`AUTOINCREMENT` carries on from the highest), the indexes are recreated with the
  table, and the ledger trigger (`history_stock_moves_ledger`) is re-created with the regenerated history triggers.
  Applied with `wrangler d1 execute --local` to a database holding moves from 0000–0014: rows, sums, indexes and
  triggers survive. Recording deliveries as adjustments was rejected: the reason is what the ledger, its filters,
  the moves page links and the costing read.
- **D218. Who ships, who cancels, and over MCP.**
  - `deliveries.ship` (operator: the shop floor ships, as it receives and completes builds) records a delivery and
    edits its header; `deliveries.cancel` (planner) cancels one: putting units back is a correction for the office.
  - **Undo.** A delivery's change set writes the ledger, so it is not revertible (D111): a mistake is cancelled. The
    cancel posts the opposite of each move (same part, values, serial and cost, note "Cancellation of D-0001"), then
    marks the delivery cancelled; both statements are guarded by the status in SQL, so a second cancel, even racing the
    first, adds nothing. A cancel is refused while one of its serials is in stock again (taken back with an adjustment
    or a count, maybe delivered again): putting it back would count it twice; the stock is then corrected by hand.
    Checked before, to say so, and by a guard in the batch. A header edit writes no move and is undone from the history as usual. A cancelled delivery
    stays listed (filter by status) and is no longer edited.
  - **The build page** shows "Deliver" on a completed build while its output is in stock (always for a build
    without serial, whose quantity is ordinary stock) and, once delivered, "Delivered to {customer} on {date}" with a
    link; the delivery page links each serial to the build that made it.
  - **MCP.** `list_deliveries` and `get_delivery` under `stock:read`; `record_delivery` and `cancel_delivery` under
    `stock:write`, whose actions now include `deliveries.ship` and `deliveries.cancel`: a delivery is stock leaving, and
    a new scope would make every connected assistant consent again for a tool its user already reaches through the
    stock pages. `record_delivery` takes every line at once and writes nothing if one is wrong; a line names a part with
    a quantity, or serials. The form's "Add a line" button posts the form to itself (`formnovalidate`, `data-no-confirm`
    in `app.js` skips the form's confirmation) so it works without JavaScript.


## Components chosen per build

A workshop sells a bookcase with five shelves, each of one of three types, in the order the customer asks for. A recipe
named one part per line, so every layout had to be its own assembly variant: 243 possible layouts for one product, a
variant created (copy, new lines, activate) before each build of a new one, and one Margins row per layout at the same
price. Part options (D183–D193) do not fit: a value never changes which part a line takes or how many, and a build
holds one value per component. D219–D225 let a recipe line list **alternatives**, the parts that may take its
component's place, and let each build say which part goes in each position.

- **D219. A line lists alternatives; its component stays the standard one.** `assembly_lines.alternative_part_ids`
  (nullable text: part ids, comma-separated, in the order shown; migration 0016, a column added). The line's component
  is what every reading without a build takes: the cost roll-up, the tree, the explosion below a build that chose
  nothing. So a line with alternatives changes nothing until a build chooses, and a recipe keeps one planned cost.
  A text list on the line, like `chosen_option_ids` (D186), rather than a child table: the alternatives are copied,
  replaced, imported, backed up and undone with their line, in one row, with no line ids to map when a revision is
  copied. What a foreign key would guard is checked by the app: a part named as an alternative cannot be deleted
  (`in_use`), and an id that names no part is dropped when the graph is loaded (an undo that deletes a part cannot
  break a recipe). Where-used and the cycle checks read the alternatives too (`json_each` over the list), since a
  build may take them.
  - **Which lines.** A whole quantity from 1 to 24 (`MAX_SLOTS`): each unit of the line is a position that takes one
    part. A fractional line (filament by weight) cannot have alternatives; changing the quantity of a line that has
    some to such a value is refused (`alternatives_whole_qty`), in the editor, over MCP and in `assemblies.csv`.
    Substituting a material by quantity stays in "After v1".
  - **Which parts.** Those a line accepts (known, not archived, no cycle under the parent), in the component's unit,
    not the component itself, each once. Their options follow the build by name (D185); the line's own option rules
    (D186) apply to its component only.
- **D220. A build chooses a part per position, stored per component.** `build_component_choices` (build, the line's
  component part, `chosen_part_ids`: one part id per position, in order; tracked, `builds.plan`; migration 0016), one
  row per component whose lines have alternatives, wherever it sits in the structure (through kits and the
  sub-assemblies the build may make). Keyed by component part, like the options chosen per build (D187): line ids
  change when lines are replaced or a sub-assembly gets a new revision, and one choice per component per build is what
  the shop floor makes. Two lines of the same component therefore share the choice, position by position. The order is
  kept and means what the workshop says it means (the line's note: "top to bottom"); the stock only needs the count.
  The new build form, Record a finished build and the edit card of an open build show one select per position
  (`slot:<partId>:<n>`), the component pre-selected; a position left out or naming a part that is not a candidate
  takes the component, and the full list is stored even when every position is the component. The forms also ask for
  the lines of a kit or sub-assembly built now, and of a part chosen in place of a component that is itself a kit or a
  made part.
- **D221. The explosion splits such a line into one node per part chosen.** `explode()` takes `components` (component
  part id → part ids per position). A line with alternatives and a whole quantity becomes one node per distinct part,
  in the order first met, each for the positions it fills (`slots`, quantity = their count), then scaled like any line
  (D145). The node of an alternative has the path segment `<lineId>-<partId>` (one pattern, `PATH_PATTERN`, for forms and
  MCP), so "use stock / build now" (D60) still names one node; the component's node keeps `<lineId>`. Without a choice
  the line is one node of the component for all its positions, so a recipe explodes as it did, and each node lists
  the other candidates of its line (`alternatives`), for display. Requirements, the pick list, shortages, what to make,
  machine time and completion read the explosion and follow without their own rule; every place that passes a build's
  chosen values (`picks`) passes its `components` too.
- **D222. Costs: the recipe's cost is the standard composition; a range says what the choice can do.**
  `CostCalculator` is unchanged (component of each line). `costRange()` gives the lowest and highest unit cost a build
  may reach: per line with alternatives, the cheapest and the dearest candidate in every position, through kits and
  sub-assemblies. The assembly page and Margins show it under the cost (and the rates it gives under the rate) when it
  differs; the low-margin count and the average stay on the standard composition. An alternative whose cost is unknown
  makes the range incomplete and is left out of it while another candidate has one. The range is also under the cost
  of the diagram and of a made part's recipe card, and the Margins CSV gets `planned_cost_min` and `planned_cost_max`
  (both the planned cost for a row without a range). The actual cost of a build is what it consumed, as before (D94): a
  product whose builds differ is judged on its builds.
- **D223. A sub-assembly taken from stock keeps no composition.** Stock is counted per part and option values (D184),
  so two units of a made part built with different alternatives are the same stock. Alternatives are for the product
  being built and its kits; a difference that must be told apart in stock is an option. Not enforced: a made
  sub-assembly may have such lines, and a build that makes it now chooses for it.
- **D224. Over MCP and CSV.** `get_assembly` shows a line's `alternatives`; `set_assembly_lines` takes them (left out:
  the line keeps those of the same component's line it replaces, as for option rules; `[]` clears). `plan_build` and
  `record_build` take them in `choices`: an entry names the component and its `parts` per position (as many as the
  line's quantity, each a candidate, else the call is refused), beside or instead of `options` (one entry per
  component, at least one of the two); `get_build` returns them, and `get_assembly` gives the cost range as
  `unit_cost_min` and `unit_cost_max`. No new tool, scope or action. `assemblies.csv` has an optional `alternatives` column (references separated by
  `|`), exported too; without the column an import keeps the alternatives of the lines it replaces.
- **D225. Words.** *Alternatives* / *alternatives* on a recipe line; on a build, *Components* / *Composants* lists
  what was chosen, in order, runs of the same part grouped ("L · 3 × M · S"). *Variant* stays the assembly code and
  *option* the part's values: a product sold in layouts now needs one variant.
- **D226. Smaller choices of M22.** A part named as an alternative, or in a build's chosen parts, cannot be deleted
  (`in_use`): the id lists have no foreign key. Where-used and the cycle checks read the alternatives through a
  `line_parts` CTE (`json_each` over the list). The editor's "Add an alternative" pickers (one per line) share the
  dialog of the add-line form: a Browse button hands it the field to fill (`data-picker-target`), since a page has one
  picker dialog. A refused alternative redirects to the editor with the error and what its message names
  (`?err=…&ref=…`). `assemblies.csv` does not refuse an archived alternative (nor an archived component), so an export
  imports again. The build forms read the chosen parts and the option values with the same `readBuildValues()`.
- **D227. Margins by composition.** One recipe for every composition left Margins with one row and a range (D222):
  the planned margin of a given composition was nowhere, and its actual cost only on the page of a finished build.
  Margins now lists, under the row of a variant whose recipe has alternatives, one sub-row per composition its builds
  use: every planned, in-progress or done build of that part and variant code (any revision, as the actual cost of
  the row already does), cancelled ones left out, grouped by the exact parts in position order; a build with no
  stored choice is the standard composition. A sub-row shows the composition ("L · 3 × M · S"), its builds, and its
  own planned cost, margin, rate and markup (Planned cost view) or its completed builds and their average actual cost
  (Actual cost view). Only compositions in use are listed, never every possible one: five positions of three parts
  are 243 compositions, most of them never built.
  - **Cost of a composition.** `CostCalculator.assemblyWith(assemblyId, components)` is `assembly()` with the parts
    a build chose: a position holds the part chosen for it when the line accepts it, else the line's component, as
    the explosion does (D221), through kits and sub-assemblies with the same map keyed by component part (D220). It
    is computed on the variant's active revision at today's standard costs, like the row above it, so a build made
    from an older revision is compared at the current recipe.
  - **Shown by default, hidden by a link.** A third toggle of the filter bar ("With compositions" / "Variants
    only", `?detail=`) hides the sub-rows: a fold per row would need script or a nested table, and the page keeps
    working as plain links. The filters apply to the variant rows; sub-rows follow their variant.
  - **The page of an open build** shows the planned unit cost and margin of its composition, from the revision the
    build uses, where a finished build shows its actual ones. Without it the cost of a planned build was a sum made
    by hand.
  - **CSV.** `margins.csv` gets a `composition` column: empty on a variant's row, and one more row per composition
    after it, with that composition's figures (its planned cost in the three planned cost columns). The stat cards
    and the margin history are unchanged: they count variants. MCP is unchanged.
  - **Details.** A composition is read against the positions the variant's active recipe lists (`slotLines`): a build
    with no stored choice, a shorter list, or a part its line does not accept takes the component there, so such builds
    join the standard composition. A composition's three planned cost columns in the CSV are one figure (it is a cost,
    not a range), and the legend's incomplete-cost note also counts the sub-rows shown.
