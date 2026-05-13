import { Client, Connection } from '@temporalio/client';
import { reminderAgentWorkflow } from '../src/workflow';

const connection = await Connection.connect();
const client = new Client({ connection });
const workflowId = `reminder-basic-${Date.now()}`;

const handle = await client.workflow.start(reminderAgentWorkflow, {
  args: [{
    request: 'remind me to follow up with Demo Contact in 10 seconds',
    now: new Date().toISOString(),
    autoApprove: true,
  }],
  taskQueue: 'reminder-agent',
  workflowId,
});

console.log(`Workflow started: ${workflowId}`);
console.log(`Inspect at http://localhost:8233/namespaces/default/workflows/${workflowId}`);
console.log(await handle.result());
