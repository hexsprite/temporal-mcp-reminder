# temporal-mcp-reminder

A scoped toy app for trying the Temporal TypeScript API with Bun, the Vercel AI SDK, and a local MCP server.

This is not a production reminder app. The point is to exercise the Temporal primitives in a small scenario where durability matters: parse a reminder, persist it through a tool boundary, sleep until it is due, wait for approval, and record the notification exactly once.

## What It Does

```bash
bun run client "remind me to follow up with Demo Contact in 30 seconds" --approve-after 35s
```

The Workflow:

1. Parses the natural-language request into structured reminder data.
2. Creates a local reminder through an MCP tool.
3. Sleeps durably until the due time.
4. Waits for an approval Signal, unless `--auto-approve` is used.
5. Records the reminder as sent or rejected through MCP.

Reminder records are written to `data/reminders.json`, which is ignored by git.

## Purpose

The project exists to play with Temporal APIs in a concrete but low-stakes app:

- durable timers via `sleep`
- deterministic Workflow orchestration
- retryable Activities
- Signals for human approval
- local side effects behind Activities
- Event History as an execution receipt
- MCP as an agent-style tool boundary

The reminder domain is intentionally small so the Temporal mechanics stay visible.

## Temporal APIs Demonstrated

| API / concept | Where | Why it matters |
|---|---|---|
| `Worker.create` | `src/worker.ts` | Registers Workflow code, Activities, and the `reminder-agent` task queue. |
| `Client.workflow.start` | `src/client.ts` | Starts a Workflow Execution with a stable Workflow ID. |
| `proxyActivities` | `src/workflow.ts` | Keeps non-deterministic work out of Workflow code. |
| Activity retries | `src/workflow.ts` | Retries flaky parser/MCP side effects without re-running the whole process. |
| `sleep` | `src/workflow.ts` | Creates a durable timer that survives worker restarts. |
| `defineSignal` / `setHandler` | `src/workflow.ts` | Models human approval as a Workflow message instead of polling. |
| `condition` | `src/workflow.ts` | Pauses until approval arrives or the approval window times out. |
| `workflowInfo` | `src/workflow.ts` | Uses the Workflow ID as an idempotency key for side effects. |
| Event History | Temporal Web UI | Shows parse, create, timer, signal, send/reject, and retry events as an audit trail. |

The point is not that reminders need Temporal. The point is that reminders are a compact way to show the same API shape used by larger durable agent systems: non-deterministic model/tool calls are Activities, long waits are durable timers, human decisions are Signals, and side effects are idempotent.

## Architecture

```mermaid
flowchart LR
  Client["Bun client<br/>src/client.ts"] -->|start workflow| Temporal["Temporal Server"]
  Worker["Worker<br/>src/worker.ts"] -->|polls task queue| Temporal
  Temporal -->|workflow task| Workflow["Workflow<br/>src/workflow.ts"]
  Workflow -->|Activity| Parse["parseReminderRequest<br/>AI SDK or mock"]
  Workflow -->|Activity| Tools["Reminder Activities"]
  Tools -->|stdio MCP| MCP["MCP Server<br/>lib/mcp-server.ts"]
  MCP --> Store["data/reminders.json<br/>gitignored"]
  Client -->|approveReminder Signal| Temporal
```

## Workflow

```mermaid
sequenceDiagram
  participant C as Client
  participant T as Temporal
  participant W as Workflow
  participant A as Activities
  participant M as MCP Server
  participant S as Local Store

  C->>T: Start reminderAgentWorkflow(request)
  T->>W: Run Workflow task
  W->>A: parseReminderRequest
  A-->>W: Parsed reminder
  W->>A: createReminder
  A->>M: create-reminder
  M->>S: write idempotent record
  M-->>A: reminder
  A-->>W: reminder
  W->>T: sleep until dueAt
  T-->>W: timer fires
  C->>T: approveReminder Signal
  T-->>W: deliver Signal
  W->>A: sendReminder
  A->>M: send-reminder
  M->>S: mark sent once
  A-->>W: sent reminder
  W-->>T: complete
  T-->>C: result
```

## Component Boundaries

```mermaid
flowchart TB
  subgraph Deterministic["Deterministic Workflow Code"]
    W["src/workflow.ts<br/>orders steps, sleeps, waits for Signals"]
  end

  subgraph NonDeterministic["Activities"]
    P["parseReminderRequest<br/>LLM or mock parser"]
    R["create/send/reject Reminder<br/>MCP calls"]
  end

  subgraph Tooling["Local MCP Tool Server"]
    M["lib/mcp-server.ts"]
    D["data/reminders.json"]
  end

  W --> P
  W --> R
  R --> M
  M --> D
```

## Prerequisites

```bash
bun --version
temporal --version
```

Optional environment variables:

- `ANTHROPIC_API_KEY` enables live parsing through Claude Haiku.
- `REMINDER_AGENT_LLM_MODE=mock` uses deterministic offline parsing.
- `MCP_FAIL_ONCE=1` makes each MCP tool fail once, demonstrating Activity retry.
- `DEMO_ACTIVITY_DELAY_MS=15000` slows Activities for crash-recovery demos.

## Run It

Start Temporal:

```bash
temporal server start-dev
```

Start the Worker in another terminal:

```bash
REMINDER_AGENT_LLM_MODE=mock bun run worker
```

Run a fast happy path in a third terminal:

```bash
REMINDER_AGENT_LLM_MODE=mock bun run client "remind me to follow up with Demo Contact in 5 seconds" --auto-approve
```

Expected client result:

```json
{
  "status": "sent",
  "approved": true
}
```

The client prints a Temporal Web UI URL:

```text
http://localhost:8233/namespaces/default/workflows/<workflowId>
```

## Demo Modes

Human approval path:

```bash
REMINDER_AGENT_LLM_MODE=mock bun run client "remind me to follow up with Demo Contact in 5 seconds" --approve-after 7s
```

Reject path:

```bash
REMINDER_AGENT_LLM_MODE=mock bun run client "remind me to follow up with Demo Contact in 5 seconds" --reject-after 7s
```

Retry path:

```bash
MCP_FAIL_ONCE=1 REMINDER_AGENT_LLM_MODE=mock bun run worker
REMINDER_AGENT_LLM_MODE=mock bun run client "remind me to follow up with Demo Contact in 5 seconds" --auto-approve
```

Build check:

```bash
bun run build
```

MCP smoke check:

```bash
printf '%s\n%s\n' \
'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}' \
'{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
| bun run lib/mcp-server.ts
```

## Files

```text
src/
  workflow.ts        Temporal Workflow and approveReminder Signal
  activities.ts      parser Activity and MCP-backed side-effect Activities
  mcp-client.ts      AI SDK MCP stdio client
  worker.ts          Temporal Worker
  client.ts          demo client

lib/
  mcp-server.ts      Bun TypeScript stdio MCP server

examples/
  reminder-basic.ts
  reminder-hitl.ts
  reminder-retry.ts

docs/
  reminder-agent-proposal.html
```

## Scope Notes

This repo intentionally does not send real notifications, touch calendars, store credentials, or use real contacts. Demo names are placeholders, and generated reminder data is ignored.

## Walkthrough Notes

Useful things to point out in a walkthrough:

- Workflow code is deliberately boring and deterministic; all I/O is pushed into Activities.
- The MCP server is not the important part. It exists to make the tool boundary explicit and to force side effects through retryable Activities.
- The reminder ID is idempotent across retries because the Workflow ID is passed into the create tool.
- `--approve-after` shows Signals; `--auto-approve` shows the same path without a Signal for fast smoke tests.
- `MCP_FAIL_ONCE=1` gives a visible retry in Event History.
- A production version would add `Worker.runReplayHistory`, real notification delivery, stronger schema validation, and proper persistence. Those are intentionally out of scope here.
