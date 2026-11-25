import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { titleSha } from "../src/gate.ts";
import { DEPLOY_REPO, parseEnvironment, parseSha } from "../src/stands.ts";

// A rollback is a deploy of an older commit through the same workflow and the same checks.
const env = parseEnvironment(process.argv[2]);
const gh = (args: string[]) => execFileSync("gh", args, { encoding: "utf8" });

type Row = { displayTitle: string; createdAt: string; url: string };
const list = ["run", "list", "-R", DEPLOY_REPO, "-w", "deploy.yml", "-e", "workflow_dispatch", "-b", "main"];
const rows: Row[] = JSON.parse(gh([...list, "-s", "success", "-L", "200", "--json", "displayTitle,createdAt,url"]));
const deploys = rows
  .map((row) => ({ ...row, sha: titleSha({ display_title: row.displayTitle }, env) }))
  .filter((row) => row.sha !== undefined);

if (process.argv[3] === undefined) {
  for (const { sha, createdAt, url } of deploys) console.log(`${sha}  ${createdAt}  ${url}`);
  console.log(`\nnode bin/rollback.ts ${env} <sha>`);
} else {
  const sha = parseSha(process.argv[3]);
  if (!deploys.some((row) => row.sha === sha)) throw new Error(`${sha} was never deployed to ${env} successfully`);
  console.log(`Deploy ${sha} to ${env}. Only the code goes back.`);
  console.log("Durable Object migrations and the data inside the objects do NOT roll back.");
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await ask.question(`Type "${env}" to start: `);
  ask.close();
  if (answer !== env) throw new Error("cancelled");
  const inputs = ["-f", `environment=${env}`, "-f", `sha=${sha}`];
  gh(["workflow", "run", "deploy.yml", "-R", DEPLOY_REPO, "--ref", "main", ...inputs]);
  console.log(`started, see: gh run list -R ${DEPLOY_REPO} -w deploy.yml`);
}
