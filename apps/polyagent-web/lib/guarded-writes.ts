/** Guarded connector writes — PREP ONLY. Gmail/Calendar/Slack grants are read-only today, so execution fails closed until write scopes are granted. Preview shape mirrors X post exact-preview approval. */
export type GuardedWriteKind="gmail_send"|"calendar_create"|"slack_post";
export interface GuardedWritePreview{kind:GuardedWriteKind;title:string;exact:string;requiresApproval:true;executable:false;blockedReason:string}
const BLOCKED="Write scope not granted yet — reconnect with write access after it ships. Nothing was sent.";
function str(v:unknown,max:number){return typeof v==="string"?v.trim().slice(0,max):""}
export function previewGuardedWrite(kind:GuardedWriteKind,args:Record<string,unknown>):GuardedWritePreview|{error:string}{
 if(kind==="gmail_send"){const to=str(args.to,200),subject=str(args.subject,200),body=str(args.body,5000);
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)||!subject||!body)return{error:"Gmail send needs a valid to, subject, and body."};
  return{kind,title:`Send email to ${to}`,exact:`To: ${to}\nSubject: ${subject}\n\n${body}`,requiresApproval:true,executable:false,blockedReason:BLOCKED};}
 if(kind==="calendar_create"){const title=str(args.title,200),start=str(args.start,40),end=str(args.end,40);
  if(!title||Number.isNaN(Date.parse(start))||Number.isNaN(Date.parse(end))||Date.parse(end)<=Date.parse(start))return{error:"Calendar create needs title and end after start."};
  return{kind,title:`Create event: ${title}`,exact:`${title}\n${start} → ${end}`,requiresApproval:true,executable:false,blockedReason:BLOCKED};}
 const channel=str(args.channel,100),text=str(args.text,2000);
 if(!channel||!text)return{error:"Slack post needs channel and text."};
 return{kind,title:`Post to ${channel}`,exact:text,requiresApproval:true,executable:false,blockedReason:BLOCKED};}
