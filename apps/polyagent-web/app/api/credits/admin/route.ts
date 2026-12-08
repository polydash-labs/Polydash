import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireAdmin } from "@/lib/credits/http";
import { treasuryBalances } from "@/lib/credits/watcher";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

export async function GET(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireAdmin(store, process.env, request);
    if (error || !session) return cors(error ?? json({ error: "Not found." }, 404));
    const [stats, payments, treasury] = await Promise.all([
      store.adminStats(),
      store.listPayments(200),
      treasuryBalances(process.env),
    ]);
    // The admin needs their own user id to attach an unmatched payment
    // to themselves — it is not visible anywhere else in the UI.
    return cors(json({ ok: true, adminUserId: session.userId, ...stats, payments, treasury }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}

/** Manual "attach unmatched payment to user". Writes an audit ledger row. */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireAdmin(store, process.env, request);
    if (error || !session) return cors(error ?? json({ error: "Not found." }, 404));
    const body = await readJson(request);
    const paymentId = typeof body.paymentId === "string" ? body.paymentId : "";
    const userId = typeof body.userId === "string" ? body.userId : "";
    const amountCents = Number(body.amountCents);
    if (!paymentId || !userId || !Number.isFinite(amountCents) || amountCents < 1) {
      return cors(json({ error: "Send paymentId, userId, and amountCents (at least 1)." }, 400));
    }
    const target = await store.getUserById(userId);
    if (!target) return cors(json({ error: "That user does not exist." }, 404));
    const result = await store.attachPayment(paymentId, userId, session.userId, Math.floor(amountCents), Date.now());
    return cors(json({ ok: true, payment: result.payment, credited: result.credited }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
