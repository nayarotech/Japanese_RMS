/**
 * Platform administration CLI entry point.
 *   Development: pnpm --filter @restaurant-platform/api platform <command> [...]
 *   Deployed:    node dist/cli/platform-admin.js <command> [...]   (one-off task in the API image)
 * See docs/production-implementation/phase-2a-platform-foundation.md (CLI operation) and `help`.
 */
import { createInterface } from "node:readline";
import { loadConfig } from "@restaurant-platform/config";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import { createDb, createPool } from "../infrastructure/database/db.js";
import { assertMigrationEnvironment } from "../infrastructure/database/environment-guard.js";
import type { Database } from "../infrastructure/database/schema.js";
import {
  DEFAULT_RATE_LIMITS,
  createMemoryRateLimiters,
} from "../infrastructure/security/rate-limit.js";
import type { PlatformDeps } from "../modules/platform-admin/application/auth.js";
import { type CliEnv, type CliIO, runPlatformCli } from "../modules/platform-admin/cli/commands.js";
import { SecretBox } from "../modules/platform-admin/security/secrets.js";

function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  process.stdout.write(question);
  return new Promise((resolve) => {
    rl.once("line", (line) => {
      rl.close();
      resolve(line);
    });
  });
}

/** Reads a line without echoing it (raw mode). Falls back to a plain line read when stdin is not a terminal. */
function askSecret(question: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return ask(question);
  process.stdout.write(question);
  return new Promise((resolve, reject) => {
    let buf = "";
    const cleanup = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
    };
    const onData = (data: Buffer) => {
      for (const ch of data.toString("utf8")) {
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stdout.write("\n");
          resolve(buf);
          return;
        }
        if (ch === "\u0003") {
          cleanup();
          reject(new Error("cancelled"));
          return;
        }
        if (ch === "\u007f" || ch === "\b") buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

const io: CliIO = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  ask,
  askSecret,
  isTTY: process.stdout.isTTY,
};

const config = loadConfig(process.env);
const closers: (() => Promise<void>)[] = [];

const env: CliEnv = {
  config,
  migratorDb: () => {
    const { ssl } = assertMigrationEnvironment(process.env);
    const user = process.env["DATABASE_MIGRATOR_USER"];
    const password = process.env["DATABASE_MIGRATOR_PASSWORD"];
    if (!user || !password)
      throw new Error("DATABASE_MIGRATOR_USER and DATABASE_MIGRATOR_PASSWORD are required");
    const db = new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: new pg.Pool({
          host: config.POSTGRES_HOST,
          port: config.POSTGRES_PORT,
          database: config.POSTGRES_DB,
          user,
          password,
          max: 1,
          ssl: ssl ? { rejectUnauthorized: true } : false,
        }),
      }),
    });
    closers.push(() => db.destroy());
    return db;
  },
  platformDeps: (): PlatformDeps => {
    if (!config.DATABASE_PLATFORM_PASSWORD || !config.PLATFORM_MFA_KEY)
      throw new Error("DATABASE_PLATFORM_PASSWORD and PLATFORM_MFA_KEY are required");
    const db = createDb(
      createPool(config, {
        user: config.DATABASE_PLATFORM_USER,
        password: config.DATABASE_PLATFORM_PASSWORD,
        max: 2,
      }),
    );
    closers.push(() => db.destroy());
    return {
      config,
      platform: { db, secrets: new SecretBox(config.PLATFORM_MFA_KEY) },
      limits: createMemoryRateLimiters(DEFAULT_RATE_LIMITS),
    };
  },
};

let code = 1;
try {
  code = await runPlatformCli(process.argv.slice(2), io, env);
} catch (err) {
  io.err(`Error: ${err instanceof Error ? err.message : "unexpected failure"}`);
} finally {
  await Promise.allSettled(closers.map((c) => c()));
}
process.exit(code);
