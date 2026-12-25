# Short project instructions

## Focus
Keep one set of Nota instructions and catch oversized rule files in CI.

## What changed
Moved project instructions to `AGENTS.md`, made `CLAUDE.md` a pointer, and collected architecture and hosting guidance in `docs/DEVELOPMENT.md`. Updated the feature map and added `rule-file-bloat` to Slop Guard.

## Bugs found and root causes
The guard had no word limits for Markdown instructions. It now counts whitespace-separated words in the two root files before skipping non-code files.

## Gotchas for future agents
The existing workflow runs diff and full scans. Both allow exactly 500 words in `AGENTS.md` and 50 in `CLAUDE.md`.

## Open items
None.

## How to verify
Run `npm run guard` and `npm run guard -- --full`. In a scratch copy, add one word beyond each limit and check for exit code 1 and a finding naming the file.

## Anything else
No application or deployment changes.
