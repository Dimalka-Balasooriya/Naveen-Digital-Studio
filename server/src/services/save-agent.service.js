import { z } from 'zod';
export const saveQuerySchema = z.object({
  page:z.coerce.number().int().min(1).max(1000000).default(1),limit:z.coerce.number().int().min(1).max(100).default(25),
  search:z.string().trim().max(120).default(''),bill_status:z.enum(['all','pending','generated']).default('all')
});
export const bulkBillSchema=z.object({order_ids:z.array(z.number().int().positive().safe()).min(1).max(50)}).strict();
const fail=(message,status)=>Object.assign(new Error(message),{status});
export const saveWhere="BINARY LOWER(TRIM(s.name))='save' AND COALESCE(o.is_deleted,FALSE)=FALSE AND o.deleted_at IS NULL AND COALESCE(o.archived_from_active_list,FALSE)=FALSE";
const from=`FROM orders o JOIN order_statuses s ON s.id=o.status_id
  JOIN customers c ON c.id=o.customer_id JOIN products p ON p.id=o.product_id
  LEFT JOIN courier_services courier ON courier.id=o.courier_service_id
  LEFT JOIN save_agent_bills b ON b.order_id=o.id
  LEFT JOIN employees agent ON agent.id=b.generated_by`;
const fields=`o.id,o.order_number,o.status_id,s.name AS production_status,c.name AS customer_name,c.phone AS customer_phone,c.address AS customer_address,
  o.recipient_contact_number,o.parcel_weight,o.product_id,p.name AS product_name,p.description AS product_description,o.order_quantity,
  o.courier_service_id,courier.name AS courier_service_name,o.tracking_number,o.total_amount,o.advance_amount,
  GREATEST(o.total_amount-o.advance_amount,0) AS cod_amount,b.id AS bill_id,b.generated_by,agent.name AS generated_by_name,
  UNIX_TIMESTAMP(b.generated_at)*1000 AS generated_at_ms`;
export function saveQueueQuery(input) {
  const {page,limit,search,bill_status}=saveQuerySchema.parse(input), params=[];
  let where=saveWhere;
  if(search){where+=` AND (LOCATE(LOWER(?),LOWER(o.order_number))>0 OR LOCATE(?,CAST(o.id AS CHAR))>0 OR LOCATE(LOWER(?),LOWER(c.name))>0 OR LOCATE(?,c.phone)>0 OR LOCATE(?,COALESCE(o.recipient_contact_number,''))>0)`;params.push(search,search,search,search,search);}
  const filtered=where+(bill_status==='pending'?' AND b.id IS NULL':bill_status==='generated'?' AND b.id IS NOT NULL':'');
  return {page,limit,params,countSql:`SELECT COUNT(*) AS total ${from} WHERE ${filtered}`,
    summarySql:`SELECT COUNT(*) AS total,COALESCE(SUM(b.id IS NULL),0) AS pending,COALESCE(SUM(b.id IS NOT NULL),0) AS generated_count ${from} WHERE ${saveWhere}`,
    sql:`SELECT ${fields},(SELECT MAX(h.changed_at) FROM order_status_history h WHERE h.order_id=o.id AND h.to_status_id=o.status_id AND (h.from_status_id IS NULL OR h.from_status_id<>h.to_status_id)) AS save_since
      ${from} WHERE ${filtered} ORDER BY COALESCE(save_since,o.created_at) DESC,o.id DESC LIMIT ${limit} OFFSET ${(page-1)*limit}`};
}
export function courierSnapshot(order) {
  return {form:{customer_name:order.customer_name,customer_phone:order.customer_phone,customer_address:order.customer_address,
    recipient_contact_number:order.recipient_contact_number,parcel_weight:order.parcel_weight,product_name:order.product_name,product_id:order.product_id,
    courier_service_id:order.courier_service_id,tracking_number:order.tracking_number,total_amount:order.total_amount,advance_amount:order.advance_amount,order_quantity:order.order_quantity},
    editingOrder:{order_number:order.order_number},lookups:{products:[{id:order.product_id,name:order.product_name}],couriers:order.courier_service_id?[{id:order.courier_service_id,name:order.courier_service_name}]:[]}};
}
function serializeBill(row) {
  return {...row,generated_at:new Date(Number(row.generated_at_ms)).toISOString(),snapshot:typeof row.snapshot==='string'?JSON.parse(row.snapshot):row.snapshot};
}
export async function readSaveBill(connection,orderId) {
  const [rows]=await connection.execute(`SELECT b.*,UNIX_TIMESTAMP(b.generated_at)*1000 AS generated_at_ms,agent.name AS generated_by_name ${from} WHERE ${saveWhere} AND o.id=? AND b.id IS NOT NULL`,[orderId]);
  if(!rows.length)throw fail('Bill not found or order is no longer in Save.',404);
  return serializeBill(rows[0]);
}
export async function generateSaveBill(connection,{orderId,user}) {
  if(user.role!=='SAVE_AGENT')throw fail('Only Save Agents can generate these bills.',403);
  await connection.beginTransaction();
  try {
    const [locked]=await connection.execute('SELECT id FROM orders WHERE id=? FOR UPDATE',[orderId]);
    if(!locked.length)throw fail('Order not found.',404);
    const [orders]=await connection.execute(`SELECT ${fields} ${from} WHERE ${saveWhere} AND o.id=?`,[orderId]);
    if(!orders.length)throw fail('Order is no longer eligible for Save billing.',409);
    let created=false;
    if(!orders[0].bill_id) {
      await connection.execute('INSERT INTO save_agent_bills(order_id,generated_by,snapshot) VALUES(?,?,?)',[orderId,user.id,JSON.stringify(courierSnapshot(orders[0]))]);
      await connection.execute('INSERT INTO order_activity(order_id,employee_id,action,details) VALUES(?,?,?,?)',[orderId,user.id,'Generated courier bill','Save Agent bill snapshot generated. Physical printing is not confirmed.']);
      created=true;
    }
    const bill=await readSaveBill(connection,orderId);
    await connection.commit();return {bill,created};
  } catch(error){await connection.rollback();throw error;}
}
export async function generateSaveBatch(ids,user,getConnection) {
  const results=[];
  for(const orderId of [...new Set(ids)]) {
    let connection;
    try{connection=await getConnection();results.push({order_id:orderId,ok:true,...await generateSaveBill(connection,{orderId,user})});}
    catch(error){results.push({order_id:orderId,ok:false,message:error.status?error.message:'Bill generation failed. Retry this order.'});}
    finally{connection?.release();}
  }
  return results;
}
