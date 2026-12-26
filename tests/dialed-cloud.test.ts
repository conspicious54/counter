import test from "node:test";
import assert from "node:assert/strict";
import { deliverSharedLog, sharedDays } from "../lib/dialed-cloud";
const relay = {destination:"demo",url:"https://example.org/api/counter",credential:{Authorization:"Bearer example"}};
const payload = {day:"2026-10-22",quantity:2,unit:"g",food:{name:"private item",source:"Custom",
  nutrients:{calories:100,protein:10,carbs:7,fat:3},basis:{quantity:1,unit:"g"}}};
const entry={kind:"entry",id:"e",payload};
test("scheduled sync sends only source totals and local doses, never the private log",async()=>{
 const records=[entry,{kind:"caffeine",id:"drink",payload:{day:payload.day,id:"drink",time:"11:05",mg:12.3,label:"private drink"}},
  {kind:"food",id:"never",payload:{name:"private food"}}];
 const [item]=sharedDays(records,55);
 assert.equal(item.nutrition?.calories,200);
 assert.equal(item.nutrition?.complete,undefined);
 assert.equal(item.caffeine?.doses[0].mg,12.3);
 assert.equal(item.caffeine?.doses[0].time,"11:05");
 assert.ok(!JSON.stringify(item).includes("private"));
 let sent=0;
 await deliverSharedLog(async()=>records,async(url,opts)=>{
   assert.equal(url,relay.url);assert.equal(opts?.redirect,"error");
   assert.equal(new Headers(opts?.headers).get("x-dialed-updater"),"counter");
   const batch=JSON.parse(String(opts?.body));
   assert.equal(batch.mode,"shared-log");assert.equal(batch.days.length,1);sent++;
   return Response.json({synced:true,checked:1});
 },relay);
 assert.equal(sent,1);
});
test("an empty store creates no readings and an incorrect receipt fails the job",async()=>{
 assert.deepEqual(sharedDays([],1),[]);
 await assert.rejects(deliverSharedLog(async()=>[],async()=>Response.json({synced:true,checked:1}),relay));
 await assert.rejects(deliverSharedLog(async()=>[entry],async()=>new Response(null,{status:503}),relay));
 await assert.rejects(deliverSharedLog(async()=>[entry],async()=>Response.json({synced:true}),relay));
});
