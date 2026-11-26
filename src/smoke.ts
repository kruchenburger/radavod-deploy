export type Check = { name: string; problem?: string };
export type Target = { domain: string; version: string; headersFile?: string };
export type Get = (url: string, init: RequestInit) => Promise<Response>;

/** The stand may still be getting its DNS record and certificate, or serving the previous version. */
export async function healthProblem({ domain, version }: Target, get: Get): Promise<string | undefined> {
  let res: Response;
  try {
    res = await request(get, `https://${domain}/health`);
  } catch (error) {
    return `no answer (${reason(error)})`;
  }
  if (res.status !== 200) return `status ${res.status}`;
  const health = (await res.json().catch(() => undefined)) as Record<string, unknown> | undefined;
  if (health?.status !== "ok") return "status field is not ok";
  if (health.version !== version) return "another version answers";
  if (health.tree !== "ok") return "FamilyTree is not ok";
  if (health.access !== "ok") return "FamilyAccess is not ok";
  return contentTypeProblem(res, "application/json");
}

export async function pageChecks(target: Target, get: Get): Promise<Check[]> {
  const base = `https://${target.domain}`;
  return [
    await check("/api/people answers 401", async () => {
      const res = await request(get, `${base}/api/people`);
      return res.status === 401 ? contentTypeProblem(res, "application/json") : `status ${res.status}`;
    }),
    // Signed out, the session is null and no cookie is given.
    await check("/api/session answers null", async () => {
      const res = await request(get, `${base}/api/session`);
      if (res.status !== 200) return `status ${res.status}`;
      if (res.headers.get("set-cookie")?.includes("__Host-session=")) return "a session is given to nobody";
      const body = await res.text();
      if (body.trim() !== "null") return "the answer is not null";
      return contentTypeProblem(res, "application/json");
    }),
    await check("the page has no external requests and has its headers", async () => {
      const res = await request(get, `${base}/`);
      if (res.status !== 200) return `status ${res.status}`;
      const html = await res.text();
      if (!html.includes('<div id="root">')) return "this is not the app's page";
      const external = externalHosts(html, target.domain);
      if (external.length > 0) return `external requests to ${external.join(", ")}`;
      const asset = /(?:src|href)="(\/assets\/[\w./-]+)"/.exec(html)?.[1];
      if (!asset) return "the page loads no asset";
      const assetRes = await request(get, base + asset);
      if (assetRes.status !== 200) return `asset status ${assetRes.status}`;
      return (
        contentTypeProblem(res, "text/html") ??
        headersProblem(target, "/", res) ??
        headersProblem(target, asset, assetRes)
      );
    }),
  ];
}

/** Hosts of every absolute URL in the HTML, scripts included. XML namespaces are names, not requests. */
export function externalHosts(html: string, domain: string): string[] {
  const hosts = new Set<string>();
  const text = html
    .replaceAll("&amp;", "&")
    .replaceAll(/https?:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink|1999\/xhtml)(?=["'\s>])/g, "");
  for (const match of text.matchAll(/\b(?:https?|wss?):[\\/]*([^\s"'`<>\\/?#)]+)/gi)) hosts.add(match[1]!);
  // Protocol-relative: only where a URL starts, so that a comment inside a script does not count.
  for (const match of text.matchAll(/["'`(=,]\s*[\\/]{2}([^\s"'`<>\\/?#)]+)/g)) hosts.add(match[1]!);
  return [...hosts].map((host) => host.toLowerCase()).filter((host) => host !== domain).toSorted();
}

type Rule = { pattern: string; ops: { name: string; value?: string }[] };

/** Cloudflare's `_headers` format: https://developers.cloudflare.com/workers/static-assets/headers/ */
function parseHeaders(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (line.startsWith("/") || line.startsWith("https://")) {
      rules.push({ pattern: line, ops: [] });
      continue;
    }
    const rule = rules.at(-1);
    const detach = /^! *([\w-]+)$/.exec(line);
    const set = /^([\w-]+) *: *(.+)$/.exec(line);
    if (rule && detach) rule.ops.push({ name: detach[1]!.toLowerCase() });
    else if (rule && set) rule.ops.push({ name: set[1]!.toLowerCase(), value: set[2]! });
    else throw new Error("_headers: a line is neither a path nor a header");
  }
  return rules;
}

export function expectedHeaders(text: string, domain: string, path: string): Map<string, string> {
  const expected = new Map<string, string>();
  for (const { pattern, ops } of parseHeaders(text)) {
    const target = pattern.startsWith("https://") ? `https://${domain}${path}` : path;
    const source = pattern
      .split(/(\*|:[A-Za-z]\w*)/)
      .map((part) => (part === "*" ? ".*" : /^:[A-Za-z]/.test(part) ? "[^/.]+" : RegExp.escape(part)))
      .join("");
    if (!new RegExp(`^${source}$`).test(target)) continue;
    for (const { name, value } of ops) {
      if (value === undefined) expected.delete(name);
      else expected.set(name, expected.has(name) ? `${expected.get(name)}, ${value}` : value);
    }
  }
  return expected;
}

function headersProblem({ headersFile, domain }: Target, path: string, res: Response): string | undefined {
  if (headersFile === undefined) return undefined;
  for (const [name, value] of expectedHeaders(headersFile, domain, path)) {
    const actual = res.headers.get(name);
    if (actual === null) return `${path} misses header ${name}`;
    if (normal(actual) !== normal(value)) return `${path} has another value of header ${name}`;
  }
  return undefined;
}

function normal(value: string): string {
  return value.replaceAll(/\s*,\s*/g, ", ").replaceAll(/\s+/g, " ").trim();
}

const CLOCK = {
  now: () => Date.now(),
  sleep: (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
};

/** Repeats until there is no problem or the time is over. Returns the last problem. */
export async function retry(
  probe: () => Promise<string | undefined>,
  { timeoutMs, pauseMs }: { timeoutMs: number; pauseMs: number },
  clock = CLOCK,
): Promise<string | undefined> {
  const end = clock.now() + timeoutMs;
  for (;;) {
    const problem = await probe();
    if (problem === undefined || clock.now() + pauseMs > end) return problem;
    await clock.sleep(pauseMs);
  }
}

async function check(name: string, run: () => Promise<string | undefined>): Promise<Check> {
  try {
    const problem = await run();
    return problem === undefined ? { name } : { name, problem };
  } catch (error) {
    return { name, problem: `no answer (${reason(error)})` };
  }
}

function contentTypeProblem(res: Response, type: string): string | undefined {
  return res.headers.get("content-type")?.startsWith(type) ? undefined : `content-type is not ${type}`;
}

function request(get: Get, url: string): Promise<Response> {
  return get(url, {
    redirect: "manual",
    headers: { "user-agent": "radavod-deploy-smoke" },
    signal: AbortSignal.timeout(10_000),
  });
}

/** A code such as ENOTFOUND, never a message that may quote the answer. */
function reason(error: unknown): string {
  const cause = error instanceof Error ? (error.cause ?? error) : undefined;
  if (typeof cause === "object" && cause !== null && "code" in cause && typeof cause.code === "string") {
    return cause.code;
  }
  return error instanceof Error ? error.name : "error";
}
