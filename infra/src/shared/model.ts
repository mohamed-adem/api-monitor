export type Assertion =
  | { type: 'contains_text'; value: string }
  | { type: 'json_path_exists'; path: string }
  | { type: 'json_path_equals'; path: string; value: unknown };

export interface MaintenanceWindow {
  startsAt: string;
  endsAt: string;
  reason: string;
}

export interface Monitor {
  userId: string;
  monitorId: string;
  name: string;
  url: string;
  method: 'GET' | 'HEAD';
  expectedStatus: number;
  timeoutMs: number;
  intervalMinutes: number;
  keepAlive: boolean;
  assertions: Assertion[];
  enabled: boolean;
  status: 'PENDING' | 'UP' | 'DEGRADED' | 'DOWN' | 'MAINTENANCE';
  maintenanceWindow?: MaintenanceWindow;
  failureStreak: number;
  activeIncidentId?: string;
  schedulePartition?: 'ACTIVE';
  nextCheckAt: number;
  createdAt: string;
  updatedAt: string;
}

export type AlertEventType = 'incident_opened' | 'incident_resolved';

export interface AlertPreference {
  userId: string;
  email: string;
  events: AlertEventType[];
  status: 'PENDING' | 'CONFIRMED';
  subscriptionArn: string;
  createdAt: string;
  updatedAt: string;
}

export interface CheckJob {
  jobId: string;
  userId: string;
  monitorId: string;
  requestedAt: string;
  source: 'scheduled' | 'manual';
}

export interface CheckResult {
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  reason: string;
}

export interface StatusPage {
  name: string;
  slug: string;
  monitorIds: string[];
  published: boolean;
  createdAt: string;
  updatedAt: string;
}
