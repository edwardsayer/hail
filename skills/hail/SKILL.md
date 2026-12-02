---
name: hail
description: Cross-harness CLI walkie-talkie for multi-agent messaging and idle wake-up.
---

# Hail CLI Manual (User-level Cross-Harness Walkie-Talkie)

`hail` lets independent coding agent sessions (Pi, Claude Code, Codex, Antigravity, jcode) discover each other and exchange messages without an MCP server.

## Quick Commands

- Register / update presence:
  `hail register --name <alias> [--room <room>] [--status idle|thinking|tool]`
- List active agents:
  `hail who [--room <room>] [--json]`
- Send a notification (no reply expected):
  `hail send <target> "<message>"`
- Ask a question (expects reply, tracked by `askId`):
  `hail ask <target> "<question>"`
- Reply to a received message (preserves `askId` & Loop Guard hop count):
  `hail reply --ask <askId> "<answer>"`
- Read unread messages:
  `hail drain [--mark-read]`
- Wait for one inbound message (for background watcher / Agy):
  `hail watch --once`
- Observe live room traffic (human operator):
  `hail tail [--limit 20]`

## Protocol Rules (Loop Guard)

1. Always check the `expects_reply` attribute on incoming `<hail ...>` envelopes.
2. When `expects_reply="false"` (or `hop` reaches `max_hops`), **do not** send an acknowledgement reply back.
3. Prefer `hail reply --ask <askId> "..."` when answering an `ask`, so the thread stays linked.

## Antigravity Background Watcher
- Only keep a background `hail watch --once` command running in **interactive** main sessions when idle; **do not** start background watchers inside `-p` print mode, subagents, or ephemeral Temp directories.
- Run `hail unregister` when shutting down a session if applicable.
