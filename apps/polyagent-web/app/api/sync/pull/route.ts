import { cors, emptyCors, pullBlobs } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

export async function GET(request: Request) {
  return cors(await pullBlobs(await getAccountStore(), request));
}
