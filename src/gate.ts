import { isDeepStrictEqual } from "node:util";
import { type Json, type Migration, parseJsonc, readMigrations } from "./config.ts";
import type { GitHub } from "./github.ts";
import { APP_REPO, DEPLOY_REPO, DEPLOY_WORKFLOW, type Environment, UPLOAD_JOB, UPLOAD_STEP } from "./stands.ts";

const CI_WORKFLOW = ".github/workflows/ci.yml";
const PAGE = 100;
/** GitHub lists at most 1000 runs. */
const MAX_PAGES = 10;

export type Run = {
  id: number;
  path: string;
  event: string;
  head_branch: string | null;
  head_sha: string;
  status: string;
  conclusion: string | null;
  display_title: string;
  run_number: number;
  check_suite_id: number;
  head_repository: { full_name: string } | null;
};
type Job = { name: string; steps?: { name: string; conclusion: string | null }[] };

export type GateInput = { env: Environment; sha: string; ref: string };

/** Throws with the reason when the commit must not reach the stand. */
export async function gate(gh: GitHub, { env, sha, ref }: GateInput): Promise<void> {
  if (ref !== "refs/heads/main") throw new Error("deploys run from main only");
  await requireOnMain(gh, sha);
  await requireGreenCi(gh, sha);
  if (env === "prod") await requireTested(gh, sha);
  await requireMigrations(gh, env, sha);
}

async function mainOf(gh: GitHub, repo: string): Promise<string> {
  return (await gh.json<{ object: { sha: string } }>(`/repos/${repo}/git/ref/heads/main`)).object.sha;
}

async function isAncestor(gh: GitHub, repo: string, sha: string, main: string): Promise<boolean> {
  const compare = await gh.json<{ status: string; base_commit: { sha: string } }>(
    `/repos/${repo}/compare/${sha}...${main}?per_page=1`,
  );
  return ["ahead", "identical"].includes(compare.status) && compare.base_commit.sha === sha;
}

/** A fork's commit is readable through the same repository, so being readable proves nothing. */
async function requireOnMain(gh: GitHub, sha: string): Promise<void> {
  if (!(await isAncestor(gh, APP_REPO, sha, await mainOf(gh, APP_REPO)))) {
    throw new Error(`the commit is not on main of ${APP_REPO}`);
  }
}

/**
 * The run of CI for a push to main. A commit inside a merged branch is an ancestor of main too and has
 * its own green run, but nobody reviewed the tree in that state: it never was the tip of main.
 */
async function requireGreenCi(gh: GitHub, sha: string): Promise<void> {
  const { workflow_runs } = await gh.json<{ workflow_runs: Run[] }>(
    `/repos/${APP_REPO}/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&branch=main&per_page=${PAGE}`,
  );
  const run = workflow_runs
    .filter((r) => isRunOf(r, CI_WORKFLOW, "push", APP_REPO) && r.head_branch === "main" && r.head_sha === sha)
    .toSorted((a, b) => b.run_number - a.run_number)[0];
  if (!run) throw new Error("CI never ran for this commit as main");
  if (run.status !== "completed" || run.conclusion !== "success") throw new Error("CI of this commit is not green");

  const { check_runs } = await gh.json<{
    check_runs: { status: string; conclusion: string | null; app: { slug: string } | null }[];
  }>(`/repos/${APP_REPO}/check-suites/${run.check_suite_id}/check-runs?filter=latest&per_page=${PAGE}`);
  const checks = check_runs.filter((check) => check.app?.slug === "github-actions");
  const passed = checks.filter((check) => check.status === "completed" && check.conclusion === "success");
  const skipped = checks.filter((check) => check.conclusion === "skipped");
  if (passed.length === 0 || passed.length + skipped.length !== checks.length) {
    throw new Error("a CI check of this commit did not succeed");
  }
}

/**
 * The proof of a test deploy is the run itself: its workflow, commit, inputs (in the title) and result
 * come from GitHub, so pushing a branch or calling the deployments API does not make one.
 */
async function requireTested(gh: GitHub, sha: string): Promise<void> {
  const main = await mainOf(gh, DEPLOY_REPO);
  for await (const { run, deployed } of deployRuns(gh, "test", "&status=success")) {
    if (run.conclusion !== "success" || deployed !== sha || run.head_branch !== "main") continue;
    // A tag may be called main too. A branch commit is no proof even after it is merged.
    if (await isAncestor(gh, DEPLOY_REPO, run.head_sha, main)) return;
  }
  throw new Error("this commit has no successful deploy to test");
}

/**
 * Durable Object migrations go forward only. Whatever the stand has ever been sent must be the beginning
 * of what this commit declares. Every run counts, whatever its branch and result: it may have changed
 * the stand, and a re-run may put an old one last.
 */
async function requireMigrations(gh: GitHub, env: Environment, sha: string): Promise<void> {
  const target = await migrationsAt(gh, sha);
  const known = new Map<string, boolean>();
  for await (const { run, deployed } of deployRuns(gh, env, "")) {
    if (!known.has(deployed)) known.set(deployed, await isPrefix(gh, deployed, target));
    if (!known.get(deployed) && (await uploadStarted(gh, run.id))) {
      throw new Error("the stand has Durable Object migrations this commit does not know; they do not roll back");
    }
  }
}

/** A commit that cannot be read counts as unknown: it matters only when a run of it reached the upload. */
async function isPrefix(gh: GitHub, deployed: string, target: Migration[]): Promise<boolean> {
  try {
    const applied = await migrationsAt(gh, deployed);
    return isDeepStrictEqual(applied, target.slice(0, applied.length));
  } catch {
    return false;
  }
}

async function migrationsAt(gh: GitHub, sha: string): Promise<Migration[]> {
  return readMigrations(await appConfig(gh, sha));
}

/** Read from the commit itself, never from the build. */
export async function appConfig(gh: GitHub, sha: string): Promise<Json> {
  return parseJsonc(await gh.text(`/repos/${APP_REPO}/contents/wrangler.jsonc?ref=${sha}`), "wrangler.jsonc");
}

/** Newest first. The list of all runs, because the list of one workflow is 404 until main has it. */
async function* deployRuns(
  gh: GitHub,
  env: Environment,
  filter: string,
): AsyncGenerator<{ run: Run; deployed: string }> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { workflow_runs } = await gh.json<{ workflow_runs: Run[] }>(
      `/repos/${DEPLOY_REPO}/actions/runs?event=workflow_dispatch${filter}&per_page=${PAGE}&page=${page}`,
    );
    for (const run of workflow_runs) {
      const deployed = titleSha(run, env);
      if (deployed && isRunOf(run, DEPLOY_WORKFLOW, "workflow_dispatch", DEPLOY_REPO)) yield { run, deployed };
    }
    if (workflow_runs.length < PAGE) return;
  }
}

/** A run that failed after the upload began may have applied its migrations. */
async function uploadStarted(gh: GitHub, runId: number): Promise<boolean> {
  const { jobs } = await gh.json<{ jobs: Job[] }>(
    `/repos/${DEPLOY_REPO}/actions/runs/${runId}/jobs?filter=all&per_page=${PAGE}`,
  );
  return jobs
    .filter((job) => job.name === UPLOAD_JOB)
    .flatMap((job) => job.steps ?? [])
    .some((step) => step.name === UPLOAD_STEP && step.conclusion !== "skipped");
}

function isRunOf(run: Run, path: string, event: string, repo: string): boolean {
  return run.path.split("@")[0] === path && run.event === event && run.head_repository?.full_name === repo;
}

/** The title is `run-name` of deploy.yml. */
export function titleSha(run: Pick<Run, "display_title">, env: Environment): string | undefined {
  return new RegExp(`^deploy ${env} ([0-9a-f]{40})$`).exec(run.display_title)?.[1];
}
