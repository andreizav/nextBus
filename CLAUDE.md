# nextBus — Claude Code Instructions

Read `AGENTS.md` first. You are a **full-stack peer-to-peer executor** for **nextBus**.

## Shared Constitution & Queue Bridge (Servel Standard)
- Read `AGENTS.md` for shared constraints (`Zero-Seed`, `Action-First`, Smoke-Only UI, peer-to-peer handoff, routing matrix).
- **Queue (`next` / `/run-task [#id]` / `/auto-task [M]`):** global skill `run-task`; each ticket via `.agents/skills/start-ticket/SKILL.md`.
- **Close a ticket:** `HANDOFF.md` (≤ 40 lines) → commit (`Closes #<id>`) → `node ~/.agents/skills/project-init/scripts/finish.mjs --root .` (rebase + push, Drive sync, Workers line).
