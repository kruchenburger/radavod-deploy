import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { copyBuild } from "../src/artifact.ts";

let dir: string;
let from: string;
let to: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "radavod-"));
  from = join(dir, "from");
  to = join(dir, "to");
  mkdirSync(join(from, "worker"), { recursive: true });
  mkdirSync(join(from, "client", "assets"), { recursive: true });
  write("worker/index.js");
  write("client/index.html");
  write("client/_headers");
  write("client/assets/index-Ab_1.js");
  write("client/assets/roboto-slab-cyrillic-wght-normal-x.woff2");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (path: string) => writeFileSync(join(from, path), "x");

test("copies a build", () => {
  copyBuild(from, to);
  assert.deepEqual(readdirSync(to, { recursive: true }).map((f) => String(f).replaceAll("\\", "/")).toSorted(), [
    "client",
    "client/_headers",
    "client/assets",
    "client/assets/index-Ab_1.js",
    "client/assets/roboto-slab-cyrillic-wght-normal-x.woff2",
    "client/index.html",
    "worker",
    "worker/index.js",
  ]);
});

for (const path of [
  ".env",
  "wrangler.json",
  "worker/.env",
  "worker/extra.js",
  "client/.env",
  "client/.assetsignore",
  "client/assets/.dev.vars",
  "client/_worker.js",
  "client/a b.txt",
]) {
  test(`refuses ${path}`, () => {
    write(path);
    assert.throws(() => copyBuild(from, to), /build: /);
  });
}

test("refuses a folder that is there already", () => {
  mkdirSync(to);
  assert.throws(() => copyBuild(from, to), /EEXIST/);
});

for (const path of ["worker/index.js", "client/index.html", "client"]) {
  test(`refuses a build without ${path}`, () => {
    rmSync(join(from, path), { recursive: true });
    assert.throws(() => copyBuild(from, to));
  });
}

test("refuses a symbolic link", (t) => {
  try {
    symlinkSync(join(dir, "outside"), join(from, "client", "link"));
  } catch {
    return t.skip("this machine may not create links");
  }
  assert.throws(() => copyBuild(from, to), /neither a file nor a folder/);
});

test("refuses a linked folder", () => {
  mkdirSync(join(dir, "outside"));
  writeFileSync(join(dir, "outside", "index.html"), "x");
  rmSync(join(from, "client"), { recursive: true });
  // A junction needs no rights on Windows and is a plain link elsewhere.
  symlinkSync(join(dir, "outside"), join(from, "client"), "junction");
  assert.throws(() => copyBuild(from, to), /expected a folder/);
});
