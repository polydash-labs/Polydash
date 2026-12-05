/**
 * Build stamp for /api/version. Production deploys are CLI uploads without git
 * metadata, so the source commit is written here just before the deploy
 * (VERCEL_GIT_COMMIT_SHA is used instead when a git-linked deploy sets it).
 * Update GIT_SHA / BUILT_FROM on every deploy so live drift shows at once.
 */
export const BUILD_INFO = {
  gitSha: 'unstamped',
  builtFrom: 'unstamped',
  stampedAt: 'unstamped',
} as const;
