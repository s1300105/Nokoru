import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { t } from "./i18n.js";

/**
 * データベースの土台。
 *   本番：Postgres（Supabase）。DATABASE_URL があればそこにつなぐ
 *   手元・試験：PGlite（Postgres をこのプロセスの中で動かすもの）。DATABASE_URL がなければこれを使う
 *
 * データは「スキーマ」で分ける（前は人ごと・プロジェクトごとの別ファイルだった）。
 *   m_<メンバー> … 1人の個人のデータ　p_<番号> … 1つのプロジェクトのデータ　core … ログインとプロジェクトの一覧
 * SQL の表の名前は、FROM・JOIN・INTO・UPDATE・TABLE・REFERENCES の後ろにあれば、この土台がスキーマを付ける。
 * 付け損ねた表は public にないのでエラーになり、ほかの人のデータを読むことはない。
 */

type Row = Record<string, any>;
interface Res {
  rows: Row[];
  rowCount: number;
}
interface Conn {
  query(sql: string, params: unknown[]): Promise<Res>;
  exec(sql: string): Promise<void>;
}
export interface Backend extends Conn {
  readonly kind: "pg" | "pglite";
  tx<T>(fn: (c: Conn) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Uint8Array（PGlite の bytea）を Buffer にそろえる */
const fix = (rows: Row[]) => {
  for (const r of rows)
    for (const k in r) {
      const v = r[k];
      if (v instanceof Uint8Array && !Buffer.isBuffer(v)) r[k] = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    }
  return rows;
};

/**
 * 暗号化のしかた。URL に sslmode などがあればそれに従う（pg が読む）。
 * なければ、手元のサーバー以外は必ず暗号化し、DATABASE_CA（Supabase の画面で取れる CA 証明書の中身）があれば相手も確かめる（verify-full）。
 */
function sslFor(url: string): false | { ca?: string; rejectUnauthorized: boolean } | undefined {
  if (/[?&](sslmode|ssl)=/.test(url)) return undefined;
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  })();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") return false;
  const ca = process.env.DATABASE_CA?.replace(/\\n/g, "\n").trim();
  return ca ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: false };
}

/** 本番：Postgres（Supabase の transaction pooler を想定。名前つきの prepared statement は使わない） */
export async function pgBackend(url: string): Promise<Backend> {
  const { default: pg } = await import("pg");
  // bigint（COUNT など）と numeric を数にする
  pg.types.setTypeParser(20, (v: string) => Number(v));
  pg.types.setTypeParser(1700, (v: string) => Number(v));
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.DB_POOL_MAX ?? 5), ssl: sslFor(url) });
  const wrap = (c: { query: (s: string, p?: unknown[]) => Promise<{ rows: Row[]; rowCount: number | null }> }): Conn => ({
    query: async (s, p) => {
      const r = await c.query(s, p);
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
    exec: async (s) => void (await c.query(s)),
  });
  const base = wrap(pool);
  return {
    kind: "pg",
    ...base,
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const out = await fn(wrap(c));
        await c.query("COMMIT");
        return out;
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}

/** 手元・試験：PGlite。dir がなければメモリの中だけ */
export async function pgliteBackend(dir?: string): Promise<Backend> {
  const { PGlite } = await import("@electric-sql/pglite");
  if (dir) mkdirSync(dir, { recursive: true });
  const db = new PGlite(dir, { parsers: { 20: (v: string) => Number(v), 1700: (v: string) => Number(v) } });
  const wrap = (c: { query: (s: string, p?: unknown[]) => Promise<{ rows: Row[]; affectedRows?: number }>; exec: (s: string) => Promise<unknown> }): Conn => ({
    query: async (s, p) => {
      const r = await c.query(s, p);
      return { rows: fix(r.rows), rowCount: r.affectedRows ?? r.rows.length };
    },
    exec: async (s) => void (await c.exec(s)),
  });
  return {
    kind: "pglite",
    ...wrap(db),
    tx: (fn) => db.transaction((t) => fn(wrap(t))),
    close: () => db.close(),
  };
}

/** 環境変数で選ぶ：DATABASE_URL があれば Postgres、なければ dir の PGlite */
export const backendFrom = (url: string, dir: string) => (url ? pgBackend(url) : pgliteBackend(dir));

/** トランザクションの中なら、そのつなぎを使う */
const inTx = new AsyncLocalStorage<{ b: Backend; c: Conn }>();

const ROLLBACK = Symbol("rollback");
/**
 * fn の中の書き込みを、終わったあとにすべて取り消す（ログインせずに見るお試しで、見るだけにするため）。
 * 中で使うスキーマは、先に作っておくこと（ここで作ると、取り消されたのに作ったと覚えてしまう）。
 */
export async function rolledBack<T>(backend: Backend, fn: () => Promise<T>): Promise<T> {
  let out: T | undefined;
  try {
    await backend.tx(async (c) => {
      out = await inTx.run({ b: backend, c }, fn);
      throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
  return out as T;
}

/* ───────── SQL の書き換え（SQLite の書き方 → Postgres） ───────── */

const KEYWORDS = /\b(FROM|JOIN|INTO|UPDATE|TABLE|REFERENCES)(\s+)([a-z_][a-z0-9_]*)\b/gi;

function translate(sql: string, schema: string, tables: Set<string>, idTables: Set<string>): string {
  let s = sql.replace(KEYWORDS, (m, kw: string, sp: string, name: string) => (tables.has(name) ? `${kw}${sp}"${schema}".${name}` : m));
  // 索引：CREATE INDEX … ON 表(列)
  s = s.replace(/\b(ON)(\s+)([a-z_][a-z0-9_]*)(\s*\()/gi, (m, kw: string, sp: string, name: string, p: string) => (tables.has(name) ? `${kw}${sp}"${schema}".${name}${p}` : m));
  // ? → $1, $2 …（'…' の中は変えない）
  let n = 0;
  let out = "";
  let quote = false;
  for (const ch of s) {
    if (ch === "'") quote = !quote;
    out += !quote && ch === "?" ? `$${++n}` : ch;
  }
  s = out;
  // SQLite の LIKE は英字の大文字・小文字を区別しない
  s = s.replace(/\bLIKE\b/g, "ILIKE");
  // INSERT OR IGNORE → ON CONFLICT DO NOTHING
  if (/^\s*INSERT\s+OR\s+IGNORE\b/i.test(s)) s = s.replace(/^\s*INSERT\s+OR\s+IGNORE\b/i, "INSERT") + " ON CONFLICT DO NOTHING";
  // 足した行の番号を返す
  const ins = /^\s*INSERT\s+INTO\s+"[^"]+"\.([a-z_]+)/i.exec(s);
  if (ins && idTables.has(ins[1]!) && !/\bRETURNING\b/i.test(s)) s += " RETURNING id";
  return s;
}

export interface Stmt {
  get<T = Row>(...params: unknown[]): Promise<T | undefined>;
  all<T = Row>(...params: unknown[]): Promise<T[]>;
  run(...params: unknown[]): Promise<{ changes: number; lastInsertRowid: number | undefined }>;
}

/** スキーマの種類：表の名前と、作る SQL（版ごと。足すときは末尾に） */
export interface SchemaKind {
  tables: string[];
  /** id の列を持つ表（INSERT で番号を返す） */
  idTables: string[];
  migrations: string[];
}

/** スキーマごとの準備（データベースごとに覚える） */
const readyOf = new WeakMap<Backend, Map<string, Promise<void>>>();

/** 1つのスキーマ（1人の個人のデータ、1つのプロジェクト、など） */
export class DB {
  private readonly tables: Set<string>;
  private readonly idTables: Set<string>;
  private readonly cache = new Map<string, string>();

  constructor(
    readonly backend: Backend,
    readonly schema: string,
    private readonly kind: SchemaKind,
  ) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema)) throw new Error(t("スキーマの名前が正しくありません: {0}", schema));
    this.tables = new Set(kind.tables);
    this.idTables = new Set(kind.idTables);
  }

  private conn(): Conn {
    const t = inTx.getStore();
    return t && t.b === this.backend ? t.c : this.backend;
  }

  private sql(s: string): string {
    let t = this.cache.get(s);
    if (t === undefined) this.cache.set(s, (t = translate(s, this.schema, this.tables, this.idTables)));
    return t;
  }

  /** 初めて使うときに、スキーマを作り、足りない版を当てる */
  ready(): Promise<void> {
    let ready = readyOf.get(this.backend);
    if (!ready) readyOf.set(this.backend, (ready = new Map()));
    const key = this.schema;
    let p = ready.get(key);
    if (!p) {
      p = this.migrate();
      ready.set(key, p);
      p.catch(() => ready.delete(key));
    }
    return p;
  }

  private async migrate(): Promise<void> {
    const q = `"${this.schema}"`;
    const apply = async (c: Conn) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [this.schema]);
      await c.exec(`CREATE SCHEMA IF NOT EXISTS ${q}; CREATE TABLE IF NOT EXISTS ${q}._meta (version INTEGER NOT NULL)`);
      const v = (await c.query(`SELECT version FROM ${q}._meta`, [])).rows[0]?.version as number | undefined;
      if (v === undefined) await c.query(`INSERT INTO ${q}._meta(version) VALUES (0)`, []);
      for (let i = v ?? 0; i < this.kind.migrations.length; i++) {
        await c.exec(this.sql(this.kind.migrations[i]!));
        await c.query(`UPDATE ${q}._meta SET version = $1`, [i + 1]);
      }
    };
    const t = inTx.getStore();
    if (t && t.b === this.backend) await apply(t.c);
    else await this.backend.tx(apply);
  }

  private async q(s: string, params: unknown[]): Promise<Res> {
    await this.ready();
    return this.conn().query(this.sql(s), params.map((p) => (p === undefined ? null : typeof p === "boolean" ? Number(p) : p)));
  }

  prepare(s: string): Stmt {
    return {
      get: async <T>(...p: unknown[]) => (await this.q(s, p)).rows[0] as T | undefined,
      all: async <T>(...p: unknown[]) => (await this.q(s, p)).rows as T[],
      run: async (...p: unknown[]) => {
        const r = await this.q(s, p);
        return { changes: r.rowCount, lastInsertRowid: r.rows[0]?.id as number | undefined };
      },
    };
  }

  /** SQL をいくつかまとめて流す（引数なし） */
  async exec(s: string): Promise<void> {
    await this.ready();
    await this.conn().exec(this.sql(s));
  }

  /** まとめて行う（途中で失敗したら全部取り消す）。中の処理は、どの DB を使っても同じつなぎを使う */
  async tx<T>(fn: () => Promise<T>): Promise<T> {
    await this.ready();
    if (inTx.getStore()?.b === this.backend) return fn();
    return this.backend.tx((c) => inTx.run({ b: this.backend, c }, fn));
  }
}
