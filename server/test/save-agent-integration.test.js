import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import mysql from 'mysql2/promise';
import jwt from 'jsonwebtoken';
import {randomUUID} from 'node:crypto';
import {updateCalling} from '../src/services/calling.service.js';
import {migrateCalling} from '../src/scripts/apply-calling-migration.js';
import {generateSaveBill,saveQueueQuery} from '../src/services/save-agent.service.js';

test('Save Agent disposable MySQL release checks',{skip:process.env.SAVE_TEST_MYSQL!=='1'},async t=>{
 const port=Number(process.env.SAVE_TEST_PORT);assert.ok(Number.isInteger(port)&&port>1024&&port!==3306);
 const database=`save_agent_test_${Date.now()}`;
 const options={host:'127.0.0.1',port,user:'root',password:'',multipleStatements:true};
 const db=await mysql.createConnection(options);let pool,server;
 try{
  await db.query(`CREATE DATABASE ${database}`);await db.query(`USE ${database}`);
  for(const file of ['schema.sql','order-print-contact-fields-migration.sql'])await db.query(await readFile(new URL(`../../database/${file}`,import.meta.url),'utf8'));
  await db.query("INSERT INTO roles(name) VALUES ('OWNER'),('CO_ADMIN'),('DESIGN_TEAM'),('PRODUCTION_EMPLOYEE')");
  await db.query("INSERT INTO employees(role_id,name,email,password_hash) VALUES(1,'Owner','owner@test.invalid','unused'),(2,'Co Admin','co@test.invalid','unused'),(3,'Designer','designer@test.invalid','unused'),(4,'Production','production@test.invalid','unused')");
  await migrateCalling(db);
  await db.query(await readFile(new URL('../../database/calling-agent-correction-status-migration.sql',import.meta.url),'utf8'));
  await db.query("INSERT INTO employees(role_id,name,email,password_hash) SELECT id,'Caller','caller@test.invalid','unused' FROM roles WHERE name='CALLING_AGENT'");
  await db.query("INSERT INTO customers(name,phone,address) VALUES('Test Customer','0771234567','Local test address')");
  await db.query("INSERT INTO products(name) VALUES('Test Product')");
  await db.query("INSERT INTO order_statuses(id,name) VALUES(43,'Save'),(91,'Save Done'),(22,'Editing Sent'),(23,'Correction Send')");
  for(let id=1;id<=9;id++)await db.execute("INSERT INTO orders(id,order_number,customer_id,product_id,status_id,needed_date,created_by,assigned_employee_id,tracking_number,total_amount,advance_amount,recipient_contact_number) VALUES(?,?,1,1,?,'2026-12-05',1,3,?,1500,250,'0712223333')",[id,`SAVE-${id}`,id===8?91:id===9?22:43,`TRACK-${id}`]);
  await db.query('UPDATE orders SET is_deleted=TRUE WHERE id=5');await db.query('UPDATE orders SET deleted_at=NOW() WHERE id=6');await db.query('UPDATE orders SET archived_from_active_list=TRUE WHERE id=7');
  await db.query("INSERT INTO order_status_history(order_id,from_status_id,to_status_id,changed_by,changed_at) VALUES(1,22,43,3,'2026-12-01 00:00:00'),(2,22,43,3,'2026-12-02 00:00:00'),(3,22,43,3,'2026-12-03 00:00:00'),(4,22,43,3,'2026-12-04 00:00:00')");
  await updateCalling(db,{orderId:9,agentId:5,body:{status:'Confirmed',notes:'Preserve existing calling note',expected_version:0,request_id:randomUUID()}});
  const callingBefore=(await db.query('SELECT * FROM order_calling_state'))[0];
  const historyBefore=(await db.query('SELECT * FROM order_calling_history'))[0];
  const beforeOrders=(await db.query('SELECT * FROM orders ORDER BY id'))[0];
  const beforeStatuses=(await db.query('SELECT * FROM order_statuses ORDER BY id'))[0];
  await t.test('additive migration reruns without changing orders or production statuses',async()=>{
   const sql=await readFile(new URL('../../database/save-agent-migration.sql',import.meta.url),'utf8');await db.query(sql);await db.query(sql);
   assert.deepEqual((await db.query('SELECT * FROM orders ORDER BY id'))[0],beforeOrders);assert.deepEqual((await db.query('SELECT * FROM order_statuses ORDER BY id'))[0],beforeStatuses);
   assert.equal((await db.query("SELECT COUNT(*) n FROM roles WHERE name='SAVE_AGENT'"))[0][0].n,1);
  });
  Object.assign(process.env,{DB_HOST:'127.0.0.1',DB_PORT:String(port),DB_USER:'root',DB_PASSWORD:'',DB_NAME:database,DB_SSL:'false',JWT_SECRET:'disposable-save-agent-tests',DB_CONNECTION_LIMIT:'5'});
  const {default:app}=await import('../src/app.js');({pool}=await import('../src/config/db.js'));
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const api=async(path,id,method='GET',body)=>{const r=await fetch(`http://127.0.0.1:${server.address().port}/api${path}`,{method,headers:{'Content-Type':'application/json',...(id?{Authorization:`Bearer ${jwt.sign({id},process.env.JWT_SECRET)}`}:{})},...(body?{body:JSON.stringify(body)}:{})});const text=await r.text();return{status:r.status,body:text?JSON.parse(text):null};};
  let saver;
  const account={name:'Local Saver',email:'saver@test.invalid',password:'Disposable-Test-Only-123',role:'SAVE_AGENT'};
  await t.test('only main admin creates and manages Save Agents; existing login works',async()=>{
   assert.equal((await api('/employees',2,'POST',account)).status,403);
   const created=await api('/employees',1,'POST',account);assert.equal(created.status,201,JSON.stringify(created));saver=created.body.id;
   const login=await api('/auth/login',null,'POST',{email:account.email,password:account.password});assert.equal(login.status,200);assert.equal(login.body.user.role,'SAVE_AGENT');assert.equal(login.body.attendanceStatus,'not_tracked');
   assert.ok(!(await api('/employees',2)).body.some(e=>e.id===saver));assert.ok((await api('/employees',1)).body.some(e=>e.id===saver));
   for(const [method,body] of [['PUT',{name:'Changed'}],['PATCH',{is_active:false}],['DELETE',undefined]])assert.equal((await api(`/employees/${saver}${method==='PATCH'?'/status':''}`,2,method,body)).status,403);
   assert.equal((await api('/employees/3',2,'PUT',{role:'SAVE_AGENT'})).status,403);
   assert.equal((await api(`/employees/${saver}`,1,'PUT',{name:'Updated Saver'})).status,200);
  });
  await t.test('queue and generation require Save Agent; all unrelated authenticated APIs denied',async()=>{
   assert.equal((await api('/save-agent/orders')).status,401);
   for(const id of [1,2,3,4,5]){assert.equal((await api('/save-agent/orders',id)).status,403);assert.equal((await api('/save-agent/bills',id,'POST',{order_ids:[1]})).status,403);}
   for(const route of ['/orders','/employees','/production/orders','/calling/orders','/corrections/orders','/commissions','/reports','/analytics','/messages','/lookups/products','/customers/search','/stock','/designer-performance'])assert.equal((await api(route,saver)).status,403,route);
   assert.equal((await api('/auth/me',saver)).status,200);
  });
  await t.test('current Save status, exclusions, transition priority, search, pagination and counts',async()=>{
   const r=await api('/save-agent/orders',saver);assert.equal(r.status,200,JSON.stringify(r));assert.deepEqual(r.body.orders.map(o=>o.id),[4,3,2,1]);assert.deepEqual(r.body.summary,{total:4,pending:4,generated:0});
   for(const search of ['  tEsT cUs  ','077123','071222','sAvE-'])assert.equal((await api('/save-agent/orders?search='+encodeURIComponent(search),saver)).body.pagination.total,4);
   assert.equal((await api('/save-agent/orders?search=SAVE-1',saver)).body.pagination.total,1);
   for(const search of ['missing',"' OR 1=1 --",'%'])assert.equal((await api('/save-agent/orders?search='+encodeURIComponent(search),saver)).body.pagination.total,0);
   assert.deepEqual((await api('/save-agent/orders?page=2&limit=2',saver)).body.orders.map(o=>o.id),[2,1]);
   await db.query("UPDATE order_statuses SET name=' save ',is_active=FALSE WHERE id=43");assert.equal((await api('/save-agent/orders',saver)).body.pagination.total,4);await db.query("UPDATE order_statuses SET name='Save',is_active=TRUE WHERE id=43");
   assert.equal((await api('/save-agent/bills',saver,'POST',{order_ids:[]})).status,400);
  });
  await t.test('concurrent generation creates one snapshot and one audit entry; reprinting reuses it',async()=>{
   const results=await Promise.all([api('/save-agent/bills',saver,'POST',{order_ids:[1]}),api('/save-agent/bills',saver,'POST',{order_ids:[1]})]);
   assert.ok(results.every(r=>r.status===200&&r.body.results[0].ok),JSON.stringify(results));assert.equal(results.filter(r=>r.body.results[0].created).length,1);
   const first=results[0].body.results[0].bill;assert.equal(first.snapshot.form.tracking_number,'TRACK-1');assert.equal(first.generated_by,saver);assert.ok(first.generated_at);
   const reprint=await api('/save-agent/orders/1/bill',saver);assert.deepEqual(reprint.body.bill,first);
   assert.equal((await db.query('SELECT COUNT(*) n FROM save_agent_bills WHERE order_id=1'))[0][0].n,1);assert.equal((await db.query("SELECT COUNT(*) n FROM order_activity WHERE order_id=1 AND action='Generated courier bill'"))[0][0].n,1);
   assert.deepEqual((await db.query('SELECT * FROM orders ORDER BY id'))[0],beforeOrders);
   assert.deepEqual((await db.query('SELECT * FROM order_calling_state'))[0],callingBefore);assert.deepEqual((await db.query('SELECT * FROM order_calling_history'))[0],historyBefore);
  });
  await t.test('bulk deduplicates IDs, preserves successes and reports individual ineligible/missing orders',async()=>{
   const r=await api('/save-agent/bills',saver,'POST',{order_ids:[1,2,2,5,6,7,8,9999]});assert.equal(r.status,200);assert.equal(r.body.results.length,7);assert.deepEqual(r.body.results.filter(x=>x.ok).map(x=>x.order_id),[1,2]);assert.equal(r.body.results[0].created,false);
   assert.deepEqual((await api('/save-agent/orders?bill_status=generated',saver)).body.orders.map(o=>o.id),[2,1]);assert.deepEqual((await api('/save-agent/orders?bill_status=pending',saver)).body.orders.map(o=>o.id),[4,3]);
   assert.deepEqual((await api('/save-agent/orders?search=SAVE-1',saver)).body.summary,{total:4,pending:2,generated:2});
  });
  await t.test('audit failure rolls back generation',async()=>{
   const connection={beginTransaction:()=>db.beginTransaction(),commit:()=>db.commit(),rollback:()=>db.rollback(),execute:(sql,args)=>{if(sql.startsWith('INSERT INTO order_activity'))throw Error('Injected failure');return db.execute(sql,args);}};
   await assert.rejects(generateSaveBill(connection,{orderId:3,user:{id:saver,role:'SAVE_AGENT'}}),/Injected failure/);
   assert.equal((await db.query('SELECT COUNT(*) n FROM save_agent_bills WHERE order_id=3'))[0][0].n,0);
  });
  await t.test('new transitions enter current queue first; leaving Save removes eligibility; re-entry keeps bill',async()=>{
   await db.query('UPDATE orders SET status_id=43 WHERE id=9');await db.query('INSERT INTO order_status_history(order_id,from_status_id,to_status_id,changed_by) VALUES(9,22,43,3)');assert.equal((await api('/save-agent/orders',saver)).body.orders[0].id,9);
   await db.query('UPDATE orders SET status_id=22 WHERE id=1');assert.ok(!(await api('/save-agent/orders',saver)).body.orders.some(o=>o.id===1));assert.equal((await api('/save-agent/orders/1/bill',saver)).status,404);assert.equal((await api('/save-agent/bills',saver,'POST',{order_ids:[1]})).body.results[0].ok,false);
   await db.query('UPDATE orders SET status_id=43 WHERE id=1');assert.equal((await api('/save-agent/bills',saver,'POST',{order_ids:[1]})).body.results[0].created,false);
  });
  await t.test('main admin deactivation immediately blocks existing Save Agent tokens',async()=>{
   assert.equal((await api(`/employees/${saver}/status`,1,'PATCH',{is_active:false})).status,200);assert.equal((await api('/save-agent/orders',saver)).status,401);assert.equal((await api('/auth/login',null,'POST',{email:account.email,password:account.password})).status,401);
  });
 }finally{if(server)await new Promise(resolve=>server.close(resolve));if(pool)await pool.end();await db.query(`DROP DATABASE IF EXISTS ${database}`);await db.end();}
});
