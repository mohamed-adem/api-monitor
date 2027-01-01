// Sample data for the read-only guest dashboard. It is generated in the browser
// from the current time and never calls the API. Payloads use the API's shapes.
(function exposeGuest(root) {
  const INTERVAL_MS = 5 * 60_000;
  const HISTORY = 30 * 24 * 12; // Thirty days of five-minute checks.
  const RECENT = 48;

  // `failures` counts checks back from the newest: [newest, oldest, reason, statusCode].
  const services = [
    {
      name: 'Checkout API', path: 'checkout/health', latency: 184, assertions: [{ type: 'json_path_equals', path: '$.status', value: 'ok' }],
      failures: [[0, 13, 'Expected status 200, received 503', 503], [2100, 2104, 'Timed out after 3000ms', null]]
    },
    {
      name: 'Accounts API', path: 'accounts/health', latency: 96, assertions: [{ type: 'json_path_exists', path: '$.version' }],
      failures: [[29, 31, 'Expected status 200, received 500', 500], [5200, 5206, 'Expected status 200, received 502', 502]]
    },
    {
      name: 'Webhook receiver', path: 'webhooks/health', latency: 263, assertions: [],
      failures: [7, 16, 25, 38, 900, 3300].map(at => [at, at, 'Timed out after 3000ms', null])
    },
    { name: 'Search API', path: 'search/health', latency: 412, assertions: [{ type: 'contains_text', value: 'ready' }], failures: [] },
    { name: 'Legacy reports', path: 'reports/health', latency: 655, assertions: [], failures: [], pausedFor: 576 }
  ].map((service, index) => ({ ...service, id: `sample_${index + 1}` }));

  // Repeatable variation, so a refresh does not reshuffle the charts.
  function jitter(seed) {
    const value = Math.sin(seed * 12.9898) * 43758.5453;
    return value - Math.floor(value);
  }

  // Newest first, like the checks endpoint.
  function historyFor(service, now) {
    const latest = Math.floor(now / INTERVAL_MS);
    const checks = [];
    for (let index = service.pausedFor || 0; index < HISTORY; index += 1) {
      const slot = latest - index;
      const failure = service.failures.find(([newest, oldest]) => index >= newest && index <= oldest);
      const timedOut = failure && failure[3] === null;
      checks.push({
        jobId: `${service.id}_${slot}`,
        monitorId: service.id,
        observedAt: new Date(slot * INTERVAL_MS).toISOString(),
        ok: !failure,
        statusCode: failure ? failure[3] : 200,
        latencyMs: timedOut ? 3000 : Math.round(service.latency * (0.8 + jitter(slot % 9973 + service.latency) * 0.5)),
        reason: failure ? failure[2] : service.assertions.length ? 'All assertions passed' : 'Healthy response'
      });
    }
    return checks;
  }

  // The worker's rule: two consecutive failures open an incident, one success resolves it.
  function incidentsFrom(checks) {
    const incidents = [];
    let streak = 0;
    let open = null;
    for (const check of [...checks].reverse()) {
      streak = check.ok ? 0 : streak + 1;
      if (streak === 2) {
        open = { incidentId: `inc_${check.jobId}`, monitorId: check.monitorId, status: 'OPEN', startedAt: check.observedAt, reason: check.reason };
        incidents.push(open);
      } else if (check.ok && open) {
        Object.assign(open, { status: 'RESOLVED', resolvedAt: check.observedAt });
        open = null;
      }
    }
    return incidents;
  }

  function data(now = Date.now()) {
    const histories = services.map(service => historyFor(service, now));
    return {
      monitors: services.map((service, index) => {
        const [latest, previous] = histories[index];
        return {
          monitorId: service.id, name: service.name, url: `https://api.example.com/${service.path}`, method: 'GET',
          expectedStatus: 200, timeoutMs: 3000, intervalMinutes: 5, assertions: service.assertions, enabled: !service.pausedFor,
          status: latest.ok ? 'UP' : previous.ok ? 'DEGRADED' : 'DOWN'
        };
      }),
      checks: histories.flatMap(checks => checks.slice(0, RECENT)),
      incidents: histories.flatMap(incidentsFrom).sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
      statusPage: { name: 'Sample status page', slug: 'sample', monitorIds: services.slice(0, 4).map(service => service.id), published: true },
      alertPreferences: { email: 'guest@example.com', events: ['incident_opened', 'incident_resolved'], status: 'CONFIRMED' }
    };
  }

  function analytics(monitorId, window, now = Date.now()) {
    const service = services.find(item => item.id === monitorId);
    const hourly = window === '24h';
    const days = { '24h': 1, '7d': 7, '30d': 30 }[window];
    const keyLength = hourly ? 13 : 10; // ISO prefix for the UTC hour or day.
    const start = new Date(now - days * 86_400_000).toISOString().slice(0, keyLength);
    const buckets = new Map();
    for (const check of historyFor(service, now).reverse()) {
      const key = check.observedAt.slice(0, keyLength);
      if (key < start) continue;
      const bucket = buckets.get(key) || { total: 0, failures: 0, latency: 0 };
      bucket.total += 1;
      bucket.failures += check.ok ? 0 : 1;
      bucket.latency += check.latencyMs;
      buckets.set(key, bucket);
    }
    const sum = field => [...buckets.values()].reduce((total, bucket) => total + bucket[field], 0);
    const totalChecks = sum('total');
    const failures = sum('failures');
    return {
      window,
      points: [...buckets].map(([key, bucket]) => ({
        bucketStart: hourly ? `${key}:00:00.000Z` : key,
        totalChecks: bucket.total, successCount: bucket.total - bucket.failures, failureCount: bucket.failures,
        averageLatencyMs: Math.round(bucket.latency / bucket.total)
      })),
      summary: {
        totalChecks, failures,
        uptime: totalChecks ? (totalChecks - failures) / totalChecks * 100 : null,
        averageLatencyMs: totalChecks ? Math.round(sum('latency') / totalChecks) : null
      }
    };
  }

  const api = { data, analytics };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PulseGuest = api;
})(typeof window !== 'undefined' ? window : globalThis);
