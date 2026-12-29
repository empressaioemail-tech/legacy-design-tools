import { AsyncLocalStorage } from "node:async_hooks";

import type { HostSessionSnapshot } from "./host-ui-capability.js";

export type SmartsiteAuthContext = {
  userId: string;
  email: string | null;
  /** The signed-in account's own email, for when the token carries none. Shown by my_account only. */
  accountEmail?: string | null;
  devRole: boolean;
  /** P-447; absent in older test seams defaults to non-UI in tool wrappers. */
  hostSession?: HostSessionSnapshot;
  /** This request itself came from ChatGPT (User-Agent or openai/* _meta); see isOpenAiRequest. */
  openAiRequest?: boolean;
  /** Set when the web app's signed assertion signed this request in (web-assertion.ts); absent for AuthKit. */
  authVia?: "web-assertion";
};

export const DEFAULT_HOST_SESSION: HostSessionSnapshot = {
  clientName: null,
  uiCapable: false,
};

export function hostSessionFromAuth(ctx: SmartsiteAuthContext): HostSessionSnapshot {
  return ctx.hostSession ?? DEFAULT_HOST_SESSION;
}

const storage = new AsyncLocalStorage<SmartsiteAuthContext>();

export function runWithAuth<T>(
  ctx: SmartsiteAuthContext,
  fn: () => T,
): T {
  return storage.run(ctx, fn);
}

export function getAuthContext(): SmartsiteAuthContext | undefined {
  return storage.getStore();
}

export function requireAuthContext(): SmartsiteAuthContext {
  const ctx = getAuthContext();
  if (!ctx) {
    throw new Error("smartsite_mcp_auth_required");
  }
  return ctx;
}
