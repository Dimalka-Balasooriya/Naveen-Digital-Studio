import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import mysql from 'mysql2/promise';
import jwt from 'jsonwebtoken';
import { migrateCalling } from '../src/scripts/apply-calling-migration.js';
import { queueQuery, updateCalling } from '../src/services/calling.service.js';

// Opt in only for an empty, disposable local MySQL instance. Never reads app DB settings.
test('Calling release: real MySQL migration, transactions, permissions and order regressions', { skip: process.env.CALLING_TEST_MYSQL !== '1' }, async t => {
  const port = Number(process.env.CALLING_TEST_PORT);
  assert.ok(Number.isInteger(port) && port > 1024 && port !== 3306, 'Specify a dedicated local test port');
  const database = `calling_release_test_${Date.now()}`;
  const options = { host: '127.0.0.1', port, user: 'root', password: '', multipleStatements: true };
  const db = await mysql.createConnection(options);
  let pool, server;
  try {
    await db.query(`CREATE DATABASE ${database}`);
    await db.query(`USE ${database}`);
    await db.query(await readFile(new URL('../../database/schema.sql', import.meta.url), 'utf8'));
    await db.query(await readFile(new URL('../../database/order-print-contact-fields-migration.sql', import.meta.url), 'utf8'));
    await db.query("INSERT INTO roles (name) VALUES ('OWNER'),('CO_ADMIN'),('DESIGN_TEAM'),('PRODUCTION_EMPLOYEE')");
    await db.query("INSERT INTO employees (role_id,name,email,password_hash) VALUES (1,'Owner','owner@test.invalid','unused'),(2,'Co Admin','co@test.invalid','unused'),(3,'Designer','design@test.invalid','unused')");
    await db.query("INSERT INTO customers (name,phone) VALUES ('Test Customer','0000000000')");
    await db.query("INSERT INTO products (name) VALUES ('Test Product')");
    await db.query("INSERT INTO order_statuses (name) VALUES ('Editing Send'),('Correction Send'),('Correction'),('Editing Done'),('Correction Done'),('Editing Sent')");
    for (let id = 1; id <= 10; id++) {
      const status = id <= 6 ? (id % 2 ? 1 : 2) : id - 4;
      await db.execute(`INSERT INTO orders (id,order_number,customer_id,product_id,status_id,needed_date,created_by,assigned_employee_id,assigned_co_admin_id,created_at) VALUES (?, ?,1,1,?,'2026-01-01',1,3,2,?)`, [id, `TEST-${id}`, status, `2026-01-${String(id).padStart(2,'0')} 00:00:00`]);
    }
    const beforeOrders = (await db.query('SELECT * FROM orders ORDER BY id'))[0];
    const beforeStatuses = (await db.query('SELECT * FROM order_statuses ORDER BY id'))[0];
    await t.test('migration runs twice on baseline schema and preserves existing orders/statuses', async () => {
      await migrateCalling(db); await migrateCalling(db);
      assert.deepEqual((await db.query('SELECT * FROM orders ORDER BY id'))[0], beforeOrders);
      assert.deepEqual((await db.query('SELECT * FROM order_statuses ORDER BY id'))[0], beforeStatuses);
      assert.equal((await db.query("SELECT COUNT(*) n FROM roles WHERE name='CALLING_AGENT'"))[0][0].n, 1);
      const tables = (await db.query('SHOW TABLES'))[0].map(row => Object.values(row)[0]);
      assert.equal(tables.filter(name => name.startsWith('order_calling_')).length, 3);
      assert.ok(!tables.some(name => /fardar/i.test(name)));
      const columns = (await db.query('SHOW COLUMNS FROM orders'))[0].map(row => row.Field);
      assert.ok(!columns.includes('recipient_city')); assert.ok(!columns.includes('is_exchange'));
    });
    const correctionMigration = await readFile(new URL('../../database/calling-agent-correction-status-migration.sql', import.meta.url), 'utf8');
    await db.query(correctionMigration);
    await db.query(correctionMigration);
    await db.query("INSERT INTO employees (role_id,name,email,password_hash) SELECT id,'Caller','caller@test.invalid','unused' FROM roles WHERE name='CALLING_AGENT'");
    const caller = (await db.query("SELECT id FROM employees WHERE email='caller@test.invalid'"))[0][0].id;
    const body = (status, version=0) => ({status, notes:'Test note', expected_version:version, request_id:randomUUID()});
    const update = async (id, input, connection=db) => updateCalling(connection, {orderId:id, agentId:caller, body:input});
    const queue = async filters => {const q=queueQuery(filters);return (await db.execute(q.sql,q.params))[0];};
    await t.test('exact eligibility, default status and pagination execute against MySQL', async () => {
      assert.deepEqual((await queue({})).map(o=>o.id), [1,2,3,4,5,6]);
      assert.ok((await queue({})).every(o=>o.calling_status==='Not Called' && o.calling_version===0));
      assert.deepEqual((await queue({production_status:'Correction Send'})).map(o=>o.id),[2,4,6]);
      assert.deepEqual((await queue({page:2,limit:2})).map(o=>o.id),[3,4]);
      for (const id of [7,8,9,10]) await assert.rejects(update(id,body('Confirmed')), e=>e.status===409);
    });
    await t.test('persistent state, history, idempotency and priority sorting', async () => {
      const request=body('No Answer'); await update(1,request); await update(1,request);
      await update(2,body('Call Back')); await update(3,body('Confirmed')); await update(4,body('Completed')); await update(5,body('Wrong Number'));
      assert.deepEqual((await queue({})).map(o=>o.id),[6,2,1,3,4,5]);
      const history=(await db.query('SELECT * FROM order_calling_history WHERE order_id=1'))[0];
      assert.equal(history.length,1); assert.equal(history[0].previous_status,'Not Called'); assert.equal(history[0].new_status,'No Answer'); assert.equal(history[0].agent_id,caller); assert.equal(history[0].notes,'Test note');
      assert.deepEqual((await db.query('SELECT * FROM orders ORDER BY id'))[0],beforeOrders);
      assert.equal((await db.query('SELECT COUNT(*) n FROM order_status_history'))[0][0].n,0);
    });
    await t.test('database search matches exact/partial order identifiers and customer names across pages', async () => {
      for (const search of ['TEST-5', 'test-5', '  TeSt-5  ', '5']) {
        assert.deepEqual((await queue({ search, limit: 2 })).map(o => o.id), [5]);
      }
      assert.deepEqual((await queue({ search: 'EST-' })).map(o => o.id), [6,2,1,3,4,5]);
      assert.deepEqual((await queue({ search: '  cUsToM  ' })).map(o => o.id), [6,2,1,3,4,5]);
      assert.deepEqual((await queue({ search: 'customer', production_status: 'Correction Send' })).map(o => o.id), [6,2,4]);
      assert.deepEqual((await queue({ search: 'customer', production_status: 'Editing Send' })).map(o => o.id), [1,3,5]);
      const spec = queueQuery({ search: 'customer', page: 2, limit: 2 });
      assert.equal((await db.execute(spec.countSql, spec.params))[0][0].total, 6);
      assert.deepEqual((await queue({ search: 'customer', page: 2, limit: 2 })).map(o => o.id), [1,3]);
      for (const search of ['missing', '%', '_', "' OR 1=1 --", 'TEST-10']) assert.deepEqual(await queue({ search }), []);
    });
    await t.test('failed history write rolls back request and state in MySQL', async () => {
      const request=body('Confirmed');
      const failing={beginTransaction:()=>db.beginTransaction(),commit:()=>db.commit(),rollback:()=>db.rollback(),execute:(sql,args)=>{if(sql.startsWith('INSERT INTO order_calling_history'))throw Error('Injected history failure');return db.execute(sql,args);}};
      await assert.rejects(update(6,request,failing),/Injected history failure/);
      assert.equal((await db.query('SELECT COUNT(*) n FROM order_calling_state WHERE order_id=6'))[0][0].n,0);
      assert.equal((await db.execute('SELECT COUNT(*) n FROM order_calling_requests WHERE request_id=?',[request.request_id]))[0][0].n,0);
    });
    await t.test('concurrent agents serialize and reject stale version', async () => {
      const a=await mysql.createConnection({...options,database}),b=await mysql.createConnection({...options,database});
      try {
        const outcomes=await Promise.allSettled([update(6,body('Call Back'),a),update(6,body('No Answer'),b)]);
        assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
        assert.equal(outcomes.find(r=>r.status==='rejected').reason.status,409);
        assert.equal((await db.query('SELECT COUNT(*) n FROM order_calling_history WHERE order_id=6'))[0][0].n,1);
      } finally {await a.end();await b.end();}
    });
    Object.assign(process.env,{DB_HOST:'127.0.0.1',DB_PORT:String(port),DB_USER:'root',DB_PASSWORD:'',DB_NAME:database,DB_SSL:'false',JWT_SECRET:'local-test-only-calling-release',DB_CONNECTION_LIMIT:'5'});
    const {default:app}=await import('../src/app.js');
    ({pool}=await import('../src/config/db.js'));
    server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    const api=async(path,id,method='GET',data)=>{
      const response=await fetch(`http://127.0.0.1:${server.address().port}/api${path}`,{method,headers:{...(id?{Authorization:`Bearer ${jwt.sign({id},process.env.JWT_SECRET)}`} : {}),'Content-Type':'application/json'},...(data?{body:JSON.stringify(data)}:{})});
      return {status:response.status,body:await response.json()};
    };
    await t.test('real HTTP authentication and existing role boundaries',async()=>{
      assert.equal((await api('/calling/orders')).status,401);
      assert.equal((await api('/calling/orders',caller)).status,200);
      for(const id of [1,2,3]) assert.equal((await api('/calling/orders',id)).status,403);
      for(const route of ['/orders','/employees','/production/orders']) assert.equal((await api(route,caller)).status,403);
      for(const id of [1,2,caller]) assert.equal((await api('/calling/orders/1/history',id)).status,200);
      assert.equal((await api('/calling/orders/1/history',3)).status,403);
      assert.equal((await api('/calling/orders/1/status',1,'PATCH',body('Confirmed',1))).status,403);
    });
    await t.test('search endpoint preserves authorization and filtered pagination totals', async () => {
      const path = '/calling/orders?search=%20tEsT-%20&production_status=Editing%20Send&page=2&limit=2';
      assert.equal((await api(path)).status, 401);
      for (const id of [1,2,3]) assert.equal((await api(path,id)).status, 403);
      const response = await api(path,caller);
      assert.equal(response.status,200);
      assert.equal(response.body.pagination.total,3);
      assert.equal(response.body.pagination.page,2);
      assert.deepEqual(response.body.orders.map(o=>o.id),[5]);
      assert.equal((await api('/calling/orders?search=absent',caller)).body.pagination.total,0);
      assert.equal((await api('/calling/orders?search='+ 'x'.repeat(121),caller)).status,400);
    });
    await t.test('existing admin list/detail return calling state and normal edit remains available',async()=>{
      const listing=await api('/orders',1);assert.equal(listing.status,200,JSON.stringify(listing.body));
      const detail=await api('/orders/1',1);assert.equal(detail.status,200,JSON.stringify(detail.body));
      assert.equal(detail.body.calling_status,'No Answer');
      const edited=await api('/orders/1',1,'PUT',{design_notes:'Independent release regression'});
      assert.equal(edited.status,200,JSON.stringify(edited.body));assert.equal(edited.body.calling_status,'No Answer');
      assert.equal((await db.query('SELECT status_id FROM orders WHERE id=1'))[0][0].status_id,1);
      const co=await api('/orders',2);assert.equal(co.status,200,JSON.stringify(co.body));
    });
    await t.test('calling correction persists and is visible to current designer and admins', async () => {
      await db.query("INSERT INTO employees (role_id,name,email,password_hash) VALUES (3,'Other Designer','other@test.invalid','unused')");
      const [[other]] = await db.query("SELECT id FROM employees WHERE email='other@test.invalid'");
      await db.execute("INSERT INTO assignment_history (order_id, old_employee_id, new_employee_id, changed_by_admin_id, changed_by_role) VALUES (2, ?, 3, 1, 'OWNER')", [other.id]);
      const correction = 'Correction (Call Agent)';
      const notes = 'Crop the left edge.\nKeep the original colors.\n' + 'x'.repeat(1800);
      assert.equal((await api('/calling/orders/2/status',3,'PATCH',body(correction,1))).status,403);
      assert.equal((await api('/calling/orders/2/status',caller,'PATCH',{...body(correction,1),notes})).body.calling_status,correction);
      const designer = await api('/production/orders',3);
      assert.equal(designer.body.find(order => order.id === 2)?.calling_status,correction);
      assert.equal(designer.body.find(order => order.id === 2)?.calling_correction_note,notes);
      assert.equal(designer.body.find(order => order.id === 2)?.status_name,'Correction Send');
      assert.ok(!(await api('/production/orders',other.id)).body.some(order => order.id === 2));
      assert.ok([403, 404].includes((await api('/orders/2',other.id)).status));
      for (const admin of [1,2]) {
        assert.equal((await api('/orders',admin)).body.orders.find(order => order.id === 2)?.calling_status,correction);
        const { history } = (await api('/calling/orders/2/history',admin)).body;
        assert.equal(history[0].new_status,correction);
        assert.equal(history[0].agent_id,caller);
        assert.equal(history[0].notes,notes);
        assert.ok(history[0].changed_at);
      }
      for (const worker of [3,other.id]) assert.equal((await api('/calling/orders/2/history',worker)).status,403);
      assert.equal((await api('/calling/orders/2/status',caller,'PATCH',body('Confirmed',2))).status,200);
      const confirmed = (await api('/production/orders',3)).body.find(order => order.id === 2);
      assert.equal(confirmed.calling_correction_note,null);
      assert.equal((await api('/calling/orders/2/status',caller,'PATCH',{...body(correction,3),notes:'  '})).status,200);
      const emptyCorrection = (await api('/production/orders',3)).body.find(order => order.id === 2);
      assert.equal(emptyCorrection.calling_status,correction);
      assert.equal(emptyCorrection.calling_correction_note,null);
      for (const admin of [1,2]) {
        const { history } = (await api('/calling/orders/2/history',admin)).body;
        const corrections = history.filter(entry => entry.new_status === correction);
        assert.deepEqual(corrections.map(entry => entry.notes),[null,notes]);
      }
    });
    await t.test('Correction filter still returns only assigned Correction orders',async()=>{
      const result=await api('/production/orders?status=Correction',3);
      assert.equal(result.status,200,JSON.stringify(result.body));
      assert.deepEqual(result.body.map(order=>order.id),[7]);
      assert.ok(result.body.every(order=>order.status_name==='Correction' && order.assigned_employee_id===3));
    });
    await t.test('production status change remains independent and history persists after eligibility ends',async()=>{
      const result=await api('/orders/1/status',1,'PATCH',{status_id:3,note:'Baseline status regression'});
      assert.equal(result.status,200,JSON.stringify(result.body));
      assert.equal((await db.query('SELECT calling_status FROM order_calling_state WHERE order_id=1'))[0][0].calling_status,'No Answer');
      assert.equal((await api('/calling/orders/1/history',caller)).status,404);
      assert.equal((await api('/calling/orders/1/history',1)).status,200);
    });
    await t.test('designer sends appear from current persisted status and leave on ineligible transition',async()=>{
      const before=(await db.query('SELECT assigned_employee_id,production_progress FROM orders WHERE id=8'))[0][0];
      for(const [status,name] of [[1,'Editing Send'],[2,'Correction Send']]) {
        const changed=await api('/orders/8/status',3,'PATCH',{status_id:status,note:'Synthetic live queue transition'});
        assert.equal(changed.status,200,JSON.stringify(changed.body));
        const listed=await api('/calling/orders?production_status='+encodeURIComponent(name),caller);
        assert.equal(listed.status,200);assert.equal(listed.body.orders[0].id,8);assert.equal(listed.body.orders[0].production_status,name);
        assert.equal((await api('/calling/orders?search=TEST-8&limit=1',caller)).body.pagination.total,1);
      }
      const first=body('Call Back');assert.equal((await api('/calling/orders/8/status',caller,'PATCH',first)).status,200);
      assert.equal((await api('/calling/orders/8/status',caller,'PATCH',first)).body.replayed,true);
      assert.equal((await api('/calling/orders/8/status',caller,'PATCH',body('No Answer',1))).status,200);
      assert.equal((await api('/calling/orders?search=TEST-8&calling_status=No%20Answer',caller)).body.pagination.total,1);
      assert.equal((await api('/calling/orders?search=TEST-8&calling_status=Call%20Back',caller)).body.pagination.total,0);
      assert.equal((await api('/orders/8/status',3,'PATCH',{status_id:4})).status,200);
      assert.equal((await api('/calling/orders?search=TEST-8',caller)).body.pagination.total,0);
      assert.equal((await db.query('SELECT COUNT(*) n FROM order_calling_history WHERE order_id=8'))[0][0].n,2);
      assert.deepEqual((await db.query('SELECT assigned_employee_id,production_progress FROM orders WHERE id=8'))[0][0],before);
    });
    await t.test('case and whitespace variants, inactive historical rows and Sent exclusion',async()=>{
      await db.query("UPDATE order_statuses SET name=' editing send ',is_active=FALSE WHERE id=1");
      try {
        // No new status history: current persisted status alone determines membership.
        await db.query('UPDATE orders SET status_id=1 WHERE id=8');
        assert.equal((await db.query("SELECT COUNT(*) n FROM orders o JOIN order_statuses s ON s.id=o.status_id WHERE o.id=8 AND BINARY s.name IN ('Editing Send','Correction Send')"))[0][0].n,0);
        const list=await api('/calling/orders?production_status=Editing%20Send&search=TEST-8',caller);
        assert.equal(list.body.pagination.total,1);assert.equal(list.body.orders[0].production_status,'Editing Send');
        assert.equal((await api('/calling/orders/8/status',caller,'PATCH',body('Confirmed',2))).status,200);
        assert.equal((await api('/calling/orders/8/history',caller)).status,200);
        assert.equal((await api('/orders/8/status',3,'PATCH',{status_id:1})).status,403);
        await db.query('UPDATE orders SET status_id=6 WHERE id=8');
        assert.equal((await api('/calling/orders?search=TEST-8',caller)).body.pagination.total,0);
        assert.equal((await api('/calling/orders?production_status=Editing%20Sent',caller)).status,400);
      } finally {await db.query("UPDATE order_statuses SET name='Editing Send',is_active=TRUE WHERE id=1");}
      await db.query("UPDATE order_statuses SET name='CORRECTION SEND' WHERE id=2");
      try {assert.ok((await api('/calling/orders?production_status=Correction%20Send',caller)).body.orders.every(o=>o.production_status==='Correction Send'));}
      finally {await db.query("UPDATE order_statuses SET name='Correction Send' WHERE id=2");}
    });
  } finally {
    if(server) await new Promise(resolve=>server.close(resolve));
    if(pool) await pool.end();
    await db.query(`DROP DATABASE IF EXISTS ${database}`);
    await db.end();
  }
});
