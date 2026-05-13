import { Worker } from '@temporalio/worker';
import * as activities from './activities';

async function main() {
  const worker = await Worker.create({
    workflowsPath: new URL('./workflow.ts', import.meta.url).pathname,
    activities,
    taskQueue: 'reminder-agent',
  });

  console.log('Reminder worker listening on task queue "reminder-agent"');
  await worker.run();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
