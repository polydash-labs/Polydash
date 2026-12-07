import { cors, deleteSession, emptyCors, readSession } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

export async function GET(request: Request) {
  return cors(await readSession(await getAccountStore(), request));
}

export async function DELETE(request: Request) {
  return cors(await deleteSession(await getAccountStore(), request));
}
