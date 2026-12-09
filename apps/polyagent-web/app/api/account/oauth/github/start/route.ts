import { githubStart, storeUnavailable} from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return githubStart(await getAccountStore(), process.env, request);
}
