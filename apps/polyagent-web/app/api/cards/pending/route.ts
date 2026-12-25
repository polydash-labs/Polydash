import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { pendingHandoffs } from "@/lib/approval-handoff";
import { json, requireSession } from "@/lib/credits/http";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export function OPTIONS(){return emptyCors();}
/** GET /api/cards/pending — desktop/mobile poll for hosted-drafted cards awaiting approve/sign. Session auth; approve via POST /api/cards/approve, sign via POST /api/cards/sign. */
export async function GET(request: Request){
 try{const store=await getAccountStore();const{session,error}=await requireSession(store,request);
 if(error||!session)return cors(error??json({error:"Sign in again."},401));
 const cards=await store.listBrokerCards(session.userId,100);
 return cors(json({ok:true,pending:pendingHandoffs(cards)}));}
 catch(err){return cors(storeUnavailable(err));}}
