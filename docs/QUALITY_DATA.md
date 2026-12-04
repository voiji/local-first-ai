# Quality data

The catalogs in `src/adapters/*-catalog.json` are kept by hand. A person edits them. No script writes them.

The benchmark pipeline that wrote them before is gone. Its two sources stopped in 2026. `docs/specs/2026-12-04-curated-ladder-design.md` gives the reasons and the new design.

## Where a quality number comes from

Every catalog row states its source in `qualitySource`.

| Value | Meaning | `qualityRef` |
|---|---|---|
| `published` | The number follows a published score. | Names the score and its source. |
| `estimated` | No published score backs the number. | Says where the number comes from. |
| `tier` | The number is the value of the row's price step: 0.9, 0.7 or 0.5. | Not needed. |

No row is `tier` today. The 25 cloud rows and the 8 local rows are all `estimated`. Their `qualityRef` says that the number is carried over from the retired benchmark data. The built-in entry in `src/adapters/prompt-api.ts` is `estimated` too.

The catalog schema (`src/adapters/catalog.ts`) refuses a row with no `qualitySource`. A test (`tests/quality-source.test.ts`) fails when a `published` or `estimated` row has no `qualityRef`. The same test fails when a row is marked `tier` and its number is not a step value.

A caller who disagrees with a number passes the `quality` option. See the README.

## How to check the catalogs

```sh
bun run verify-catalogs         # cloud rows against each provider's model listing (needs provider API keys)
bun run verify-local-catalogs   # local rows against MLC's prebuilt list and Hugging Face
```

Both scripts print what they find and write no file.

`verify-local-catalogs` also prints, for each family in a local catalog, the prebuilt builds that the catalog lacks. It prints the memory fields that the rule of `scripts/local-memory-rule.ts` expects beside the fields of the catalog, and flags a difference above 2%.

The memory rule needs the `config.json` of the model. A gated repository answers 401 or 403 without a token, and the row then counts as not checked. Any other answer that is not 2xx is a failed check. The last line states how many rows the memory check ran for and how many it did not. It reads "Every check passed" only when the memory check ran for every row. With an unchecked row the script exits 3. `bun run verify-local-catalogs --allow-unchecked` accepts unchecked rows and exits 0. One row is unchecked today: the Llama 3.2 row of the WebLLM catalog, whose base repository is gated.
