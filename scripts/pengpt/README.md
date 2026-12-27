# PenGPT drawing set

**Generate PenGPT drawing set** runs daily at 07:00 in `Asia/Yerevan`. It replaces `out/set500-ai/set500-ai-1.json` with one validated batch and commits it to the default branch. The workflow token needs permission to push to that branch.

Use **Actions → Generate PenGPT drawing set → Run workflow** to generate 50, 200, or 500 drawings. The default is 500. All workflow runs use four workers. Enabling `publish` replaces `out/set500-ai/set500-ai-1.json` on the default branch with the selected number of drawings. With publishing disabled, the workflow uploads the selected number as a JSON artifact.

The run summary shows the number of drawings, generation time, stroke target matches, and a link to the published JSON or preview artifact.

## Configuration

Edit [`pengpt.config.json`](../../pengpt.config.json) at the repository root.

| Field | Meaning |
|---|---|
| `drawingCount` | Number of drawings for scheduled runs and the local generator, 500 by default. |
| `wordSource` | Repository-relative directory of JSON batches, or a JSON file containing an array of words or records with a `word` field. The default pool comes from `out/set500-extra`. The generator takes one copy of each word before choosing repeats, then shuffles all entries. |
| `seed` | `null` for a fresh random seed each run, or an unsigned 32-bit integer to reproduce the selection and drawings with the same model and settings. The seed used is printed in the log. |
| `source` | `default`, `controlsketch`, `creative`, `differsketching`, `icons`, `photosketch`, `quickdraw`, `seva`, `sketchy`, `things`, or `tuberlin`. |
| `temperature` | Sampling temperature from 0 to 1. |
| `guidance` | Strength of the text prompt from 1 to 4. |
| `ink` | `null` for automatic ink, or a target from 0.5 to 49.5. |
| `strokes` | `null` for automatic stroke count, an integer target, or a list of weighted targets such as `[{"target":3,"weight":20},{"target":5,"weight":80}]`. The weights set quotas for prompt targets, shuffled across the batch. The actual number of strokes is determined by PenGPT. |
| `simplifyTolerance` | Coordinate deviation allowed when simplifying a stroke on the 0–255 grid. Set `0` to skip simplification. |

The output matches the existing batch format. Each stroke has separate X and Y arrays. Generated entries have a UTC timestamp, a numeric string ID, an empty `countrycode` and `recognized: false`. When a generated drawing is empty, the worker tries another seed up to three attempts in total.

## Local preview

Use Node.js 26 and the [`pengpt.npz` release archive](https://github.com/greydanus/pengpt/releases/tag/models-2026-11-16). The workflow caches this archive by release and checksum after verification.

```sh
node scripts/pengpt/generate.mjs --model /path/to/pengpt.npz --count 50 --output /tmp/set500-ai-preview.json
```
