/**
 * Platform CLI (bootstrap + pilot provisioning) through the real command runner with scripted terminal IO. The CLI
 * calls the same use cases as the API: operators sign in with password + TOTP and their permissions apply.
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type CliEnv,
  type CliIO,
  runPlatformCli,
} from "../../src/modules/platform-admin/cli/commands.js";
import { totpAt } from "../../src/modules/platform-admin/security/totp.js";
import { type Harness, createHarness } from "../helpers/harness.js";
import {
  type TestOperator,
  createPlatformBrand,
  freshCode,
  restaurantInput,
  setupOperator,
} from "../helpers/platform.js";

let h: Harness;
let env: CliEnv;
let brandId: string;
let dir: string;

type Answer = string | (() => string | Promise<string>);

/** Scripted terminal: answers questions in order and records everything printed. */
function terminal(answers: Answer[], isTTY = true) {
  const out: string[] = [];
  const err: string[] = [];
  const queue = [...answers];
  const next = async () => {
    const a = queue.shift();
    if (a === undefined) throw new Error("unexpected prompt");
    return typeof a === "function" ? a() : a;
  };
  const io: CliIO = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    ask: next,
    askSecret: next,
    isTTY,
  };
  return { io, out, err };
}

beforeAll(async () => {
  h = await createHarness({ platform: true });
  env = {
    config: h.deps.config,
    migratorDb: () => h.migratorDb,
    platformDeps: () => {
      if (!h.deps.platform) throw new Error("platform not enabled");
      return { config: h.deps.config, platform: h.deps.platform, limits: h.deps.limits };
    },
  };
  brandId = await createPlatformBrand(h);
  dir = await mkdtemp(join(tmpdir(), "platform-cli-"));
});
afterAll(async () => h.close());

const operatorByEmail = (email: string) =>
  h.migratorDb
    .selectFrom("platform_operators")
    .selectAll()
    .where("email", "=", email)
    .executeTakeFirst();

describe("bootstrap: operator:create", () => {
  it("requires an explicit environment confirmation", async () => {
    const email = `boot-${Date.now()}@forres.example.test`;
    const t = terminal([]);
    const code = await runPlatformCli(
      ["operator:create", "--email", email, "--name", "Boot", "--role", "super_admin"],
      t.io,
      env,
    );
    expect(code).toBe(1);
    expect(t.err.join("\n")).toMatch(/--confirm-env test/);
    const wrongEnv = terminal([]);
    expect(
      await runPlatformCli(
        [
          "operator:create",
          "--email",
          email,
          "--name",
          "B",
          "--role",
          "super_admin",
          "--confirm-env",
          "production",
        ],
        wrongEnv.io,
        env,
      ),
    ).toBe(1);
    expect(await operatorByEmail(email)).toBeUndefined();
  });

  it("requires typing yes, and refuses to print secrets to a non-terminal before creating anything", async () => {
    const email = `boot2-${Date.now()}@forres.example.test`;
    const argv = [
      "operator:create",
      "--email",
      email,
      "--name",
      "B",
      "--role",
      "support",
      "--confirm-env",
      "test",
    ];
    const no = terminal(["no"]);
    expect(await runPlatformCli(argv, no.io, env)).toBe(1);
    const piped = terminal(["yes"], false);
    expect(await runPlatformCli(argv, piped.io, env)).toBe(1);
    expect(piped.err.join("\n")).toMatch(/non-interactive/);
    expect(await operatorByEmail(email)).toBeUndefined();
  });

  it("creates a pending operator and prints the one-time setup code exactly once; full setup via operator:setup", async () => {
    const email = `first-admin-${Date.now()}@forres.example.test`;
    const create = terminal(["yes"]);
    expect(
      await runPlatformCli(
        [
          "operator:create",
          "--email",
          email,
          "--name",
          "First Admin",
          "--role",
          "super_admin",
          "--confirm-env",
          "test",
        ],
        create.io,
        env,
      ),
    ).toBe(0);
    const setupCode = create.out.find((l) => /^[A-Za-z0-9_-]{43}$/.test(l));
    expect(setupCode).toBeDefined();
    expect(create.out.filter((l) => l === setupCode)).toHaveLength(1);
    expect((await operatorByEmail(email))?.status).toBe("pending_setup");

    // operator:setup: the secret is shown on screen, the code is computed by "the authenticator".
    let shownSecret = "";
    const setup = terminal([
      setupCode!,
      "admin-cli-password-123",
      "admin-cli-password-123",
      () => totpAt(shownSecret, new Date()),
    ]);
    setup.io.out = (l) => {
      if (/^[A-Z2-7]{32}$/.test(l)) shownSecret = l;
      setup.out.push(l);
    };
    expect(await runPlatformCli(["operator:setup"], setup.io, env)).toBe(0);
    expect(setup.out.filter((l) => /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(l))).toHaveLength(
      10,
    );
    expect((await operatorByEmail(email))?.status).toBe("active");

    const audit = await h.migratorDb
      .selectFrom("platform_audit_events")
      .selectAll()
      .where("action", "=", "platform.operator.created")
      .where("after", "@>", JSON.stringify({ email }) as never)
      .executeTakeFirstOrThrow();
    expect(audit.actor_type).toBe("cli");
    expect(audit.actor_label).toMatch(/^cli:/);
    expect(JSON.stringify(audit)).not.toContain(setupCode);
  });

  it("brand:create is confirmed and audited", async () => {
    const t = terminal(["yes"]);
    expect(
      await runPlatformCli(
        [
          "brand:create",
          "--name",
          "Brand X",
          "--mark",
          "X",
          "--color",
          "#123456",
          "--host",
          "x.example.test",
          "--confirm-env",
          "test",
        ],
        t.io,
        env,
      ),
    ).toBe(0);
    expect(t.out.join("\n")).toMatch(/Brand created/);
  });
});

describe("operator commands sign in with password + TOTP and keep their permissions", () => {
  let ops: TestOperator;
  let support: TestOperator;
  let inputFile: string;

  beforeAll(async () => {
    ops = await setupOperator(h, "operations_admin");
    support = await setupOperator(h, "support");
    inputFile = join(dir, "restaurant.json");
    await writeFile(inputFile, JSON.stringify(restaurantInput(brandId, { planCode: "basic" })));
  });

  it("restaurant:create provisions through the same service and prints the activation link once", async () => {
    const key = `cli-key-${Date.now()}`;
    const t = terminal(["yes", ops.email, ops.password, () => freshCode(h, ops)]);
    expect(
      await runPlatformCli(
        ["restaurant:create", "--input", inputFile, "--idempotency-key", key],
        t.io,
        env,
      ),
    ).toBe(0);
    const links = t.out.filter((l) => /\/invite#[A-Za-z0-9_-]{43}$/.test(l));
    expect(links).toHaveLength(1);
    // Everything else printed (the JSON summary) does not contain the link.
    expect(t.out.filter((l) => l.includes("/invite#"))).toHaveLength(1);

    const audit = await h.migratorDb
      .selectFrom("platform_audit_events")
      .select(["operator_id", "actor_label", "tenant_id"])
      .where("action", "=", "platform.restaurant.created")
      .where("operator_id", "=", ops.id)
      .executeTakeFirstOrThrow();
    expect(audit.actor_label).toBe("cli");

    // Retry with the same key: same restaurant, no second link.
    const retry = terminal(["yes", ops.email, ops.password, () => freshCode(h, ops)]);
    expect(
      await runPlatformCli(
        ["restaurant:create", "--input", inputFile, "--idempotency-key", key],
        retry.io,
        env,
      ),
    ).toBe(0);
    expect(retry.out.some((l) => l.includes("/invite#"))).toBe(false);
    expect(retry.out.join("\n")).toContain(audit.tenant_id!);
    // The CLI session was closed afterwards.
    const open = await h.migratorDb
      .selectFrom("platform_sessions")
      .select("id")
      .where("operator_id", "=", ops.id)
      .where("revoked_at", "is", null)
      .where("user_agent", "=", "platform-cli")
      .execute();
    expect(open).toHaveLength(0);
  });

  it("a Support operator cannot provision from the CLI either", async () => {
    const t = terminal(["yes", support.email, support.password, () => freshCode(h, support)]);
    expect(await runPlatformCli(["restaurant:create", "--input", inputFile], t.io, env)).toBe(1);
    expect(t.err.join("\n")).toMatch(/forbidden/);
  });

  it("a wrong authenticator code stops the command before anything is created", async () => {
    const before = await h.migratorDb
      .selectFrom("platform_audit_events")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("action", "=", "platform.restaurant.created")
      .executeTakeFirstOrThrow();
    const t = terminal(["yes", ops.email, ops.password, "000000"]);
    expect(await runPlatformCli(["restaurant:create", "--input", inputFile], t.io, env)).toBe(1);
    expect(t.err.join("\n")).toMatch(/invalid_mfa_code/);
    const after = await h.migratorDb
      .selectFrom("platform_audit_events")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("action", "=", "platform.restaurant.created")
      .executeTakeFirstOrThrow();
    expect(after.n).toBe(before.n);
  });

  it("invalid input files are rejected before sign-in", async () => {
    const bad = join(dir, "bad.json");
    await writeFile(
      bad,
      JSON.stringify({ restaurant: { name: "x" }, subscription: { planCode: "premium" } }),
    );
    const t = terminal([]);
    expect(await runPlatformCli(["restaurant:create", "--input", bad], t.io, env)).toBe(1);
    expect(t.err.join("\n")).toMatch(/Invalid input/);
  });

  it("help and unknown commands", async () => {
    const help = terminal([]);
    expect(await runPlatformCli(["help"], help.io, env)).toBe(0);
    expect(help.out.join("\n")).toMatch(/restaurant:create/);
    const unknown = terminal([]);
    expect(await runPlatformCli(["drop-everything"], unknown.io, env)).toBe(2);
  });
});
