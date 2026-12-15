import { cors, emptyCors, issueDesktopCode, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
export const runtime = "nodejs";
export function OPTIONS() { return emptyCors(); }
export async function POST(request: Request) {
  try { return cors(await issueDesktopCode(await getAccountStore(), request)); }
  catch (error) { return storeUnavailable(error); }
}
