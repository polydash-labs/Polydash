import { describe, it } from "node:test"; import assert from "node:assert/strict";
import { pendingHandoffs } from "./approval-handoff.ts";
const card=(state:string,exp:string|null=null)=>({card_id:"c1",type:"pay",state,hero:"Pay 5",fields:{},fees:{},warnings:[],counterparty:null,created_at:"2026-12-25T00:00:00Z",expires_at:exp,execution:{tx_hash:null,note:null,signing_steps:[{data:"0xsecret"}]}}) as never;
describe("approval handoff",()=>{it("lists pending/approved, hides expired/done and tx payload",()=>{
 const out=pendingHandoffs([card("pending_approval"),card("done"),card("approved","2020-01-01T00:00:00Z")],Date.parse("2026-12-25T00:00:00Z"));
 assert.equal(out.length,1); assert.equal(out[0].next_step,"approve_or_deny"); assert.equal(JSON.stringify(out).includes("0xsecret"),false);});});
