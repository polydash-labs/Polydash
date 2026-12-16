/** Validate a pasted bot token before saving it to the keychain. */
export async function validateBotToken(
  id: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; label: string } | { ok: false; error: string }> {
  try {
    if (id === "telegram") {
      const res = await fetchImpl(`https://api.telegram.org/bot${token}/getMe`);
      const body = (await res.json().catch(() => null)) as { ok?: boolean; result?: { username?: string; first_name?: string } } | null;
      if (!res.ok || !body?.ok) return { ok: false, error: "Telegram did not accept that token. Copy it again from @BotFather." };
      return { ok: true, label: body.result?.username ? `@${body.result.username}` : (body.result?.first_name ?? "Telegram bot") };
    }
    if (id === "discord") {
      const res = await fetchImpl("https://discord.com/api/v10/users/@me", { headers: { Authorization: `Bot ${token}` } });
      const body = (await res.json().catch(() => null)) as { username?: string } | null;
      if (!res.ok || !body?.username) return { ok: false, error: "Discord did not accept that token. Reset it in the developer portal and paste the new one." };
      return { ok: true, label: body.username };
    }
    return { ok: true, label: "" };
  } catch {
    return { ok: false, error: "Could not check that token — check your connection and try again." };
  }
}
