import { TableClient, odata } from '@azure/data-tables';
import type { TokenCredential } from '@azure/identity';

export type Outcome = 'success' | 'failure' | 'refused';

export interface AuditEvent {
  id: string;
  timestamp: string;
  userObjectId: string;
  operation: string;
  outcome: Outcome;
  correlationId: string;
  applicationId: string;
  metadata: Record<string, string | number | boolean | string[]>;
}

export interface DeletionRequest {
  id: string;
  userObjectId: string;
  status: 'scheduled' | 'cancelled' | 'workflow_failed';
  requestedAt: string;
  scheduledFor: string;
  retentionDays: number;
  workflowReference: string;
  sessionsRevoked: boolean;
  cancelledAt?: string;
}

export interface Store {
  addActivity(e: AuditEvent): Promise<void>;
  listActivity(oid: string, limit: number): Promise<AuditEvent[]>;
  getDeletion(oid: string): Promise<DeletionRequest | null>;
  putDeletion(r: DeletionRequest): Promise<void>;
}

export class MemoryStore implements Store {
  private activity = new Map<string, AuditEvent[]>();
  private deletions = new Map<string, DeletionRequest>();

  async addActivity(e: AuditEvent) {
    const list = this.activity.get(e.userObjectId) || [];
    list.unshift(e);
    this.activity.set(e.userObjectId, list.slice(0, 500));
  }
  async listActivity(oid: string, limit: number) {
    return (this.activity.get(oid) || []).slice(0, limit);
  }
  async getDeletion(oid: string) {
    return this.deletions.get(oid) || null;
  }
  async putDeletion(r: DeletionRequest) {
    this.deletions.set(r.userObjectId, r);
  }
  /** Demonstration snapshot: see server/src/functions.ts. */
  dump(): unknown {
    return { activity: [...this.activity.entries()], deletions: [...this.deletions.entries()] };
  }
  load(data: unknown): void {
    const d = data as { activity: [string, AuditEvent[]][]; deletions: [string, DeletionRequest][] };
    this.activity = new Map(d.activity);
    this.deletions = new Map(d.deletions);
  }
  /** Test helper. */
  all() {
    return [...this.activity.values()].flat();
  }
}

/** Azure Table Storage. Every row is partitioned by the user's object ID, so one user can only ever read their own. */
export class TableStore implements Store {
  private activity: TableClient;
  private deletions: TableClient;
  private ready?: Promise<unknown>;

  constructor(opts: { connectionString?: string; endpoint?: string; credential?: TokenCredential }) {
    const make = (name: string) =>
      opts.connectionString ? TableClient.fromConnectionString(opts.connectionString, name) : new TableClient(opts.endpoint!, name, opts.credential!);
    this.activity = make('IdentityHubActivity');
    this.deletions = make('IdentityHubDeletion');
  }

  private init() {
    this.ready ??= Promise.all([this.activity.createTable(), this.deletions.createTable()]);
    return this.ready;
  }

  async addActivity(e: AuditEvent) {
    await this.init();
    const inverted = String(9999999999999 - Date.parse(e.timestamp)).padStart(13, '0');
    await this.activity.createEntity({ partitionKey: e.userObjectId, rowKey: `${inverted}-${e.id}`, json: JSON.stringify(e) });
  }
  async listActivity(oid: string, limit: number) {
    await this.init();
    const out: AuditEvent[] = [];
    for await (const row of this.activity.listEntities<{ json: string }>({ queryOptions: { filter: odata`PartitionKey eq ${oid}` } })) {
      out.push(JSON.parse(row.json));
      if (out.length >= limit) break;
    }
    return out;
  }
  async getDeletion(oid: string) {
    await this.init();
    try {
      const row = await this.deletions.getEntity<{ json: string }>(oid, 'request');
      return JSON.parse(row.json) as DeletionRequest;
    } catch (e) {
      if ((e as { statusCode?: number }).statusCode === 404) return null;
      throw e;
    }
  }
  async putDeletion(r: DeletionRequest) {
    await this.init();
    await this.deletions.upsertEntity({ partitionKey: r.userObjectId, rowKey: 'request', json: JSON.stringify(r) }, 'Replace');
  }
}
