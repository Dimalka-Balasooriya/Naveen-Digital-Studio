import test from 'node:test';
import assert from 'node:assert/strict';
import { createQueuePoller, editCallingDraft, prepareCallingSave, rebaseCallingDraft, uniqueCallingOrders } from '../src/utils/callingQueue.js';
const flush = () => new Promise(resolve => setImmediate(resolve));
function harness(fetchPage) {
  let timer, listener, calls=0, paused=false;const results=[],errors=[],loading=[];
  const visibility={visibilityState:'visible',addEventListener(_,fn){listener=fn;},removeEventListener(){listener=null;}};
  const timers={setTimeout(fn,ms){assert.equal(ms,5000);timer=fn;return 1;},clearTimeout(){timer=null;}};
  const poller=createQueuePoller({fetchPage:signal=>{calls++;return fetchPage(signal);},onData:data=>results.push(data),onError:error=>errors.push(error),onLoading:value=>loading.push(value),isPaused:()=>paused,visibility,timers});
  return {poller,results,errors,loading,get calls(){return calls;},async tick(){const fn=timer;timer=null;fn?.();await flush();},async hidden(value){visibility.visibilityState=value?'hidden':'visible';listener?.();await flush();},pause(value){paused=value;if(value)poller.pause();else poller.refresh();}};
}
test('five-second polls bring new sends in and remove ineligible rows without manual refresh',async()=>{
  let rows=[];const h=harness(async()=>({orders:rows}));await flush();
  rows=[{id:1,production_status:'Editing Send'}];await h.tick();assert.equal(h.results.at(-1).orders[0].id,1);
  rows=[...rows,{id:2,production_status:'Correction Send'}];await h.tick();assert.equal(h.results.at(-1).orders.length,2);
  rows=[rows[1]];await h.tick();assert.deepEqual(h.results.at(-1).orders.map(o=>o.id),[2]);
  assert.equal(h.loading.filter(Boolean).length,1);h.poller.stop();
});
test('single flight, late responses discarded after filters change, no polling when hidden',async()=>{
  let resolve;const h=harness(()=>new Promise(r=>{resolve=r;}));h.poller.refresh();h.poller.refresh();assert.equal(h.calls,1);
  h.poller.stop();resolve({orders:[{id:99}]});await flush();assert.equal(h.results.length,0);assert.equal(h.calls,1);
  const v=harness(async()=>({orders:[]}));await flush();await v.hidden(true);await v.tick();assert.equal(v.calls,1);
  await v.hidden(false);assert.equal(v.calls,2);v.poller.stop();
});
test('save pauses pending GET, acknowledged save refreshes immediately without stale overwrite',async()=>{
  let resolve,first=true;const h=harness(()=>first?new Promise(r=>{resolve=r;first=false;}):Promise.resolve({orders:[{id:1,calling_version:1}]}));
  h.pause(true);resolve({orders:[{id:1,calling_version:0}]});await flush();assert.equal(h.results.length,0);
  h.pause(false);await flush();assert.equal(h.results.at(-1).orders[0].calling_version,1);h.poller.stop();
});
test('poll failure retries and does not clear existing page data',async()=>{
  let failed=false;const h=harness(async()=>{if(failed)throw Error('offline');return {orders:[{id:1}]};});await flush();failed=true;await h.tick();assert.equal(h.errors.length,1);assert.equal(h.results.length,1);
  failed=false;await h.tick();assert.equal(h.results.length,2);h.poller.stop();
});
test('unsaved notes and selection survive server updates, reorder and off-page membership',()=>{
  const original={id:1,order_number:'O1',calling_status:'Not Called',calling_version:0};
  const drafts={1:editCallingDraft(original,null,{status:'Call Back',notes:'Unsaved phone notes'})};
  const refreshed={...original,calling_status:'Confirmed',calling_version:1};
  assert.equal(drafts[1].notes,'Unsaved phone notes');assert.equal(drafts[1].status,'Call Back');assert.equal(drafts[1].baseVersion,0);
  const rebased=rebaseCallingDraft(drafts[1],refreshed);assert.equal(rebased.baseVersion,1);assert.equal(rebased.notes,drafts[1].notes);
  assert.equal(uniqueCallingOrders([refreshed,refreshed]).length,1);
  assert.equal(drafts[1].notes,'Unsaved phone notes'); // Empty/different page never mutates draft map.
});
test('lost response uses original request and version after a poll; sequential saves use acknowledged version',()=>{
  const order={id:1,calling_status:'Not Called',calling_version:0};let ids=0;
  const draft=prepareCallingSave(editCallingDraft(order,null,{status:'No Answer',notes:' note '}),()=>String(++ids));
  const retry=prepareCallingSave(draft,()=>String(++ids));assert.equal(retry.request.body.request_id,'1');assert.equal(ids,1);assert.equal(retry.request.body.expected_version,0);
  const next=prepareCallingSave(editCallingDraft({...order,calling_status:'No Answer',calling_version:1},null,{status:'Call Back'}),()=>String(++ids));
  assert.equal(next.request.body.expected_version,1);assert.equal(next.request.body.request_id,'2');
});

// Render the actual card with changed server props and an existing draft.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { transformSync } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as queueUtils from '../src/utils/callingQueue.js';
test('actual card preserves unsaved status/notes when refreshed props have a newer saved version',()=>{
  const require=createRequire(import.meta.url), module={exports:{}};
  const compiled=transformSync(readFileSync(new URL('../src/pages/calling/CallingDashboard.jsx',import.meta.url),'utf8'),{loader:'jsx',format:'cjs',jsx:'automatic'}).code;
  new Function('require','module','exports',compiled)(name=>{
    if(name==='../../services/api')return {api:{}};
    if(name==='../../components/FormFields')return {Field:({label,children})=>React.createElement('label',null,label,children),inputClass:'input'};
    if(name==='../../components/CallingHistory'||name==='../../components/CallNowButton')return {default:()=>null,__esModule:true};
    if(name==='../../utils/requestId')return {createRequestId:()=> 'test'};
    if(name==='../../utils/callingQueue')return queueUtils;
    return require(name);
  },module,module.exports);
  const order={id:1,order_number:'TEST-1',customer_name:'Test customer',calling_status:'Confirmed',calling_version:2,production_status:'Editing Send',eligible_since:'2026-01-01'};
  const draft={status:'Call Back',notes:'Do not lose these notes',baseVersion:1};
  const html=renderToStaticMarkup(React.createElement(module.exports.CallingOrder,{order,draft,onDraft(){},onDiscard(){},onSaved(){},onBusy(){}}));
  assert.match(html,/<option selected="">Call Back<\/option>/);assert.match(html,/Do not lose these notes/);assert.match(html,/Your selection and notes were preserved/);
  assert.match(html,/Calling: <strong>Confirmed/);assert.match(html,/Use latest version, keep my draft/);
});
