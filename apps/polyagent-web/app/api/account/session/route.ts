import { cors, deleteSession, emptyCors, readSession, storeUnavailable} from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

export async function GET(request: Request) {
  try {
    return cors(await readSession(await getAccountStore(), request));
  } catch (error) {
    return storeUnavailable(error);
  }
}

export async function DELETE(request: Request) {
  try {
    return cors(await deleteSession(await getAccountStore(), request));
  } catch (error) {
    return storeUnavailable(error);
  }
}
