import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../config/db.js';
import { authenticate,requireRole } from '../middleware/auth.js';
import { courierSnapshot,saveQueueQuery,readSaveBill,generateSaveBatch,bulkBillSchema } from '../services/save-agent.service.js';
const router=Router();router.use(authenticate,requireRole('SAVE_AGENT'));
router.get('/orders',async(req,res,next)=>{
  let connection;
  try{
    const spec=saveQueueQuery(req.query);connection=await pool.getConnection();
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    const [summary]=await connection.execute(spec.summarySql);
    const [counts]=await connection.execute(spec.countSql,spec.params);
    const [orders]=await connection.execute(spec.sql,spec.params);
    await connection.commit();const total=Number(counts[0].total);
    res.setHeader('Cache-Control','no-store');res.json({orders:orders.map(order=>({...order,preview:courierSnapshot(order)})),summary:{total:Number(summary[0].total),pending:Number(summary[0].pending),generated:Number(summary[0].generated_count)},pagination:{page:spec.page,limit:spec.limit,total,totalPages:Math.max(1,Math.ceil(total/spec.limit))}});
  }catch(error){if(connection)await connection.rollback();next(error);}finally{connection?.release();}
});
router.get('/orders/:id/bill',async(req,res,next)=>{
  let connection;try{const id=z.coerce.number().int().positive().safe().parse(req.params.id);connection=await pool.getConnection();res.setHeader('Cache-Control','no-store');res.json({bill:await readSaveBill(connection,id)});}
  catch(error){next(error);}finally{connection?.release();}
});
router.post('/bills',async(req,res,next)=>{
  try{const {order_ids}=bulkBillSchema.parse(req.body);res.setHeader('Cache-Control','no-store');res.json({results:await generateSaveBatch(order_ids,req.user,()=>pool.getConnection())});}
  catch(error){next(error);}
});
export default router;
