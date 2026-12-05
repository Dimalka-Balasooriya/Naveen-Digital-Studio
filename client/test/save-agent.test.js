import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { orderPrintHtml,bulkCourierBillHtml,writeCourierPrintWindow,PRINT_SIZES } from '../src/utils/courierBill.js';
import { homePath,isAdminRole,isWorkerRole } from '../src/utils/roles.js';
const snapshot={form:{customer_name:'Test <Customer>',customer_phone:'0770000000',customer_address:'Test address',product_name:'Photo',order_quantity:2,total_amount:1500,advance_amount:250,tracking_number:'EXISTING-123',recipient_contact_number:'0710000000'},editingOrder:{order_number:'TEST-123'},lookups:{products:[],couriers:[]}};
test('all five courier sizes exactly match the pre-extraction admin template',()=>{
 const source=execFileSync('git',['show','41e73a819186917cdc380369ca372ae14e2e0cda:client/src/pages/admin/OrdersPage.jsx'],{encoding:'utf8'});
 const code=source.slice(source.indexOf('  function escapeHtml'),source.indexOf('  function printOrderDetails'));
 const legacy=new Function('form','lookups','editingOrder','orderPrintSize','Date',code+';return orderPrintHtml();');
 const RealDate=Date; const FixedDate=class extends RealDate{constructor(...args){super(...(args.length?args:['2026-12-05T00:00:00Z']));}};
 globalThis.Date=FixedDate;
 try{for(const size of PRINT_SIZES)assert.equal(orderPrintHtml({...snapshot,orderPrintSize:size}),legacy(snapshot.form,snapshot.lookups,snapshot.editingOrder,size,FixedDate),size);}finally{globalThis.Date=RealDate;}
});
test('bulk uses the same sheets, page breaks, saved time and escaped customer data',()=>{
 const bill={snapshot,generated_at:'2026-12-05T00:00:00Z'};
 const html=bulkCourierBillHtml([bill,bill],'A6');
 assert.equal((html.match(/<main class="sheet">/g)||[]).length,2);
 assert.match(html,/105mm 148mm/);assert.match(html,/page-break-after: always/);
 assert.match(html,/Test &lt;Customer&gt;/);assert.match(html,/EXISTING-123/);
 assert.throws(()=>bulkCourierBillHtml([]));assert.throws(()=>bulkCourierBillHtml([bill],'invalid'));
});
test('print invokes existing popup write/focus/print sequence without other effects',()=>{
 const calls=[];const popup={document:{open:()=>calls.push('open'),write:html=>calls.push(html),close:()=>calls.push('close')},focus:()=>calls.push('focus'),print:()=>calls.push('print')};
 writeCourierPrintWindow(popup,'bill');assert.deepEqual(calls,['open','bill','close','focus','print']);
 assert.throws(()=>writeCourierPrintWindow(null,'bill'),/blocked/);
});
test('Save Agent has dedicated home without administrative or worker privileges',()=>{
 assert.equal(homePath('SAVE_AGENT'),'/save-agent');assert.equal(isAdminRole('SAVE_AGENT'),false);assert.equal(isWorkerRole('SAVE_AGENT'),false);
 assert.equal(homePath('CALLING_AGENT'),'/calling');assert.equal(homePath('DESIGN_TEAM'),'/production');
});

// Exercise the real dashboard event handlers with deterministic hook state and API/print boundaries.
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {transformSync} from 'esbuild';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
function dashboardHarness(post){
 const states=[],refs=[];let stateIndex=0,refIndex=0;const prints=[],requests=[];
 const orders=[1,2].map(id=>({id,order_number:`SAVE-${id}`,customer_name:'Customer',production_status:'Save',preview:snapshot}));
 states[0]={orders,summary:{total:2,pending:2,generated:0},pagination:{total:2,totalPages:1}};states[7]=false;
 const react={...React,useState(initial){const i=stateIndex++;if(!(i in states))states[i]=initial;return[states[i],v=>{states[i]=typeof v==='function'?v(states[i]):v;}];},useRef(initial){const i=refIndex++;return refs[i]||(refs[i]={current:initial});},useEffect(){}};
 const require=createRequire(import.meta.url),module={exports:{}};
 const compiled=transformSync(readFileSync(new URL('../src/pages/save-agent/SaveAgentDashboard.jsx',import.meta.url),'utf8'),{loader:'jsx',format:'cjs',jsx:'automatic'}).code;
 new Function('require','module','exports',compiled)(name=>{
  if(name==='react')return react;
  if(name==='../../services/api')return {api:{post:async(path,body)=>{requests.push({path,body});return post(body);}}};
  if(name==='../../components/FormFields')return {inputClass:'input'};
  if(name==='../../components/Modal')return {default:()=>null,__esModule:true};
  if(name==='../../utils/callingQueue')return {createQueuePoller(){}};
  if(name==='../../utils/courierBill')return {orderPrintHtml,bulkCourierBillHtml,PRINT_SIZES,writeCourierPrintWindow:(_,html)=>prints.push(html)};
  return require(name);
 },module,module.exports);
 function render(){stateIndex=0;refIndex=0;return module.exports.default();}
 function find(node,predicate){if(!node||typeof node!=='object')return null;if(predicate(node))return node;for(const child of React.Children.toArray(node.props?.children)){const match=find(child,predicate);if(match)return match;}return null;}
 return{render,find,states,requests,prints};
}
test('actual dashboard selects only current page and bulk printing retains successful and failed results',async()=>{
 const previous=globalThis.window;globalThis.window={open:()=>({close(){}})};
 try{
  const h=dashboardHarness(async()=>({data:{results:[{order_id:1,ok:true,created:true,bill:{snapshot}},{order_id:2,ok:false,message:'No longer Save'}]}}));
  let tree=h.render();h.find(tree,n=>n.type==='input'&&n.props.type==='checkbox'&&!n.props['aria-label']).props.onChange({target:{checked:true}});
  tree=h.render();assert.match(renderToStaticMarkup(tree),/2 selected/);
  await h.find(tree,n=>n.type==='button'&&n.props.children==='Bulk Print Bills').props.onClick();
  assert.deepEqual(h.requests[0].body.order_ids,[1,2]);assert.equal(h.prints.length,1);assert.deepEqual(h.states[5],[2]);assert.equal(h.states[12].length,2);
  assert.match(renderToStaticMarkup(h.render()),/Reprint successful bills/);
 }finally{globalThis.window=previous;}
});
test('actual dashboard ignores a second generation click while the first request is pending',async()=>{
 const previous=globalThis.window;globalThis.window={open:()=>({close(){}})};let finish;
 try{
  const h=dashboardHarness(()=>new Promise(resolve=>{finish=resolve;}));const button=h.find(h.render(),n=>n.type==='button'&&n.props.children==='Generate Bill & Print');
  const pending=button.props.onClick();await button.props.onClick();assert.equal(h.requests.length,1);
  finish({data:{results:[{order_id:1,ok:true,created:true,bill:{snapshot}}]}});await pending;assert.equal(h.prints.length,1);
 }finally{globalThis.window=previous;}
});
