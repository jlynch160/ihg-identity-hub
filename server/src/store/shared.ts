import { TableClient, odata } from '@azure/data-tables';
import type { TokenCredential } from '@azure/identity';
import type { Transaction, TransactionStore } from '../oidc.js';
import { now, sha256, type Session, type SessionBackend } from '../session.js';

/** The part of a table client this file uses. Tests supply an in-memory one. */
export interface TableLike {
  createTable(): Promise<unknown>;
  upsertEntity(entity: Record<string, unknown>, mode: 'Replace'): Promise<unknown>;
  getEntity(partitionKey: string, rowKey: string): Promise<Record<string, unknown>>;
  deleteEntity(partitionKey: string, rowKey: string): Promise<unknown>;
  listEntities(options: { queryOptions: { filter: string } }): AsyncIterable<Record<string, unknown>>;
}

const SESSIONS = 'session';
const SIGNINS = 'signin';
const notFound = (e: unknown) => (e as { statusCode?: number }).statusCode === 404;

/**
 * Sessions and sign-ins in progress, in Azure Table Storage, so any copy of the back end can serve
 * any request.
 *
 * Rows are keyed by the SHA-256 hash of the session id (or of the sign-in state value), and the id
 * itself is never written. Someone who can read the table therefore cannot lift a session id out of
 * it and present it as a cookie. The table does hold the CSRF token and, for up to ten minutes, the
 * PKCE verifier of a sign-in in progress, so access to it must stay restricted to the back end.
 */
export class TableSharedState implements SessionBackend, TransactionStore {
  private ready?: Promise<unknown>;

  constructor(private table: TableLike) {}

  private init() {
    this.ready ??= this.table.createTable();
    return this.ready;
  }

  // ---------- sessions ----------

  async load(id: string): Promise<Session | undefined> {
    await this.init();
    try {
      const row = await this.table.getEntity(SESSIONS, sha256(id));
      return { ...(JSON.parse(String(row.json)) as Omit<Session, 'id'>), id };
    } catch (e) {
      if (notFound(e)) return undefined;
      throw e;
    }
  }

  async save(s: Session): Promise<void> {
    await this.init();
    const { id, ...rest } = s;
    await this.table.upsertEntity({ partitionKey: SESSIONS, rowKey: sha256(id), oid: s.oid, lastSeen: s.lastSeen, json: JSON.stringify(rest) }, 'Replace');
  }

  async remove(id: string): Promise<void> {
    await this.init();
    await this.table.deleteEntity(SESSIONS, sha256(id)).catch((e) => {
      if (!notFound(e)) throw e;
    });
  }

  async removeForUser(oid: string): Promise<void> {
    await this.init();
    const filter = odata`PartitionKey eq ${SESSIONS} and oid eq ${oid}`;
    for await (const row of this.table.listEntities({ queryOptions: { filter } })) {
      if (row.partitionKey !== SESSIONS || row.oid !== oid) continue;
      await this.table.deleteEntity(SESSIONS, String(row.rowKey)).catch((e) => {
        if (!notFound(e)) throw e;
      });
    }
  }

  /** Removes sessions not used since `lastSeenBefore` and sign-ins that have expired. */
  async purge(lastSeenBefore: number): Promise<void> {
    await this.init();
    const t = now();
    const filter = odata`(PartitionKey eq ${SESSIONS} and lastSeen lt ${lastSeenBefore}) or (PartitionKey eq ${SIGNINS} and expires lt ${t})`;
    for await (const row of this.table.listEntities({ queryOptions: { filter } })) {
      const stale = (row.partitionKey === SESSIONS && Number(row.lastSeen) < lastSeenBefore) || (row.partitionKey === SIGNINS && Number(row.expires) < t);
      if (stale) await this.table.deleteEntity(String(row.partitionKey), String(row.rowKey)).catch(() => undefined);
    }
  }

  // ---------- sign-ins in progress ----------

  async put(tx: Transaction): Promise<void> {
    await this.init();
    const { state, ...rest } = tx;
    await this.table.upsertEntity({ partitionKey: SIGNINS, rowKey: sha256(state), expires: tx.expires, json: JSON.stringify(rest) }, 'Replace');
  }

  /** Hands a sign-in out once. If two copies race for the same one, only the copy whose delete succeeds gets it. */
  async take(state: string): Promise<Transaction | undefined> {
    await this.init();
    const key = sha256(state);
    try {
      const row = await this.table.getEntity(SIGNINS, key);
      await this.table.deleteEntity(SIGNINS, key);
      return { ...(JSON.parse(String(row.json)) as Omit<Transaction, 'state'>), state };
    } catch (e) {
      if (notFound(e)) return undefined;
      throw e;
    }
  }
}

export function sharedStateFor(opts: { connectionString?: string; endpoint?: string; credential?: TokenCredential }): TableSharedState {
  const name = 'IdentityHubSessions';
  const client = opts.connectionString ? TableClient.fromConnectionString(opts.connectionString, name) : new TableClient(opts.endpoint!, name, opts.credential!);
  return new TableSharedState({
    // createTable resolves quietly when the table already exists.
    createTable: () => client.createTable(),
    upsertEntity: (entity, mode) => client.upsertEntity(entity as { partitionKey: string; rowKey: string }, mode),
    getEntity: (pk, rk) => client.getEntity(pk, rk),
    deleteEntity: (pk, rk) => client.deleteEntity(pk, rk),
    listEntities: (options) => client.listEntities(options),
  });
}
