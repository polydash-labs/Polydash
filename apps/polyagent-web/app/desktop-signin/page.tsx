"use client";
import { useCallback, useState } from "react";
import { EmailSignInGate, WalletSignInGate } from "@/components/auth/sign-in-gate";
export default function DesktopSignInPage() {
  const [result, setResult] = useState<{ email: string; code: string } | null>(null);
  const [error, setError] = useState("");
  const onSession = useCallback(async (sessionToken: string) => {
    const res = await fetch("/api/account/desktop-code", { method: "POST", headers: { authorization: `Bearer ${sessionToken}` } });
    const body = await res.json().catch(() => ({})) as { email?: string; code?: string; error?: string };
    if (!res.ok || !body.code || !body.email) { setError(body.error ?? "Could not make a desktop code. Try again."); return; }
    setResult({ email: body.email, code: body.code });
  }, []);
  return (
    <main style={{ maxWidth: 560, margin: "60px auto", padding: 24, fontFamily: "system-ui" }}>
      <h1>Sign in to Polyagent desktop</h1>
      {result ? (
        <div>
          <p>Signed in as <strong>{result.email}</strong>. Enter this code in the desktop app within 15 minutes:</p>
          <p style={{ fontSize: 36, letterSpacing: 4, fontWeight: 700 }}>{result.code}</p>
          <p>Use the same email or wallet ID shown above in the desktop app. The code works once.</p>
        </div>
      ) : (
        <div>
          <p>Sign in with a crypto wallet or email, and we will show a one-time code for the desktop app. No emailed code needed.</p>
          <WalletSignInGate onSession={(t) => void onSession(t)} />
          <EmailSignInGate onSession={(t) => void onSession(t)} />
          {error && <p>{error}</p>}
        </div>
      )}
    </main>
  );
}
