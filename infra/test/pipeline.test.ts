import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SNSClient } from '@aws-sdk/client-sns';
import { SQSClient } from '@aws-sdk/client-sqs';
import type { SQSEvent } from 'aws-lambda';
import type { CheckJob } from '../src/shared/model.js';

Object.assign(process.env, { CHECKS_TABLE: 'checks', MONITORS_TABLE: 'monitors', INCIDENTS_TABLE: 'incidents', AGGREGATES_TABLE: 'aggregates' });

async function fixture(t: TestContext) {
  const worker = await import('../src/functions/worker.js');
  const dispatcher = await import('../src/functions/dispatcher.js');
  const monitor = { userId: 'owner', monitorId: 'service', enabled: true, intervalMinutes: 5,
    url: 'https://example.com', method: 'GET', timeoutMs: 1000, assertions: [], expectedStatus: 200,
    name: 'Service', nextCheckAt: Date.now() - 1000, failureStreak: 0, activeIncidentId: undefined };
  const checks = new Map();
  const counts = new Map<string, number>();
  const incidents: string[] = [];
  const messages: string[] = [];
  const jobs: CheckJob[] = [];
  const faults = { dns: false, afterSend: false, afterPublish: false };
  const conditional = () => Object.assign(new Error('condition failed'), { name: 'ConditionalCheckFailedException' });
  t.mock.method(dns, 'lookup', async () => {
    if (faults.dns) throw new Error('DNS lookup failed');
    return [{ address: '93.184.216.34', family: 4 }];
  });
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('ok'));
  t.mock.method(SQSClient.prototype, 'send', async ({ input }) => {
    const job = JSON.parse(input.MessageBody);
    assert.equal(input.MessageDeduplicationId, job.jobId);
    jobs.push(job);
  });
  t.mock.method(SNSClient.prototype, 'send', async ({ input }) => {
    messages.push(input.MessageAttributes.notificationId.StringValue);
  });
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async command => {
    const { TableName, Key, TransactItems, ExpressionAttributeValues: values } = command.input;
    switch (command.constructor.name) {
      case 'QueryCommand': return { Items: [{ ...monitor }] };
      case 'GetCommand': return { Item: TableName === 'checks' ? checks.get(Key.checkedAt) : { ...monitor } };
      case 'TransactWriteCommand': {
        const check = TransactItems[0].Put.Item;
        assert.equal(TransactItems[0].Put.ConditionExpression, 'attribute_not_exists(checkedAt)');
        if (checks.has(check.checkedAt)) throw Object.assign(new Error(), { name: 'TransactionCanceledException' });
        checks.set(check.checkedAt, check);
        const update = TransactItems[1].Update.ExpressionAttributeValues;
        monitor.failureStreak = update[':streak'];
        monitor.activeIncidentId = update[':incidentId'];
        for (const { Put, Update } of TransactItems.slice(2)) {
          if (Put) incidents.push(Put.Item.status);
          else if (Update.TableName === 'incidents') incidents.push(Update.ExpressionAttributeValues[':resolved']);
          else {
            assert.match(Update.UpdateExpression, /ADD totalChecks :one/);
            const key = Update.Key.bucketKey;
            counts.set(key, (counts.get(key) || 0) + Update.ExpressionAttributeValues[':one']);
          }
        }
        return {};
      }
      case 'UpdateCommand': {
        if (TableName === 'monitors') {
          if (faults.afterSend) throw new Error('interrupted after enqueue');
          if (monitor.nextCheckAt !== values[':previous']) throw conditional();
          monitor.nextCheckAt = values[':next'];
          return {};
        }
        const check = checks.get(Key.checkedAt);
        if (values[':sent']) {
          if (faults.afterPublish) throw new Error('interrupted after publish');
          check.notificationSent = true;
        } else {
          if (check.notificationSent || check.notificationLeaseUntil > values[':now']) throw conditional();
          check.notificationLeaseUntil = values[':until'];
        }
        return {};
      }
      default: throw new Error('Unexpected command');
    }
  });
  function run(id: string, job = { ...monitor, jobId: id, requestedAt: '2026-12-31T14:00:00Z', source: 'manual' } as CheckJob) {
    return worker.handler({ Records: [{ messageId: id, attributes: {}, body: JSON.stringify(job) }] } as SQSEvent);
  }
  return { checks, counts, incidents, messages, jobs, faults, request, run, dispatch: dispatcher.handler };
}

test('DNS failures record checks and open one incident before recovery', async t => {
  const f = await fixture(t);
  f.faults.dns = true;
  await f.run('first');
  await f.run('second');
  assert.equal(f.request.mock.callCount(), 0);
  assert.deepEqual(f.incidents, ['OPEN']);
  f.faults.dns = false;
  await f.run('third');
  assert.deepEqual(f.incidents, ['OPEN', 'RESOLVED']);
  assert.deepEqual(f.messages, ['second', 'third']);
  assert.equal(f.checks.size, 3);
});

test('interrupted enqueue, concurrent retries and redelivery count once per slot', async t => {
  const f = await fixture(t);
  f.faults.afterSend = true;
  await assert.rejects(f.dispatch(), /interrupted/);
  f.faults.afterSend = false;
  const results = await Promise.all([f.dispatch(), f.dispatch()]);
  assert.equal(results[0].queued + results[1].queued, 1);
  assert.equal(f.jobs.length, 3);
  assert.equal(new Set(f.jobs.map(job => JSON.stringify(job))).size, 1);
  const runs = await Promise.all(f.jobs.map((job, i) => f.run(String(i), job)));
  runs.push(await f.run('0', f.jobs[0]));
  for (const run of runs) assert.deepEqual(run.batchItemFailures, []);
  assert.equal(f.checks.size, 1);
  assert.deepEqual([...f.counts.values()], [1, 1]);
});

test('SNS interruption retains pending delivery and retries with the same alert ID', async t => {
  const f = await fixture(t);
  f.faults.dns = f.faults.afterPublish = true;
  await f.run('first');
  assert.equal((await f.run('second')).batchItemFailures.length, 1);
  f.faults.afterPublish = false;
  assert.equal((await f.run('second')).batchItemFailures.length, 1);
  assert.deepEqual(f.messages, ['second']);
  const pending = [...f.checks.values()][1];
  assert.equal(pending.notificationSent, false);
  pending.notificationLeaseUntil = Date.now() - 1;
  await f.run('second');
  await f.run('second');
  assert.equal(pending.notificationSent, true);
  assert.deepEqual(f.messages, ['second', 'second']);
  assert.deepEqual(f.incidents, ['OPEN']);
});
