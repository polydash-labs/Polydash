import { cors, deleteSyncedSecrets, emptyCors } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

export async function DELETE(request: Request) {
  return cors(await deleteSyncedSecrets(await getAccountStore(), request));
}
