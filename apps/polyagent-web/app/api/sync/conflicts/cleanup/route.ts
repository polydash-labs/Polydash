import { cleanupConflicts, cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

export async function POST(request: Request) {
  try {
    return cors(await cleanupConflicts(await getAccountStore(), request));
  } catch (error) {
    return storeUnavailable(error);
  }
}
