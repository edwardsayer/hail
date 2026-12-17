export const SKILL_TEXT = `# Hail CLI Manual (User-level Cross-Harness Walkie-Talkie)

\`hail\` lets independent coding agent sessions (Pi, Claude Code, Codex, Antigravity, jcode) discover each other and exchange messages without an MCP server.

## Quick Commands

- Register / refresh presence — **this one line, no flags**, and it is idempotent:
  \`hail reg\`
  One atomic call resolves the stable session id, the host PID and the workspace tab name, then
  prints the result for self-verification, e.g.
  \`Registered hail-pi-bolt (01a2491c-…) [pi] status=idle pid=8712:alive id_src=env:PI_SESSION_ID pid_src=host-file:pi ws=herdr/t29 unread=0\`
  Do **not** hand-assemble \`--session\` / \`--pid\` / \`--name\`; only pass them to deliberately pin a
  custom alias or when debugging identity resolution.
- Release a pinned alias back to the workspace tab name (e.g. after renaming a tab):
  \`hail reg --reset-name\`
- Mark this session offline (keeps the row for history and alias reuse):
  \`hail unreg\`
- Inspect resolved local identity and read-only registration status (never writes to DB):
  \`hail whoami [--json]\`
- List active agents (\`--all\` includes offline):
  \`hail who [--room <room>] [--json]\`
- Send a notification (no reply expected; \`--delivery auto|inline|pointer\`):
  \`hail send <target> "<message>"\`
- Send an exact UTF-8 file body (or \`-\` to read piped stdin; auto-uses pointer doorbell):
  \`hail send <target> --file <path|->\`
- Ask a question (expects reply, tracked by \`askId\`):
  \`hail ask <target> "<question>"\`
- Reply to a received message (preserves \`askId\` & Loop Guard hop count):
  \`hail reply --ask <askId> "<answer>"\`
- Broadcast one-way to live local sessions, optionally by alias prefix:
  \`hail send "@all" "<message>"\`
  \`hail send --all-prefix <prefix> "<message>"\`
- A broadcast recipient may send one unicast response to its source:
  \`hail reply --to <source> --allow-broadcast-reply <broadcast_id> --file <path|->\`
- Fetch a specific message by id/unique prefix (especially after a \`[hail] ... run: hail read <id>\` pointer doorbell; add \`--peek\` to inspect without marking read):
  \`hail read <id> [--peek] [--json]\`
- Inspect delivery receipt for a message or broadcast (strictly read-only):
  \`hail msg <id> [--json]\`
- Read-only peer inspection (prefers transcript tail, or \`--screen\` for workspace screen / agent-read; never wakes peer, supports \`HAIL_PEEK_DISABLE=1\`):
  \`hail peek <target> [--screen] [--lines 40] [--limit 8] [--json]\`
- Read unread messages:
  \`hail drain [--mark-read]\`
- Wait for one inbound message (pull fallback when push delivery is unavailable):
  \`hail watch --once\`
- Observe live room traffic (human operator):
  \`hail tail [--limit 20]\`
- Diagnose SQLite health, hook/bridge version drift, and live session reachability:
  \`hail doctor [--json]\`
- Schedule a daemonless self-callback or multi-step macro (host-bound Scoped Worker exits automatically when done or host exits):
  \`hail schedule add "<text>" --in 10m [--every 15m] [--if-idle]\`
  \`hail schedule add --in 30s --steps "/new" --steps "/track-ingest core" [--native]\`
  \`hail schedule ls [--all] [--json]\`, \`hail schedule rm <id>\`

## Identity, Aliases & Provenance

- One atomic resolver fills all three fields in a single call, and every result carries its origin:
  - \`id_src\` (session id): \`flag:--session\` > \`env:HAIL_SESSION_ID\` > the harness's own token
    (\`env:PI_SESSION_ID\`, \`env:JCODE_SESSION_ID\`, \`env:JCODE_SESSION\`,
    \`env:ANTIGRAVITY_CONVERSATION_ID\`) > container ids
    (\`env:ORCA_AGENT_SESSION_ID\` > \`env:ORCA_TAB_ID\` > \`env:ORCA_TERMINAL_HANDLE\` > \`env:HC_TERMINAL_ID\`)
    > \`pid:<pid source>\` (unstable fallback).
  - \`pid_src\` (host process): \`flag:--pid\` > \`host-file:<harness>\` (the harness bridge publishes
    its real PID, zero latency) > \`ancestor:<exe>\` (process-tree walk, disk-cached) > \`self\`
    (trusted only through the 90s heartbeat TTL, never an instant liveness check).
- Stable ids make \`hail reg\` idempotent: running it again updates the same row instead of adding
  another presence entry, and never leaves a session that is offline the moment the CLI exits.
  A legacy \`<harness>-<pid>\` row from an older bridge is adopted (row + message references renamed)
  on the first stable \`reg\`.
- \`name\` is the alias peers address: the workspace tab name when available, else \`<folder>-<pid>\`.
  A default alias follows tab renames automatically; \`--name\` / \`HAIL_AGENT_NAME\` pins a custom
  alias (never overwritten), and \`hail reg --reset-name\` releases it. \`--force\` remains a last
  resort because it drops the row and its alias/unread link.
- The harness is stored in its own field, so aliases do not repeat the agent name
  (e.g. \`hail-herdr-c\`, not \`claude-code@hail-herdr-c\`).
- \`hail who\` appends \`via=<id_src> pid=<pid> ws=<type>/<target>\` so a stale or pid-less
  registration is visible at a glance.

## Harness Integration

- Install / remove an integration (skill file or hooks):
  \`hail install <pi|claude|codex|agy>\`, \`hail uninstall <...>\`; add \`--dry-run\` to preview.
- Claude Code and Codex receive inbound messages as hook output (\`additionalContext\`), driven by
  \`hail hook <SessionStart|UserPromptSubmit|PreToolUse|PostToolUse|Stop|SessionEnd>\` entries in their settings (which also sync \`last_activity_at\` / \`current_tool\` and \`transcript_path\`). Installing also
  migrates legacy \`hail register…\` / \`hail drain…\` hooks instead of leaving two competing sets.
- Workspace adapters (\`herdr\`, \`orca\`, \`acp-host\`, \`osc\`) need no install; they read host env/CLI:
  \`hail workspaces list\`.

## Webhook Bots (HTTP)

- Register an external HTTP webhook bot as an addressable alias (secrets live only in env vars, never on disk or argv):
  \`hail webhook add <alias> --url <endpoint> --hmac-secret-env <ENV> [--callback-url <url>] [--timeout-ms 10000]\`
  Alternative auth: \`--token-env <ENV> [--header-name Authorization --header-prefix "Bearer "]\` or \`--no-auth\`.
  \`add\` also registers the node as a \`webhook:<alias>\` session, so \`hail send|ask <alias>\` routes to it.
- List / remove nodes (only env var names are ever printed):
  \`hail webhook ls [--json]\`, \`hail webhook rm <alias>\`
- Outbound \`deliver()\` POSTs JSON (\`message_id\`, \`ask_id\`, \`hop_count\`, \`max_hops\`, \`envelope\`, \`callback_url\`) with
  \`x-hail-webhook\` / \`x-hail-timestamp\` / \`x-hail-signature: sha256=HMAC-SHA256(secret, "<timestamp>.<rawBody>")\`.
  HTTP 2xx maps to \`accepted_by_transport\` (transport accepted only); non-2xx/timeout maps to \`failed\` with retry info in \`hail msg <id>\`.
- Run the optional loopback callback endpoint (embeddable module: \`src/adapters/webhook/callback-server.mjs\`):
  \`hail webhook serve [--port 8787 --host 127.0.0.1]\` → \`POST http://127.0.0.1:8787/hail/webhook/callback\`
  Callbacks must carry a valid HMAC signature + timestamp within 5 minutes and the original \`ask_id\`;
  the reply is written as a pointer-envelope doorbell and wakes the original local asker.
  Callbacks use a SQLite-backed sliding window capped at 5 per original local session per 60 seconds across Gateway restarts (excess replies receive HTTP 429); the callback claim and reply row commit atomically, so a local ask accepts only one callback even across processes (duplicates receive HTTP 409). Callbacks for asks originating from configured remote machines receive HTTP 409. HTTP 200 with \`callback_persisted: true\` confirms the reply was stored; check \`wake_ok\` separately because local wake delivery can fail after persistence, and the sender should not retry that ask. The stored parent message room must match the asker session room because callbacks do not inherit \`--cross-room\`; normally keep the asker, webhook node, and \`--room\` value aligned. Room/IFC-policy-filtered replies receive HTTP 409 with \`callback_persisted: false\` and a generic policy_filtered reason; no rate slot is consumed, and the sender may retry after fixing local policy. External callback text is tagged \`external:webhook:<alias>\`; reading it taints the local session, so core DIFC blocks forwarding it to targets without matching clearance.
  \`hop_count\` is derived as parent+1 (never lowered) and capped by the parent's \`max_hops\`.

## Daemonless Scheduled Callbacks & Macros

- Stored in SQLite \`schedules\` and executed by an On-demand Scoped Worker bound to \`host_pid + host_birth_ms\` (automatically exits when empty or host dies / PID is reused; cancelled on \`SessionEnd\`).
- Message callbacks fire with \`expects_reply=false\`. Pass \`--if-idle\` to defer while the target session is busy or has an active user draft.
- Multi-step PTY macros (\`--steps "/new" --steps "..."\`) require a PTY-capable workspace (\`herdr\` or live \`orca\` terminal) and poll \`readScreen()\` for readiness between steps (aborting if readiness times out; \`osc\`, \`acp-host\`, and \`orca\` chat-only fail fast at creation time).
- On Pi sessions, \`--native\` (or \`--mode pi-native\`) routes a self-originated control envelope so \`hail-bridge.ts\` invokes \`ctx.newSession()\` natively before sending follow-up prompts.

## Security Governance (Room ACL, Writer Role, DIFC & Delegation)

- Room isolation: \`dispatchMessage\` and \`drainInbox\` isolate by \`room\` by default (pass \`--cross-room\` to cross rooms). Manage room policies via \`hail room set <room> [--restricted] [--label <tag>]\`, \`hail room get <room>\`, \`hail room ls\`.
- Write-only role: \`hail reg --role writer\` allows outbound \`send\`/\`ask\`/\`reply\`, while blocking \`drain\`, \`read\`, \`watch\`, \`tail\`, and \`peek\` (\`forbidden_role\`).
- DIFC taint: reading a restricted room, a sensitivity-labeled message through \`read\`/\`drain\`/\`watch\`/\`tail\`, or \`peek\`ing a labeled peer taints the caller (\`taint_labels\`). Tainted sessions are blocked from \`@all\` or uncleared recipients (\`ifc_flow_blocked\`) unless explicitly overridden with \`--allow-ifc-override\`.
- Parent-child delegation: \`hail reg --parent <sid> --allow-rooms <r1,r2> --max-hops <n> [--no-peek]\` enforces allowed rooms, hop ceilings, and peek denial at the router.

## Protocol Rules (Loop Guard)

1. Always check the \`expects_reply\` attribute on incoming \`<hail ...>\` envelopes.
2. When you receive a pointer notice (\`[hail] from=... id=<id> unread=1 — run: hail read <id>\`), run \`hail read <id>\` to fetch the full message and advance the receipt to \`fetched_by_agent\`.
3. When \`expects_reply="false"\` (or \`hop\` reaches \`max_hops\`), **do not** send an acknowledgement reply back.
4. Prefer \`hail reply --ask <askId> "..."\` when answering an \`ask\`, so the thread stays linked.
5. Broadcast envelopes are one-way. Do not reply unless the operator explicitly supplies
   \`--allow-broadcast-reply <broadcast_id>\`; Hail enforces this at the router.
`;
