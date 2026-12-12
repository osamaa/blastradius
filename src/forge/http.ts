/**
 * Thin, never-throwing wrappers around the Forge product clients.
 *
 * Every call runs `asUser()`: Teamwork Graph has no app mode at all, and
 * content written as the app shows up with null people in the graph.
 */

import api, { assumeTrustedRoute } from '@forge/api';

export interface HttpResult<T> {
  status: number;
  ok: boolean;
  body: T | null;
  /** Short human-readable reason when `ok` is false. */
  error?: string;
}

type Product = 'jira' | 'confluence';

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
export const enc = (value: string | number): string => encodeURIComponent(String(value));

function describeError(status: number, body: unknown, text: string): string {
  const parts: string[] = [];
  if (body && typeof body === 'object') {
    const b = body as { errorMessages?: unknown; errors?: unknown; message?: unknown; title?: unknown };
    if (Array.isArray(b.errorMessages)) parts.push(...b.errorMessages.map(String));
    if (Array.isArray(b.errors)) {
      for (const e of b.errors) parts.push(typeof e === 'object' && e ? String((e as { title?: unknown; message?: unknown }).title ?? (e as { message?: unknown }).message ?? JSON.stringify(e)) : String(e));
    } else if (b.errors && typeof b.errors === 'object') {
      for (const [field, message] of Object.entries(b.errors as Record<string, unknown>)) parts.push(`${field}: ${String(message)}`);
    }
    if (typeof b.message === 'string') parts.push(b.message);
    if (typeof b.title === 'string') parts.push(b.title);
  }
  const detail = parts.filter(Boolean).join('; ') || text.slice(0, 200);
  return `HTTP ${status}${detail ? `: ${detail}` : ''}`.slice(0, 400);
}

/** The field names a Jira 400 response blames, e.g. `{ errors: { duedate: "...not on the appropriate screen" } }`. */
export function rejectedFields(body: unknown): string[] {
  if (!body || typeof body !== 'object') return [];
  const errors = (body as { errors?: unknown }).errors;
  return errors && typeof errors === 'object' && !Array.isArray(errors) ? Object.keys(errors as object) : [];
}

async function call<T>(product: Product, method: string, path: string, body?: unknown): Promise<HttpResult<T>> {
  for (let attempt = 0; ; attempt++) {
    try {
      const client = api.asUser();
      const headers: Record<string, string> = { Accept: 'application/json' };
      const init: { method: string; headers: Record<string, string>; body?: string } = { method, headers };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const route = assumeTrustedRoute(path);
      const res = product === 'jira' ? await client.requestJira(route, init) : await client.requestConfluence(route, init);
      const text = await res.text();
      // One polite retry when the product rate-limits us.
      if (res.status === 429 && attempt === 0) {
        await sleep(1200);
        continue;
      }
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }
      const ok = res.status >= 200 && res.status < 300;
      return { status: res.status, ok, body: parsed as T | null, error: ok ? undefined : describeError(res.status, parsed, text) };
    } catch (error) {
      return { status: 0, ok: false, body: null, error: `Request failed: ${String((error as { message?: unknown })?.message ?? error)}`.slice(0, 300) };
    }
  }
}

export const jira = <T = unknown>(method: string, path: string, body?: unknown): Promise<HttpResult<T>> => call<T>('jira', method, path, body);
export const confluence = <T = unknown>(method: string, path: string, body?: unknown): Promise<HttpResult<T>> => call<T>('confluence', method, path, body);

/** Run `worker` over `items` with at most `size` in flight. Order of results matches `items`. */
export async function pool<I, O>(items: readonly I[], size: number, worker: (item: I, index: number) => Promise<O>): Promise<O[]> {
  const out = new Array<O>(items.length);
  let next = 0;
  const run = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      out[index] = await worker(items[index] as I, index);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(size, items.length)) }, run));
  return out;
}

// ---------------------------------------------------------------------------
// Teamwork Graph
// ---------------------------------------------------------------------------

export interface GraphBudget {
  /** Epoch ms after which no new attempt starts. */
  deadline: number;
  asked: number;
  answered: number;
  attempts: number;
  rateLimited: number;
}

export function graphBudget(ms: number): GraphBudget {
  return { deadline: Date.now() + ms, asked: 0, answered: 0, attempts: 0, rateLimited: 0 };
}

export interface GraphAnswer<T> {
  /** null when the graph did not answer inside the budget. */
  data: T | null;
  errors: string[];
}

/**
 * On 9 Dec 2026 about four in five backend calls came back HTTP 200 with
 * `PERMISSION_RATE_LIMITED` and null data, independent of spacing (see
 * docs/PLATFORM_NOTES.md section 2). Failures are fast, so we retry a few times
 * inside a time budget and then give up quietly: REST carries the product.
 */
const MAX_GRAPH_ATTEMPTS = 8;
const GRAPH_RETRY_GAP_MS = 120;

export async function teamworkGraph<T>(query: string, variables: Record<string, unknown>, operationName: string, budget: GraphBudget): Promise<GraphAnswer<T>> {
  budget.asked += 1;
  const errors: string[] = [];
  for (let attempt = 0; attempt < MAX_GRAPH_ATTEMPTS && Date.now() < budget.deadline; attempt++) {
    budget.attempts += 1;
    try {
      const res = await api.asUser().requestTeamworkGraph(query, variables, operationName);
      const body = (await res.json()) as { data?: Record<string, unknown> | null; errors?: Array<{ message?: string; extensions?: { code?: string; classification?: string } }> } | null;
      const codes = (body?.errors ?? []).map((e) => e?.extensions?.code ?? e?.extensions?.classification ?? 'error');
      const data = body?.data ?? null;
      const answered = !!data && Object.values(data).some((value) => value !== null && value !== undefined);
      if (answered) {
        budget.answered += 1;
        // Null nodes inside an otherwise good answer (app accounts, deleted items, teamsV2) are tolerated.
        for (const e of body?.errors ?? []) if (errors.length < 3) errors.push(String(e?.message ?? 'error').slice(0, 160));
        return { data: data as T, errors };
      }
      if (codes.includes('PERMISSION_RATE_LIMITED') || codes.some((code) => /RATE_LIMIT|TIMEOUT|UNAVAILABLE/i.test(code))) {
        budget.rateLimited += 1;
        await sleep(GRAPH_RETRY_GAP_MS);
        continue;
      }
      // A real error (bad query, missing scope...): retrying will not help.
      errors.push(...(body?.errors ?? []).slice(0, 2).map((e) => String(e?.message ?? 'error').slice(0, 200)));
      return { data: null, errors: errors.length ? errors : [`Teamwork Graph returned no data (HTTP ${res.status}).`] };
    } catch (error) {
      errors.push(String((error as { message?: unknown })?.message ?? error).slice(0, 200));
      await sleep(GRAPH_RETRY_GAP_MS);
    }
  }
  return { data: null, errors: errors.length ? errors : ['Teamwork Graph did not answer in time (permission checks temporarily unavailable).'] };
}
