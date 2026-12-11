import pg from 'pg';
import ca from './supabase-ca.mjs';

const { Pool } = pg;

export class CounterofferPostgresStore {
  constructor(connectionString) {
    this.pool = new Pool({
      connectionString,
      ssl: { ca, rejectUnauthorized: true },
      max: 2,
      connectionTimeoutMillis: 3500,
      statement_timeout: 4000,
      idleTimeoutMillis: 10000,
      allowExitOnIdle: true,
    });
    this.pool.on('error', () => console.error('Counteroffer idle database connection closed.'));
  }

  async getRoom(id) {
    const { rows } = await this.pool.query(
      'select id, state, revision from public.codex_rooms where id = $1', [id],
    );
    return rows[0] ?? null;
  }

  async showcaseRooms() {
    const { rows } = await this.pool.query(
      `select id, state from public.codex_rooms
       where state @> '{"practice":true,"showcase":true,"phase":"accepted","liveSeller":null,"winner":{"isDemo":true}}'::jsonb
       order by created_at desc limit 8`,
    );
    return rows;
  }

  async createRoom(id, state) {
    const { rows } = await this.pool.query(
      'insert into public.codex_rooms (id, state) values ($1, $2) returning id, state, revision',
      [id, state],
    );
    return rows[0];
  }

  async compareAndSwapRoom(id, expectedRevision, state) {
    const { rows } = await this.pool.query(
      'update public.codex_rooms set state = $3, revision = revision + 1 where id = $1 and revision = $2 returning id, state, revision',
      [id, expectedRevision, state],
    );
    return rows[0] ?? null;
  }

  async claimNegotiation(id, expectedRevision, state) {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query('select pg_advisory_xact_lock(1490589027, 721)');
      const { rows: [usage] } = await client.query(
        `select count(*)::integer as daily,
          count(*) filter (where state->>'aiStartedAt' >= $1)::integer as recent
         from public.codex_rooms where state->>'aiStartedAt' >= $2`,
        [new Date(Date.parse(state.aiStartedAt) - 600_000).toISOString(),
          new Date(Date.parse(state.aiStartedAt) - 86_400_000).toISOString()],
      );
      if (usage.recent >= 20 || usage.daily >= 120) {
        await client.query('commit');
        return { limited: true };
      }
      const { rows } = await client.query(
        'update public.codex_rooms set state = $3, revision = revision + 1 where id = $1 and revision = $2 returning id, state, revision',
        [id, expectedRevision, state],
      );
      await client.query('commit');
      return { row: rows[0] ?? null };
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async touchViewer(roomId, viewerId, lastSeen) {
    await this.pool.query(
      'insert into public.codex_room_visitors (room_id, viewer_id, last_seen) values ($1, $2, $3) on conflict (room_id, viewer_id) do update set last_seen = excluded.last_seen',
      [roomId, viewerId, lastSeen],
    );
  }

  async removeStaleViewers(roomId, cutoff) {
    await this.pool.query(
      'delete from public.codex_room_visitors where room_id = $1 and last_seen < $2',
      [roomId, cutoff],
    );
  }

  async countActiveViewers(roomId, cutoff) {
    const { rows } = await this.pool.query(
      'select count(*)::integer as active from public.codex_room_visitors where room_id = $1 and last_seen >= $2',
      [roomId, cutoff],
    );
    return rows[0].active;
  }

  async todaySavings() {
    const now = Date.now();
    if (this.savingsCache && now < this.savingsCache.expires) return this.savingsCache.amount;
    const { rows } = await this.pool.query(
      `select coalesce(sum((state->'liveSeller'->>'ask')::integer - (state->'winner'->>'amount')::integer), 0)::float8 as amount
       from public.codex_rooms
       where state->>'phase' = 'accepted'
         and (state->>'practice')::boolean = false
         and (state->'winner'->>'isDemo')::boolean = false
         and (state->>'acceptedAt')::timestamptz >= date_trunc('day', now(), 'America/Los_Angeles')`,
    );
    this.savingsCache = { amount: rows[0].amount, expires: now + 5000 };
    return this.savingsCache.amount;
  }
}
