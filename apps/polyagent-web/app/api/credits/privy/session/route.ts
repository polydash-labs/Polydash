import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { privySignIn } from "@/lib/credits/privy";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

export async function POST(request: Request) {
  try {
    return cors(await privySignIn(await getAccountStore(), process.env, request));
  } catch (error) {
    return cors(storeUnavailable(error));
  }
}
