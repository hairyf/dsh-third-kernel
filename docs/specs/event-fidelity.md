# Kernel event fidelity

This design note records why the local-kernel adapter splits messages, renders
kernel-native tools, and bridges interactive requests the way it does.

## Source block identity

Codex emits one `ThreadItem` per agent message or reasoning segment, with
`item/started`, incremental deltas, and an authoritative `item/completed`
snapshot. Claude Code carries a message id and content-block index. Antigravity
ACP carries a `messageId` on `agent_message_chunk` / `agent_thought_chunk`.
Each driver forwards that identity as `DriverEvent.blockId` (plus Codex's
`phase`). The adapter closes the DSH text or reasoning block and opens a new
one whenever the block id changes, so two messages in one kernel turn never
collapse into one DSH block. Revisions that do not start with already streamed
text open a new block with a `#rN` suffix instead of being dropped.

Codex snapshots update the same reconciliation state that deltas feed, so a
delta after a non-empty snapshot is appended to the snapshot and the next
authoritative snapshot is compared against the real emitted prefix.

## Tool lifecycle and the observer card

The drivers emit two `tool` events for every non-meta kernel tool, keyed by the
kernel's own tool id:

- `started`: kind, name, title, command/detail/cwd where available;
- `completed`: the same display data plus output, exit code, duration and
  failure when the kernel reports it.

The adapter turns those events into calls of the inert DSH tool
`third_kernel_activity`. Its body only waits for the kernel's terminal event
and returns the canonical result. It never executes a command or edits a file.
DSH therefore renders its normal terminal/generic card with pending, success,
or failure state. Own MCP calls (whose real DSH tool call is already bridged)
and discovery/meta tools are suppressed to avoid duplicate cards.

Observer cards are emitted only when the current step declared the tool:

- native roots: `options.tools` contains `third_kernel_activity`;
- PTC roots: `run_code` is declared and the agent-scope lease was registered
  before the step's tool snapshot was captured.

The lease is registered on the synchronous `agent/status` running transition,
via `agent.ctx.tools.register`, and removed on plugin unload or when the agent
switches away from a third-kernel route. The Auto permission preset is skipped
because that preset auto-reviews every non-root tool call; showing synthetic
observer cards there would multiply reviewer calls and could display a review
denial for work the kernel already performed.

Synthetic observer results are excluded from DSH replay into a fresh kernel
session. An observer acknowledgement is not a real host-tool settlement: a pure
acknowledgement resumes the same `ActiveTurn` even when its driver run already
finished, draining queued text and `done` events. If a new user message or a
real host settlement arrived with it, the old turn is drained first and its
replacement turn is started in the same stream instead of clearing the queue.
Stop/abort waits forward cancellation to the kernel turn.

## Interactive requests

Codex `item/tool/requestUserInput` is translated into a `question` event. The
adapter maps it to DSH's `ask_user_question` tool call, then converts the
DSH answer (`selected` + optional `custom`) into Codex's
`{ answers: { [id]: { answers: string[] } } }` response. A skipped or cancelled
answer yields empty answer arrays. When the installed question tool exposes
the timed schema's `timeout` parameter, the adapter sends `timeout: -1` so the
Codex request stays blocking and a late user answer is never mistaken for an
empty answer.

Codex `item/permissions/requestApproval` routes through the existing DSH
approval flow and echoes the requested permission profile only when allowed.
Pending questions and permissions are settled with empty/declined answers when
a turn is cancelled, fails, or the process exits. Claude Code and Antigravity
use the plugin's loopback MCP bridge for `ask_user_question`, matching the
upstream DS Bot behavior; Claude's native headless `AskUserQuestion` remains
disabled.

## Known limits

- PTC activity cards run inside `run_code`; the runtime may cap them at 600s.
  Their waits currently block the DSH step, as any synchronous tool call does.
- The adapter renders the kernel's final aggregated tool output rather than
  streaming partial command output into the already-open observer card.
- Codex `phase`, `itemId`, and ACP/Claude message ids are routing metadata;
  DSH's durable text/reasoning blocks do not carry separate metadata fields.

## Verification

`test/adapter-parity.test.ts` covers block splitting, observer rendering and
resume, abort forwarding, timed question schemas, and the question bridge.
`test/codex-driver-parity.test.ts`, `test/claude-agy-parity.test.ts`, and
`test/activity-tool.test.ts` cover the three source protocols and the inert
observer tool. Real Codex 0.177.4 protocol captures (with
`default_mode_request_user_input` enabled) confirmed distinct message phases,
structured command start/completion events, and the requestUserInput schema.
