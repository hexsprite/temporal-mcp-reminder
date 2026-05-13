type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method?: string;
  params?: {
    name?: string;
    arguments?: Record<string, unknown>;
    protocolVersion?: string;
  };
}

interface ReminderRecord {
  id: string;
  idempotencyKey: string;
  title: string;
  dueAt: string;
  contact?: string;
  message: string;
  status: 'created' | 'sent' | 'rejected';
  createdAt: string;
  sentAt?: string;
  sentBy?: string;
  channel?: string;
  rejectedAt?: string;
  rejectedReason?: string;
}

interface ReminderStore {
  reminders: ReminderRecord[];
}

const dataDir = `${process.cwd()}/data`;
const storePath = `${dataDir}/reminders.json`;
const failedOnce = new Set<string>();

const tools = [
  {
    name: 'create-reminder',
    description: 'Create a local reminder using an idempotency key.',
    inputSchema: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string' },
        title: { type: 'string' },
        dueAt: { type: 'string' },
        contact: { type: 'string' },
        message: { type: 'string' },
      },
      required: ['idempotencyKey', 'title', 'dueAt', 'message'],
    },
  },
  {
    name: 'get-reminder',
    description: 'Read a local reminder by ID.',
    inputSchema: {
      type: 'object',
      properties: {
        reminderId: { type: 'string' },
      },
      required: ['reminderId'],
    },
  },
  {
    name: 'send-reminder',
    description: 'Record a reminder notification as sent.',
    inputSchema: {
      type: 'object',
      properties: {
        reminderId: { type: 'string' },
        channel: { type: 'string', enum: ['console'] },
        approvedBy: { type: 'string' },
      },
      required: ['reminderId', 'channel', 'approvedBy'],
    },
  },
  {
    name: 'reject-reminder',
    description: 'Record a reminder as rejected.',
    inputSchema: {
      type: 'object',
      properties: {
        reminderId: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['reminderId', 'reason'],
    },
  },
];

let inputBuffer = '';

for await (const chunk of Bun.stdin.stream()) {
  inputBuffer += new TextDecoder().decode(chunk);
  let newlineIndex = inputBuffer.indexOf('\n');
  while (newlineIndex >= 0) {
    const line = inputBuffer.slice(0, newlineIndex).trim();
    inputBuffer = inputBuffer.slice(newlineIndex + 1);
    if (line) {
      await handleLine(line);
    }
    newlineIndex = inputBuffer.indexOf('\n');
  }
}

async function handleLine(line: string): Promise<void> {
  const msg = JSON.parse(line) as JsonRpcRequest;
  if (!('id' in msg)) return;

  try {
    if (msg.method === 'initialize') {
      write({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion ?? '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'durable-reminder-local-mcp', version: '0.1.0' },
        },
      });
      return;
    }

    if (msg.method === 'tools/list') {
      write({ jsonrpc: '2.0', id: msg.id, result: { tools } });
      return;
    }

    if (msg.method === 'tools/call') {
      const name = msg.params?.name;
      const args = msg.params?.arguments ?? {};
      if (!name) throw new Error('Missing tool name');
      maybeFailOnce(name);
      const result = await callTool(name, args);
      write({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result) }],
        },
      });
      return;
    }

    write({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Method not found: ${msg.method}` },
    });
  } catch (err) {
    write({
      jsonrpc: '2.0',
      id: msg.id,
      error: {
        code: -32000,
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }
}

async function callTool(name: string, args: Record<string, unknown>): Promise<ReminderRecord> {
  if (name === 'create-reminder') return createReminder(args);
  if (name === 'get-reminder') return getReminder(args);
  if (name === 'send-reminder') return sendReminder(args);
  if (name === 'reject-reminder') return rejectReminder(args);
  throw new Error(`Unknown tool: ${name}`);
}

async function createReminder(args: Record<string, unknown>): Promise<ReminderRecord> {
  requireString(args, 'idempotencyKey');
  requireString(args, 'title');
  requireString(args, 'dueAt');
  requireString(args, 'message');

  const db = await readStore();
  const existing = db.reminders.find((r) => r.idempotencyKey === args.idempotencyKey);
  if (existing) return existing;

  const record: ReminderRecord = {
    id: `rem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    idempotencyKey: args.idempotencyKey,
    title: args.title,
    dueAt: args.dueAt,
    ...(typeof args.contact === 'string' && args.contact.trim() ? { contact: args.contact } : {}),
    message: args.message,
    status: 'created',
    createdAt: new Date().toISOString(),
  };
  db.reminders.push(record);
  await writeStore(db);
  return record;
}

async function getReminder(args: Record<string, unknown>): Promise<ReminderRecord> {
  requireString(args, 'reminderId');
  const db = await readStore();
  const record = db.reminders.find((r) => r.id === args.reminderId);
  if (!record) throw new Error(`Reminder not found: ${args.reminderId}`);
  return record;
}

async function sendReminder(args: Record<string, unknown>): Promise<ReminderRecord> {
  requireString(args, 'reminderId');
  requireString(args, 'approvedBy');
  const db = await readStore();
  const record = db.reminders.find((r) => r.id === args.reminderId);
  if (!record) throw new Error(`Reminder not found: ${args.reminderId}`);
  if (record.status === 'sent') return record;
  if (record.status === 'rejected') throw new Error(`Reminder was rejected: ${args.reminderId}`);

  record.status = 'sent';
  record.sentAt = new Date().toISOString();
  record.sentBy = args.approvedBy;
  record.channel = typeof args.channel === 'string' ? args.channel : 'console';
  await writeStore(db);
  console.error(`[reminder sent] ${record.title}: ${record.message}`);
  return record;
}

async function rejectReminder(args: Record<string, unknown>): Promise<ReminderRecord> {
  requireString(args, 'reminderId');
  requireString(args, 'reason');
  const db = await readStore();
  const record = db.reminders.find((r) => r.id === args.reminderId);
  if (!record) throw new Error(`Reminder not found: ${args.reminderId}`);
  if (record.status === 'sent') throw new Error(`Reminder was already sent: ${args.reminderId}`);

  record.status = 'rejected';
  record.rejectedAt = new Date().toISOString();
  record.rejectedReason = args.reason;
  await writeStore(db);
  return record;
}

function maybeFailOnce(toolName: string): void {
  if (process.env.MCP_FAIL_ONCE !== '1') return;
  if (failedOnce.has(toolName)) return;
  failedOnce.add(toolName);
  throw new Error(`Demo MCP_FAIL_ONCE failure for ${toolName}`);
}

async function readStore(): Promise<ReminderStore> {
  const file = Bun.file(storePath);
  if (!(await file.exists())) {
    return { reminders: [] };
  }
  return JSON.parse(await file.text()) as ReminderStore;
}

async function writeStore(db: ReminderStore): Promise<void> {
  const mkdir = Bun.spawnSync(['mkdir', '-p', dataDir]);
  if (mkdir.exitCode !== 0) {
    throw new Error(`failed to create data directory: ${mkdir.stderr.toString()}`);
  }
  await Bun.write(storePath, `${JSON.stringify(db, null, 2)}\n`);
}

function requireString<T extends string>(
  args: Record<string, unknown>,
  key: T,
): asserts args is Record<T, string> & Record<string, unknown> {
  if (typeof args[key] !== 'string' || !args[key].trim()) {
    throw new Error(`Missing required string argument: ${key}`);
  }
}

function write(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
import { $ } from 'bun';
