import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { titleSha } from "../src/gate.ts";
import { DEPLOY_WORKFLOW, UPLOAD_JOB, UPLOAD_STEP } from "../src/stands.ts";

const dir = new URL("../.github/workflows/", import.meta.url);
const workflows = readdirSync(dir).map((name) => {
  const text = readFileSync(new URL(name, dir), "utf8");
  return { name, text, doc: parse(text) };
});
const deploy = workflows.find(({ name }) => `.github/workflows/${name}` === DEPLOY_WORKFLOW)!;
const build = workflows.find(({ name }) => name === "build.yml")!;
const jobsOf = (doc: any): [string, any][] => Object.entries(doc.jobs);

test("the workflows are the expected ones", () => {
  assert.deepEqual(workflows.map(({ name }) => name).toSorted(), ["build.yml", "ci.yml", "deploy.yml"]);
});

for (const { name, text, doc } of workflows) {
  test(`${name}: actions are pinned by commit and keep no credentials`, () => {
    for (const [, job] of jobsOf(doc)) {
      const uses = [job.uses, ...(job.steps ?? []).map((step: any) => step.uses)].filter((use) => use !== undefined);
      for (const use of uses) assert.match(use, /^(\.\/\.github\/workflows\/build\.yml|actions\/[\w-]+@[0-9a-f]{40})$/);
      for (const step of job.steps ?? []) {
        if (step.uses?.startsWith("actions/checkout@")) assert.equal(step.with["persist-credentials"], false);
        if (step.uses?.startsWith("actions/setup-node@")) assert.equal(step.with["package-manager-cache"], false);
      }
    }
  });

  test(`${name}: permissions are read only and set per job`, () => {
    assert.deepEqual(doc.permissions, {});
    for (const [, job] of jobsOf(doc)) {
      assert.ok(job.permissions);
      for (const [scope, level] of Object.entries(job.permissions)) {
        assert.ok(["contents", "actions"].includes(scope));
        assert.equal(level, "read");
      }
    }
  });

  test(`${name}: no expression inside a script, no tracing, no cache, no inherited secrets`, () => {
    for (const [, job] of jobsOf(doc)) {
      assert.equal(job.secrets, undefined);
      assert.equal(job.if, undefined);
      assert.equal(job["continue-on-error"], undefined);
      for (const step of job.steps ?? []) {
        assert.equal(step.if, undefined);
        assert.equal(step["continue-on-error"], undefined);
        assert.doesNotMatch(step.run ?? "", /\$\{\{|set -x/);
      }
    }
    for (const event of ["pull_request_target", "workflow_run"]) assert.ok(!(event in doc.on));
    assert.doesNotMatch(text, /actions\/cache/);
  });
}

/** Every use of the secrets context in a parsed file, so that comments do not count. */
const secretsIn = (value: unknown) => JSON.stringify(value).match(/\bsecrets\s*[.[]\s*['"]?\w+/gi) ?? [];

test("the secrets are in one step of one job and nowhere else", () => {
  for (const { name, doc } of workflows.filter(({ name }) => name !== "deploy.yml")) assert.deepEqual(secretsIn(doc), [], name);
  const step = deploy.doc.jobs[UPLOAD_JOB].steps.at(-1);
  assert.equal(step.name, UPLOAD_STEP);
  assert.deepEqual(secretsIn(deploy.doc), secretsIn(step.env));
  assert.deepEqual(secretsIn(step.env), ["secrets.CLOUDFLARE_API_TOKEN", "secrets.SETUP_CODE_PROD", "secrets.SETUP_CODE_TEST"]);
  assert.equal(step.env.CLOUDFLARE_API_TOKEN, "${{ secrets.CLOUDFLARE_API_TOKEN }}");
  // Each stand gets its own code or none: the test code never falls through to prod.
  assert.equal(
    step.env.SETUP_CODE,
    "${{ needs.gate.outputs.environment == 'prod' && secrets.SETUP_CODE_PROD || " +
      "needs.gate.outputs.environment == 'test' && secrets.SETUP_CODE_TEST || '' }}",
  );
  // It works in the assembled folder, where the build could plant nothing.
  assert.equal(step["working-directory"], "${{ runner.temp }}/release");
});

test("the setup code is sent from a file, never printed or put on a command line", () => {
  const { run } = deploy.doc.jobs[UPLOAD_JOB].steps.at(-1);
  assert.match(run, /jq -n '\{SETUP_CODE: env\.SETUP_CODE\}' > "\$file"/);
  assert.match(run, /echo "::add-mask::\$SETUP_CODE"/);
  assert.match(run, /trap 'rm -f "\$file"' EXIT/);
  // The value appears only in the emptiness check, the length check and the mask.
  const uses = run.split("\n").filter((line: string) => /\$\{?SETUP_CODE\b/.test(line));
  assert.equal(uses.length, 3);
  for (const line of uses) assert.doesNotMatch(line, /GITHUB_STEP_SUMMARY|::warning::|::notice::/);
});

test("the job with the token runs nothing of the app", () => {
  const { steps } = deploy.doc.jobs[UPLOAD_JOB];
  const runs = steps.map((step: any) => step.run).filter((run: unknown) => run !== undefined);
  assert.equal(runs.length, 4);
  assert.equal(runs[0], "npm ci --omit=dev --ignore-scripts --no-audit --no-fund");
  assert.equal(runs[1], "node bin/gate.ts");
  assert.equal(runs[2], 'node bin/release.ts "$RUNNER_TEMP/build" "$RUNNER_TEMP/release"');
  assert.match(runs[3], /node_modules\/\.bin\/wrangler" deploy --config wrangler\.json "\$\{extra\[@\]\}"\n$/);
  assert.doesNotMatch(runs.join("\n"), /pnpm|npm run|npx/);
  for (const step of steps) assert.notEqual(step.with?.repository, "kruchenburger/radavod");
});

test("the job that runs the app gets only the commit", () => {
  assert.deepEqual(Object.keys(build.doc.on.workflow_call), ["inputs"]);
  assert.deepEqual(Object.keys(build.doc.jobs), ["build"]);
  assert.deepEqual(build.doc.jobs.build.permissions, { contents: "read" });
  assert.doesNotMatch(build.text, /github\.token|GITHUB_TOKEN|vars\./);
  assert.match(build.text, /pnpm install --frozen-lockfile/);
});

test("the build runs a fixed list of guards, each of which must exist", () => {
  const guards = build.doc.jobs.build.steps.find((step: any) => step.name === "Guards");
  assert.deepEqual(guards.run.trim().split("\n"), [
    "pnpm run guard:ddd",
    "pnpm run guard:copy",
    "pnpm run guard:data",
    "pnpm run guard:licenses",
  ]);
});

test("deploy is started by hand, waits its turn per stand and passes the gate first", () => {
  const { doc } = deploy;
  assert.deepEqual(Object.keys(doc.on), ["workflow_dispatch"]);
  assert.deepEqual(doc.on.workflow_dispatch.inputs.environment.options, ["test", "prod"]);
  assert.deepEqual(doc.concurrency, { group: "deploy-${{ inputs.environment }}", "cancel-in-progress": false });
  assert.deepEqual(Object.keys(doc.jobs), ["gate", "build", "deploy", "smoke"]);
  assert.equal(doc.jobs.build.needs, "gate");
  assert.deepEqual(doc.jobs.deploy.needs, ["gate", "build"]);
  assert.deepEqual(doc.jobs.smoke.needs, ["gate", "deploy"]);
  // After the gate nobody reads the raw inputs again.
  const rest = deploy.text.slice(deploy.text.indexOf("\n  build:"));
  assert.doesNotMatch(rest, /inputs\./);
});

test("the run title is what the gate reads", () => {
  const sha = "a".repeat(40);
  const title = deploy.doc["run-name"].replace("${{ inputs.environment }}", "test").replace("${{ inputs.sha }}", sha);
  assert.equal(titleSha({ display_title: title }, "test"), sha);
  assert.equal(titleSha({ display_title: title }, "prod"), undefined);
});
