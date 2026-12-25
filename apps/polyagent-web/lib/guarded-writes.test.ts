import{describe,it}from"node:test";import assert from"node:assert/strict";import{previewGuardedWrite}from"./guarded-writes.ts";
describe("guarded writes prep",()=>{it("previews exact content, never executable yet",()=>{
 const p=previewGuardedWrite("gmail_send",{to:"a@b.com",subject:"Hi",body:"Body"}) as {exact:string;executable:boolean};
 assert.match(p.exact,/Subject: Hi/);assert.equal(p.executable,false);
 assert.match((previewGuardedWrite("slack_post",{channel:"",text:"x"}) as {error:string}).error,/channel/);});});
