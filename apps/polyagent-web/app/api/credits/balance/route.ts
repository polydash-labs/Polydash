import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, requireSession } from "@/lib/credits/http";
import { POLYDASH_BUY_URL, treasuryAddress, trialCents } from "@/lib/credits/constants";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

export async function GET(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const account = await store.ensureCreditAccount(session.userId);
    const wallets = await store.getWallets(session.userId);
    const ledger = await store.listLedger(session.userId, 20);
    return cors(json({
      ok: true,
      userId: session.userId,
      email: session.email,
      balanceCents: account.balanceCents,
      trialGrantedAt: account.trialGrantedAt,
      trialEnabled: trialCents(process.env) > 0,
      wallets: wallets.map((w) => w.address),
      ledger,
      treasuryAddress: treasuryAddress(process.env),
      polydashBuyUrl: POLYDASH_BUY_URL,
    }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
