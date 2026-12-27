const REPO_API = 'https://api.github.com/repos/pq402/pq402';
/** Below this, the site leaves the number out. */
export const MIN_STARS = 5;

/**
 * The repository's stars, or null when there are fewer than MIN_STARS or GitHub doesn't answer. Next.js keeps the
 * answer for 15 minutes, so visitors never call GitHub and one server asks it at most a few times an hour.
 */
export async function githubStars(): Promise<number | null> {
  try {
    const response = await fetch(REPO_API, {
      signal: AbortSignal.timeout(2000), next: { revalidate: 900 },
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'pq402-web', 'x-github-api-version': '2022-11-28' },
    });
    if (!response.ok) return null;
    const count = ((await response.json()) as { stargazers_count?: unknown } | null)?.stargazers_count;
    return typeof count === 'number' && Number.isSafeInteger(count) && count >= MIN_STARS ? count : null;
  } catch { return null; }
}
