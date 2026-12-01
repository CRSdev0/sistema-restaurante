import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export type Param = string | number | bigint | null;

const MIGRATIONS_DIR = new URL('./migrations/', import.meta.url);

export class Db {
  raw: DatabaseSync;
  readonly path: string;
  #depth = 0;

  constructor(path: string) {
    this.path = path;
    this.raw = new DatabaseSync(path);
    this.raw.exec('PRAGMA foreign_keys = ON');
    this.raw.exec('PRAGMA busy_timeout = 5000');
    if (path !== ':memory:') this.raw.exec('PRAGMA journal_mode = WAL');
    // FULL: una recepción confirmada al mesero ya está en disco, no solo en memoria.
    this.raw.exec('PRAGMA synchronous = FULL');
    this.#migrate();
  }

  get<T = any>(sql: string, ...params: Param[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as T | undefined;
  }

  all<T = any>(sql: string, ...params: Param[]): T[] {
    return this.raw.prepare(sql).all(...params) as T[];
  }

  /** Ejecuta la sentencia y devuelve el id de la fila insertada. */
  run(sql: string, ...params: Param[]): number {
    return Number(this.raw.prepare(sql).run(...params).lastInsertRowid);
  }

  /** Transacción síncrona; las anidadas se integran en la exterior. */
  tx<T>(fn: () => T): T {
    if (this.#depth > 0) return fn();
    this.raw.exec('BEGIN IMMEDIATE');
    this.#depth++;
    try {
      const result = fn();
      this.raw.exec('COMMIT');
      return result;
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    } finally {
      this.#depth--;
    }
  }

  close(): void {
    this.raw.close();
  }

  #migrate(): void {
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    const current = this.get<{ user_version: number }>('PRAGMA user_version')!.user_version;
    files.slice(current).forEach((file, index) => {
      const sql = readFileSync(new URL(file, MIGRATIONS_DIR), 'utf8');
      this.tx(() => {
        this.raw.exec(sql);
        this.raw.exec(`PRAGMA user_version = ${current + index + 1}`);
      });
    });
  }
}

export const nowIso = (): string => new Date().toISOString();
