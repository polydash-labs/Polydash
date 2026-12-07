export interface AccountSession {
  sessionToken: string;
  email: string;
  userId: string;
  syncSalt: string;
}

function root(baseUrl: string): string {
  return baseUrl.replace(/\/$/, "");
}

async function readError(response: Response): Promise<string> {
  const body = await response.json().catch(() => ({})) as { error?: string };
  return body.error || `The account service returned ${response.status}.`;
}

export async function requestMagicCode(baseUrl: string, email: string, fetchImpl: typeof fetch = fetch): Promise<{ devCode: string | null }> {
  const response = await fetchImpl(`${root(baseUrl)}/api/account/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const body = await response.json().catch(() => ({})) as { error?: string; devCode?: string };
  if (!response.ok) throw new Error(body.error || "Could not send the code.");
  return { devCode: typeof body.devCode === "string" ? body.devCode : null };
}

export async function verifyMagicCode(baseUrl: string, email: string, code: string, fetchImpl: typeof fetch = fetch): Promise<AccountSession> {
  const response = await fetchImpl(`${root(baseUrl)}/api/account/verify`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, code }),
  });
  if (!response.ok) throw new Error(await readError(response));
  const body = await response.json() as Partial<AccountSession>;
  if (!body.sessionToken || !body.email || !body.userId || !body.syncSalt) throw new Error("The account service returned an incomplete session.");
  return { sessionToken: body.sessionToken, email: body.email, userId: body.userId, syncSalt: body.syncSalt };
}

export async function fetchSession(baseUrl: string, sessionToken: string, fetchImpl: typeof fetch = fetch): Promise<{ email: string; syncSalt: string } | null> {
  const response = await fetchImpl(`${root(baseUrl)}/api/account/session`, {
    headers: { authorization: `Bearer ${sessionToken}` },
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(await readError(response));
  const body = await response.json() as { email?: string; syncSalt?: string };
  if (!body.email || !body.syncSalt) return null;
  return { email: body.email, syncSalt: body.syncSalt };
}

export async function deleteSyncedApiKeys(baseUrl: string, sessionToken: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await fetchImpl(`${root(baseUrl)}/api/sync/api-keys`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${sessionToken}` },
  });
  if (!response.ok) throw new Error(await readError(response));
}

export function githubSignInUrl(baseUrl: string): string {
  return `${root(baseUrl)}/api/account/oauth/github/start`;
}
