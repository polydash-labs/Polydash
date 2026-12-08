import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { walletSignInNonce } from "@/lib/credits/wallet-signin";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * POST /api/credits/wallet-signin/nonce — unauthenticated: a nonce is
 * not a secret, the signature is the proof. Distinct from the link-flow
 * nonce (POST /api/credits/wallets/nonce), which needs a session.
 */
export async function POST(request: Request) {
  try {
    return cors(await walletSignInNonce(await getAccountStore(), request));
  } catch (error) {
    return cors(storeUnavailable(error));
  }
}
