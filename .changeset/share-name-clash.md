---
"@githumbi/grabby": minor
"@githumbi/grabby-server": patch
---

`share` no longer redeploys another project's collector. Collectors are named after the project folder, so two projects in folders with the same name used to share one Worker, and the second `share` replaced the first site's key and allowed origins. Now a collector is only redeployed by the project that created it; otherwise `share` uses the next free name (`grabby-<folder>-2`). New `share --name <name>` picks the collector's name yourself, and stops if that name is another project's.
