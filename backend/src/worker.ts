import { Worker, type Job } from 'bullmq';
import { pool } from './db/pool.js';
import { markExtractionFailed, runExtraction } from './domain/extraction/job.js';
import { runCsvExport } from './jobs/csvExport.js';
import { deliverWebhook } from './jobs/webhookDelivery.js';
import { deliverEmail, type EmailMessage } from './lib/mailer.js';
import { logger } from './lib/logger.js';
import { closeQueues, QUEUES } from './lib/queue.js';
import { bullConnection, redis } from './lib/redis.js';

/**
 * Background worker: reads request forms, sends email, delivers webhooks and
 * builds CSV exports. Run as many copies as needed; BullMQ hands each job to one.
 */
const isLast = (job: Job) => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

const workers = [
  new Worker(
    QUEUES.extraction,
    async (job: Job<{ bookingId: number; documentId: number }>) => {
      try {
        await runExtraction(job.data.bookingId, job.data.documentId);
      } catch (err) {
        if (isLast(job)) await markExtractionFailed(job.data.bookingId, `Reading failed: ${(err as Error).message}`);
        throw err;
      }
    },
    { connection: bullConnection(), concurrency: 4 },
  ),
  new Worker(QUEUES.email, async (job: Job<EmailMessage>) => deliverEmail(job.data), { connection: bullConnection(), concurrency: 5 }),
  new Worker(QUEUES.webhook, async (job: Job<{ deliveryId: number }>) => deliverWebhook(job.data.deliveryId, isLast(job)), {
    connection: bullConnection(),
    concurrency: 10,
  }),
  new Worker(QUEUES.export, async (job: Job<{ exportId: number }>) => runCsvExport(job.data.exportId), { connection: bullConnection(), concurrency: 2 }),
];

for (const w of workers) {
  w.on('failed', (job, err) => logger.warn({ queue: w.name, jobId: job?.id, attempts: job?.attemptsMade, err: err.message }, 'job failed'));
}
logger.info('worker started');

async function shutdown() {
  logger.info('worker shutting down');
  await Promise.allSettled(workers.map((w) => w.close()));
  await Promise.allSettled([closeQueues(), pool.end(), redis.quit()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
