import { condition, defineSignal, log, proxyActivities, setHandler, sleep, workflowInfo } from '@temporalio/workflow';
import type * as activities from './activities';
import type { ParsedReminder } from './activities';

const { parseReminderRequest, createReminder, sendReminder, rejectReminder } =
  proxyActivities<typeof activities>({
    startToCloseTimeout: '2 minutes',
    retry: {
      initialInterval: '1s',
      maximumInterval: '20s',
      maximumAttempts: 5,
      backoffCoefficient: 2,
    },
  });

export interface ReminderWorkflowInput {
  request: string;
  now?: string;
  autoApprove?: boolean;
}

export interface ReminderApproval {
  approved: boolean;
  reason?: string;
  approvedBy?: string;
}

export interface ReminderWorkflowOutput {
  reminderId: string;
  parsed: ParsedReminder;
  status: 'sent' | 'rejected';
  approved: boolean;
  rejectedReason?: string;
  sentAt?: string;
}

export const approveReminderSignal = defineSignal<[ReminderApproval]>('approveReminder');

export async function reminderAgentWorkflow(input: ReminderWorkflowInput): Promise<ReminderWorkflowOutput> {
  log.info('Starting durable reminder workflow', { request: input.request });

  const parsed = await parseReminderRequest({ request: input.request, now: input.now });
  const reminder = await createReminder({
    idempotencyKey: workflowIdSafeId(),
    ...parsed,
  });

  const dueAtMs = Date.parse(parsed.dueAt);
  if (Number.isNaN(dueAtMs)) {
    throw new Error(`parseReminderRequest returned invalid dueAt: ${parsed.dueAt}`);
  }

  const waitMs = dueAtMs - Date.now();
  if (waitMs > 0) {
    log.info('Sleeping until reminder due time', { reminderId: reminder.id, dueAt: parsed.dueAt });
    await sleep(waitMs);
  }

  let approval: ReminderApproval | undefined = input.autoApprove
    ? { approved: true, approvedBy: 'auto-approve' }
    : undefined;

  setHandler(approveReminderSignal, (decision: ReminderApproval) => {
    approval = decision;
  });

  if (!approval) {
    log.info('Awaiting reminder approval signal', { reminderId: reminder.id });
    await condition(() => approval !== undefined, '24 hours');
  }

  if (!approval?.approved) {
    const reason = approval?.reason ?? 'approval timed out';
    await rejectReminder({ reminderId: reminder.id, reason });
    return {
      reminderId: reminder.id,
      parsed,
      status: 'rejected',
      approved: false,
      rejectedReason: reason,
    };
  }

  const sent = await sendReminder({
    reminderId: reminder.id,
    channel: 'console',
    approvedBy: approval.approvedBy ?? 'operator',
  });

  return {
    reminderId: reminder.id,
    parsed,
    status: 'sent',
    approved: true,
    sentAt: sent.sentAt,
  };
}

function workflowIdSafeId(): string {
  return workflowInfo().workflowId;
}
