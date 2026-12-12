/** Who is calling and where. Built from the resolver context or a Rovo action's arguments. */
export interface Ctx {
  accountId: string;
  cloudId: string;
  siteUrl: string;
}

/** Field by field, never throw: a missing piece becomes an empty string and the caller reports it. */
export function ctxFromResolver(context: unknown): Ctx & { projectKey: string | null; moduleKey: string | null; issueKey: string | null; extensionType: string | null } {
  const c = (context ?? {}) as {
    accountId?: unknown;
    cloudId?: unknown;
    siteUrl?: unknown;
    moduleKey?: unknown;
    extension?: { type?: unknown; project?: { key?: unknown }; issue?: { key?: unknown } };
  };
  const str = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
  return {
    accountId: str(c.accountId) ?? '',
    cloudId: str(c.cloudId) ?? '',
    siteUrl: (str(c.siteUrl) ?? '').replace(/\/+$/, ''),
    moduleKey: str(c.moduleKey),
    projectKey: str(c.extension?.project?.key),
    issueKey: str(c.extension?.issue?.key),
    extensionType: str(c.extension?.type),
  };
}
