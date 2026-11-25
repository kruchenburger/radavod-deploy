import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { gate, type Run } from "../src/gate.ts";
import type { GitHub } from "../src/github.ts";
import type { Environment } from "../src/stands.ts";

const SHA = "a".repeat(40);
const OLD = "b".repeat(40);
const APP_MAIN = "c".repeat(40);
const DEPLOY_MAIN = "d".repeat(40);
const DEPLOY_SHA = "e".repeat(40);
const STRAY = "f".repeat(40);

type Ci = Run & { checks: { status: string; conclusion: string | null; app: { slug: string } | null }[] };
type Deploy = Run & { steps: { name: string; conclusion: string | null }[] };

const ci = (over: Partial<Ci> = {}): Ci => ({
  id: 1,
  path: ".github/workflows/ci.yml",
  event: "push",
  head_branch: "main",
  head_sha: SHA,
  status: "completed",
  conclusion: "success",
  display_title: "x",
  run_number: 1,
  check_suite_id: 11,
  head_repository: { full_name: "kruchenburger/radavod" },
  checks: [{ status: "completed", conclusion: "success", app: { slug: "github-actions" } }],
  ...over,
});
let nextId = 100;
const deploy = (env: Environment, sha: string, over: Partial<Deploy> = {}): Deploy => ({
  id: nextId++,
  path: ".github/workflows/deploy.yml",
  event: "workflow_dispatch",
  head_branch: "main",
  head_sha: DEPLOY_SHA,
  status: "completed",
  conclusion: "success",
  display_title: `deploy ${env} ${sha}`,
  run_number: 1,
  check_suite_id: 1,
  head_repository: { full_name: "kruchenburger/radavod-deploy" },
  steps: [{ name: "Upload to Cloudflare", conclusion: "success" }],
  ...over,
});

const V1 = [{ tag: "v1", new_sqlite_classes: ["FamilyTree", "FamilyAccess"] }];
const V2 = [...V1, { tag: "v2", new_sqlite_classes: ["Extra"] }];

type World = {
  onMain: Set<string>;
  compare: (sha: string) => object;
  ciRuns: Ci[];
  deploys: Deploy[];
  migrations: Record<string, unknown>;
};
let world: World;
beforeEach(() => {
  world = {
    onMain: new Set([SHA, OLD, DEPLOY_SHA]),
    compare: (sha) =>
      world.onMain.has(sha)
        ? { status: "ahead", base_commit: { sha } }
        : { status: "diverged", base_commit: { sha } },
    ciRuns: [ci()],
    deploys: [],
    migrations: { [SHA]: V1, [OLD]: V1 },
  };
});

/** Answers as the API does, filters and pages included. */
const gh: GitHub = {
  async json<T>(path: string): Promise<T> {
    const url = new URL(path, "https://api.github.com");
    const get = (): unknown => {
      let match: RegExpExecArray | null;
      if (url.pathname === "/repos/kruchenburger/radavod/git/ref/heads/main") return { object: { sha: APP_MAIN } };
      if (url.pathname === "/repos/kruchenburger/radavod-deploy/git/ref/heads/main") {
        return { object: { sha: DEPLOY_MAIN } };
      }
      if ((match = /^\/repos\/kruchenburger\/([\w-]+)\/compare\/(\w+)\.\.\.(\w+)$/.exec(url.pathname))) {
        assert.equal(match[3], match[1] === "radavod" ? APP_MAIN : DEPLOY_MAIN);
        return world.compare(match[2]!);
      }
      if (url.pathname === "/repos/kruchenburger/radavod/actions/workflows/ci.yml/runs") {
        return { workflow_runs: world.ciRuns };
      }
      if ((match = /^\/repos\/kruchenburger\/radavod\/check-suites\/(\d+)\/check-runs$/.exec(url.pathname))) {
        return { check_runs: world.ciRuns.find((run) => run.check_suite_id === Number(match![1]))?.checks };
      }
      if (url.pathname === "/repos/kruchenburger/radavod-deploy/actions/runs") {
        const page = Number(url.searchParams.get("page"));
        const status = url.searchParams.get("status");
        const runs = world.deploys.filter((run) => !status || run.conclusion === status);
        return { workflow_runs: runs.slice((page - 1) * 100, page * 100) };
      }
      if ((match = /^\/repos\/kruchenburger\/radavod-deploy\/actions\/runs\/(\d+)\/jobs$/.exec(url.pathname))) {
        const run = world.deploys.find((item) => item.id === Number(match![1]));
        return { jobs: [{ name: "gate", steps: [] }, { name: "deploy", steps: run?.steps }] };
      }
      throw new Error(`GitHub answered 404 to ${path}`);
    };
    return get() as T;
  },
  async text(path) {
    const sha = /^\/repos\/kruchenburger\/radavod\/contents\/wrangler\.jsonc\?ref=(\w+)$/.exec(path)?.[1];
    if (!sha || !(sha in world.migrations)) throw new Error(`GitHub answered 404 to ${path}`);
    return JSON.stringify({ migrations: world.migrations[sha] });
  },
};

const run = (env: Environment = "test", ref = "refs/heads/main") => gate(gh, { env, sha: SHA, ref });

test("lets a green commit of main go to test", () => run());

for (const ref of ["refs/heads/feat/x", "refs/tags/main", "main", ""]) {
  test(`refuses a run from ${JSON.stringify(ref)}`, () => assert.rejects(run("test", ref), /main only/));
}

test("refuses a commit that is not on main", async () => {
  world.onMain.delete(SHA);
  await assert.rejects(run(), /not on main/);
});

test("refuses when the API compared another commit", async () => {
  world.compare = () => ({ status: "ahead", base_commit: { sha: OLD } });
  await assert.rejects(run(), /not on main/);
});

test("refuses a commit ahead of main", async () => {
  world.compare = (sha) => ({ status: "behind", base_commit: { sha } });
  await assert.rejects(run(), /not on main/);
});

const badCi: [string, () => Ci[], RegExp][] = [
  ["no CI", () => [], /never ran/],
  ["CI of a pull request only", () => [ci({ event: "pull_request" })], /never ran/],
  ["CI of another branch", () => [ci({ head_branch: "feat/x" })], /never ran/],
  ["CI of another commit", () => [ci({ head_sha: OLD })], /never ran/],
  ["CI of a fork", () => [ci({ head_repository: { full_name: "someone/radavod" } })], /never ran/],
  ["another green workflow", () => [ci({ path: ".github/workflows/other.yml" })], /never ran/],
  ["failed CI", () => [ci({ conclusion: "failure" })], /not green/],
  ["cancelled CI", () => [ci({ conclusion: "cancelled" })], /not green/],
  ["CI still running", () => [ci({ status: "in_progress", conclusion: null })], /not green/],
  ["a newer failed run", () => [ci(), ci({ run_number: 2, conclusion: "failure" })], /not green/],
  ["a failed check", () => [ci({ checks: [...ci().checks, { ...ci().checks[0]!, conclusion: "failure" }] })], /check/],
  ["only skipped checks", () => [ci({ checks: [{ ...ci().checks[0]!, conclusion: "skipped" }] })], /check/],
  ["no checks", () => [ci({ checks: [] })], /check/],
  ["a check made by another app", () => [ci({ checks: [{ ...ci().checks[0]!, app: { slug: "x" } }] })], /check/],
];
for (const [name, runs, error] of badCi) {
  test(`refuses ${name}`, async () => {
    world.ciRuns = runs();
    await assert.rejects(run(), error);
  });
}

test("lets prod follow test", async () => {
  world.deploys = [deploy("test", SHA)];
  await run("prod");
});

test("finds the test deploy on a later page", async () => {
  world.deploys = [...Array.from({ length: 150 }, () => deploy("test", OLD)), deploy("test", SHA)];
  await run("prod");
});

const notTested: [string, () => Deploy[]][] = [
  ["no deploys", () => []],
  ["a test deploy of another commit", () => [deploy("test", OLD)]],
  ["a prod deploy only", () => [deploy("prod", SHA)]],
  ["a failed test deploy", () => [deploy("test", SHA, { conclusion: "failure" })]],
  ["a run from a branch of the deploy repository", () => [deploy("test", SHA, { head_sha: STRAY })]],
  ["a run from a branch that was merged later", () => [deploy("test", SHA, { head_branch: "feat/x" })]],
  ["another workflow with the same title", () => [deploy("test", SHA, { path: ".github/workflows/fake.yml" })]],
  ["a push run with the same title", () => [deploy("test", SHA, { event: "push" })]],
  ["a title with more words", () => [deploy("test", SHA, { display_title: `deploy test ${SHA} x` })]],
];
for (const [name, deploys] of notTested) {
  test(`refuses prod after ${name}`, async () => {
    world.deploys = deploys();
    await assert.rejects(run("prod"), /no successful deploy to test/);
  });
}

test("accepts a new migration", async () => {
  world.migrations = { [SHA]: V2, [OLD]: V1 };
  world.deploys = [deploy("test", OLD)];
  await run();
});

test("refuses a rollback past a migration", async () => {
  world.migrations = { [SHA]: V1, [OLD]: V2 };
  world.deploys = [deploy("test", OLD), deploy("test", SHA)];
  await assert.rejects(run(), /do not roll back/);
});

test("counts an older deploy too, when a re-run put another one last", async () => {
  world.migrations = { [SHA]: V1, [OLD]: V2 };
  world.deploys = [deploy("test", SHA), deploy("test", OLD)];
  await assert.rejects(run(), /do not roll back/);
});

test("an unreadable commit matters only when it reached the upload", async () => {
  world.deploys = [deploy("test", STRAY, { conclusion: "failure", steps: [] })];
  await run();
  world.deploys.push(deploy("test", STRAY));
  await assert.rejects(run(), /do not roll back/);
});

test("counts an upload made from a branch", async () => {
  world.migrations = { [SHA]: V1, [OLD]: V2 };
  world.deploys = [deploy("test", OLD, { head_sha: STRAY })];
  await assert.rejects(run(), /do not roll back/);
});

test("refuses a rewritten migration", async () => {
  world.migrations = { [SHA]: [{ tag: "v1", new_sqlite_classes: ["Other"] }], [OLD]: V1 };
  world.deploys = [deploy("test", OLD)];
  await assert.rejects(run(), /do not roll back/);
});

test("counts a deploy that failed after the upload began", async () => {
  world.migrations = { [SHA]: V1, [OLD]: V2 };
  const steps = [{ name: "Upload to Cloudflare", conclusion: "failure" }];
  world.deploys = [deploy("test", OLD, { conclusion: "failure", steps })];
  await assert.rejects(run(), /do not roll back/);
});

test("ignores deploys that never reached the stand, and the other stand", async () => {
  world.migrations = { [SHA]: V1, [OLD]: V2 };
  world.deploys = [
    deploy("test", OLD, { conclusion: "failure", steps: [{ name: "Upload to Cloudflare", conclusion: "skipped" }] }),
    deploy("test", OLD, { conclusion: "failure", steps: [] }),
    deploy("prod", OLD),
  ];
  await run();
});

test("refuses a commit with a migration that deletes data", async () => {
  world.migrations = { [SHA]: [{ tag: "v1", deleted_classes: ["FamilyTree"] }] };
  await assert.rejects(run(), /unknown key deleted_classes/);
});
