import { appendFileSync } from "node:fs";
import { mergeConfig } from "../src/config.ts";
import { appConfig, gate } from "../src/gate.ts";
import { github } from "../src/github.ts";
import { readSettings } from "../src/settings.ts";
import { parseEnvironment, parseSha, versionOf } from "../src/stands.ts";

const env = parseEnvironment(process.env.ENVIRONMENT);
const sha = parseSha(process.env.SHA);
const gh = github(process.env.GITHUB_TOKEN);
await gate(gh, { env, sha, ref: process.env.DEPLOY_REF ?? "" });
// A configuration that will be refused must not cost a build first.
mergeConfig(await appConfig(gh, sha), env, readSettings(), versionOf(sha));
console.log(`${sha} may go to ${env}`);
// The jobs after this one take the commit from here, so they never see an unchecked input.
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sha=${sha}\nenvironment=${env}\n`);
