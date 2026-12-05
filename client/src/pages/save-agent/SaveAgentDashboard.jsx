import { useEffect,useRef,useState } from 'react';
import { api } from '../../services/api';
import { inputClass } from '../../components/FormFields';
import Modal from '../../components/Modal';
import { createQueuePoller } from '../../utils/callingQueue';
import { orderPrintHtml,bulkCourierBillHtml,writeCourierPrintWindow,PRINT_SIZES } from '../../utils/courierBill';

const money=value=>`Rs. ${Number(value||0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}`;
export default function SaveAgentDashboard(){
  const [data,setData]=useState({orders:[],summary:{total:0,pending:0,generated:0},pagination:{total:0,totalPages:1}});
  const [searchInput,setSearchInput]=useState(''),[search,setSearch]=useState(''),[filter,setFilter]=useState('all'),[page,setPage]=useState(1);
  const [selected,setSelected]=useState([]),[size,setSize]=useState('A4'),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[preview,setPreview]=useState(null),[results,setResults]=useState([]);
  const running=useRef(false),poller=useRef(null);
  const pendingSearch=searchInput.trim()!==search;
  useEffect(()=>{const timer=setTimeout(()=>{setSearch(searchInput.trim());setPage(1);},300);return()=>clearTimeout(timer);},[searchInput]);
  useEffect(()=>{
    if(pendingSearch)return;
    setLoading(true);
    const instance=createQueuePoller({isPaused:()=>running.current,onLoading:setLoading,
      fetchPage:signal=>api.get('/save-agent/orders',{params:{page,limit:25,search,bill_status:filter},signal,timeout:10000}).then(r=>r.data),
      onData:result=>{setError('');if(page>result.pagination.totalPages){setPage(result.pagination.totalPages);return;}setData(result);setSelected(ids=>ids.filter(id=>result.orders.some(order=>order.id===id)));},
      onError:err=>setError(err.response?.data?.message||'Save orders could not be synchronized. Retrying automatically.')});
    poller.current=instance;return()=>{instance.stop();if(poller.current===instance)poller.current=null;};
  },[page,filter,search,pendingSearch]);
  function lock(){if(running.current)return false;running.current=true;setBusy(true);poller.current?.pause();return true;}
  function unlock(){running.current=false;setBusy(false);poller.current?.refresh();}
  function printBills(bills){
    const popup=window.open('','_blank');
    try{writeCourierPrintWindow(popup,bulkCourierBillHtml(bills,size));setNotice('Print dialog requested. Physical printing is not confirmed by this application.');}
    catch(err){setError(err.message);}
  }
  async function generate(ids){
    if(!ids.length||running.current)return;
    // Open from the user gesture, before asynchronous generation, to avoid popup blocking.
    const popup=window.open('','_blank');if(!popup){setError('Allow popups, then retry. No bill was generated.');return;}
    if(!lock()){popup.close();return;}setError('');setNotice('');
    try{
      const {data:response}=await api.post('/save-agent/bills',{order_ids:ids},{timeout:60000});setResults(response.results);
      const good=response.results.filter(row=>row.ok),failed=response.results.filter(row=>!row.ok);
      setSelected(failed.map(row=>row.order_id));
      setNotice(`${good.length} bills ready (${good.filter(row=>row.created).length} newly generated); ${failed.length} failed. Printing is not proof of physical delivery to a printer.`);
      if(good.length)writeCourierPrintWindow(popup,bulkCourierBillHtml(good.map(row=>row.bill),size));else popup.close();
    }catch(err){popup.close();setError(err.response?.data?.message||err.message||'Could not confirm generation. Retry safely: existing bills will be reused.');}
    finally{unlock();}
  }
  async function showPreview(order){
    if(!lock())return;setError('');
    try{
      if(order.bill_id){const {data:response}=await api.get(`/save-agent/orders/${order.id}/bill`,{timeout:10000});setPreview({bill:response.bill,persisted:true});}
      else setPreview({bill:{snapshot:order.preview},persisted:false});
    }catch(err){setError(err.response?.data?.message||'Could not load bill preview.');}finally{unlock();}
  }
  const disabled=loading||pendingSearch||busy;
  const allSelected=data.orders.length>0&&data.orders.every(order=>selected.includes(order.id));
  return <div className="space-y-5">
    <div className="flex flex-wrap justify-between gap-3"><div><h1 className="text-xl font-semibold">Save Agent</h1><p className="text-sm text-slate-500">Active Save orders. Synchronizes every 5 seconds while visible.</p></div><button disabled={disabled} onClick={()=>poller.current?.refresh()} className="rounded border bg-white px-4 py-2 disabled:opacity-50">Refresh</button></div>
    <div className="grid gap-3 sm:grid-cols-3">{[['total','Total Save Orders'],['pending','Pending Bills'],['generated','Bills Generated']].map(([key,label])=><div className="rounded border bg-white p-4" key={key}><p className="text-sm text-slate-500">{label}</p><strong className="text-2xl">{data.summary[key]}</strong></div>)}</div>
    <p className="text-xs text-slate-500">Totals cover all active Save orders, independent of search. Generated means a saved courier bill snapshot, not a confirmed physical print.</p>
    <div className="flex flex-wrap gap-2"><input type="search" maxLength={120} disabled={busy} value={searchInput} onChange={e=>{setSearchInput(e.target.value);setPage(1);setSelected([]);}} placeholder="Search by Order ID, customer name or phone..." aria-label="Search Save orders" className={`${inputClass} min-w-0 flex-1 basis-64`}/><button disabled={busy||!searchInput} onClick={()=>{setSearchInput('');setSearch('');setPage(1);setSelected([]);}} className="rounded border bg-white px-3">Clear</button>
      <select aria-label="Bill status" disabled={busy} value={filter} onChange={e=>{setFilter(e.target.value);setPage(1);setSelected([]);}} className={inputClass}><option value="all">All</option><option value="pending">Pending Bills</option><option value="generated">Bills Generated</option></select>
      <label className="text-sm">Print size<select aria-label="Print size" disabled={busy} value={size} onChange={e=>setSize(e.target.value)} className={inputClass}>{PRINT_SIZES.map(value=><option key={value}>{value}</option>)}</select></label>
    </div>
    <div className="flex flex-wrap items-center gap-4 rounded border bg-white p-3"><label><input type="checkbox" disabled={disabled||!data.orders.length} checked={allSelected} onChange={e=>setSelected(e.target.checked?data.orders.map(order=>order.id):[])}/> Select All (current page)</label><span>{selected.length} selected</span><button disabled={disabled||!selected.length||Boolean(error)} onClick={()=>generate(selected)} className="rounded bg-teal-700 px-4 py-2 text-white disabled:opacity-50">{busy?'Working...':'Bulk Print Bills'}</button></div>
    {loading||pendingSearch?<p role="status">Loading Save orders...</p>:null}
    {error?<p role="alert" className="rounded bg-rose-50 p-3 text-rose-800">{error}</p>:null}
    {notice?<p role="status" className="rounded bg-teal-50 p-3 text-teal-900">{notice}</p>:null}
    {results.length?<div className="rounded border bg-white p-3"><h2 className="font-semibold">Last bill operation</h2>{results.map(result=><p key={result.order_id} className={result.ok?'text-teal-800':'text-rose-700'}>Order {result.order_id}: {result.ok?(result.created?'Generated':'Existing bill reused'):result.message}</p>)}{results.some(r=>r.ok)?<button disabled={busy} onClick={()=>printBills(results.filter(r=>r.ok).map(r=>r.bill))} className="mt-2 rounded border px-3 py-2">Reprint successful bills</button>:null}</div>:null}
    <div className="grid gap-4 xl:grid-cols-2">{data.orders.map(order=><article key={order.id} className="min-w-0 rounded border bg-white p-5 space-y-3"><div className="flex items-start justify-between gap-2"><label className="font-semibold"><input type="checkbox" aria-label={`Select ${order.order_number}`} disabled={disabled} checked={selected.includes(order.id)} onChange={e=>setSelected(ids=>e.target.checked?[...new Set([...ids,order.id])]:ids.filter(id=>id!==order.id))}/> {order.order_number}</label><span className="rounded bg-slate-100 px-2 py-1 text-xs">{order.bill_id?'Bill generated':'Pending bill'}</span></div>
      <div className="text-sm space-y-1 [overflow-wrap:anywhere]"><p>Order ID: {order.id} - Production: {order.production_status}</p><p className="font-medium">{order.customer_name} - {order.customer_phone||'No contact'}</p><p className="whitespace-pre-wrap">{order.customer_address||'No delivery address'}</p><p>Recipient contact: {order.recipient_contact_number||order.customer_phone||'-'}</p><p>{order.product_name} x {order.order_quantity||1}</p><p>{order.product_description}</p><p>Courier: {order.courier_service_name||'Not selected'} - Weight: {order.parcel_weight||'1kg'}</p><p>Tracking: {order.tracking_number||'Not assigned (order ID is printed as label reference)'}</p><p>Total: {money(order.total_amount)} - Advance: {money(order.advance_amount)} - <strong>COD: {money(order.cod_amount)}</strong></p>{order.bill_id?<p>Generated {new Date(Number(order.generated_at_ms)).toLocaleString()} by {order.generated_by_name}. Reprints use this saved snapshot.</p>:null}</div>
      <div className="flex flex-wrap gap-2"><button disabled={disabled||Boolean(error)} onClick={()=>generate([order.id])} className="rounded bg-teal-700 px-4 py-2 text-white disabled:opacity-50">{order.bill_id?'Reprint Bill':'Generate Bill & Print'}</button><button disabled={disabled} onClick={()=>showPreview(order)} className="rounded border px-4 py-2">Preview</button></div>
    </article>)}</div>
    {!loading&&!error&&!data.orders.length?<p className="rounded border bg-white p-5">No matching Save orders.</p>:null}
    <div className="flex justify-between gap-2"><button disabled={disabled||page<=1} onClick={()=>{setPage(n=>n-1);setSelected([]);}} className="rounded border px-3 py-2 disabled:opacity-50">Previous</button><span>{data.pagination.total} matching orders - Page {page} of {data.pagination.totalPages}</span><button disabled={disabled||page>=data.pagination.totalPages} onClick={()=>{setPage(n=>n+1);setSelected([]);}} className="rounded border px-3 py-2 disabled:opacity-50">Next</button></div>
    <Modal title="Courier bill preview" open={Boolean(preview)} onClose={()=>setPreview(null)}>{preview?<><p className="mb-3 text-sm">{preview.persisted?'Saved bill snapshot. Reprinting does not generate another bill.':'Preview only. No bill has been generated or recorded.'}</p><iframe title="Existing courier bill template preview" sandbox="" srcDoc={orderPrintHtml({...preview.bill.snapshot,generatedAt:preview.bill.generated_at,orderPrintSize:size})} className="h-[65vh] w-full border"/>{preview.persisted?<button className="mt-3 rounded bg-teal-700 px-4 py-2 text-white" onClick={()=>printBills([preview.bill])}>Reprint Bill</button>:null}</>:null}</Modal>
  </div>;
}
