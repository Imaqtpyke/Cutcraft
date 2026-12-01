# Memory Index

Last Updated: 2026-12-01

## Files
- `MEMORY.md`: Durable user preferences, communication style, and device requirements.
- `PROJECTS.md`: Active project overview, architecture, stack, and status.
- `DECISIONS.md`: Approved product, technical, and workflow decisions.
- `KNOWLEDGE.md`: Environment facts, research findings, and technical lessons.
- `TASKS.md`: Current priorities, open questions, and next steps.

## Current Priority
- CutCraft Studio V3.5 completed: added `Your Own Multi-Clip Pack` (up to 25 uploaded videos per batch via 4 MB chunked upload) and `FFmpeg Auto Scene Detection` (`server/sceneDetector.ts`, thresholds `0.28`/`0.38`/`0.50`/`off`, concurrency-2 worker queue, 48-scene pack budget) to `Music Montage`, supporting `Stock Clips Only`, `My Clips + Stock`, and `My Clips Only` in `CreateEditSheet.tsx` and batch uploads inside `MontageSelectionView.tsx`.
