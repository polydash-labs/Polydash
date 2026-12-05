/**
 * Build stamp for /api/version. Production deploys are CLI uploads without git
 * metadata, so the source commit is written here just before the deploy
 * (VERCEL_GIT_COMMIT_SHA is used instead when a git-linked deploy sets it).
 * Update GIT_SHA / BUILT_FROM on every deploy so live drift shows at once.
 */
export const BUILD_INFO = {
  gitSha: 'b8335c3b32348dbc7407fdfcfdd77ba98d6dadb7',
  builtFrom: 'polydash-labs/Polydash fix/errors-agent-chat-h1-interim-2026-12-05 (live dpl_J6wguqVUBNWMentiTFXJHQguuToj + main 4a2ed65 lockdown and launch terms)',
  stampedAt: '2026-12-05T17:53:18Z',
} as const;
