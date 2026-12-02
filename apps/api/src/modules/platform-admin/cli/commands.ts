/**
 * Platform administration CLI (pilot onboarding before the FORRES Admin UI exists). It calls the SAME use cases as
 * the API: no separate provisioning path, no permission bypass.
 *
 * Two trust levels:
 *  1. Bootstrap (operator:create / operator:reset / operator:disable / brand:create): infrastructure access with the
 *     MIGRATOR credential, plus `--confirm-env <APP_ENV>`. Creates nothing usable on its own: an operator only
 *     becomes active by completing the one-time setup link (password + TOTP), and every command is audited.
 *  2. Operator commands (operator:setup and everything else): restricted platform DB role. All but setup require the
 *     operator to sign in with email + password + TOTP; their permissions apply exactly as in the API.
 *
 * One-time secrets (setup links, activation links, reset links, recovery codes, TOTP secrets) are written ONCE to an
 * interactive terminal. They are never logged; if stdout is not a TTY they are refused unless
 * `--allow-non-tty-secrets` is given explicitly.
 */
import { readFile } from "node:fs/promises";
import { hostname, userInfo } from "node:os";
import { randomUUID } from "node:crypto";
import type { AppConfig } from "@restaurant-platform/config";
import type { Kysely } from "kysely";
import type { Database } from "../../../infrastructure/database/schema.js";
import { AppError } from "../../../shared/errors/app-error.js";
import type { PlatformContext } from "../../../shared/types/access-context.js";
import {
  type PlatformDeps,
  authenticatePlatform,
  beginOperatorSetup,
  completeOperatorSetup,
  platformLogout,
  platformPasswordLogin,
  verifyPlatformMfa,
} from "../application/auth.js";
import { issueOwnerInvitation } from "../application/invitations.js";
import {
  ReactivateInput,
  SuspendInput,
  issueOwnerPasswordResetLink,
  reactivateRestaurant,
  suspendRestaurant,
} from "../application/lifecycle.js";
import {
  type CliActor,
  createBrand,
  createOperator,
  disableOperator,
  resetOperatorCredentials,
} from "../application/operators.js";
import { ProvisionRestaurantInput, provisionRestaurant } from "../application/provisioning.js";
import { getRestaurant, listRestaurants } from "../application/queries.js";
import { PLATFORM_ROLES, type PlatformRole } from "../domain/permissions.js";

export interface CliIO {
  out(line: string): void;
  err(line: string): void;
  ask(question: string): Promise<string>;
  /** Hidden input (passwords, tokens, codes). */
  askSecret(question: string): Promise<string>;
  /** Whether stdout is an interactive terminal (secrets are refused otherwise). */
  isTTY: boolean;
}

export interface CliEnv {
  config: AppConfig;
  /** Lazily opened: bootstrap commands use the migrator, operator commands the platform role. */
  migratorDb(): Kysely<Database>;
  platformDeps(): PlatformDeps;
}

type Args = Record<string, string[]>;

export function parseArgs(argv: string[]): { command: string; args: Args } {
  const [command = "help", ...rest] = argv;
  const args: Args = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i] ?? "";
    if (!token.startsWith("--")) continue;
    const eq = token.indexOf("=");
    const key = eq > 0 ? token.slice(2, eq) : token.slice(2);
    let value = eq > 0 ? token.slice(eq + 1) : "true";
    if (eq < 0 && rest[i + 1] !== undefined && !String(rest[i + 1]).startsWith("--")) {
      value = rest[i + 1] ?? "";
      i++;
    }
    (args[key] ??= []).push(value);
  }
  return { command, args };
}

const one = (args: Args, key: string): string | undefined => args[key]?.[0];
function required(args: Args, key: string): string {
  const v = one(args, key);
  if (!v || v === "true") throw new CliError(`--${key} is required`);
  return v;
}

export class CliError extends Error {
  override name = "CliError";
}

const HELP = `Platform administration CLI

Bootstrap (migrator credential; --confirm-env must equal APP_ENV):
  operator:create  --email E --name N --role super_admin|operations_admin|support --confirm-env ENV
  operator:reset   --email E --reason R --confirm-env ENV     (lost authenticator: new setup link)
  operator:disable --email E --reason R --confirm-env ENV
  brand:create     --name N --mark M --color #RRGGBB [--host H ...] --confirm-env ENV

Operator (platform role):
  operator:setup                                   complete a setup link (password + authenticator)
  restaurant:create --input FILE.json [--idempotency-key K]
  restaurant:list   [--q TEXT] [--status active|suspended|closed]
  restaurant:show   --tenant ID
  invitation:create --tenant ID --location ID --email E [--name N]
  password-reset:create --user ID
  restaurant:suspend    --tenant ID --reason R
  restaurant:reactivate --tenant ID --reason R

Options: --allow-non-tty-secrets  print one-time secrets even if stdout is not a terminal (avoid).`;

/** Commands that print a one-time secret check the output channel BEFORE changing anything. */
const SECRET_COMMANDS = new Set([
  "operator:create",
  "operator:reset",
  "operator:setup",
  "restaurant:create",
  "invitation:create",
  "password-reset:create",
]);

function assertSecretOutputAllowed(io: CliIO, args: Args): void {
  if (!io.isTTY && one(args, "allow-non-tty-secrets") !== "true")
    throw new CliError(
      "Refusing to print a one-time secret to a non-interactive output (pass --allow-non-tty-secrets to override)",
    );
}

/** Writes a one-time secret, refusing non-interactive output unless explicitly allowed. */
function secretOut(io: CliIO, args: Args, line: string): void {
  assertSecretOutputAllowed(io, args);
  io.out(line);
}

function cliActor(): CliActor {
  let user = "unknown";
  try {
    user = userInfo().username;
  } catch {
    /* containers without a passwd entry */
  }
  return { kind: "cli", label: `cli:${user}@${hostname()}`, requestId: `cli-${randomUUID()}` };
}

function confirmEnvironment(env: CliEnv, args: Args): void {
  const confirm = one(args, "confirm-env");
  if (confirm !== env.config.APP_ENV)
    throw new CliError(
      `This command changes platform administration in APP_ENV=${env.config.APP_ENV}. Re-run with --confirm-env ${env.config.APP_ENV}`,
    );
}

async function confirmYes(io: CliIO, question: string): Promise<void> {
  const answer = (await io.ask(`${question} Type "yes" to continue: `)).trim().toLowerCase();
  if (answer !== "yes") throw new CliError("Cancelled");
}

/** Interactive operator sign-in through the same services as the API (password, then TOTP or a recovery code). */
async function signIn(
  env: CliEnv,
  io: CliIO,
): Promise<{ deps: PlatformDeps; ctx: PlatformContext }> {
  const deps = env.platformDeps();
  const meta = {
    ip: null,
    userAgent: "platform-cli",
    requestId: `cli-${randomUUID()}`,
    channel: "cli" as const,
  };
  const email = (await io.ask("Operator email: ")).trim();
  const password = await io.askSecret("Password: ");
  const pending = await platformPasswordLogin(deps, { email, password }, meta);
  const pendingCtx = await authenticatePlatform(deps, pending.token, meta);
  if (!pendingCtx) throw new CliError("Sign-in failed");
  const answer = (await io.askSecret("Authenticator code (or recovery code): ")).trim();
  const factor = /^\d{6}$/.test(answer) ? { code: answer } : { recoveryCode: answer };
  const verified = await verifyPlatformMfa(deps, pendingCtx, factor);
  const ctx = await authenticatePlatform(deps, verified.token, meta);
  if (!ctx) throw new CliError("Sign-in failed");
  io.err(`Signed in as ${ctx.email} (${ctx.role}).`);
  return { deps, ctx };
}

async function withOperator<T>(
  env: CliEnv,
  io: CliIO,
  fn: (deps: PlatformDeps, ctx: PlatformContext) => Promise<T>,
): Promise<T> {
  const { deps, ctx } = await signIn(env, io);
  try {
    return await fn(deps, ctx);
  } finally {
    await platformLogout(deps, ctx);
  }
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export async function runPlatformCli(argv: string[], io: CliIO, env: CliEnv): Promise<number> {
  const { command, args } = parseArgs(argv);
  try {
    if (SECRET_COMMANDS.has(command)) assertSecretOutputAllowed(io, args);
    switch (command) {
      case "operator:create": {
        confirmEnvironment(env, args);
        const role = required(args, "role");
        if (!PLATFORM_ROLES.includes(role as PlatformRole))
          throw new CliError(`--role must be one of ${PLATFORM_ROLES.join(", ")}`);
        const email = required(args, "email");
        await confirmYes(
          io,
          `Create platform operator ${email} with role ${role} in ${env.config.APP_ENV}?`,
        );
        const r = await createOperator(
          env.migratorDb(),
          { email, displayName: required(args, "name"), role: role as PlatformRole },
          cliActor(),
        );
        io.out(
          `Operator created (pending setup). Setup link expires ${r.expiresAt.toISOString()}.`,
        );
        io.out("Give this one-time setup code to the operator over a trusted channel:");
        secretOut(io, args, r.setupToken);
        return 0;
      }
      case "operator:reset": {
        confirmEnvironment(env, args);
        const email = required(args, "email");
        await confirmYes(
          io,
          `Reset ${email}: cancels the password, authenticator, recovery codes and all sessions?`,
        );
        const r = await resetOperatorCredentials(
          env.migratorDb(),
          { email, reason: required(args, "reason") },
          cliActor(),
        );
        io.out(`Credentials reset. New setup link expires ${r.expiresAt.toISOString()}:`);
        secretOut(io, args, r.setupToken);
        return 0;
      }
      case "operator:disable": {
        confirmEnvironment(env, args);
        const email = required(args, "email");
        await confirmYes(io, `Disable operator ${email} and end all their sessions?`);
        await disableOperator(
          env.migratorDb(),
          { email, reason: required(args, "reason") },
          cliActor(),
        );
        io.out("Operator disabled.");
        return 0;
      }
      case "brand:create": {
        confirmEnvironment(env, args);
        const input = {
          displayName: required(args, "name"),
          shortMark: required(args, "mark"),
          primaryColor: required(args, "color"),
          hosts: args["host"] ?? [],
        };
        await confirmYes(
          io,
          `Create brand "${input.displayName}" (${input.hosts.join(", ") || "no hosts"})?`,
        );
        const r = await createBrand(env.migratorDb(), input, cliActor());
        io.out(`Brand created: ${r.brandId}`);
        return 0;
      }
      case "operator:setup": {
        const deps = env.platformDeps();
        const meta = { ip: null, userAgent: "platform-cli", requestId: `cli-${randomUUID()}` };
        const token = (await io.askSecret("Setup code: ")).trim();
        const begun = await beginOperatorSetup(deps, token, meta);
        io.out(`Setting up ${begun.operator.email} (${begun.operator.role}).`);
        io.out(
          "Add this account to your authenticator app (secret key, or the otpauth URI as a QR code):",
        );
        secretOut(io, args, begun.totp.secret);
        secretOut(io, args, begun.totp.otpauthUri);
        const password = await io.askSecret("Choose a password (12+ characters): ");
        const again = await io.askSecret("Repeat the password: ");
        if (password !== again) throw new CliError("Passwords do not match");
        const code = (await io.askSecret("Code shown by the authenticator: ")).trim();
        const done = await completeOperatorSetup(deps, { token, password, code }, meta);
        io.out("Setup complete. Store these recovery codes offline; each works once:");
        for (const c of done.recoveryCodes) secretOut(io, args, c);
        return 0;
      }
      case "restaurant:create": {
        const raw: unknown = JSON.parse(await readFile(required(args, "input"), "utf8"));
        const parsed = ProvisionRestaurantInput.safeParse(raw);
        if (!parsed.success)
          throw new CliError(
            `Invalid input: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
          );
        const input = parsed.data;
        const key = one(args, "idempotency-key") ?? randomUUID();
        io.out(
          `Restaurant: ${input.restaurant.name}\nBranch: ${input.branch.name} (${input.branch.timeZone})\n` +
            `Plan: ${input.subscription.planCode} (${input.subscription.status})\nOwner: ${input.owner.email}\n` +
            `Idempotency key: ${key} (re-run with --idempotency-key ${key} after a failure)`,
        );
        await confirmYes(io, "Provision this restaurant?");
        await withOperator(env, io, async (deps, ctx) => {
          const r = await provisionRestaurant(deps, ctx, input, key);
          io.out(
            json({ ...r.body, invitation: { ...r.body.invitation, activationUrl: undefined } }),
          );
          if (r.body.invitation.activationUrl) {
            io.out(`Owner activation link (expires ${r.body.invitation.expiresAt}), shown once:`);
            secretOut(io, args, r.body.invitation.activationUrl);
          } else {
            io.out(
              "Already provisioned with this key; the link was shown then. Issue a new invitation if lost.",
            );
          }
        });
        return 0;
      }
      case "restaurant:list": {
        const status = one(args, "status");
        if (
          status !== undefined &&
          status !== "active" &&
          status !== "suspended" &&
          status !== "closed"
        )
          throw new CliError("--status must be active, suspended or closed");
        await withOperator(env, io, async (deps, ctx) => {
          io.out(json(await listRestaurants(deps, ctx, { q: one(args, "q"), status })));
        });
        return 0;
      }
      case "restaurant:show": {
        const tenantId = required(args, "tenant");
        await withOperator(env, io, async (deps, ctx) => {
          io.out(json(await getRestaurant(deps, ctx, tenantId)));
        });
        return 0;
      }
      case "invitation:create": {
        const tenantId = required(args, "tenant");
        const input = {
          locationId: required(args, "location"),
          email: required(args, "email"),
          displayName: one(args, "name") ?? null,
        };
        await withOperator(env, io, async (deps, ctx) => {
          const r = await issueOwnerInvitation(deps, ctx, tenantId, input);
          io.out(
            `Invitation ${r.invitationId} for ${r.email} (expires ${r.expiresAt}), shown once:`,
          );
          if (r.activationUrl) secretOut(io, args, r.activationUrl);
        });
        return 0;
      }
      case "password-reset:create": {
        const userId = required(args, "user");
        await withOperator(env, io, async (deps, ctx) => {
          const r = await issueOwnerPasswordResetLink(deps, ctx, userId);
          io.out(`Password-reset link (expires ${r.expiresAt}), shown once:`);
          secretOut(io, args, r.resetUrl);
        });
        return 0;
      }
      case "restaurant:suspend": {
        const tenantId = required(args, "tenant");
        const reason = required(args, "reason");
        const confirmName = (await io.ask("Type the restaurant name exactly to confirm: ")).trim();
        const input = SuspendInput.parse({ reason, confirmName });
        await withOperator(env, io, async (deps, ctx) => {
          const r = await suspendRestaurant(deps, ctx, tenantId, input);
          io.out(`Suspended. Staff sessions revoked: ${String(r.revokedSessions)}.`);
        });
        return 0;
      }
      case "restaurant:reactivate": {
        const tenantId = required(args, "tenant");
        const input = ReactivateInput.parse({ reason: required(args, "reason") });
        await confirmYes(io, "Reactivate this restaurant?");
        await withOperator(env, io, async (deps, ctx) => {
          await reactivateRestaurant(deps, ctx, tenantId, input);
          io.out("Reactivated.");
        });
        return 0;
      }
      case "help":
      case "--help":
        io.out(HELP);
        return 0;
      default:
        io.err(`Unknown command: ${command}\n\n${HELP}`);
        return 2;
    }
  } catch (err) {
    if (err instanceof CliError) io.err(`Error: ${err.message}`);
    else if (err instanceof AppError)
      io.err(
        `Error: ${err.code}: ${err.message}${err.details ? ` ${JSON.stringify(err.details)}` : ""}`,
      );
    else if (err instanceof SyntaxError) io.err(`Error: invalid JSON input (${err.message})`);
    else io.err(`Error: ${err instanceof Error ? err.name : "unexpected failure"}`);
    return 1;
  }
}
