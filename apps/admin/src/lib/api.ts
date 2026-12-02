/**
 * Browser client for the platform API (same origin: /api/v1/platform, bridged to the API server-side).
 *
 * - The session cookie is HttpOnly; the CSRF token lives in memory only (never localStorage/sessionStorage).
 * - 401 (expired, revoked or missing session, or MFA not completed) -> the app returns to sign-in.
 * - 403 reauth_required -> the step-up dialog collects password + TOTP, then the SAME request (same body, same
 *   Idempotency-Key) is sent once more.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

interface ErrorBody {
  error?: { code?: string; message?: string; details?: Record<string, unknown> };
}

let csrfToken: string | null = null;
export function setCsrf(token: string | null): void {
  csrfToken = token;
}
/** The MFA step needs the token issued by the password step; after a page reload it is gone (start again). */
export function hasCsrf(): boolean {
  return csrfToken !== null;
}

type Handler = () => void;
type StepUp = () => Promise<boolean>;
let onUnauthenticated: Handler = () => undefined;
let stepUp: StepUp | null = null;
export function setUnauthenticatedHandler(fn: Handler): void {
  onUnauthenticated = fn;
}
export function setStepUpHandler(fn: StepUp | null): void {
  stepUp = fn;
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

interface SendOptions {
  idempotencyKey?: string;
  /** Auth endpoints handle 401 themselves (wrong password / code is not "session expired"). */
  authFlow?: boolean;
}

async function request<T>(
  method: string,
  path: string,
  body: unknown,
  opts: SendOptions,
  allowStepUp: boolean,
): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && csrfToken) headers["X-CSRF-Token"] = csrfToken;
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
  let res: Response;
  try {
    res = await fetch(`/api/v1/platform${path}`, {
      method,
      headers,
      credentials: "same-origin",
      cache: "no-store",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, "network_error", "Network error");
  }
  if (res.status === 204) return undefined as T;
  const json: unknown = await res.json().catch(() => null);
  if (res.ok) return json as T;
  const err = (json as ErrorBody | null)?.error;
  const apiError = new ApiError(
    res.status,
    err?.code ?? "http_error",
    err?.message ?? res.statusText,
    err?.details,
  );
  // Only a missing/expired session leaves the page; a wrong password or code (also 401) is handled by the caller.
  if (
    res.status === 401 &&
    !opts.authFlow &&
    (apiError.code === "unauthenticated" || apiError.code === "mfa_required")
  )
    onUnauthenticated();
  if (apiError.code === "reauth_required" && allowStepUp && stepUp && (await stepUp()))
    return request<T>(method, path, body, opts, false);
  throw apiError;
}

export const platformApi = {
  get: <T>(path: string, opts: SendOptions = {}) => request<T>("GET", path, undefined, opts, true),
  send: <T>(
    method: "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    opts: SendOptions = {},
  ) => request<T>(method, path, body, opts, true),
};

/** Only same-app relative paths are valid post-login destinations (no //host, no scheme). */
export function safeNext(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\"))
    return "/";
  return value;
}
