import { isDeepStrictEqual } from "node:util";
import { parse, type ParseError, printParseErrorCode } from "jsonc-parser";
import { type Environment, STANDS } from "./stands.ts";

export type Json = Record<string, unknown>;
export type Settings = Record<Environment, Json>;
export type Migration = { tag: string; new_sqlite_classes: string[] };

/** Logs keep what the app writes itself: no request URL, headers or bodies, no traces. */
const OBSERVABILITY = {
  enabled: true,
  head_sampling_rate: 1,
  logs: { enabled: true, invocation_logs: false },
  traces: { enabled: false },
};

const APP_KEYS = [
  "$schema",
  "name",
  "main",
  "compatibility_date",
  "compatibility_flags",
  "workers_dev",
  "preview_urls",
  "assets",
  "durable_objects",
  "migrations",
  "vars",
];
const ASSETS_KEYS = ["directory", "binding", "run_worker_first", "not_found_handling", "html_handling"];
const SETTINGS_KEYS = ["name", "workers_dev", "preview_urls", "routes", "vars", "observability"];

export function parseJsonc(text: string, what: string): Json {
  const errors: ParseError[] = [];
  const value: unknown = parse(text, errors, { allowTrailingComma: true });
  const first = errors[0];
  if (first) throw new Error(`${what}: ${printParseErrorCode(first.error)} at offset ${first.offset}`);
  return object(value, what);
}

/**
 * Only classes may be added. Deleting a class deletes every family's data in it, and a transferred
 * class comes from another Worker, so either needs a reviewed change of this file first.
 */
export function readMigrations(app: Json): Migration[] {
  return array(app.migrations, "migrations").map((value, i) => {
    const what = `migrations[${i}]`;
    const migration = object(value, what);
    onlyKeys(migration, ["tag", "new_sqlite_classes"], what);
    return {
      tag: string(migration.tag, `${what}.tag`),
      new_sqlite_classes: strings(migration.new_sqlite_classes, `${what}.new_sqlite_classes`),
    };
  });
}

/** The stand's whole configuration. It is built key by key, so nothing unknown can pass through. */
export function mergeConfig(app: Json, env: Environment, settings: Settings, version: string): Json {
  checkSettings(settings);
  onlyKeys(app, APP_KEYS, "wrangler.jsonc");
  for (const key of ["workers_dev", "preview_urls"]) {
    if (app[key] !== false) throw new Error(`wrangler.jsonc: ${key} must be false`);
  }
  if (!/^[\w.-]{1,40}$/.test(version)) throw new Error("version has unexpected characters");

  const date = string(app.compatibility_date, "compatibility_date");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("compatibility_date must be a date");
  const assets = object(app.assets, "assets");
  onlyKeys(assets, ASSETS_KEYS, "assets");
  const migrations = readMigrations(app);
  const stand = settings[env];
  return {
    name: stand.name,
    main: "worker/index.js",
    no_bundle: true,
    find_additional_modules: false,
    upload_source_maps: false,
    keep_vars: false,
    send_metrics: false,
    compatibility_date: date,
    ...(app.compatibility_flags === undefined
      ? {}
      : { compatibility_flags: strings(app.compatibility_flags, "compatibility_flags") }),
    workers_dev: stand.workers_dev,
    preview_urls: stand.preview_urls,
    routes: stand.routes,
    assets: { ...assets, directory: "client" },
    durable_objects: { bindings: readBindings(app, migrations) },
    migrations,
    vars: { ...readVars(app, stand), APP_VERSION: version },
    observability: stand.observability,
  };
}

/** Both stands are always checked together: what must differ is compared here. */
export function checkSettings(settings: Settings): void {
  if (settings.test.name === settings.prod.name) throw new Error("both stands would share one Durable Object");
  for (const env of ["test", "prod"] as const) {
    const what = `settings/${env}.json`;
    const stand = settings[env];
    onlyKeys(stand, SETTINGS_KEYS, what);
    if (stand.name !== STANDS[env].name) throw new Error(`${what}: wrong Worker name`);
    if (stand.workers_dev !== false) throw new Error(`${what}: workers_dev must be false`);
    if (stand.preview_urls !== false) throw new Error(`${what}: preview_urls must be false`);
    const routes = [{ pattern: STANDS[env].domain, custom_domain: true }];
    if (!isDeepStrictEqual(stand.routes, routes)) throw new Error(`${what}: wrong domain`);
    const vars = object(stand.vars, `${what}: vars`);
    // Another value opens new, empty objects and leaves the family's data behind.
    if (vars.JURISDICTION !== "eu") throw new Error(`${what}: JURISDICTION must be eu`);
    // The sample opens without a sign-in; prod holds a real family.
    if (env === "prod" && vars.SAMPLE !== "off") throw new Error(`${what}: SAMPLE must be off`);
    // Passkeys are bound to the stand's own domain: another one signs nobody in, or signs in elsewhere.
    if (vars.RP_ID !== STANDS[env].domain) throw new Error(`${what}: RP_ID must be the stand's domain`);
    if (vars.ORIGIN !== `https://${STANDS[env].domain}`) throw new Error(`${what}: ORIGIN must be https:// and the domain`);
    if ("APP_VERSION" in vars) throw new Error(`${what}: APP_VERSION comes from the commit`);
    if ("SETUP_CODE" in vars) throw new Error(`${what}: SETUP_CODE is a secret, never a variable`);
    for (const [key, value] of Object.entries(vars)) string(value, `${what}: vars.${key}`);
    if (!isDeepStrictEqual(stand.observability, OBSERVABILITY)) {
      throw new Error(`${what}: observability must keep requests out of the logs`);
    }
  }
}

function readBindings(app: Json, migrations: Migration[]): Json[] {
  const durable = object(app.durable_objects, "durable_objects");
  onlyKeys(durable, ["bindings"], "durable_objects");
  const created = new Set(migrations.flatMap((migration) => migration.new_sqlite_classes));
  const classes = new Set<string>();
  const names = new Set<string>();
  return array(durable.bindings, "durable_objects.bindings").map((value, i) => {
    const what = `durable_objects.bindings[${i}]`;
    const binding = object(value, what);
    // A binding with script_name points into another Worker's data.
    if ("script_name" in binding || "environment" in binding) throw new Error(`${what}: shared Durable Object`);
    onlyKeys(binding, ["name", "class_name"], what);
    const name = string(binding.name, `${what}.name`);
    const className = string(binding.class_name, `${what}.class_name`);
    if (names.has(name) || classes.has(className)) throw new Error(`${what}: shared Durable Object`);
    if (!created.has(className)) throw new Error(`${what}: ${className} is not created by a migration`);
    names.add(name);
    classes.add(className);
    return { name, class_name: className };
  });
}

/** Variables of the installation itself: they go to every commit, one that does not read them ignores them. */
const STAND_VARS = ["RP_ID", "ORIGIN"];

/** The app names the variables, the stand gives the values. A stand may know more than an older commit. */
function readVars(app: Json, stand: Json): Json {
  const vars = object(app.vars, "vars");
  const own = object(stand.vars, "settings vars");
  for (const key of ["JURISDICTION", "APP_VERSION"]) {
    if (!(key in vars)) throw new Error(`vars: the app has no ${key}`);
  }
  for (const key of Object.keys(vars)) {
    if (key !== "APP_VERSION" && !Object.hasOwn(own, key)) throw new Error(`vars: the stand does not set ${key}`);
  }
  return Object.fromEntries(
    Object.entries(own).filter(([key]) => Object.hasOwn(vars, key) || STAND_VARS.includes(key)),
  );
}

function onlyKeys(value: Json, allowed: string[], what: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`${what}: unknown key ${key}`);
  }
}

function object(value: unknown, what: string): Json {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Json;
  throw new Error(`${what} must be an object`);
}

function array(value: unknown, what: string): unknown[] {
  if (Array.isArray(value) && value.length > 0) return value;
  throw new Error(`${what} must be a list with at least one item`);
}

function string(value: unknown, what: string): string {
  if (typeof value === "string" && value !== "") return value;
  throw new Error(`${what} must be a non-empty string`);
}

function strings(value: unknown, what: string): string[] {
  return array(value, what).map((item, i) => string(item, `${what}[${i}]`));
}
