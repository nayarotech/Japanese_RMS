/**
 * This device as a POS terminal: the credential an owner created for it, kept in this device's storage only, per
 * branch. It is sent as `X-Terminal-Key` with staff requests (same origin only); the server keeps just its hash.
 * Clearing site data or using another browser means registering (or re-pairing) the device again.
 */
import type { PosTerminalCredentialDto } from "@restaurant-platform/contracts";
import { staffApi } from "../../lib/api";

const KEY = "rp.posTerminal.v1";
type Stored = Record<string, PosTerminalCredentialDto>;

function read(): Stored {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return raw && typeof raw === "object" ? (raw as Stored) : {};
  } catch {
    return {};
  }
}

function write(s: Stored): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode: the device has to be paired again next time */
  }
}

const VALID = /^[0-9a-f-]{36}$/i;
const SECRET = /^[A-Za-z0-9_-]{22,64}$/;

export function loadTerminal(locationId: string): PosTerminalCredentialDto | null {
  const c = read()[locationId];
  return c && VALID.test(c.id) && SECRET.test(c.secret) ? c : null;
}

export function terminalKey(c: PosTerminalCredentialDto | null): string | null {
  return c ? `${c.id}.${c.secret}` : null;
}

/** Remembers the credential and starts sending it. */
export function saveTerminal(locationId: string, c: PosTerminalCredentialDto): void {
  write({ ...read(), [locationId]: c });
  staffApi.setTerminalKey(terminalKey(c));
}

export function forgetTerminal(locationId: string): void {
  write(Object.fromEntries(Object.entries(read()).filter(([id]) => id !== locationId)));
  staffApi.setTerminalKey(null);
}

/** Called once the branch of the session is known. */
export function applyTerminal(locationId: string): void {
  staffApi.setTerminalKey(terminalKey(loadTerminal(locationId)));
}
