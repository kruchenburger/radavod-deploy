import { readFileSync } from "node:fs";
import { parseJsonc, type Settings } from "./config.ts";

export function readSettings(): Settings {
  return { test: read("test"), prod: read("prod") };
}

function read(name: string) {
  const what = `settings/${name}.json`;
  return parseJsonc(readFileSync(new URL(`../${what}`, import.meta.url), "utf8"), what);
}
