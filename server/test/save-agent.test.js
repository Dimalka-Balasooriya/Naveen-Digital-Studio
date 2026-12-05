import test from 'node:test';
import assert from 'node:assert/strict';
import {saveQueueQuery,bulkBillSchema,courierSnapshot,generateSaveBill} from '../src/services/save-agent.service.js';
test('queue validates pagination and binds literal search rather than interpolating SQL',()=>{
 const q=saveQueueQuery({search:"  ' OR 1=1 --  ",page:2,limit:25,bill_status:'pending'});
 assert.equal(q.params.length,5);assert.ok(q.params.every(s=>s==="' OR 1=1 --"));assert.ok(!q.sql.includes("' OR 1=1 --"));
 assert.match(q.sql,/b.id IS NULL/);assert.match(q.sql,/LIMIT 25 OFFSET 25/);assert.match(q.sql,/ORDER BY COALESCE\(save_since,o.created_at\) DESC/);
 assert.throws(()=>saveQueueQuery({page:0}));assert.throws(()=>saveQueueQuery({bill_status:'invalid'}));
 assert.throws(()=>bulkBillSchema.parse({order_ids:[]}));assert.throws(()=>bulkBillSchema.parse({order_ids:Array(51).fill(1)}));
});
test('courier snapshot preserves tracking, recipient, amounts and assignment-independent mapping',()=>{
 const s=courierSnapshot({order_number:'SAVE-1',tracking_number:'UNCHANGED',customer_name:'Name',customer_phone:'077',recipient_contact_number:'071',total_amount:100,advance_amount:30,product_id:2,product_name:'Photo',courier_service_id:3,courier_service_name:'Existing courier'});
 assert.equal(s.form.tracking_number,'UNCHANGED');assert.equal(s.form.recipient_contact_number,'071');assert.equal(s.form.total_amount,100);assert.equal(s.lookups.couriers[0].id,3);assert.equal(s.editingOrder.order_number,'SAVE-1');
});
test('generation refuses non Save Agent before touching any database connection',async()=>{
 await assert.rejects(generateSaveBill({}, {orderId:1,user:{id:1,role:'OWNER'}}),e=>e.status===403);
});
