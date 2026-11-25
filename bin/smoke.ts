import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { healthProblem, pageChecks, retry, type Target } from "../src/smoke.ts";
import { parseEnvironment, parseSha, STANDS, versionOf } from "../src/stands.ts";

const build = process.argv[2];
if (!build) throw new Error("usage: smoke.ts <build folder>");
const file = join(build, "client", "_headers");
const target: Target = {
  domain: STANDS[parseEnvironment(process.env.ENVIRONMENT)].domain,
  version: versionOf(parseSha(process.env.SHA)),
  ...(lstatSync(file, { throwIfNoEntry: false })?.isFile() ? { headersFile: readFileSync(file, "utf8") } : {}),
};
console.log(target.headersFile === undefined ? "the app ships no _headers" : "expected headers come from _headers");

const health = await retry(
  async () => {
    const problem = await healthProblem(target, fetch);
    console.log(`/health: ${problem ?? "ok"}`);
    return problem;
  },
  // A first deploy waits for the DNS record and the certificate.
  { timeoutMs: 15 * 60_000, pauseMs: 15_000 },
);
if (health !== undefined) throw new Error(`/health: ${health}`);

const last = await retry(
  async () => {
    const checks = await pageChecks(target, fetch);
    for (const { name, problem } of checks) console.log(`${name}: ${problem ?? "ok"}`);
    return checks.find((item) => item.problem !== undefined)?.problem;
  },
  { timeoutMs: 60_000, pauseMs: 10_000 },
);
if (last !== undefined) throw new Error(`smoke: ${last}`);
