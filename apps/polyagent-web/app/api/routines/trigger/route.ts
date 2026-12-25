import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { ROUTINE_EVENTS } from "@/lib/routines";
import { runOneRoutineNow } from "@/lib/routines/runner";
export const runtime="nodejs"; export const dynamic="force-dynamic";
export function OPTIONS(){return emptyCors();}
/** POST /api/routines/trigger {event} — session-authenticated event firing (webhook/GitHub/Gmail/onchain relays call with the user's session today; signed relay secrets are next). Runs matching enabled event routines; approval-class prompts still draft only. */
export async function POST(request:Request){
 try{const store=await getAccountStore();const{session,error}=await requireSession(store,request);
 if(error||!session)return cors(error??json({error:"Sign in again."},401));
 const body=await readJson(request);const event=typeof body.event==="string"?body.event:"";
 if(!(ROUTINE_EVENTS as readonly string[]).includes(event))return cors(json({error:`Pick an event: ${ROUTINE_EVENTS.join(", ")}.`},400));
 const routines=(await store.listRoutines(session.userId)).filter(r=>r.enabled&&!r.paused&&r.schedule.kind==="event"&&r.schedule.event===event);
 const runs=[];for(const r of routines){const out=await runOneRoutineNow(store,process.env,session.userId,r.id,fetch,Date.now());runs.push("run" in out?{routineId:r.id,status:out.run.status}:{routineId:r.id,error:out.error});}
 return cors(json({ok:true,event,fired:runs.length,runs}));}
 catch(err){return cors(storeUnavailable(err));}}
