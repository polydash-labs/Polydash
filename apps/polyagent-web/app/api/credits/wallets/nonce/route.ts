import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { walletNonce } from "@/lib/credits/wallets";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

export async function POST(request: Request) {
  try {
    return cors(await walletNonce(await getAccountStore(), request));
  } catch (error) {
    return cors(storeUnavailable(error));
  }
}
