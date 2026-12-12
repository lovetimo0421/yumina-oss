import test from "node:test";
import assert from "node:assert/strict";
import { GameRoomConnection } from "./game-room-connection";
import { activeReloadHolds } from "../../lib/reload-safety";

class Socket {
  readyState = 1;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: {data: string}) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  send(s: string) { this.sent.push(s); }
  close() { this.readyState = 3; this.onclose?.(); }
  frame(f: unknown) { this.onmessage?.({ data: JSON.stringify(f) }); }
}
const wait = () => new Promise(r => setImmediate(r));
const assignment = () => Response.json({ticket:"opaque",url:"wss://assigned.example/ws"});
test("failed or indefinitely slow ticket requests release reload holds", async () => {
  const failed = new GameRoomConnection(() => {}, {fetch: async () => new Response(null,{status:503})});
  assert.equal((await failed.join("pong-1")).reason,"unavailable");
  assert.deepEqual(activeReloadHolds(),[]);
  let signal: AbortSignal | null | undefined;
  const slow = new GameRoomConnection(() => {}, {joinTimeoutMs:10,fetch: async (_u,init) => {signal=init?.signal;return new Promise(()=>{});}});
  assert.equal((await slow.join("pong-1")).reason,"timeout");
  assert.equal(signal?.aborted,true);assert.deepEqual(activeReloadHolds(),[]);
});
test("cancelled joins cannot open a late socket", async () => {
  let finish!: (r: Response) => void,opened=0;
  const c=new GameRoomConnection(()=>{},{fetch:()=>new Promise(r=>{finish=r;}),socket:()=>{opened++;return new Socket() as unknown as WebSocket;}});
  const joining=c.join("pong-1");c.destroy();finish(assignment());
  assert.equal((await joining).reason,"cancelled");await wait();assert.equal(opened,0);assert.deepEqual(activeReloadHolds(),[]);
});
test("guest game uses shared identity and the assigned endpoint", async () => {
  const requests:Array<{url:string;body:any}>=[],s=new Socket();let endpoint="";
  const c=new GameRoomConnection(()=>{}, {
    fetch:async(u,init)=>{requests.push({url:String(u),body:JSON.parse(String(init?.body))});return requests.length===1?new Response(null,{status:401}):assignment();},
    guest:async()=>({guestId:"guest:abc",guestToken:"signed-guest",expiresAt:Date.now()+10000}),
    socket:url=>{endpoint=url;return s as unknown as WebSocket;},
  });
  const joining=c.join("pong-1");await wait();s.onopen?.();s.frame({t:"welcome",roomId:"pong-1",seatId:"p1",snap:{}});
  assert.equal((await joining).ok,true);assert.equal(endpoint,"wss://assigned.example/ws");
  assert.equal(requests[1]!.body.guestToken,"signed-guest");assert.match(requests[1]!.url,/guest-ticket$/);
  assert.equal(s.sent[0],JSON.stringify({t:"hello",ticket:"opaque"}));c.destroy();
});
test("close resolves pending commands and stale close cannot destroy replacement", async()=>{
  const sockets:Socket[]=[],frames:unknown[]=[];
  const c=new GameRoomConnection(f=>frames.push(f),{fetch:async()=>assignment(),socket:()=>{const s=new Socket();sockets.push(s);return s as unknown as WebSocket;}});
  let joining=c.join("pong-1");await wait();const old=sockets[0]!;old.frame({t:"welcome"});await joining;
  const staleClose=old.onclose,command=c.sendCommand("do");
  joining=c.join("pong-1");assert.equal((await command).ok,false);await wait();
  const next=sockets[1]!;next.frame({t:"welcome"});assert.equal((await joining).ok,true);
  staleClose?.();const nextCommand=c.sendCommand("do");assert.equal(next.sent.length,1);
  next.close();assert.equal((await nextCommand).ok,false);assert.deepEqual(activeReloadHolds(),[]);
  // Dropped while in the room: it goes back in by itself.
  assert.deepEqual(frames.at(-1),{t:"status",state:"reconnecting"});c.destroy();
});
test("unacknowledged command memory is bounded",async()=>{
  const s=new Socket(),c=new GameRoomConnection(()=>{},{fetch:async()=>assignment(),socket:()=>s as unknown as WebSocket});
  const joining=c.join("pong-1");await wait();s.frame({t:"welcome"});await joining;
  const pending=Array.from({length:64},()=>c.sendCommand("do"));
  assert.deepEqual(await c.sendCommand("do"),{ok:false,body:{reason:"busy"}});
  c.destroy();assert.equal((await Promise.all(pending)).every(r=>!r.ok),true);
});
test("rules tables send the card's world id, never fall back to a guest ticket, and surface the gate's reason", async () => {
  const requests:Array<{url:string;body:any}>=[],s=new Socket();
  const c=new GameRoomConnection(()=>{}, {
    fetch:async(u,init)=>{requests.push({url:String(u),body:JSON.parse(String(init?.body))});return assignment();},
    socket:()=>s as unknown as WebSocket,
  });
  const joining=c.join("rules:AB12",{worldId:"world-1"});await wait();s.onopen?.();s.frame({t:"welcome",roomId:"rules:AB12",seatId:"u1",snap:{kind:"rules"}});
  assert.equal((await joining).ok,true);assert.deepEqual(requests[0]!.body,{roomId:"rules:AB12",worldId:"world-1"});c.destroy();
  const signedOut=new GameRoomConnection(()=>{}, {fetch:async()=>new Response(null,{status:401}),guest:async()=>{throw new Error("no guest for rules tables");}});
  assert.equal((await signedOut.join("rules:AB12",{worldId:"world-1"})).reason,"sign-in-required");
  const gated=new GameRoomConnection(()=>{}, {fetch:async()=>Response.json({error:"birth-year-required"},{status:403})});
  assert.equal((await gated.join("rules:AB12",{worldId:"world-1"})).reason,"birth-year-required");
  assert.deepEqual(activeReloadHolds(),[]);
});

test("a dropped connection goes back into the same room; the card hears the table again, not a second join", async()=>{
  const sockets:Socket[]=[],frames:any[]=[],tickets:any[]=[];
  const c=new GameRoomConnection(f=>frames.push(f),{retryDelaysMs:[1],fetch:async(_u,init)=>{tickets.push(JSON.parse(String(init?.body)));return assignment();},socket:()=>{const s=new Socket();sockets.push(s);return s as unknown as WebSocket;}});
  const joining=c.join("rules:AB12",{worldId:"w1"});await wait();sockets[0]!.onopen?.();
  sockets[0]!.frame({t:"welcome",seatId:"x1",tick:3,snap:{phase:"play",me:"x1"}});assert.equal((await joining).ok,true);
  sockets[0]!.close();
  assert.deepEqual(frames.at(-1),{t:"status",state:"reconnecting"});
  await new Promise(r=>setTimeout(r,10));await wait();
  assert.equal(sockets.length,2);assert.deepEqual(tickets[1],{roomId:"rules:AB12",worldId:"w1"});
  sockets[1]!.onopen?.();sockets[1]!.frame({t:"welcome",seatId:"x1",tick:9,snap:{phase:"play",me:"x1",n:2}});
  assert.deepEqual(frames.slice(-2),[{t:"status",state:"open"},{t:"snap",tick:9,body:{phase:"play",me:"x1",n:2}}]);
  assert.equal((await c.sendCommand("noop").then(()=>sockets[1]!.sent.length)),2);
  c.destroy();assert.deepEqual(activeReloadHolds(),[]);
});
test("a live room after a reconnect: only what changed is told (host, kept)", async()=>{
  const sockets:Socket[]=[],frames:any[]=[];
  const c=new GameRoomConnection(f=>frames.push(f),{retryDelaysMs:[1],fetch:async()=>assignment(),socket:()=>{const s=new Socket();sockets.push(s);return s as unknown as WebSocket;}});
  const joining=c.join("live:AB12",{worldId:"w1"});await wait();
  sockets[0]!.frame({t:"welcome",seatId:"p2",snap:{live:true,you:"p2",host:"p1",kept:{a:1},locked:false}});await joining;
  sockets[0]!.close();await new Promise(r=>setTimeout(r,10));await wait();
  const before=frames.length;
  sockets[1]!.frame({t:"welcome",seatId:"p2",snap:{live:true,you:"p2",host:"p2",kept:{a:1},locked:false}});
  assert.deepEqual(frames.slice(before),[{t:"status",state:"open"},{t:"event",name:"$host",body:{host:"p2",from:"p1"}}]);
  c.destroy();
});
test("told why it closed (kicked, removed, replaced): no reconnect; a refusal on the way back ends it too", async()=>{
  const sockets:Socket[]=[],frames:any[]=[];
  const c=new GameRoomConnection(f=>frames.push(f),{retryDelaysMs:[1],fetch:async()=>assignment(),socket:()=>{const s=new Socket();sockets.push(s);return s as unknown as WebSocket;}});
  let joining=c.join("live:AB12",{worldId:"w1"});await wait();sockets[0]!.frame({t:"welcome",snap:{live:true}});await joining;
  sockets[0]!.frame({t:"bye",reason:"removed"});sockets[0]!.close();
  assert.deepEqual(frames.slice(-2),[{t:"bye",reason:"removed"},{t:"status",state:"closed"}]);
  await new Promise(r=>setTimeout(r,10));assert.equal(sockets.length,1);
  // A server restart says goodbye too, but that one comes back.
  joining=c.join("live:AB12",{worldId:"w1"});await wait();sockets[1]!.frame({t:"welcome",snap:{live:true}});await joining;
  sockets[1]!.frame({t:"bye",reason:"server-restart"});sockets[1]!.close();
  assert.deepEqual(frames.at(-1),{t:"status",state:"reconnecting"});
  await new Promise(r=>setTimeout(r,10));await wait();
  sockets[2]!.frame({t:"reject",reason:"room-full"});
  assert.deepEqual(frames.at(-1),{t:"status",state:"closed",reason:"room-full"});
  await new Promise(r=>setTimeout(r,10));assert.equal(sockets.length,3);
  c.destroy();assert.deepEqual(activeReloadHolds(),[]);
});
