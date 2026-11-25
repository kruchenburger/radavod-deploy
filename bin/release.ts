import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { copyBuild } from "../src/artifact.ts";
import { mergeConfig } from "../src/config.ts";
import { appConfig } from "../src/gate.ts";
import { github } from "../src/github.ts";
import { readSettings } from "../src/settings.ts";
import { parseEnvironment, parseSha, versionOf } from "../src/stands.ts";

const [build, out] = process.argv.slice(2);
if (!build || !out) throw new Error("usage: release.ts <build folder> <new folder>");
const env = parseEnvironment(process.env.ENVIRONMENT);
const sha = parseSha(process.env.SHA);

const config = mergeConfig(await appConfig(github(process.env.GITHUB_TOKEN), sha), env, readSettings(), versionOf(sha));
copyBuild(build, out);
writeFileSync(join(out, "wrangler.json"), `${JSON.stringify(config, null, 2)}\n`);
