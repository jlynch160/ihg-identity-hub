import { createHmac, randomUUID } from 'node:crypto';
import type { Config } from './config.js';

export interface LifecycleEvent {
  action: 'deletion.requested' | 'deletion.cancelled';
  requestId: string;
  userObjectId: string;
  requestedAt: string;
  scheduledDeletionDate: string;
  retentionDays: number;
  correlationId: string;
  applicationId: string;
}

/** The approved IHG lifecycle workflow. This portal hands deletion to it and never deletes an account itself. */
export interface Lifecycle {
  configured: boolean;
  simulated: boolean;
  notify(e: LifecycleEvent): Promise<{ reference: string }>;
}

/** Calls the workflow's HTTPS endpoint (for example a Logic App) with a signed JSON body. */
export class WebhookLifecycle implements Lifecycle {
  configured = true;
  simulated = false;
  constructor(
    private url: string,
    private secret: string,
  ) {}

  async notify(e: LifecycleEvent) {
    const body = JSON.stringify(e);
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-correlation-id': e.correlationId };
    if (this.secret) headers['x-ihg-signature'] = 'sha256=' + createHmac('sha256', this.secret).update(body).digest('hex');
    const res = await fetch(this.url, { method: 'POST', headers, body, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`Lifecycle workflow answered ${res.status}`);
    const json = (await res.json().catch(() => ({}))) as { reference?: unknown };
    return { reference: typeof json.reference === 'string' ? json.reference.slice(0, 80) : res.headers.get('x-ms-workflow-run-id') || 'accepted' };
  }
}

export class MissingLifecycle implements Lifecycle {
  configured = false;
  simulated = false;
  async notify(): Promise<{ reference: string }> {
    throw new Error('No lifecycle workflow is configured.');
  }
}

/** Demonstration only: records what would have been sent. */
export class SimulatedLifecycle implements Lifecycle {
  configured = true;
  simulated = true;
  sent: LifecycleEvent[] = [];
  failNext = false;
  async notify(e: LifecycleEvent) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('Simulated workflow failure');
    }
    this.sent.push(e);
    return { reference: 'DEMO-' + randomUUID().slice(0, 8).toUpperCase() };
  }
}

export interface Mailer {
  configured: boolean;
  send(to: string, subject: string, text: string): Promise<void>;
}

/** Azure Communication Services Email. */
export async function acsMailer(connectionString: string, sender: string): Promise<Mailer> {
  const { EmailClient } = await import('@azure/communication-email');
  const client = new EmailClient(connectionString);
  return {
    configured: true,
    async send(to, subject, text) {
      const poller = await client.beginSend({ senderAddress: sender, content: { subject, plainText: text }, recipients: { to: [{ address: to }] } });
      await poller.pollUntilDone();
    },
  };
}

/** Demonstration only: keeps the last message per address so the page can show the code that "arrived". */
export class DemoMailer implements Mailer {
  configured = true;
  outbox: { to: string; subject: string; text: string; at: string }[] = [];
  async send(to: string, subject: string, text: string) {
    this.outbox.unshift({ to, subject, text, at: new Date().toISOString() });
    this.outbox = this.outbox.slice(0, 50);
  }
}

export class NoMailer implements Mailer {
  configured = false;
  async send() {}
}

export function lifecycleFor(cfg: Config): Lifecycle {
  if (cfg.lifecycle.url) return new WebhookLifecycle(cfg.lifecycle.url, cfg.lifecycle.secret);
  return cfg.mode === 'demo' ? new SimulatedLifecycle() : new MissingLifecycle();
}
