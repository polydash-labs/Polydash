import { emptyCors, requestMagicLink, cors } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

export async function POST(request: Request) {
  return cors(await requestMagicLink(await getAccountStore(), process.env, request));
}
