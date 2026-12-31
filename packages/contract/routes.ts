import type {
  D1Database,
  R2Bucket,
  ExecutionContext,
} from "@cloudflare/workers-types";
export type Mail = { send(to: string, code: string): Promise<void> };
export interface Bindings {
  DB: D1Database;
  PROGRAMS: R2Bucket;
  MAIL: Mail;
}
export type Handler = (
  request: Request,
  env: Bindings,
  ctx: ExecutionContext,
) => Promise<Response> | Response;
export type ApiAdapters = Partial<Record<"identity" | "gallery-api", Handler>>;
export type Launch = {
  id: string;
  version: string;
  digest: string;
  bytes: Uint8Array;
};
/** Completion releases exclusive resources. See contracts/api.md. */
export type Dispose = () => void | Promise<void>;
export type Page = (
  root: HTMLElement,
  url: URL,
  launch: Launch | undefined,
  signal: AbortSignal,
) => Promise<Dispose>;
export type Pages = Partial<
  Record<"site" | "gallery" | "device" | "studio", Page>
>;
export type Listing<T> = { items: T[]; next: string | null };
export type Failure = {
  error: {
    code: string;
    message: string;
    retryable: boolean;
    fields?: Record<string, string>;
  };
};
export type Session = {
  /** Stable self-only account alias. Never use as a session key, author ID or ownership proof. */
  id: string;
  displayName: string;
  moderator: boolean;
  expiresAt: string;
};
export type Version = {
  id: string;
  version: string;
  /** Community records expose the public owner segment of id. Factory attribution is separate. */
  authorId: string;
  license: string;
  digest: string;
  bytes: number;
  state: "draft" | "published" | "withdrawn" | "removed";
};
