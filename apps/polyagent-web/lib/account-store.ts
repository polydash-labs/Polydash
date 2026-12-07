/**
 * Account and ciphertext storage.
 *
 * The memory store is for tests and for `next dev` before a database is set.
 * It lives in one process. Production on Vercel needs POLYAGENT_DATABASE_URL
 * or DATABASE_URL (Neon is the recommended Postgres). The server never decrypts.
 */

export interface AccountUser {
  id: string;
  email: string;
  syncSalt: string;
  createdAt: number;
}

export interface CipherRow {
  collection: string;
  id: string;
  nonce: string;
  ciphertext: string;
  updatedAt: number;
}

export interface AccountStore {
  putUser(user: AccountUser): Promise<void>;
  getUserByEmail(email: string): Promise<AccountUser | null>;
  getUserById(id: string): Promise<AccountUser | null>;
  putCode(row: { hash: string; email: string; expiresAt: number }): Promise<void>;
  takeCode(hash: string, now: number): Promise<{ email: string } | null>;
  putSession(row: { hash: string; userId: string; expiresAt: number }): Promise<void>;
  getSession(hash: string, now: number): Promise<{ userId: string; email: string; syncSalt: string } | null>;
  deleteSession(hash: string): Promise<void>;
  putOauthState(row: { hash: string; expiresAt: number }): Promise<void>;
  takeOauthState(hash: string, now: number): Promise<boolean>;
  putBlob(userId: string, row: CipherRow): Promise<void>;
  listBlobs(userId: string, since: number): Promise<CipherRow[]>;
  deleteCollection(userId: string, collection: string): Promise<void>;
}

export class MemoryAccountStore implements AccountStore {
  users = new Map<string, AccountUser>();
  codes = new Map<string, { email: string; expiresAt: number }>();
  sessions = new Map<string, { userId: string; expiresAt: number }>();
  states = new Map<string, { expiresAt: number }>();
  blobs = new Map<string, CipherRow & { userId: string }>();

  async putUser(user: AccountUser): Promise<void> {
    this.users.set(user.email, user);
  }

  async getUserByEmail(email: string): Promise<AccountUser | null> {
    return this.users.get(email) ?? null;
  }

  async getUserById(id: string): Promise<AccountUser | null> {
    for (const user of this.users.values()) if (user.id === id) return user;
    return null;
  }

  async putCode(row: { hash: string; email: string; expiresAt: number }): Promise<void> {
    this.codes.set(row.hash, { email: row.email, expiresAt: row.expiresAt });
  }

  async takeCode(hash: string, now: number): Promise<{ email: string } | null> {
    const row = this.codes.get(hash);
    this.codes.delete(hash);
    if (!row || row.expiresAt <= now) return null;
    return { email: row.email };
  }

  async putSession(row: { hash: string; userId: string; expiresAt: number }): Promise<void> {
    this.sessions.set(row.hash, { userId: row.userId, expiresAt: row.expiresAt });
  }

  async getSession(hash: string, now: number): Promise<{ userId: string; email: string; syncSalt: string } | null> {
    const row = this.sessions.get(hash);
    if (!row || row.expiresAt <= now) return null;
    const user = await this.getUserById(row.userId);
    if (!user) return null;
    return { userId: user.id, email: user.email, syncSalt: user.syncSalt };
  }

  async deleteSession(hash: string): Promise<void> {
    this.sessions.delete(hash);
  }

  async putOauthState(row: { hash: string; expiresAt: number }): Promise<void> {
    this.states.set(row.hash, { expiresAt: row.expiresAt });
  }

  async takeOauthState(hash: string, now: number): Promise<boolean> {
    const row = this.states.get(hash);
    this.states.delete(hash);
    return Boolean(row && row.expiresAt > now);
  }

  async putBlob(userId: string, row: CipherRow): Promise<void> {
    const key = `${userId}\n${row.collection}\n${row.id}`;
    const current = this.blobs.get(key);
    if (current && current.updatedAt > row.updatedAt) return;
    this.blobs.set(key, { ...row, userId });
  }

  async listBlobs(userId: string, since: number): Promise<CipherRow[]> {
    return [...this.blobs.values()]
      .filter((row) => row.userId === userId && row.updatedAt > since)
      .map(({ userId: _userId, ...row }) => row);
  }

  async deleteCollection(userId: string, collection: string): Promise<void> {
    for (const [key, row] of this.blobs) {
      if (row.userId === userId && row.collection === collection) this.blobs.delete(key);
    }
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS polyagent_users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  sync_salt TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS polyagent_codes (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS polyagent_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS polyagent_oauth_states (
  state_hash TEXT PRIMARY KEY,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS polyagent_blobs (
  user_id TEXT NOT NULL,
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, collection, id)
);
`;

export async function createPostgresStore(databaseUrl: string): Promise<AccountStore> {
  const postgres = (await import("postgres")).default;
  const sql = postgres(databaseUrl, {
    max: 1,
    ssl: databaseUrl.includes("localhost") ? false : "require",
    idle_timeout: 20,
  });
  await sql.unsafe(SCHEMA);
  return {
    async putUser(user) {
      await sql`
        INSERT INTO polyagent_users (id, email, sync_salt, created_at)
        VALUES (${user.id}, ${user.email}, ${user.syncSalt}, ${user.createdAt})
        ON CONFLICT (email) DO NOTHING
      `;
    },
    async getUserByEmail(email) {
      const rows = await sql<AccountUser[]>`
        SELECT id, email, sync_salt AS "syncSalt", created_at AS "createdAt"
        FROM polyagent_users WHERE email = ${email}
      `;
      return rows[0] ?? null;
    },
    async getUserById(id) {
      const rows = await sql<AccountUser[]>`
        SELECT id, email, sync_salt AS "syncSalt", created_at AS "createdAt"
        FROM polyagent_users WHERE id = ${id}
      `;
      return rows[0] ?? null;
    },
    async putCode(row) {
      await sql`
        INSERT INTO polyagent_codes (token_hash, email, expires_at)
        VALUES (${row.hash}, ${row.email}, ${row.expiresAt})
        ON CONFLICT (token_hash) DO UPDATE SET email = EXCLUDED.email, expires_at = EXCLUDED.expires_at
      `;
    },
    async takeCode(hash, now) {
      const rows = await sql<Array<{ email: string; expiresAt: number }>>`
        DELETE FROM polyagent_codes WHERE token_hash = ${hash}
        RETURNING email, expires_at AS "expiresAt"
      `;
      const row = rows[0];
      if (!row || Number(row.expiresAt) <= now) return null;
      return { email: row.email };
    },
    async putSession(row) {
      await sql`
        INSERT INTO polyagent_sessions (token_hash, user_id, expires_at)
        VALUES (${row.hash}, ${row.userId}, ${row.expiresAt})
        ON CONFLICT (token_hash) DO UPDATE SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at
      `;
    },
    async getSession(hash, now) {
      const rows = await sql<Array<{ userId: string; email: string; syncSalt: string; expiresAt: number }>>`
        SELECT s.user_id AS "userId", u.email, u.sync_salt AS "syncSalt", s.expires_at AS "expiresAt"
        FROM polyagent_sessions s JOIN polyagent_users u ON u.id = s.user_id
        WHERE s.token_hash = ${hash}
      `;
      const row = rows[0];
      if (!row || Number(row.expiresAt) <= now) return null;
      return { userId: row.userId, email: row.email, syncSalt: row.syncSalt };
    },
    async deleteSession(hash) {
      await sql`DELETE FROM polyagent_sessions WHERE token_hash = ${hash}`;
    },
    async putOauthState(row) {
      await sql`
        INSERT INTO polyagent_oauth_states (state_hash, expires_at)
        VALUES (${row.hash}, ${row.expiresAt})
        ON CONFLICT (state_hash) DO UPDATE SET expires_at = EXCLUDED.expires_at
      `;
    },
    async takeOauthState(hash, now) {
      const rows = await sql<Array<{ expiresAt: number }>>`
        DELETE FROM polyagent_oauth_states WHERE state_hash = ${hash}
        RETURNING expires_at AS "expiresAt"
      `;
      return Boolean(rows[0] && Number(rows[0].expiresAt) > now);
    },
    async putBlob(userId, row) {
      await sql`
        INSERT INTO polyagent_blobs (user_id, collection, id, nonce, ciphertext, updated_at)
        VALUES (${userId}, ${row.collection}, ${row.id}, ${row.nonce}, ${row.ciphertext}, ${row.updatedAt})
        ON CONFLICT (user_id, collection, id) DO UPDATE
          SET nonce = EXCLUDED.nonce, ciphertext = EXCLUDED.ciphertext, updated_at = EXCLUDED.updated_at
          WHERE polyagent_blobs.updated_at <= EXCLUDED.updated_at
      `;
    },
    async listBlobs(userId, since) {
      return sql<CipherRow[]>`
        SELECT collection, id, nonce, ciphertext, updated_at AS "updatedAt"
        FROM polyagent_blobs WHERE user_id = ${userId} AND updated_at > ${since}
      `;
    },
    async deleteCollection(userId, collection) {
      await sql`DELETE FROM polyagent_blobs WHERE user_id = ${userId} AND collection = ${collection}`;
    },
  };
}

let singleton: AccountStore | null = null;

export async function getAccountStore(): Promise<AccountStore> {
  if (singleton) return singleton;
  const url = process.env.POLYAGENT_DATABASE_URL || process.env.DATABASE_URL || "";
  singleton = url ? await createPostgresStore(url) : new MemoryAccountStore();
  return singleton;
}
