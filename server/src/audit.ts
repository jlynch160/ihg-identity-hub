import { randomUUID } from 'node:crypto';
import type { AuditEvent, Outcome, Store } from './store/index.js';

/** Where audit events go besides the activity store. In production this is the Log Analytics workspace. */
export interface AuditSink {
  send(events: AuditEvent[]): Promise<void>;
}

/** Keys that must never reach a log, whatever a caller passes in. */
const SECRET_KEY = /pass(word|code)?|secret|token|code|credential|otp|pin|key|assertion|cookie|authorization/i;
const SAFE_VALUE = /^[\w .:@+\-/()]{0,120}$/;

type Meta = Record<string, unknown>;

/**
 * Reduces metadata to short, plain, non-secret values. Anything with a secret-looking name is
 * dropped, long or unusual strings are dropped, and nested objects are not accepted at all.
 */
export function sanitize(meta: Meta): AuditEvent['metadata'] {
  const out: AuditEvent['metadata'] = {};
  for (const [k, v] of Object.entries(meta)) {
    if (SECRET_KEY.test(k)) continue;
    if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') {
      if (SAFE_VALUE.test(v)) out[k] = v;
    } else if (Array.isArray(v)) {
      out[k] = v.filter((x): x is string => typeof x === 'string' && /^[\w.\-]{1,60}$/.test(x)).slice(0, 25);
    }
  }
  return out;
}

export class Audit {
  private backlog: AuditEvent[] = [];
  private timer?: NodeJS.Timeout;

  constructor(
    private appId: string,
    private store: Store,
    private sink: AuditSink | null,
    private onError: (e: unknown, where: string) => void = () => {},
  ) {}

  async record(input: { oid: string; operation: string; outcome: Outcome; correlationId: string; metadata?: Meta }): Promise<AuditEvent> {
    const event: AuditEvent = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      userObjectId: input.oid,
      operation: input.operation,
      outcome: input.outcome,
      correlationId: input.correlationId,
      applicationId: this.appId,
      metadata: sanitize(input.metadata || {}),
    };
    // Structured line on stdout as a last-resort record. App Service and Application Insights both collect it.
    console.log(JSON.stringify({ audit: event }));
    try {
      await this.store.addActivity(event);
    } catch (e) {
      this.onError(e, 'audit.store');
    }
    if (this.sink) {
      try {
        await this.sink.send([event]);
      } catch (e) {
        this.onError(e, 'audit.sink');
        this.backlog.push(event);
        this.scheduleRetry();
      }
    }
    return event;
  }

  private scheduleRetry() {
    if (this.timer || !this.sink) return;
    this.timer = setTimeout(async () => {
      this.timer = undefined;
      const batch = this.backlog.splice(0, 200);
      if (!batch.length) return;
      try {
        await this.sink!.send(batch);
      } catch (e) {
        this.onError(e, 'audit.sink.retry');
        this.backlog.unshift(...batch);
        this.backlog = this.backlog.slice(0, 5000);
        this.scheduleRetry();
      }
    }, 30000);
    this.timer.unref();
  }

  get pending() {
    return this.backlog.length;
  }
}

/** Sends events to a Log Analytics workspace through the Azure Monitor Logs Ingestion API. */
export async function logAnalyticsSink(endpoint: string, ruleId: string, stream: string, credential: import('@azure/identity').TokenCredential): Promise<AuditSink> {
  const { LogsIngestionClient } = await import('@azure/monitor-ingestion');
  const client = new LogsIngestionClient(endpoint, credential);
  return {
    async send(events) {
      await client.upload(
        ruleId,
        stream,
        events.map((e) => ({
          TimeGenerated: e.timestamp,
          EventId: e.id,
          UserObjectId: e.userObjectId,
          Operation: e.operation,
          Outcome: e.outcome,
          CorrelationId: e.correlationId,
          ApplicationId: e.applicationId,
          Metadata: e.metadata,
        })),
      );
    },
  };
}
