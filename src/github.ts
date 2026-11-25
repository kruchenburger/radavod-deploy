/** Reads the GitHub REST API. Anything but a 2xx answer is an error, so a check never passes on silence. */
export type GitHub = { json<T>(path: string): Promise<T>; text(path: string): Promise<string> };

export function github(token: string | undefined): GitHub {
  async function get(path: string, accept: string): Promise<Response> {
    const res = await fetch(`https://api.github.com${path}`, {
      headers: {
        accept,
        "user-agent": "radavod-deploy",
        "x-github-api-version": "2022-11-28",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} to ${path}`);
    return res;
  }
  return {
    json: async <T>(path: string) => (await (await get(path, "application/vnd.github+json")).json()) as T,
    text: async (path) => (await get(path, "application/vnd.github.raw+json")).text(),
  };
}
