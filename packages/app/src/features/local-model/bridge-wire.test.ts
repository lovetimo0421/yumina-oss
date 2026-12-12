import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';

const vite=await createServer({configFile:false,root:fileURLToPath(new URL('../../..',import.meta.url)),appType:'custom',logLevel:'silent',
 resolve:{alias:{'@':fileURLToPath(new URL('../..',import.meta.url))}},server:{middlewareMode:true},
 plugins:[{name:'isolated-i18n',enforce:'pre',load(id){if(id.replaceAll('\\','/').endsWith('/lib/i18n.ts'))return `export default {t:key=>key};`;}}]});
const {LocalBridge}=await vite.ssrLoadModule('/src/features/local-model/bridge.ts');
after(()=>vite.close());

test('native and compatible computer requests preserve JSON mode, terminal reason and ordered reports',async()=>{
 const originalFetch=globalThis.fetch,eventSource=Object.getOwnPropertyDescriptor(globalThis,'EventSource');
 class Source extends EventTarget {static current:Source;onerror=null;constructor(){super();Source.current=this;}close(){}}
 Object.defineProperty(globalThis,'EventSource',{configurable:true,value:Source});
 try{for(const native of [true,false])for(const structured of [true,false]){
  const reports:any[]=[],runtimeBodies:any[]=[];let done!:()=>void;
  const finished=new Promise<void>(r=>{done=r;});
  globalThis.fetch=async(url,init)=>{
   const body=JSON.parse(String(init?.body||'{}'));
   if(String(url).endsWith('/announce'))return Response.json({ok:true});
   if(String(url).endsWith('/report')){reports.push(body);if(body.kind==='done'||body.kind==='error')done();return Response.json({ok:true});}
   // LM Studio is asked what it has loaded before each turn.
   if(String(url)==='http://127.0.0.1:1234/api/v1/models')return Response.json({models:[{type:'llm',key:'test',max_context_length:32768,loaded_instances:[{config:{context_length:32768}}]}]});
   assert.equal(String(url),native?'http://127.0.0.1:11434/api/chat':'http://127.0.0.1:1234/v1/chat/completions');runtimeBodies.push(body);
   const stream=native?JSON.stringify({message:{content:'{"text":"Hi"}'},done:true,done_reason:'length',prompt_eval_count:7,eval_count:4})+'\n':
    'data: '+JSON.stringify({choices:[{delta:{content:'{"text":"Hi"}'},finish_reason:'length'}],usage:{prompt_tokens:7,completion_tokens:4}})+'\n\ndata: [DONE]\n\n';
   return new Response(stream,{headers:{'content-type':native?'application/x-ndjson':'text/event-stream'}});
  };
  const runtime={kind:native?'ollama':'lmstudio',label:'Test',origin:native?'http://127.0.0.1:11434':'http://127.0.0.1:1234',native};
  const bridge=new LocalBridge({runtimes:[{runtime,models:[{id:'test'}]}]});
  try{
   await bridge.start();Source.current.dispatchEvent(new MessageEvent('job',{data:JSON.stringify({requestId:'job',payload:{model:'test',messages:[{role:'user',content:'Hi'}],num_ctx:32768,...(structured?{response_format:{type:'json_object'}}:{})}})}));
   await finished;
   assert.equal(runtimeBodies.length,1);
   // LM Studio refuses json_object; an open object schema asks for the same thing.
   const json=native?'json':{type:'json_schema',json_schema:{name:'response',schema:{type:'object'}}};
   assert.deepEqual(native?runtimeBodies[0].format:runtimeBodies[0].response_format,structured?json:undefined);
   assert.deepEqual(reports.map(r=>r.kind),['chunk','done']);assert.equal(reports[1].stopReason,'length');assert.deepEqual(reports[1].usage,{promptTokens:7,completionTokens:4});
  }finally{bridge.stop();}
 }}finally{globalThis.fetch=originalFetch;if(eventSource)Object.defineProperty(globalThis,'EventSource',eventSource);else Reflect.deleteProperty(globalThis,'EventSource');}
});

test('a healthy computer refreshes its advertised models so long games do not lose the model after five minutes',async t=>{
 const originalFetch=globalThis.fetch,eventSource=Object.getOwnPropertyDescriptor(globalThis,'EventSource');let announcements=0;
 Object.defineProperty(globalThis,'EventSource',{configurable:true,value:class extends EventTarget{close(){}}});
 t.mock.timers.enable({apis:['setInterval','Date'],now:1_000_000});
 globalThis.fetch=async url=>{
  if(String(url).endsWith('/announce'))announcements++;
  if(String(url).endsWith('/api/tags'))return Response.json({models:[{model:'test'}]});
  return Response.json({ok:true});
 };
 const bridge=new LocalBridge({runtimes:[{runtime:{kind:'ollama',label:'Test',origin:'http://127.0.0.1:11434',native:true},models:[{id:'test'}]}]});
 try{
  await bridge.start();assert.equal(announcements,1);
  // Beats inside the minute only check the runtime; the minute's beat re-announces.
  for(let beat=0;beat<4;beat++){t.mock.timers.tick(15000);await new Promise(r=>setImmediate(r));}
  assert.equal(announcements,2);
 }
 finally{bridge.stop();t.mock.timers.reset();globalThis.fetch=originalFetch;if(eventSource)Object.defineProperty(globalThis,'EventSource',eventSource);else Reflect.deleteProperty(globalThis,'EventSource');}
});

/**
 * A long turn on a runtime that keeps writing until its request is aborted,
 * with a fake Web Lock manager watching whether the tab holds itself awake.
 */
async function longTurn(cancelVia:'poll'|'report'){
 const originalFetch=globalThis.fetch,eventSource=Object.getOwnPropertyDescriptor(globalThis,'EventSource'),nav=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 class Source extends EventTarget {static current:Source;onerror=null;constructor(){super();Source.current=this;}close(){}}
 Object.defineProperty(globalThis,'EventSource',{configurable:true,value:Source});
 const locks={held:0,requests:0,async request(_name:string,_opts:unknown,cb:()=>Promise<void>){locks.requests++;locks.held++;try{await cb();}finally{locks.held--;}}};
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks}});
 const reports:any[]=[],statuses:string[]=[];let runtimeSignal:AbortSignal|undefined;let streaming!:()=>void;
 const started=new Promise<void>(r=>{streaming=r;});
 globalThis.fetch=async(url,init)=>{
  const body=JSON.parse(String(init?.body||'{}'));
  if(String(url).endsWith('/announce'))return Response.json({ok:true});
  if(String(url).endsWith('/report')){reports.push(body);return Response.json(cancelVia==='report'?{ok:true,cancelled:true}:{ok:true});}
  runtimeSignal=init?.signal??undefined;
  const enc=new TextEncoder();let n=0;
  // Writes forever, like a model mid-reply, until its request is aborted.
  const stream=new ReadableStream({async pull(c){
   await new Promise(r=>setTimeout(r,20));
   if(runtimeSignal?.aborted){c.error(new DOMException('aborted','AbortError'));return;}
   c.enqueue(enc.encode(JSON.stringify({message:{content:`w${n++} `},done:false})+'\n'));streaming();
  }});
  return new Response(stream,{headers:{'content-type':'application/x-ndjson'}});
 };
 const bridge=new LocalBridge({runtimes:[{runtime:{kind:'ollama',label:'Test',origin:'http://127.0.0.1:11434',native:true},models:[{id:'test'}]}],onStatus:(s:string)=>statuses.push(s)});
 try{
  await bridge.start();
  assert.equal(locks.held,1,'the tab holds a lock as soon as it connects, before any turn');
  Source.current.dispatchEvent(new MessageEvent('job',{data:JSON.stringify({requestId:'job-1',payload:{model:'test',messages:[{role:'user',content:'Hi'}]}})}));
  await started;
  assert.equal(locks.held,1,'still the one lock while the turn runs');
  if(cancelVia==='poll'){
   // A cancel for some other turn changes nothing.
   Source.current.dispatchEvent(new MessageEvent('cancel',{data:JSON.stringify({requestId:'other'})}));
   assert.equal(runtimeSignal?.aborted,false);
   Source.current.dispatchEvent(new MessageEvent('cancel',{data:JSON.stringify({requestId:'job-1'})}));
  }
  const deadline=Date.now()+5000,heldNow=()=>locks.held;
  while(!runtimeSignal?.aborted&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));
  const settledReports=reports.length;
  await new Promise(r=>setTimeout(r,300));
  const heldAfterTurn=heldNow(),statusesAfterTurn=[...statuses];
  bridge.stop();
  await new Promise(r=>setTimeout(r,10));
  return {aborted:runtimeSignal?.aborted,heldAfterTurn,heldAfterStop:heldNow(),requests:locks.requests,reports,settledReports,statuses:statusesAfterTurn};
 }finally{bridge.stop();globalThis.fetch=originalFetch;
  if(eventSource)Object.defineProperty(globalThis,'EventSource',eventSource);else Reflect.deleteProperty(globalThis,'EventSource');
  if(nav)Object.defineProperty(globalThis,'navigator',nav);else Reflect.deleteProperty(globalThis,'navigator');}
}

test('a cancel on the poll stream stops the runtime; the tab stays awake until it disconnects',async()=>{
 const r=await longTurn('poll');
 assert.equal(r.aborted,true,'the runtime request was aborted');
 assert.equal(r.requests,1,'one lock for the whole connection');
 assert.equal(r.heldAfterTurn,1,'still held between turns, so an idle tab is not frozen');
 assert.equal(r.heldAfterStop,0,'released on disconnect');
 assert.ok(r.reports.every((x:any)=>x.kind==='chunk'),'a cancelled turn reports no done or error');
 assert.equal(r.reports.length,r.settledReports,'nothing more is sent after the cancel');
 assert.equal(r.statuses.at(-1),'connected');
});

test('a report answered with cancelled stops the runtime even if the poll message was missed',async()=>{
 const r=await longTurn('report');
 assert.equal(r.aborted,true);assert.equal(r.heldAfterTurn,1);assert.equal(r.heldAfterStop,0);
 assert.equal(r.reports.length,1,'one batch, then nothing');
 assert.equal(r.statuses.at(-1),'connected');
});

/**
 * A turn whose runtime says nothing for minutes (loading the model, reading a
 * long prompt) until the test lets it answer. Mocked clock; real I/O.
 */
async function silentStart(t:any,answerWorking:{cancelled?:boolean}={}){
 const originalFetch=globalThis.fetch,eventSource=Object.getOwnPropertyDescriptor(globalThis,'EventSource');
 class Source extends EventTarget {static current:Source;onerror=null;constructor(){super();Source.current=this;}close(){}}
 Object.defineProperty(globalThis,'EventSource',{configurable:true,value:Source});
 t.mock.timers.enable({apis:['setInterval','Date'],now:1_000_000});
 const reports:any[]=[];let answer!:(r:Response)=>void,runtimeSignal:AbortSignal|undefined,settle!:()=>void;
 const settled=new Promise<void>(r=>{settle=r;});
 globalThis.fetch=async(url,init)=>{
  const body=JSON.parse(String(init?.body||'{}'));
  if(String(url).endsWith('/announce'))return Response.json({ok:true});
  if(String(url).endsWith('/report')){reports.push({...body,at:Date.now()});if(body.kind==='done'||body.kind==='error')settle();
   return Response.json(body.kind==='working'?{ok:true,...answerWorking}:{ok:true});}
  runtimeSignal=init?.signal??undefined;
  return new Promise<Response>((resolve,reject)=>{answer=resolve;runtimeSignal?.addEventListener('abort',()=>{reject(new DOMException('aborted','AbortError'));settle();});});
 };
 const bridge=new LocalBridge({runtimes:[{runtime:{kind:'ollama',label:'Test',origin:'http://127.0.0.1:11434',native:true},models:[{id:'test'}]}]});
 const flush=async()=>{for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r));};
 /** Move the clock on a few seconds at a time, letting reports land between steps. */
 const wait=async(ms:number)=>{for(let left=ms;left>0;left-=5000){t.mock.timers.tick(Math.min(5000,left));await flush();}};
 const restore=()=>{bridge.stop();t.mock.timers.reset();globalThis.fetch=originalFetch;if(eventSource)Object.defineProperty(globalThis,'EventSource',eventSource);else Reflect.deleteProperty(globalThis,'EventSource');};
 await bridge.start();
 Source.current.dispatchEvent(new MessageEvent('job',{data:JSON.stringify({requestId:'slow',payload:{model:'test',messages:[{role:'user',content:'Hi'}]}})}));
 await flush();
 return {reports,wait,flush,settled,restore,get runtimeSignal(){return runtimeSignal;},
  answer:()=>answer(new Response(JSON.stringify({message:{content:'Hello'},done:true,done_reason:'stop'})+'\n',{headers:{'content-type':'application/x-ndjson'}}))};
}

test('a runtime still loading or reading the prompt keeps the turn alive with working reports, and they stop once the reply is in',async t=>{
 const s=await silentStart(t);
 try{
  await s.wait(25_000);
  assert.equal(s.reports.length,0,'nothing to say yet: the turn just started');
  // Four minutes of silence from the runtime, longer than the server waits for a quiet tab.
  await s.wait(215_000);
  const working=s.reports.filter(r=>r.kind==='working');
  assert.ok(working.length>=7&&working.length<=8,`about one every 30s, got ${working.length}`);
  assert.ok(working.every(r=>r.requestId==='slow'&&!('delta' in r)),'carries nothing but the job');
  const gaps=working.slice(1).map((r,i)=>r.at-working[i].at);
  assert.ok(gaps.every(g=>g>=30_000&&g<60_000),`never more often than every 30s, and well inside the server's 180s: ${gaps}`);
  assert.ok(working[0].at-1_000_000<60_000,'the first one comes well inside the server timeout');
  s.answer();await s.settled;await s.flush();
  assert.deepEqual(s.reports.slice(working.length).map(r=>r.kind),['chunk','done']);
  const count=s.reports.length;
  await s.wait(120_000);
  assert.equal(s.reports.length,count,'no working reports once the turn is over');
 }finally{s.restore();}
});

test('a working report answered with cancelled stops the runtime the tab was waiting on',async t=>{
 const s=await silentStart(t,{cancelled:true});
 try{
  await s.wait(40_000);
  await s.settled;
  assert.equal(s.runtimeSignal?.aborted,true);
  assert.deepEqual(s.reports.map(r=>r.kind),['working'],'no done or error for a cancelled turn');
  await s.wait(60_000);
  assert.deepEqual(s.reports.map(r=>r.kind),['working'],'and nothing more after it');
 }finally{s.restore();}
});

const {MAX_CONCURRENT_JOBS}=await vite.ssrLoadModule('/src/features/local-model/bridge.ts');

/**
 * A bridge whose runtime holds requests open until the test answers them, so
 * jobs overlap the way a story turn, a card's api.ai.complete and a background
 * recap do. `route` answers a request itself; undefined parks it in `calls`.
 */
async function overlapping(runtime:'ollama'|'lmstudio',route:(url:string,body:any)=>Response|Promise<Response>|undefined=()=>undefined){
 const originalFetch=globalThis.fetch,eventSource=Object.getOwnPropertyDescriptor(globalThis,'EventSource');
 class Source extends EventTarget {static current:Source;onerror=null;constructor(){super();Source.current=this;}close(){}}
 Object.defineProperty(globalThis,'EventSource',{configurable:true,value:Source});
 const reports:any[]=[],statuses:string[]=[],requests:Array<{url:string,body:any}>=[];
 const calls:Array<{url:string,body:any,signal?:AbortSignal,answer:(r:Response)=>void}>=[];
 globalThis.fetch=(async(input:any,init?:RequestInit)=>{
  const url=String(input),body=JSON.parse(String(init?.body||'{}'));
  if(url.endsWith('/announce'))return Response.json({ok:true});
  if(url.endsWith('/report')){reports.push({...body,keepalive:init?.keepalive===true});return Response.json({ok:true});}
  requests.push({url,body});
  const routed=await route(url,body);
  if(routed)return routed;
  const signal=init?.signal??undefined;
  return new Promise<Response>((resolve,reject)=>{
   calls.push({url,body,signal,answer:resolve});
   signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')));
  });
 }) as typeof fetch;
 const rt=runtime==='ollama'?{kind:'ollama',label:'Ollama',origin:'http://127.0.0.1:11434',native:true}:{kind:'lmstudio',label:'LM Studio',origin:'http://127.0.0.1:1234',native:false};
 const bridge=new LocalBridge({runtimes:[{runtime:rt,models:[{id:'m'}]}],onStatus:(s:string)=>statuses.push(s)});
 await bridge.start();
 const job=(requestId:string)=>Source.current.dispatchEvent(new MessageEvent('job',{data:JSON.stringify({requestId,payload:{model:'m',messages:[{role:'user',content:requestId}]}})}));
 const cancel=(requestId:string)=>Source.current.dispatchEvent(new MessageEvent('cancel',{data:JSON.stringify({requestId})}));
 const until=async(what:string,cond:()=>boolean)=>{const end=performance.now()+5000;while(!cond()){if(performance.now()>end)throw new Error(`timed out waiting for ${what}`);await new Promise(r=>setTimeout(r,5));}};
 /** The parked chat request for a job, told apart by its prompt. */
 const chat=(requestId:string)=>calls.find(c=>/chat/.test(c.url)&&JSON.stringify(c.body.messages).includes(`"${requestId}"`));
 const reply=(text:string)=>runtime==='ollama'
  ?new Response(JSON.stringify({message:{content:text},done:true,done_reason:'stop'})+'\n',{headers:{'content-type':'application/x-ndjson'}})
  :new Response('data: '+JSON.stringify({choices:[{delta:{content:text},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 const of=(requestId:string)=>reports.filter(r=>r.requestId===requestId);
 const ended=(requestId:string)=>of(requestId).some(r=>r.kind==='done'||r.kind==='error');
 const restore=()=>{bridge.stop();globalThis.fetch=originalFetch;if(eventSource)Object.defineProperty(globalThis,'EventSource',eventSource);else Reflect.deleteProperty(globalThis,'EventSource');};
 return {bridge,reports,statuses,calls,requests,job,cancel,until,chat,reply,of,ended,restore};
}

const textOf=(reports:any[])=>reports.filter(r=>r.kind==='chunk').map(r=>r.delta).join('');

test('two overlapping jobs both finish: a new job never stops the one in flight',async()=>{
 const s=await overlapping('ollama');
 try{
  s.job('turn');await s.until('the turn to reach the runtime',()=>!!s.chat('turn'));
  // A card's api.ai.complete while the story turn streams.
  s.job('side');await s.until('the side call to reach the runtime',()=>!!s.chat('side'));
  assert.equal(s.chat('turn')!.signal?.aborted,false,'the turn is still running');
  s.chat('side')!.answer(s.reply('side reply'));
  await s.until('the side call to finish',()=>s.ended('side'));
  assert.equal(s.chat('turn')!.signal?.aborted,false,'finishing one job leaves the other alone');
  assert.equal(s.statuses.at(-1),'running','still running while a job is left');
  s.chat('turn')!.answer(s.reply('turn reply'));
  await s.until('the turn to finish',()=>s.ended('turn'));
  assert.deepEqual(s.of('turn').map(r=>r.kind),['chunk','done']);assert.equal(textOf(s.of('turn')),'turn reply');
  assert.deepEqual(s.of('side').map(r=>r.kind),['chunk','done']);assert.equal(textOf(s.of('side')),'side reply');
  assert.equal(s.statuses.at(-1),'connected');
 }finally{s.restore();}
});

test('cancelling one job stops only that job',async()=>{
 const s=await overlapping('ollama');
 try{
  s.job('a');s.job('b');
  await s.until('both jobs to reach the runtime',()=>!!s.chat('a')&&!!s.chat('b'));
  assert.equal(s.chat('a')!.signal?.aborted,false,'b arriving did not stop a');
  s.cancel('a');
  await s.until('a to be aborted',()=>s.chat('a')!.signal?.aborted===true);
  assert.equal(s.chat('b')!.signal?.aborted,false);
  await new Promise(r=>setTimeout(r,30));
  assert.equal(s.statuses.at(-1),'running','b is still running');
  s.chat('b')!.answer(s.reply('b reply'));
  await s.until('b to finish',()=>s.ended('b'));
  assert.deepEqual(s.of('b').map(r=>r.kind),['chunk','done']);
  assert.deepEqual(s.of('a'),[],'a cancelled job reports nothing: the server already let it go');
  assert.equal(s.statuses.at(-1),'connected');
 }finally{s.restore();}
});

test('two jobs wanting the same unloaded LM Studio model share one load, and cancelling one does not fail it',async()=>{
 let loaded=false,loads=0;
 const s=await overlapping('lmstudio',(url)=>{
  if(url.endsWith('/api/v1/models'))return Response.json({models:[{type:'llm',key:'m',max_context_length:32768,
   loaded_instances:loaded?[{id:'m-1',config:{context_length:32768}}]:[]}]});
  if(url.endsWith('/api/v1/models/load'))loads++;
  return undefined; // the load and the chat requests wait for the test
 });
 try{
  s.job('a');s.job('b');s.job('c');
  await s.until('the load to start',()=>s.calls.some(c=>c.url.endsWith('/load')));
  await new Promise(r=>setTimeout(r,50));
  assert.equal(loads,1,'one load for three jobs');
  s.cancel('a');
  await new Promise(r=>setTimeout(r,20));
  const load=s.calls.find(c=>c.url.endsWith('/load'))!;
  assert.equal(load.signal?.aborted,false,'a cancelled job does not abort the load the others wait on');
  loaded=true;load.answer(Response.json({type:'llm',instance_id:'m-1',status:'loaded'}));
  await s.until('b and c to reach the runtime',()=>!!s.chat('b')&&!!s.chat('c'));
  assert.equal(s.chat('a'),undefined,'the cancelled job never asks the runtime');
  s.chat('b')!.answer(s.reply('b'));s.chat('c')!.answer(s.reply('c'));
  await s.until('b and c to finish',()=>s.ended('b')&&s.ended('c'));
  assert.equal(loads,1);
  assert.deepEqual(s.of('b').map(r=>r.kind),['chunk','done']);assert.deepEqual(s.of('c').map(r=>r.kind),['chunk','done']);
  assert.deepEqual(s.of('a'),[]);
  assert.equal(s.requests.filter(r=>r.url.endsWith('/unload')).length,0,'nothing unloaded under a running job');
 }finally{s.restore();}
});

test('a burst of jobs runs a few at a time; the rest wait, say working, and a cancelled waiter never reaches the runtime',async t=>{
 t.mock.timers.enable({apis:['setInterval','Date'],now:1_000_000});
 const s=await overlapping('ollama');
 const ids=Array.from({length:MAX_CONCURRENT_JOBS+2},(_,i)=>`job${i}`);
 const flush=async()=>{for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r));};
 try{
  for(const id of ids)s.job(id);
  await s.until('the first jobs to reach the runtime',()=>s.calls.length===MAX_CONCURRENT_JOBS);
  await flush();
  assert.equal(s.calls.length,MAX_CONCURRENT_JOBS,`only ${MAX_CONCURRENT_JOBS} at once`);
  const [waiting,last]=ids.slice(MAX_CONCURRENT_JOBS) as [string,string];
  // Waiting a long time for a place must not look like a dead tab.
  for(let step=0;step<8;step++){t.mock.timers.tick(5000);await flush();}
  for(const id of ids)assert.ok(s.of(id).some(r=>r.kind==='working'),`${id} says working`);
  s.cancel(waiting);await flush();
  s.chat('job0')!.answer(s.reply('0'));
  await s.until('the next waiting job to get the place',()=>!!s.chat(last));
  assert.equal(s.chat(waiting),undefined,'the cancelled waiter was dropped');
  for(const id of ids)if(id!=='job0'&&id!==waiting)s.chat(id)!.answer(s.reply(id));
  await s.until('every job left to finish',()=>ids.every(id=>id===waiting||s.ended(id)));
  assert.ok(!s.of(waiting).some(r=>r.kind==='done'||r.kind==='error'));
  assert.equal(s.statuses.at(-1),'connected');
 }finally{s.restore();t.mock.timers.reset();}
});

test('stopping the bridge fails every job it holds at once instead of leaving the server to time out',async()=>{
 const s=await overlapping('ollama');
 const ids=Array.from({length:MAX_CONCURRENT_JOBS+1},(_,i)=>`job${i}`);
 try{
  for(const id of ids)s.job(id);
  await s.until('the jobs to reach the runtime',()=>s.calls.length===MAX_CONCURRENT_JOBS);
  s.bridge.stop();
  await s.until('an error for every job',()=>ids.every(s.ended));
  for(const id of ids){
   const end=s.of(id).find(r=>r.kind==='error');
   assert.ok(end&&/stopped serving/.test(end.message),`${id} failed with a reason`);
   assert.equal(end.keepalive,true,'sent so it lands even as the tab closes');
  }
  assert.ok(s.calls.every(c=>c.signal?.aborted),'every runtime request stopped');
  await new Promise(r=>setTimeout(r,30));
  assert.equal(s.reports.filter(r=>r.kind==='error').length,ids.length,'one error each, nothing after');
  assert.equal(s.statuses.at(-1),'idle');
 }finally{s.restore();}
});

test('a connection slower than the model sends fewer, larger reports and never falls behind it',async()=>{
 const originalFetch=globalThis.fetch,eventSource=Object.getOwnPropertyDescriptor(globalThis,'EventSource');
 class Source extends EventTarget {static current:Source;onerror=null;constructor(){super();Source.current=this;}close(){}}
 Object.defineProperty(globalThis,'EventSource',{configurable:true,value:Source});
 const TOKENS=120,TOKEN_MS=10,REPORT_MS=400;
 const reports:any[]=[];let inFlight=0,overlapped=false,modelDoneAt=0,doneAt=0;let finish!:()=>void;
 const finished=new Promise<void>(r=>{finish=r;});
 globalThis.fetch=async(url,init)=>{
  const body=JSON.parse(String(init?.body||'{}'));
  if(String(url).endsWith('/announce'))return Response.json({ok:true});
  if(String(url).endsWith('/report')){
   // Every report takes far longer than the 120ms a batch is cut at.
   if(++inFlight>1)overlapped=true;
   await new Promise(r=>setTimeout(r,REPORT_MS));
   inFlight--;reports.push(body);
   if(body.kind==='done'||body.kind==='error'){doneAt=Date.now();finish();}
   return Response.json({ok:true});
  }
  const enc=new TextEncoder();let n=0;
  const stream=new ReadableStream({async pull(c){
   await new Promise(r=>setTimeout(r,TOKEN_MS));
   if(n<TOKENS){c.enqueue(enc.encode(JSON.stringify({message:{content:`w${n++} `},done:false})+'\n'));return;}
   modelDoneAt=Date.now();
   c.enqueue(enc.encode(JSON.stringify({message:{content:''},done:true,done_reason:'stop',prompt_eval_count:7,eval_count:TOKENS})+'\n'));c.close();
  }});
  return new Response(stream,{headers:{'content-type':'application/x-ndjson'}});
 };
 const bridge=new LocalBridge({runtimes:[{runtime:{kind:'ollama',label:'Test',origin:'http://127.0.0.1:11434',native:true},models:[{id:'test'}]}]});
 try{
  await bridge.start();
  Source.current.dispatchEvent(new MessageEvent('job',{data:JSON.stringify({requestId:'job',payload:{model:'test',messages:[{role:'user',content:'Hi'}],num_ctx:32768}})}));
  await finished;
  const chunks=reports.filter(r=>r.kind==='chunk');
  assert.equal(chunks.map(r=>r.delta).join(''),Array.from({length:TOKENS},(_,i)=>`w${i} `).join(''),'every token arrives once, in order');
  assert.equal(overlapped,false,'reports still go one at a time');
  // Cut every 120ms and sent one behind another, this reply was 10 or more reports of 400ms each: over two
  // seconds of sending left when the model stopped. What waits now goes up together.
  assert.ok(chunks.length<=6,`${chunks.length} chunk reports`);
  assert.ok(doneAt-modelDoneAt<REPORT_MS*3+300,`done landed ${doneAt-modelDoneAt}ms after the model finished`);
  assert.equal(reports.at(-1).kind,'done');
 }finally{bridge.stop();globalThis.fetch=originalFetch;if(eventSource)Object.defineProperty(globalThis,'EventSource',eventSource);else Reflect.deleteProperty(globalThis,'EventSource');}
});
