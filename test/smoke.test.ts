import assert from "node:assert/strict";
import { test } from "node:test";
import { expectedHeaders, externalHosts, type Get, healthProblem, pageChecks, retry } from "../src/smoke.ts";

const domain = "radavod.stg.kruchenburger.dev";
const target = { domain, version: "98cd2f7df8c9" };
const PAGE = `<!doctype html><html lang="ru"><head><title>Radavod</title><script>
// A dark page must not flash light before the app starts.
try { if (localStorage.getItem("radavod.theme") === "dark") {} } catch {}
</script><script type="module" crossorigin src="/assets/index-1.js"></script></head>
<body><div id="root"></div></body></html>`;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const html = (body: string, headers = {}) => new Response(body, { headers: { "content-type": "text/html", ...headers } });
const healthy = { status: "ok", version: target.version, tree: "ok", access: "ok" };

/** The stand: a response per path. */
const stand =
  (routes: Record<string, () => Response>): Get =>
  async (url) => {
    assert.equal(new URL(url).origin, `https://${domain}`);
    const route = routes[new URL(url).pathname];
    assert.ok(route, url);
    return route();
  };
const good = {
  "/health": () => json(healthy),
  "/api/people": () => json({ error: "unauthorized" }, 401),
  "/api/session": () => json(null),
  "/": () => html(PAGE),
  "/assets/index-1.js": () => new Response("x"),
};
const problems = async (routes: Record<string, () => Response>, headersFile?: string) =>
  (await pageChecks({ ...target, ...(headersFile === undefined ? {} : { headersFile }) }, stand({ ...good, ...routes })))
    .map((check) => check.problem)
    .filter((problem) => problem !== undefined);

test("a healthy stand has no problems", async () => {
  assert.equal(await healthProblem(target, stand(good)), undefined);
  assert.deepEqual(await problems({}), []);
});

const sick: [string, () => Response, RegExp][] = [
  ["503", () => json(healthy, 503), /status 503/],
  ["a redirect", () => new Response(null, { status: 302 }), /status 302/],
  ["another version", () => json({ ...healthy, version: "dev" }), /another version/],
  ["a broken tree", () => json({ ...healthy, tree: "error" }), /FamilyTree/],
  ["a broken access", () => json({ ...healthy, access: "error" }), /FamilyAccess/],
  ["an error status", () => json({ ...healthy, status: "error" }), /status field/],
  ["a page instead of JSON", () => html(PAGE), /status field/],
  ["null", () => json(null), /status field/],
];
for (const [name, response, problem] of sick) {
  test(`/health: ${name}`, async () => {
    assert.match((await healthProblem(target, stand({ "/health": response }))) ?? "", problem);
  });
}

test("/health: no DNS record yet", async () => {
  const get: Get = async () => {
    throw new TypeError("fetch failed", { cause: Object.assign(new Error("secret"), { code: "ENOTFOUND" }) });
  };
  assert.equal(await healthProblem(target, get), "no answer (ENOTFOUND)");
});

test("data open without a session is a problem", async () => {
  assert.deepEqual(await problems({ "/api/people": () => json([]) }), ["status 200"]);
  assert.deepEqual(await problems({ "/api/people": () => json({}, 403) }), ["status 403"]);
});

test("a session for a stranger, or none at all, is a problem", async () => {
  const session = (body: unknown, init: ResponseInit = {}) => () => Response.json(body, init);
  assert.deepEqual(await problems({ "/api/session": session({ name: "Ann" }) }), ["the answer is not null"]);
  assert.deepEqual(await problems({ "/api/session": session(null, { status: 404 }) }), ["status 404"]);
  assert.deepEqual(await problems({ "/api/session": () => html(PAGE) }), ["the answer is not null"]);
  assert.deepEqual(await problems({ "/api/session": () => new Response("null") }), ["content-type is not application/json"]);
  assert.deepEqual(
    await problems({ "/api/session": session(null, { headers: { "set-cookie": "__Host-session=x; Path=/" } }) }),
    ["a session is given to nobody"],
  );
  // A cookie of Cloudflare's own is not the app's session.
  assert.deepEqual(await problems({ "/api/session": session(null, { headers: { "set-cookie": "__cf_bm=x" } }) }), []);
});

test("a page that is not the app's is a problem", async () => {
  assert.deepEqual(await problems({ "/": () => html("<h1>Just a moment...</h1>") }), ["this is not the app's page"]);
  assert.deepEqual(await problems({ "/": () => html('<div id="root"></div>') }), ["the page loads no asset"]);
  assert.deepEqual(await problems({ "/assets/index-1.js": () => new Response("", { status: 404 }) }), ["asset status 404"]);
});

test("an external request in the page is a problem", async () => {
  const beacon = '<script defer src="https://static.cloudflareinsights.com/beacon.min.js"></script></body>';
  assert.deepEqual(await problems({ "/": () => html(PAGE.replace("</body>", beacon)) }), [
    "external requests to static.cloudflareinsights.com",
  ]);
});

const external: [string, string][] = [
  ['<img src="http://a.example/x.png">', "a.example"],
  ["<link href='//a.example/x.css'>", "a.example"],
  ["<script src=//a.example/x.js></script>", "a.example"],
  ["<style>@import url(//a.example/x.css)</style>", "a.example"],
  ['<img srcset="/a.png 1x, //a.example/b.png 2x">', "a.example"],
  ['<meta http-equiv="refresh" content="0;url=https://a.example">', "a.example"],
  ["<script>new WebSocket('wss://a.example')</script>", "a.example"],
  ["<script>fetch(`https://a.example`)</script>", "a.example"],
  ['<img src="HTTPS://A.Example:8443/x">', "a.example:8443"],
  ['<img src="\\\\a.example/x">', "a.example"],
  ['<img src="https:\\/\\/a.example/x">', "a.example"],
  [`<a href="https://${domain}.a.example/">`, `${domain}.a.example`],
  [`<a href="https://${domain}@a.example/">`, `${domain}@a.example`],
];
for (const [text, host] of external) {
  test(`sees ${text}`, () => assert.deepEqual(externalHosts(text, domain), [host]));
}
for (const text of [
  PAGE,
  '<link rel="icon" href="/favicon.svg">',
  `<link rel="canonical" href="https://${domain}/">`,
  `<link href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'></svg>">`,
  "<script>// note\nconst a = 1; //note\n</script>",
]) {
  test(`finds nothing in ${text.slice(0, 40)}`, () => assert.deepEqual(externalHosts(text, domain), []));
}

const HEADERS = `# comment
/*
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Content-Security-Policy: default-src 'self'; img-src 'self' data:

/assets/*
  ! X-Frame-Options
  Cache-Control: public, max-age=31536000, immutable
https://${domain}/
  X-Robots-Tag: noindex
/*
  X-Robots-Tag: nofollow
`;

test("reads _headers", () => {
  assert.deepEqual(Object.fromEntries(expectedHeaders(HEADERS, domain, "/")), {
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'self'; img-src 'self' data:",
    "x-robots-tag": "noindex, nofollow",
  });
  assert.deepEqual([...expectedHeaders(HEADERS, domain, "/assets/a.js").keys()], [
    "referrer-policy",
    "content-security-policy",
    "cache-control",
    "x-robots-tag",
  ]);
  assert.equal(expectedHeaders("/p/:name\n  A: b", domain, "/p/x").get("a"), "b");
  assert.equal(expectedHeaders("/p/:name\n  A: b", domain, "/p/x/y").size, 0);
  assert.equal(expectedHeaders("/a.b\n  A: b", domain, "/axb").size, 0);
  assert.throws(() => expectedHeaders("A: b", domain, "/"), /neither/);
});

test("a missing or different header is a problem", async () => {
  const file = "/*\n  X-Frame-Options: DENY\n";
  const asset = () => new Response("x", { headers: { "x-frame-options": "DENY" } });
  const page = (value: string) => () => html(PAGE, { "x-frame-options": value });
  assert.deepEqual(await problems({ "/": page("DENY"), "/assets/index-1.js": asset }, file), []);
  assert.deepEqual(await problems({ "/assets/index-1.js": asset }, file), ["/ misses header x-frame-options"]);
  assert.deepEqual(await problems({ "/": page("SAMEORIGIN"), "/assets/index-1.js": asset }, file), [
    "/ has another value of header x-frame-options",
  ]);
  assert.deepEqual(await problems({ "/": page("DENY") }, file), ["/assets/index-1.js misses header x-frame-options"]);
});

test("retry stops on success, and stops when the time is over", async () => {
  const timer = () => {
    let now = 0;
    return { now: () => now, sleep: async (ms: number) => void (now += ms) };
  };
  let calls = 0;
  const limits = { timeoutMs: 100, pauseMs: 10 };
  assert.equal(await retry(async () => (++calls < 3 ? "no" : undefined), limits, timer()), undefined);
  assert.equal(calls, 3);
  calls = 0;
  assert.equal(await retry(async () => `no ${++calls}`, limits, timer()), "no 11");
});
