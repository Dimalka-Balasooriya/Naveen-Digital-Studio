import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import mysql from 'mysql2/promise';
import jwt from 'jsonwebtoken';
import { migrateCalling } from '../src/scripts/apply-calling-migration.js';

// Synthetic names/IDs from the operator's audit, never a production connection.
test('production status aliases on disposable MySQL', {skip:process.env.CALLING_TEST_MYSQL!=='1'}, async t=>{
  const port=Number(process.env.CALLING_TEST_PORT);assert.ok(Number.isInteger(port)&&port>1024&&port!==3306);
  const database=`calling_alias_test_${Date.now()}`;
  const db=await mysql.createConnection({host:'127.0.0.1',port,user:'root',password:'',multipleStatements:true});
  let pool,server;
  try {
    await db.query(`CREATE DATABASE ${database}`);await db.query(`USE ${database}`);
    await db.query(await readFile(new URL('../../database/schema.sql',import.meta.url),'utf8'));
    await db.query(await readFile(new URL('../../database/order-print-contact-fields-migration.sql',import.meta.url),'utf8'));
    await migrateCalling(db);
    await db.query(await readFile(new URL('../../database/calling-agent-correction-status-migration.sql',import.meta.url),'utf8'));
    for(const name of ['OWNER','DESIGN_TEAM'])await db.execute('INSERT IGNORE INTO roles(name) VALUES(?)',[name]);
    for(const [id,role] of [[1,'OWNER'],[2,'DESIGN_TEAM'],[3,'CALLING_AGENT']])await db.execute('INSERT INTO employees(id,role_id,name,email,password_hash) SELECT ?,id,?,?,? FROM roles WHERE name=?',[id,`Test ${id}`,`alias${id}@test.invalid`,'unused',role]);
    await db.query("INSERT INTO customers(name,phone) VALUES('Alias fixture','0000000000'); INSERT INTO products(name) VALUES('Test print'); INSERT INTO order_statuses(id,name) VALUES(12,'Editing Done'),(13,'editing send'),(22,'Editing Sent'),(23,'Correction Send')");
    for(const [id,status] of [[1,13],[2,22],[3,23],[4,12],[5,22],[6,22],[7,22],[8,22]])await db.execute("INSERT INTO orders(id,order_number,customer_id,product_id,status_id,assigned_employee_id,needed_date,production_progress) VALUES(?,?,1,1,?,2,'2026-01-01',45)",[id,`ALIAS-${id}`,status]);
    await db.query("UPDATE orders SET is_deleted=TRUE WHERE id=5; UPDATE orders SET archived_from_active_list=TRUE WHERE id=6; UPDATE orders SET deleted_at=NOW() WHERE id=7");
    await db.query("INSERT INTO order_assignments(order_id,assigned_to_employee_id,assigned_by_admin_id,assigned_by_role,commission_amount) VALUES(2,2,1,'OWNER',100); INSERT INTO commissions(order_id,employee_id,assigned_by,commission_amount) VALUES(2,2,1,100)");
    for(const [id,status,month] of [[1,13,'01'],[2,22,'02'],[3,23,'03'],[8,22,'04']])await db.execute('INSERT INTO order_status_history(order_id,from_status_id,to_status_id,changed_by,changed_at) VALUES(?,12,?,2,?)',[id,status,`2026-${month}-01 00:00:00`]);
    await db.query("INSERT INTO order_calling_state(order_id,calling_status,version) VALUES(8,'Call Back',1)");
    Object.assign(process.env,{DB_HOST:'127.0.0.1',DB_PORT:String(port),DB_USER:'root',DB_PASSWORD:'',DB_NAME:database,DB_SSL:'false',JWT_SECRET:'alias-local-test-only'});
    const { isProductionAllowedStatus }=await import('../src/utils/tracking.js');
    const {default:app}=await import('../src/app.js');({pool}=await import('../src/config/db.js'));
    server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    const api=async(path,id=3,method='GET',body)=>{
      const response=await fetch(`http://127.0.0.1:${server.address().port}/api${path}`,{method,headers:{Authorization:`Bearer ${jwt.sign({id},process.env.JWT_SECRET)}`,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
      return {status:response.status,body:await response.json()};
    };
    const snapshot=async()=>{const result={};for(const table of ['orders','order_statuses','order_status_history','order_assignments','commissions','customers'])result[table]=(await db.query(`SELECT * FROM ${table} ORDER BY id`))[0];return result;};
    const before=await snapshot();
    await t.test('IDs 13 and 22 share Editing Send filter; 23 remains Correction Send',async()=>{
      const all=await api('/calling/orders');assert.equal(all.status,200);assert.deepEqual(all.body.orders.map(o=>o.id),[3,2,1,8]);
      const list=await api('/calling/orders?production_status=Editing%20Send');assert.equal(list.body.pagination.total,3);assert.deepEqual(list.body.orders.map(o=>o.id),[2,1,8]);
      assert.ok(list.body.orders.every(o=>o.production_status==='Editing Send'));assert.equal(list.body.orders[0].production_status_raw,'Editing Sent');assert.equal(list.body.orders[1].production_status_raw,'editing send');
      assert.deepEqual((await api('/calling/orders?production_status=Correction%20Send')).body.orders.map(o=>o.id),[3]);
    });
    await t.test('shared filter handles search, pagination, calling priority and exclusions',async()=>{
      assert.deepEqual((await api('/calling/orders?production_status=Editing%20Send&page=2&limit=1')).body.orders.map(o=>o.id),[1]);
      assert.equal((await api('/calling/orders?production_status=Editing%20Send&search=alias-2')).body.pagination.total,1);
      assert.deepEqual((await api('/calling/orders?production_status=Editing%20Send&calling_status=Call%20Back')).body.orders.map(o=>o.id),[8]);
      for(const id of [4,5,6,7])assert.equal((await api(`/calling/orders?search=ALIAS-${id}`)).body.pagination.total,0);
      assert.equal((await api('/calling/orders',2)).status,403);
    });
    await t.test('all seven calling statuses and notes save on both production aliases with idempotency',async()=>{
      const statuses=['No Answer','Call Back','Confirmed','Wrong Number','Completed','Correction (Call Agent)','Not Called'];
      for(const id of [1,2]) {
        for(const [version,status] of statuses.entries()) {
          const body={status,notes:`Alias ${id} note ${version}`,expected_version:version,request_id:randomUUID()};
          const result=await api(`/calling/orders/${id}/status`,3,'PATCH',body);assert.equal(result.status,200,JSON.stringify(result.body));
          assert.equal((await api(`/calling/orders/${id}/status`,3,'PATCH',body)).body.replayed,true);
        }
        const history=await api(`/calling/orders/${id}/history`);assert.equal(history.status,200);assert.equal(history.body.pagination.total,7);assert.equal(history.body.history[0].notes,`Alias ${id} note 6`);
        assert.equal((await api(`/calling/orders?search=ALIAS-${id}`)).body.pagination.total,1);
      }
      assert.deepEqual(await snapshot(),before);
    });
    await t.test('current isolated Design Team flow writes selected ID 13, not a hidden conversion to 22',async()=>{
      assert.equal(await isProductionAllowedStatus({statusId:13,connection:db}),true);
      assert.equal(await isProductionAllowedStatus({statusId:22,connection:db}),false);
      const result=await api('/orders/4/status',2,'PATCH',{status_id:13});assert.equal(result.status,200,JSON.stringify(result.body));
      assert.equal((await db.query('SELECT status_id FROM orders WHERE id=4'))[0][0].status_id,13);
      assert.equal((await api('/calling/orders?production_status=Editing%20Send')).body.orders[0].id,4);
    });
    await t.test('new legacy ID 22 transitions appear with current status and disappear when no longer eligible',async()=>{
      // Existing admin/legacy client can persist the legacy numeric ID; no change to designer permissions.
      assert.equal((await api('/orders/4/status',1,'PATCH',{status_id:22})).status,200);
      const list=await api('/calling/orders?production_status=Editing%20Send');assert.equal(list.body.orders[0].id,4);assert.equal(list.body.orders[0].production_status,'Editing Send');
      assert.equal((await db.query('SELECT status_id FROM orders WHERE id=4'))[0][0].status_id,22);
      assert.equal((await api('/orders/4/status',2,'PATCH',{status_id:23})).status,200);
      assert.equal((await api('/calling/orders?search=ALIAS-4&production_status=Editing%20Send')).body.pagination.total,0);
      assert.equal((await api('/calling/orders?search=ALIAS-4&production_status=Correction%20Send')).body.pagination.total,1);
      assert.equal((await api('/orders/4/status',2,'PATCH',{status_id:12})).status,200);
      assert.equal((await api('/calling/orders?search=ALIAS-4')).body.pagination.total,0);
    });
  } finally {
    if(server)await new Promise(resolve=>server.close(resolve));if(pool)await pool.end();
    await db.query(`DROP DATABASE IF EXISTS ${database}`);await db.end();
  }
});
