import { cors, deleteSyncedSecrets, emptyCors, storeUnavailable} from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

export async function DELETE(request: Request) {
  try {
    return cors(await deleteSyncedSecrets(await getAccountStore(), request));
  } catch (error) {
    return storeUnavailable(error);
  }
}
