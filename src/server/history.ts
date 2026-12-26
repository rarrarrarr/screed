import { Database } from "bun:sqlite";
import type { PcSample } from "../types";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const KEEP_DAYS = 7;

/** Opens the file, or creates it. ":memory:" keeps everything in memory, for tests. */
export function openHistory(file: string) {
  const db = new Database(file, { create: true, strict: true });
  // These let a second copy of the server use the same file.
  db.run("PRAGMA busy_timeout = 1000");
  db.run("PRAGMA journal_mode = WAL");
  // Fewer waits for the disk. A power cut can lose the last few readings.
  db.run("PRAGMA synchronous = NORMAL");
  db.run(`
    CREATE TABLE IF NOT EXISTS pc (
      minute INTEGER PRIMARY KEY, -- minutes since 1970
      cpu REAL NOT NULL,          -- percent, averaged over the minute
      ram REAL NOT NULL,          -- the same
      samples INTEGER NOT NULL    -- how many readings are in the averages
    ) STRICT
  `);

  const add = db.query(`
    INSERT INTO pc VALUES ($minute, $cpu, $ram, 1)
    ON CONFLICT (minute) DO UPDATE SET
      cpu = (cpu * samples + excluded.cpu) / (samples + 1),
      ram = (ram * samples + excluded.ram) / (samples + 1),
      samples = samples + 1
  `);
  const prune = db.query("DELETE FROM pc WHERE minute < $before");
  const recent = db.query<PcSample, { since: number }>(`
    SELECT minute / 10 * 10 * 60000 AS time, round(avg(cpu), 1) AS cpu, round(avg(ram), 1) AS ram
    FROM pc WHERE minute >= $since GROUP BY minute / 10 ORDER BY time
  `);

  return {
    /** Adds one reading, and forgets what's more than 7 days old. */
    save(now: number, cpu: number, ram: number) {
      add.run({ minute: Math.floor(now / MINUTE), cpu, ram });
      prune.run({ before: Math.floor((now - KEEP_DAYS * DAY) / MINUTE) });
    },
    /** One average per 10 minutes, oldest first. Times with no readings are left out. */
    last24Hours: (now: number) =>
      recent.all({ since: Math.floor((now - DAY) / MINUTE) }),
    close: () => db.close(),
  };
}
