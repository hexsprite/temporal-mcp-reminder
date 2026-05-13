import { generateText } from 'ai';
import { anthropic } from '@ai-sdk/anthropic';
import { callMcpTool } from './mcp-client';

const REMINDER_MODEL = anthropic('claude-3-5-haiku-latest');

export interface ParsedReminder {
  title: string;
  dueAt: string;
  contact?: string;
  message: string;
}

export interface ParseReminderInput {
  request: string;
  now?: string;
}

export interface CreateReminderInput extends ParsedReminder {
  idempotencyKey: string;
}

export interface ReminderRecord extends ParsedReminder {
  id: string;
  idempotencyKey: string;
  status: 'created' | 'sent' | 'rejected';
  createdAt: string;
  sentAt?: string;
  rejectedAt?: string;
  rejectedReason?: string;
}

export interface SendReminderInput {
  reminderId: string;
  channel: 'console';
  approvedBy: string;
}

export interface RejectReminderInput {
  reminderId: string;
  reason: string;
}

export async function parseReminderRequest(input: ParseReminderInput): Promise<ParsedReminder> {
  await demoDelay();

  const now = input.now ?? new Date().toISOString();
  if (process.env.REMINDER_AGENT_LLM_MODE === 'mock' || !process.env.ANTHROPIC_API_KEY) {
    return parseReminderMock(input.request, now);
  }

  const { text } = await generateText({
    model: REMINDER_MODEL,
    temperature: 0,
    maxTokens: 350,
    prompt: [
      'Parse this reminder request into strict JSON.',
      'Return only JSON with keys: title, dueAt, contact, message.',
      'dueAt must be an ISO-8601 timestamp with offset. If the request is relative, resolve it against now.',
      'If contact is unknown, omit contact. Do not include markdown.',
      `now: ${now}`,
      `request: ${input.request}`,
    ].join('\n'),
  });

  return normalizeParsedReminder(JSON.parse(text));
}

export async function createReminder(input: CreateReminderInput): Promise<ReminderRecord> {
  await demoDelay();
  return normalizeReminderRecord(await callMcpTool('create-reminder', { ...input }));
}

export async function sendReminder(input: SendReminderInput): Promise<ReminderRecord> {
  await demoDelay();
  return normalizeReminderRecord(await callMcpTool('send-reminder', { ...input }));
}

export async function rejectReminder(input: RejectReminderInput): Promise<ReminderRecord> {
  await demoDelay();
  return normalizeReminderRecord(await callMcpTool('reject-reminder', { ...input }));
}

async function demoDelay(): Promise<void> {
  const ms = Number(process.env.DEMO_ACTIVITY_DELAY_MS ?? 0);
  if (Number.isFinite(ms) && ms > 0) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
}

function parseReminderMock(request: string, nowIso: string): ParsedReminder {
  const now = new Date(nowIso);
  const dueAt = inferDueAt(request, now);
  const contact = inferContact(request);
  const title = contact ? `Follow up with ${contact}` : cleanupTitle(request);

  return {
    title,
    dueAt: dueAt.toISOString(),
    ...(contact ? { contact } : {}),
    message: request,
  };
}

function inferDueAt(request: string, now: Date): Date {
  const lower = request.toLowerCase();
  const inMatch = lower.match(/\bin\s+(\d+)\s*(second|seconds|sec|secs|minute|minutes|min|mins|hour|hours|hr|hrs)\b/);
  if (inMatch) {
    const amount = Number(inMatch[1]);
    const unit = inMatch[2];
    const multiplier = unit.startsWith('sec')
      ? 1000
      : unit.startsWith('min')
        ? 60_000
        : 3_600_000;
    return new Date(now.getTime() + amount * multiplier);
  }

  const tomorrow = /\btomorrow\b/.test(lower);
  const dayOffset = tomorrow ? 1 : 0;
  const timeMatch = lower.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
  if (timeMatch) {
    let hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2] ?? 0);
    const meridiem = timeMatch[3];
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    const due = new Date(now);
    due.setDate(due.getDate() + dayOffset);
    due.setHours(hour, minute, 0, 0);
    if (!tomorrow && due.getTime() <= now.getTime()) {
      due.setDate(due.getDate() + 1);
    }
    return due;
  }

  const fallback = new Date(now);
  fallback.setMinutes(fallback.getMinutes() + 5);
  fallback.setSeconds(0, 0);
  return fallback;
}

function inferContact(request: string): string | undefined {
  const match = request.match(/\b(?:with|to|for)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/);
  return match?.[1];
}

function cleanupTitle(request: string): string {
  return request
    .replace(/^remind me to\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^./, (char) => char.toUpperCase())
    .slice(0, 80);
}

function normalizeParsedReminder(value: unknown): ParsedReminder {
  if (!isObject(value)) throw new Error('parsed reminder was not an object');
  const title = readString(value, 'title');
  const dueAt = readString(value, 'dueAt');
  const message = readString(value, 'message');
  const contact = typeof value.contact === 'string' && value.contact.trim() ? value.contact.trim() : undefined;
  if (Number.isNaN(Date.parse(dueAt))) throw new Error(`invalid dueAt from parser: ${dueAt}`);
  return { title, dueAt, ...(contact ? { contact } : {}), message };
}

function normalizeReminderRecord(value: unknown): ReminderRecord {
  if (!isObject(value)) throw new Error('MCP reminder result was not an object');
  const status = readString(value, 'status');
  if (status !== 'created' && status !== 'sent' && status !== 'rejected') {
    throw new Error(`invalid reminder status from MCP tool: ${status}`);
  }
  return {
    id: readString(value, 'id'),
    idempotencyKey: readString(value, 'idempotencyKey'),
    title: readString(value, 'title'),
    dueAt: readString(value, 'dueAt'),
    message: readString(value, 'message'),
    status,
    createdAt: readString(value, 'createdAt'),
    ...(typeof value.contact === 'string' ? { contact: value.contact } : {}),
    ...(typeof value.sentAt === 'string' ? { sentAt: value.sentAt } : {}),
    ...(typeof value.rejectedAt === 'string' ? { rejectedAt: value.rejectedAt } : {}),
    ...(typeof value.rejectedReason === 'string' ? { rejectedReason: value.rejectedReason } : {}),
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readString(value: Record<string, unknown>, key: string): string {
  const field = value[key];
  if (typeof field !== 'string' || !field.trim()) {
    throw new Error(`expected non-empty string field ${key}`);
  }
  return field;
}
