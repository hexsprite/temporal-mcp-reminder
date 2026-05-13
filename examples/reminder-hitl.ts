import { Client, Connection } from '@temporalio/client';
import { approveReminderSignal, reminderAgentWorkflow } from '../src/workflow';

const connection = await Connection.connect();
const client = new Client({ connection });
const workflowId = `reminder-hitl-${Date.now()}`;

const handle = await client.workflow.start(reminderAgentWorkflow, {
  args: [{
    request: 'remind me to follow up with Demo Contact in 5 seconds',
    now: new Date().toISOString(),
  }],
  taskQueue: 'reminder-agent',
  workflowId,
});

console.log(`Workflow started: ${workflowId}`);
console.log(`Inspect at http://localhost:8233/namespaces/default/workflows/${workflowId}`);
console.log('Auto-signaling approval after 7 seconds for demo purposes.');

setTimeout(() => {
  void handle.signal(approveReminderSignal, {
    approved: true,
    approvedBy: 'example',
  });
}, 7000);

console.log(await handle.result());
