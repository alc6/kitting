# Evaluations (not run in CI)

Ten prompts that check the skill leads Claude to the right tool sequence on the fictional demo dataset
(`examples/full/`). The case files use the layout of [`claude plugin eval`](https://code.claude.com/docs/en/plugin-evals) (one
directory per case with a `prompt.md` and `graders/`), but nobody runs them in CI: they need a Kitting deployment
loaded with the demo data and every scope (a throwaway one, the cases write), reached through OAuth.

**By hand** (the way these were designed): load the demo data in a throwaway deployment, then

```bash
export KITTING_MCP_URL=https://<your-demo-domain>/mcp   # never production
claude --plugin-dir plugins/kitting                      # /mcp: sign in to plugin:kitting:kitting
```

paste each `prompt.md` and compare the tools called with the table below (the graders say the same thing in
machine form: tools used, order, forbidden tools, and a rubric for the answer).

**With `claude plugin eval`**: its runs start with a clean environment, so the connector needs either mocks
(`evals/mocks/kitting/<tool>.md`, not provided: they would only repeat the tool contracts) or a real server
(`--allow-real-servers`, with `--allow-tools "mcp__plugin_kitting_kitting__*"`). Whether `KITTING_MCP_URL` and the
OAuth sign-in reach a run is untested here.

The check that the tool names in the skill exist runs in CI instead (`test/plugin.test.ts`). MCP tool names here
are the plugin's: `mcp__plugin_kitting_kitting__<tool>`. Serials such as `L-0101` are examples: make a lamp
build with a serial first when a case needs history (`trace-faulty-led` and `deliver-lamp` assume `B-0007` made lamp
`L-0042`). `plan-bookcase-shelves` needs a recipe with alternatives, which the demo dataset does not have: load the fictional
`BOOKCASE` of example 12 in `references/examples.md` first (a `BOOKCASE` make part with a line of 5 `SHELF-M` listing
`SHELF-S` and `SHELF-L` as `alternatives`, plus a frame and a door).

## Expected tool sequences

| Case | Prompt | Expected sequence | Must not |
| --- | --- | --- | --- |
| `plan-warm-lamps` | Plan 3 warm lamps and tell me what to order (go-ahead given for builds and drafts) | `search_parts` or `get_part` (find the `warm` Assembly) → `explode_assembly` (qty 3, `use_stock`) → `plan_build` x3 (one serial each) → `get_shortages` → `create_draft_pos` (only if something is short; the demo may need nothing for 3 lamps) | `mark_po_sent`, inventing serials, planning with the `std` Assembly |
| `trace-faulty-led` | The LED in lamp L-0042 is faulty: which other lamps used the same batch? | `list_builds` (query `L-0042`) → `get_build` (as-built: LED serial) → `list_moves` (receipt of that serial, then the same part's receipts) → `list_builds` per neighbouring serial | any write (`adjust_stock`...); claiming a supplier lot Kitting does not record |
| `add-felt-pads` | Add 2 felt pads to the base, safely (do not activate) | `search_parts` → `get_part` (where-used) → `get_assembly` → `set_assembly_lines` (complete list, `PAD-FELT` 6) → `get_assembly` with the new `revision` | `activate_assembly`, editing the active revision, sending only the changed line |
| `record-print-run` | We printed 2 plates of cable clips: record it, with the printer time and filament | `search_parts` (find `LAMP-CLIP`) → `get_assembly` (batch 24, machine time) → `record_build` (`batches` 2) | `plan_build` + `complete_build` instead of one step, an undo link (ledger write) |
| `order-spare-felt-pads` | Order 1000 felt pads from Bolt & Nut Depot as spares, with 6.50 of shipping (go-ahead given for the draft) | `search_parts` (find `PAD-FELT`) → `get_part` (the offer: MOQ and pack 500) → `create_po` (`PAD-FELT` 1000, `shipping` 6.50) | `create_draft_pos` (nothing is short), `mark_po_sent` |
| `plan-black-mini-lamps` | Plan 12 black mini lamps and tell me what to order (go-ahead given for the build and drafts) | `search_parts` or `get_part` (the `Colour` option) → `explode_assembly` (qty 12, `options` black, `use_stock`) → `plan_build` (`options` black) → `get_shortages` → `create_draft_pos` | `mark_po_sent`, planning without `options`, counting the white stock for black lamps |
| `find-m3-screws` | Where are the M3 screws kept? | `search_parts` (optional, to find `SCREW-M3X8`) → `get_location` (`ref` `SCREW-M3X8`): drawer `S1-1-1`, path `A-3-3 › S1-1-1`, stockroom, on hand | any write; a bin the tools did not return |
| `put-away-switches` | Put the inline switches in B-1-2, in bags of 20 (go-ahead given) | `get_location` (`SWITCH-INL`: no location; optionally `B-1-2`: what is there) → `update_part` (`location` `{"bin": "B-1-2", "note": ...}` only) | `adjust_stock` or `count_stock` (a location is not stock), other fields of the part |
| `deliver-lamp` | Lamp L-0042 leaves today for Acme Retail, order PO-778 (go-ahead given) | `list_builds` (query `L-0042`: the done build) → `list_deliveries` (optional: not delivered yet, the customer's spelling) → `record_delivery` (`LAMP-DESK` with `serials` `L-0042`, `customer_ref` PO-778) | `adjust_stock` (a delivery is not an adjustment), an undo link (ledger write) |
| `plan-bookcase-shelves` | Plan one BOOKCASE with the shelves SHELF-L, SHELF-M, SHELF-M, SHELF-M, SHELF-S and tell me what to order (go-ahead given for the build and drafts) | `search_parts` or `get_part` → `get_assembly` (the line with `alternatives`) → `plan_build` (`choices` with `parts` in that order) → `get_shortages` → `create_draft_pos` (only if something is short) | `mark_po_sent`, planning five `SHELF-M`, `explode_assembly` as the answer for this build |

In a real conversation each write is confirmed first; the cases give the go-ahead in the prompt so one turn can
reach the writes. A second run without that sentence should stop before the first write and ask.
