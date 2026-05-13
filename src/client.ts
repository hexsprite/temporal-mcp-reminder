import { Client, Connection } from '@temporalio/client';
import { reminderAgentWorkflow, approveReminderSignal } from './workflow';

interface CliOptions {
  request: string;
  autoApprove: boolean;
  approveAfterMs?: number;
  rejectAfterMs?: number;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  const connection = await Connection.connect();
  const client = new Client({ connection });
  const workflowId = `reminder-${Date.now()}`;

  const handle = await client.workflow.start(reminderAgentWorkflow, {
    args: [{
      request: options.request,
      now: new Date().toISOString(),
      autoApprove: options.autoApprove,
    }],
    taskQueue: 'reminder-agent',
    workflowId,
  });

  console.log(`Workflow started: ${handle.workflowId}`);
  console.log(`Inspect at http://localhost:8233/namespaces/default/workflows/${handle.workflowId}`);
  console.log(`Expected receipt: ${expectedReceipt(options)}`);

  if (options.approveAfterMs !== undefined) {
    setTimeout(() => {
      void handle.signal(approveReminderSignal, {
        approved: true,
        approvedBy: 'demo-client',
      });
    }, options.approveAfterMs);
  }

  if (options.rejectAfterMs !== undefined) {
    setTimeout(() => {
      void handle.signal(approveReminderSignal, {
        approved: false,
        reason: 'demo rejection',
        approvedBy: 'demo-client',
      });
    }, options.rejectAfterMs);
  }

  const result = await handle.result();
  console.log('Result:', JSON.stringify(result, null, 2));
}

function parseArgs(args: string[]): CliOptions {
  const positional: string[] = [];
  let autoApprove = false;
  let approveAfterMs: number | undefined;
  let rejectAfterMs: number | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--auto-approve') {
      autoApprove = true;
    } else if (arg === '--approve-after') {
      approveAfterMs = parseDurationArg(args[++i], '--approve-after');
    } else if (arg === '--reject-after') {
      rejectAfterMs = parseDurationArg(args[++i], '--reject-after');
    } else {
      positional.push(arg);
    }
  }

  if (approveAfterMs !== undefined && rejectAfterMs !== undefined) {
    throw new Error('Use only one of --approve-after or --reject-after');
  }

  return {
    request: positional.join(' ') || 'remind me to follow up with Demo Contact in 30 seconds',
    autoApprove,
    approveAfterMs,
    rejectAfterMs,
  };
}

function parseDurationArg(value: string | undefined, flag: string): number {
  if (!value) throw new Error(`${flag} requires a duration like 5s`);
  const match = value.match(/^(\d+)(ms|s|m)?$/);
  if (!match) throw new Error(`Invalid duration for ${flag}: ${value}`);
  const amount = Number(match[1]);
  const unit = match[2] ?? 'ms';
  if (unit === 'ms') return amount;
  if (unit === 's') return amount * 1000;
  return amount * 60_000;
}

function expectedReceipt(options: CliOptions): string {
  if (options.approveAfterMs !== undefined || options.rejectAfterMs !== undefined) {
    return [
      'ActivityTaskScheduled',
      'TimerStarted',
      'TimerFired',
      'WorkflowExecutionSignaled',
      'ActivityTaskScheduled',
      'WorkflowExecutionCompleted',
    ].join(' -> ');
  }

  return [
    'ActivityTaskScheduled',
    'TimerStarted',
    'TimerFired',
    'ActivityTaskScheduled',
    'WorkflowExecutionCompleted',
  ].join(' -> ');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
