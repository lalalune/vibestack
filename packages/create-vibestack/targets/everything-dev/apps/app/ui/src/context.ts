import type { RouterContextWithApi } from "everything-dev/ui/types";

/**
 * The counter procedures, as the everything-dev client exposes them. Once
 * `bos types gen` has run, swap this for the generated client type from
 * `ui/src/lib/api-types.gen.ts`.
 */
export interface ApiClient {
  status: () => Promise<{ count: number }>;
  increment: () => Promise<{ count: number }>;
  decrement: () => Promise<{ count: number }>;
  reset: () => Promise<{ count: number }>;
}

export interface RouterContext extends RouterContextWithApi<ApiClient> {}
