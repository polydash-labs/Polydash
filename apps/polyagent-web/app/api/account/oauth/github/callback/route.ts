import { githubCallback, storeUnavailable} from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    return githubCallback(await getAccountStore(), process.env, request);
  } catch (error) {
    return storeUnavailable(error);
  }
}
