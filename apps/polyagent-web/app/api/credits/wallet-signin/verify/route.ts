import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { walletSignIn } from "@/lib/credits/wallet-signin";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * POST /api/credits/wallet-signin/verify — { address, signature } over
 * the sign-in message from the nonce step. Returns the same session as
 * the Privy exchange (sessionToken, email, userId, syncSalt) plus the
 * wallet address, whether the account is new, and any trial granted.
 */
export async function POST(request: Request) {
  try {
    return cors(await walletSignIn(await getAccountStore(), process.env, request));
  } catch (error) {
    return cors(storeUnavailable(error));
  }
}
