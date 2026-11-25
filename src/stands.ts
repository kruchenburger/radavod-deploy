/** What each stand must be. The settings files repeat it, so one edit alone never moves a deploy. */
export const STANDS = {
  test: { name: "radavod-test", domain: "radavod.stg.kruchenburger.dev" },
  prod: { name: "radavod", domain: "radavod.kruchenburger.dev" },
} as const;

export type Environment = keyof typeof STANDS;

export const APP_REPO = "kruchenburger/radavod";
export const DEPLOY_REPO = "kruchenburger/radavod-deploy";
export const DEPLOY_WORKFLOW = ".github/workflows/deploy.yml";
/** Names from deploy.yml: the gate looks for this step in older runs. */
export const UPLOAD_JOB = "deploy";
export const UPLOAD_STEP = "Upload to Cloudflare";

export function parseEnvironment(value: string | undefined): Environment {
  if (value === "test" || value === "prod") return value;
  throw new Error("environment must be test or prod");
}

/** Only a full lower-case SHA: a branch or a tag could move between the check and the build. */
export function parseSha(value: string | undefined): string {
  if (value !== undefined && /^[0-9a-f]{40}$/.test(value)) return value;
  throw new Error("sha must be 40 lower-case hex characters");
}

export function versionOf(sha: string): string {
  return parseSha(sha).slice(0, 12);
}
