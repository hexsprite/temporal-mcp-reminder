# temporal-mcp-reminder — Spec

A durable reminder agent implemented with **Bun + TypeScript**, **Temporal Workflows**, **Vercel AI SDK**, and **MCP**.

The app is intentionally small: parse a natural-language reminder, store it through a local MCP tool, sleep durably until the due time, wait for human approval, then record the notification exactly once.

---

## Goals

1. **Semi-useful toy** — the demo creates real local reminder records, not throwaway haiku text.
2. **Temporal is essential** — durable timers, Signals, retries, Event History, and crash recovery are all visible.
3. **MCP is the tool boundary** — reminder storage and notification recording happen through a stdio MCP server.
4. **Bun + TypeScript only** — source and runnable entrypoints are TypeScript; scripts use `bun run`.

## Non-goals

- No production reminder app.
- No calendar, SMS, email, or push notification integration.
- No web UI beyond Temporal Web UI.
- No Docker or deployment recipe.
- No framework wrapper around Temporal or MCP.

---

## Environment Contract

```bash
bun --version
temporal --version
bun install
bun run build
```

Optional environment:

- `ANTHROPIC_API_KEY` enables live parsing through Claude Haiku.
- `REMINDER_AGENT_LLM_MODE=mock` forces deterministic offline parsing.
- `MCP_FAIL_ONCE=1` makes the first call to each MCP tool fail once inside the worker process.
- `DEMO_ACTIVITY_DELAY_MS=15000` slows Activities so crash-recovery demos are easy to time.

---

## Architecture

```text
Client
  starts Workflow and optionally sends approval Signal
    |
    v
Temporal Workflow
  deterministic orchestration
  parse -> create -> sleep -> approve/reject -> send
    |
    +--> parseReminderRequest Activity
    |      Vercel AI SDK + Claude Haiku, or mock parser
    |
    +--> createReminder / sendReminder / rejectReminder Activities
           AI SDK MCP stdio client -> lib/mcp-server.ts
```

Worker task queue: `reminder-agent`.

Temporal UI receipt:

```text
http://localhost:8233/namespaces/default/workflows/<workflowId>
```

---

## Workflow Contract

Input:

```ts
interface ReminderWorkflowInput {
  request: string;
  now?: string;
  autoApprove?: boolean;
}
```

Parsed reminder:

```ts
interface ParsedReminder {
  title: string;
  dueAt: string;
  contact?: string;
  message: string;
}
```

Approval Signal:

```ts
approveReminder({ approved: boolean; reason?: string; approvedBy?: string })
```

Output:

```ts
interface ReminderWorkflowOutput {
  reminderId: string;
  parsed: ParsedReminder;
  status: "sent" | "rejected";
  approved: boolean;
  rejectedReason?: string;
  sentAt?: string;
}
```

Required behavior:

- Workflow never calls LLMs, MCP tools, filesystem APIs, or wall-clock APIs directly except Temporal-safe time.
- `parseReminderRequest` is always an Activity.
- MCP-backed writes are idempotent by workflow ID.
- If approval is rejected, the reminder is marked rejected and the Workflow completes without throwing.
- If approval is not received within 24 hours, the reminder is rejected with `approval timed out`.
- If send is retried, duplicate sends are a no-op.

---

## MCP Tool Contract

`lib/mcp-server.ts` is a Bun TypeScript stdio MCP server.

Tools:

- `create-reminder`
- `get-reminder`
- `send-reminder`
- `reject-reminder`

Storage:

- Local JSON at `data/reminders.json`.
- `data/reminders.json` is gitignored.
- `create-reminder` uses `idempotencyKey` to prevent duplicate records.
- `send-reminder` returns the existing sent record if called again.

---

## Demo Commands

Start Temporal:

```bash
temporal server start-dev
```

Start worker:

```bash
REMINDER_AGENT_LLM_MODE=mock bun run worker
```

Run a fast reminder:

```bash
bun run client "remind me to follow up with Demo Contact in 30 seconds" --approve-after 35s
```

Auto-approve:

```bash
bun run client "remind me to follow up with Demo Contact in 10 seconds" --auto-approve
```

Retry demo:

```bash
MCP_FAIL_ONCE=1 REMINDER_AGENT_LLM_MODE=mock bun run worker
bun run examples/reminder-retry.ts
```

---

## Acceptance Checks

- `bun run build` passes.
- MCP stdio server responds to `initialize` and `tools/list`.
- MCP client can create a reminder through `create-reminder`.
- Workflow can complete the auto-approve path.
- Workflow can wait for and process an approval Signal.
- Worker can be killed during a delayed Activity and restarted without duplicating the reminder record.

---

## Stretch

- Add `Worker.runReplayHistory` test.
- Add automated crash-recovery example.
- Add a richer local notification target.
- Rename the package/repo once the direction is settled.
