# Quality data

The catalogs in `src/adapters/*-catalog.json` are kept by hand. A person edits them. No script writes them.

The benchmark pipeline that wrote them before is gone. Its two sources stopped in 2026. `docs/specs/2026-12-04-curated-ladder-design.md` gives the reasons and the new design.

## Where a quality number comes from

Every catalog row states its source in `qualitySource`.

| Value | Meaning | `qualityRef` |
|---|---|---|
| `published` | The number follows a published score. | Names the score and its source. |
| `estimated` | No published score exists. The number follows the size and the family of the model. | Says so in a few words. |
| `tier` | A cloud row. The number follows the row's price step. | Not needed. |

The catalog schema (`src/adapters/catalog.ts`) refuses a row with no `qualitySource`. A test (`tests/quality-source.test.ts`) fails when a `published` or `estimated` row has no `qualityRef`.

A caller who disagrees with a number passes the `quality` option. See the README.

## How to check the catalogs

```sh
bun run verify-catalogs         # cloud rows against each provider's model listing (needs provider API keys)
bun run verify-local-catalogs   # local rows against MLC's prebuilt list and Hugging Face
```

Both scripts print what they find and write no file.

`verify-local-catalogs` also prints, for each family in a local catalog, the prebuilt builds that the catalog lacks. It prints the memory fields that the rule of `scripts/local-memory-rule.ts` expects beside the fields of the catalog, and flags a difference above 2%.
