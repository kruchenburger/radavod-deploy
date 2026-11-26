import assert from "node:assert/strict";
import { test } from "node:test";
import { type Json, mergeConfig, parseJsonc } from "../src/config.ts";
import { readSettings as settings } from "../src/settings.ts";
import { parseEnvironment, parseSha, versionOf } from "../src/stands.ts";

const VERSION = "98cd2f7df8c9";

/** The public repository's wrangler.jsonc as of RAD-2. */
const app = (): Json => ({
  name: "radavod",
  main: "src/worker/index.ts",
  compatibility_date: "2026-11-20",
  workers_dev: false,
  preview_urls: false,
  assets: { directory: "./dist/client", binding: "ASSETS", run_worker_first: ["/api/*", "/health"] },
  durable_objects: {
    bindings: [
      { name: "TREE", class_name: "FamilyTree" },
      { name: "ACCESS", class_name: "FamilyAccess" },
    ],
  },
  migrations: [{ tag: "v1", new_sqlite_classes: ["FamilyTree", "FamilyAccess"] }],
  vars: { APP_VERSION: "dev", JURISDICTION: "eu" },
});

test("builds the whole test configuration", () => {
  assert.deepEqual(mergeConfig(app(), "test", settings(), VERSION), {
    name: "radavod-test",
    main: "worker/index.js",
    no_bundle: true,
    find_additional_modules: false,
    upload_source_maps: false,
    keep_vars: false,
    send_metrics: false,
    compatibility_date: "2026-11-20",
    workers_dev: false,
    preview_urls: false,
    routes: [{ pattern: "radavod.stg.kruchenburger.dev", custom_domain: true }],
    assets: { directory: "client", binding: "ASSETS", run_worker_first: ["/api/*", "/health"] },
    durable_objects: {
      bindings: [
        { name: "TREE", class_name: "FamilyTree" },
        { name: "ACCESS", class_name: "FamilyAccess" },
      ],
    },
    migrations: [{ tag: "v1", new_sqlite_classes: ["FamilyTree", "FamilyAccess"] }],
    vars: {
      JURISDICTION: "eu",
      RP_ID: "radavod.stg.kruchenburger.dev",
      ORIGIN: "https://radavod.stg.kruchenburger.dev",
      APP_VERSION: VERSION,
    },
    observability: {
      enabled: true,
      head_sampling_rate: 1,
      logs: { enabled: true, invocation_logs: false },
      traces: { enabled: false },
    },
  });
});

test("prod differs from test by the Worker and the domain only", () => {
  const prod = mergeConfig(app(), "prod", settings(), VERSION);
  assert.equal(prod.name, "radavod");
  assert.deepEqual(prod.routes, [{ pattern: "radavod.kruchenburger.dev", custom_domain: true }]);
  assert.deepEqual(prod.vars, {
    JURISDICTION: "eu",
    RP_ID: "radavod.kruchenburger.dev",
    ORIGIN: "https://radavod.kruchenburger.dev",
    APP_VERSION: VERSION,
  });
  const same = mergeConfig(app(), "test", settings(), VERSION);
  assert.deepEqual({ ...prod, name: 0, routes: 0, vars: 0 }, { ...same, name: 0, routes: 0, vars: 0 });
});

const badApp: [string, (config: any) => void, RegExp][] = [
  ["a build command", (c) => (c.build = { command: "x" }), /unknown key build/],
  ["an account", (c) => (c.account_id = "x"), /unknown key account_id/],
  ["its own routes", (c) => (c.routes = []), /unknown key routes/],
  ["environments", (c) => (c.env = {}), /unknown key env/],
  ["a service binding", (c) => (c.services = []), /unknown key services/],
  ["a tail consumer", (c) => (c.tail_consumers = []), /unknown key tail_consumers/],
  ["Durable Object exports", (c) => (c.exports = {}), /unknown key exports/],
  ["its own observability", (c) => (c.observability = {}), /unknown key observability/],
  ["workers_dev: true", (c) => (c.workers_dev = true), /workers_dev must be false/],
  ["no workers_dev", (c) => delete c.workers_dev, /workers_dev must be false/],
  ["preview_urls: true", (c) => (c.preview_urls = true), /preview_urls must be false/],
  ["an unknown assets key", (c) => (c.assets.x = 1), /assets: unknown key x/],
  ["a binding to another Worker", (c) => (c.durable_objects.bindings[0].script_name = "radavod"), /shared Durable/],
  ["a binding to another environment", (c) => (c.durable_objects.bindings[0].environment = "prod"), /shared Durable/],
  ["two bindings of one class", (c) => (c.durable_objects.bindings[1].class_name = "FamilyTree"), /shared Durable/],
  ["two classes under one binding", (c) => (c.durable_objects.bindings[1].name = "TREE"), /shared Durable/],
  ["an unknown binding key", (c) => (c.durable_objects.bindings[0].x = 1), /unknown key x/],
  ["a class nobody creates", (c) => (c.durable_objects.bindings[0].class_name = "Other"), /not created/],
  ["no bindings", (c) => (c.durable_objects.bindings = []), /at least one/],
  ["no migrations", (c) => (c.migrations = []), /at least one/],
  ["a deleted class", (c) => (c.migrations[0].deleted_classes = ["FamilyTree"]), /unknown key deleted_classes/],
  ["a transferred class", (c) => (c.migrations[0].transferred_classes = []), /unknown key transferred_classes/],
  ["a class without SQLite", (c) => (c.migrations[0].new_classes = ["X"]), /unknown key new_classes/],
  ["a variable the stand does not set", (c) => (c.vars.EXAMPLE = "on"), /does not set EXAMPLE/],
  ["a variable named like an object method", (c) => (c.vars.toString = "x"), /does not set toString/],
  ["no jurisdiction variable", (c) => delete c.vars.JURISDICTION, /no JURISDICTION/],
  ["no version variable", (c) => delete c.vars.APP_VERSION, /no APP_VERSION/],
  ["a strange compatibility date", (c) => (c.compatibility_date = "latest"), /compatibility_date/],
];
for (const [name, spoil, error] of badApp) {
  test(`refuses an app with ${name}`, () => {
    const config = app();
    spoil(config);
    assert.throws(() => mergeConfig(config, "test", settings(), VERSION), error);
  });
}

const badSettings: [string, (both: any) => void, RegExp][] = [
  ["an unknown key", (s) => (s.test.account_id = "x"), /unknown key account_id/],
  ["workers_dev: true", (s) => (s.test.workers_dev = true), /workers_dev must be false/],
  ["preview_urls: true", (s) => (s.test.preview_urls = true), /preview_urls must be false/],
  ["the prod domain", (s) => (s.test.routes = s.prod.routes), /wrong domain/],
  ["a second domain", (s) => s.test.routes.push({ pattern: "x.kruchenburger.dev", custom_domain: true }), /wrong domain/],
  ["a route instead of a custom domain", (s) => (s.test.routes[0].custom_domain = false), /wrong domain/],
  ["an extra route key", (s) => (s.test.routes[0].previews_enabled = true), /wrong domain/],
  ["no routes", (s) => delete s.test.routes, /wrong domain/],
  ["another Worker name", (s) => (s.test.name = "radavod-stg"), /wrong Worker name/],
  ["the prod Worker name", (s) => (s.test.name = "radavod"), /share one Durable Object/],
  ["another jurisdiction", (s) => (s.test.vars.JURISDICTION = "none"), /JURISDICTION must be eu/],
  ["the sample on prod", (s) => (s.prod.vars.SAMPLE = "on"), /SAMPLE must be off/],
  ["another spelling of on for prod", (s) => (s.prod.vars.SAMPLE = "ON"), /SAMPLE must be off/],
  ["no SAMPLE for prod", (s) => delete s.prod.vars.SAMPLE, /SAMPLE must be off/],
  ["its own version", (s) => (s.test.vars.APP_VERSION = "1"), /APP_VERSION comes/],
  ["no RP_ID", (s) => delete s.test.vars.RP_ID, /RP_ID must be/],
  ["the prod RP_ID on test", (s) => (s.test.vars.RP_ID = s.prod.vars.RP_ID), /RP_ID must be/],
  ["the parent domain as RP_ID", (s) => (s.test.vars.RP_ID = "kruchenburger.dev"), /RP_ID must be/],
  ["an address as RP_ID", (s) => (s.test.vars.RP_ID = s.test.vars.ORIGIN), /RP_ID must be/],
  ["no ORIGIN", (s) => delete s.prod.vars.ORIGIN, /ORIGIN must be/],
  ["the test ORIGIN on prod", (s) => (s.prod.vars.ORIGIN = s.test.vars.ORIGIN), /ORIGIN must be/],
  ["ORIGIN over http", (s) => (s.test.vars.ORIGIN = "http://radavod.stg.kruchenburger.dev"), /ORIGIN must be/],
  ["ORIGIN with a slash", (s) => (s.test.vars.ORIGIN = "https://radavod.stg.kruchenburger.dev/"), /ORIGIN must be/],
  ["ORIGIN with a port", (s) => (s.test.vars.ORIGIN = "https://radavod.stg.kruchenburger.dev:443"), /ORIGIN must be/],
  ["the setup code as a variable", (s) => (s.test.vars.SETUP_CODE = "x".repeat(32)), /SETUP_CODE is a secret/],
  ["a variable that is not text", (s) => (s.test.vars.X = { a: 1 }), /vars\.X/],
  ["request logs", (s) => (s.test.observability.logs.invocation_logs = true), /observability/],
  ["traces", (s) => (s.test.observability.traces.enabled = true), /observability/],
  ["Issues", (s) => (s.test.observability.issues = { enabled: true }), /observability/],
  ["no observability", (s) => delete s.test.observability, /observability/],
];
for (const [name, spoil, error] of badSettings) {
  test(`refuses settings with ${name}`, () => {
    const both = settings();
    spoil(both);
    assert.throws(() => mergeConfig(app(), "test", both, VERSION), error);
    // The other stand's deploy stops too.
    assert.throws(() => mergeConfig(app(), "prod", both, VERSION), error);
  });
}

test("the sample is on for test and off for prod", () => {
  const config = app();
  (config.vars as Json).SAMPLE = "off";
  const sample = (env: "test" | "prod") => (mergeConfig(config, env, settings(), VERSION).vars as Json).SAMPLE;
  assert.deepEqual([sample("test"), sample("prod")], ["on", "off"]);
});

test("a stand may know a variable an older commit does not", () => {
  const both = settings();
  (both.test.vars as Json).EXAMPLE = "on";
  assert.deepEqual(mergeConfig(app(), "test", both, VERSION).vars, {
    JURISDICTION: "eu",
    RP_ID: "radavod.stg.kruchenburger.dev",
    ORIGIN: "https://radavod.stg.kruchenburger.dev",
    APP_VERSION: VERSION,
  });
});

test("refuses a strange version", () => {
  assert.throws(() => mergeConfig(app(), "test", settings(), "a b"), /version/);
});

test("reads JSONC and refuses broken text", () => {
  assert.deepEqual(parseJsonc('{ "a": 1, } // note', "x"), { a: 1 });
  assert.throws(() => parseJsonc('{ "a": ', "x"), /x: /);
  assert.throws(() => parseJsonc("[]", "x"), /must be an object/);
});

test("takes only a known stand and a full SHA", () => {
  const sha = "98cd2f7df8c9bd6e01259e9ab13680d2ac7c6306";
  assert.equal(parseSha(sha), sha);
  assert.equal(versionOf(sha), VERSION);
  for (const bad of [undefined, "", "main", sha.slice(1), sha.toUpperCase(), `${sha}\n`, `${sha}0`, `${sha};ls`]) {
    assert.throws(() => parseSha(bad), /40/);
  }
  for (const bad of [undefined, "", "stg", "prod ", "constructor"]) assert.throws(() => parseEnvironment(bad), /test or prod/);
});
