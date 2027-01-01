const test = require('node:test');
const assert = require('node:assert/strict');
const guest = require('../public/guest');
const { summarizeChecks } = require('../public/analytics');

const now = Date.parse('2026-12-31T20:02:00Z');
const sample = guest.data(now);
const byName = name => sample.monitors.find(monitor => monitor.name === name);
const checksFor = name => sample.checks.filter(check => check.monitorId === byName(name).monitorId);

test('guest data shows healthy, flaky, paused and failing monitors', () => {
  assert.equal(byName('Checkout API').status, 'DOWN');
  assert.equal(byName('Search API').status, 'UP');
  assert.equal(byName('Legacy reports').enabled, false);
  const label = name => summarizeChecks(checksFor(name).map(check => ({ ...check, latency: check.latencyMs, createdAt: check.observedAt }))).label;
  assert.equal(label('Checkout API'), 'Needs attention');
  assert.equal(label('Webhook receiver'), 'Flaky');
  assert.equal(label('Search API'), 'Stable');
});

test('guest incidents follow the two-failure rule', () => {
  const incidents = name => sample.incidents.filter(item => item.monitorId === byName(name).monitorId);
  assert.deepEqual(incidents('Checkout API').map(item => item.status), ['OPEN', 'RESOLVED']);
  assert.deepEqual(incidents('Webhook receiver'), []);
  const failures = checksFor('Checkout API').filter(check => !check.ok);
  assert.equal(incidents('Checkout API')[0].startedAt, failures.at(-2).observedAt);
});

test('guest rollups agree with their points and the recent checks', () => {
  for (const window of ['24h', '7d', '30d']) {
    const { points, summary } = guest.analytics(byName('Accounts API').monitorId, window, now);
    assert.equal(points.reduce((total, point) => total + point.totalChecks, 0), summary.totalChecks);
    assert.equal(summary.failures, window === '30d' ? 10 : 3);
    assert.ok(points.every(point => Number.isFinite(Date.parse(point.bucketStart))));
  }
  assert.deepEqual(guest.analytics(byName('Legacy reports').monitorId, '24h', now).summary, { totalChecks: 0, failures: 0, uptime: null, averageLatencyMs: null });
});

test('guest data never claims a future check', () => {
  assert.ok(sample.checks.every(check => Date.parse(check.observedAt) <= now));
});
