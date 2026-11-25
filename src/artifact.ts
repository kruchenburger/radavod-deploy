import { copyFileSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Copies the build into a fresh folder, file by file. The build ran third-party code, and wrangler
 * reads `.env`, `.wrangler` and more from the folder it works in: a planted `.env` could point the
 * API, and the token with it, somewhere else.
 */
export function copyBuild(from: string, to: string): void {
  mkdirSync(to); // fails when it exists, so nothing is left over from before
  expectNames(from, ["client", "worker"]);
  expectNames(join(from, "worker"), ["index.js"]);
  copyTree(join(from, "worker"), join(to, "worker"));
  copyTree(join(from, "client"), join(to, "client"));
  for (const file of [join(to, "worker", "index.js"), join(to, "client", "index.html")]) {
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error("build: a main file is missing");
  }
}

function expectNames(dir: string, names: string[]): void {
  if (!lstatSync(dir).isDirectory()) throw new Error("build: expected a folder");
  if (readdirSync(dir).toSorted().join("\n") !== names.join("\n")) {
    throw new Error(`build: a folder must hold only ${names.join(", ")}`);
  }
}

function copyTree(from: string, to: string): void {
  if (!lstatSync(from).isDirectory()) throw new Error("build: expected a folder");
  mkdirSync(to);
  for (const name of readdirSync(from)) {
    // A leading dot is never allowed. `_worker.js` would be one more program.
    if (!/^\w[\w.@-]*$/.test(name) || name === "_worker.js" || name === "node_modules") {
      throw new Error(`build: unexpected file ${JSON.stringify(name)}`);
    }
    const source = join(from, name);
    const stat = lstatSync(source);
    if (stat.isDirectory()) copyTree(source, join(to, name));
    else if (stat.isFile()) copyFileSync(source, join(to, name));
    else throw new Error(`build: ${JSON.stringify(name)} is neither a file nor a folder`);
  }
}
