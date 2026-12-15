# nextBus — Claude Code Instructions

Read `AGENTS.md` first. You are a **full-stack peer-to-peer executor** for **nextBus**.

## Shared Constitution & Queue Bridge (Servel Standard)
- Read `AGENTS.md` for shared constraints (`Zero-Seed`, `Action-First`, Smoke-Only UI, peer-to-peer handoff, routing matrix).
- **Queue (`next` / `/run-task`):** check `scripts/drive-relay.sh status` (exit `3` → safe fallback without Drive), then `gh issue list --repo andreizav/nextBus --label ready --state open` → Drive `projects/nextbus` (`1n-8LnCNit-dWpZFgmgONPFxNWFtiAbsv`) `NEXT_TASK*` → `HANDOFF.md` / `SPEC.md`.
- After each verified ticket: update `HANDOFF.md` (≤ 40 lines), make an atomic commit (`Closes #<id>` for Issues), push to `origin/main`, and sync `HANDOFF.md` to Drive in place (or report `Drive: skipped (<reason>)`).
