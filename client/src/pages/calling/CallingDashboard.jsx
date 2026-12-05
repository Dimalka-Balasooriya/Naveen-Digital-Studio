import { useEffect, useRef, useState } from 'react';
import { api } from '../../services/api';
import { Field, inputClass } from '../../components/FormFields';
import CallingHistory from '../../components/CallingHistory';
import CallNowButton from '../../components/CallNowButton';
import { createRequestId } from '../../utils/requestId';
import { createQueuePoller, editCallingDraft, prepareCallingSave, rebaseCallingDraft, uniqueCallingOrders } from '../../utils/callingQueue';

const statuses = ['Not Called', 'No Answer', 'Call Back', 'Confirmed', 'Wrong Number', 'Completed', 'Correction (Call Agent)'];

export function CallingOrder({ order, draft, onDraft, onDiscard, callingFilter, onSaved, onBusy, disabled }) {
  const status = draft?.status ?? order.calling_status;
  const notes = draft?.notes ?? '';
  const conflict = draft && draft.baseVersion !== Number(order.calling_version);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const submitting = useRef(false);

  async function save(event) {
    event.preventDefault();
    if (submitting.current || disabled) return;
    if (conflict && !draft?.request) return;
    const savedDraft = prepareCallingSave(editCallingDraft(order, draft, {}), createRequestId);
    onDraft(savedDraft);
    submitting.current = true; setSaving(true); onBusy(1); setError(''); setNotice('');
    try {
      const { data } = await api.patch(`/calling/orders/${order.id}/status`, savedDraft.request.body);
      setNotice(data.message);
      onSaved(order.id, data);
    } catch (error) {
      // Keep the original version and request ID after transport failures, even if polling sees the save.
      if (error.response?.status === 409) onDraft({ ...savedDraft, request: null });
      setError(error.response?.data?.message || 'Could not confirm the save. Retry with the same details to safely confirm it.');
    } finally { submitting.current = false; setSaving(false); onBusy(-1); }
  }
  return <article className="rounded-md border border-slate-200 bg-white p-5">
    <div className="flex flex-wrap justify-between gap-3">
      <div><h3 className="font-semibold text-slate-950">{order.order_number}</h3>
        <p className="text-sm text-slate-500">Order ID: {order.id}</p>
        <p className="mt-1 font-medium">{order.customer_name}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p className="break-all text-sm">Customer contact: {order.customer_phone || 'Not available'}</p>
          <CallNowButton phone={order.customer_phone} />
        </div>
        {order.recipient_contact_number ? <p className="text-sm">Recipient contact: {order.recipient_contact_number}</p> : null}
      </div>
      <div className="text-sm"><p>Production: <strong>{order.production_status}</strong></p>
        <p>Calling: <strong>{order.calling_status}</strong></p>
        <p className="text-xs text-slate-500">Eligible since {new Date(order.eligible_since).toLocaleString()}</p>
      </div>
    </div>
    <form onSubmit={save} className="mt-4">
      <fieldset disabled={saving || disabled} className="grid gap-3 sm:grid-cols-2">
        <Field label="Calling status"><select className={inputClass} value={status} onChange={(event) => onDraft(editCallingDraft(order, draft, { status: event.target.value, request: null }))}>{statuses.map((value) => <option key={value}>{value}</option>)}</select></Field>
        <Field label="Notes (optional)"><textarea className={inputClass} maxLength={2000} value={notes} onChange={(event) => onDraft(editCallingDraft(order, draft, { notes: event.target.value, request: null }))} /></Field>
        <div className="sm:col-span-2 flex flex-wrap gap-3">
          <button disabled={saving || (conflict && !draft?.request) || (status === order.calling_status && !draft?.request)} className="rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving...' : draft?.request ? 'Retry / confirm save' : 'Save calling status'}</button>
          {draft ? <button type="button" onClick={onDiscard} className="text-sm underline">Discard unsaved changes</button> : null}
          <button type="button" onClick={() => setHistoryOpen(!historyOpen)} className="rounded-md border px-4 py-2 text-sm">{historyOpen ? 'Hide history' : 'View call history'}</button>
        </div>
      </fieldset>
    </form>
    {conflict ? <div role="status" className="mt-3 rounded bg-amber-50 p-3 text-sm text-amber-900">
      The saved calling status changed. Your selection and notes were preserved. {draft.request ? 'Retry confirms the original request safely.' : 'Review the current status before saving your draft.'}
      <button type="button" disabled={saving || disabled} className="ml-2 underline" onClick={() => onDraft(rebaseCallingDraft(draft, order))}>Use latest version, keep my draft</button>
    </div> : null}
    {error ? <p role="alert" className="mt-3 text-sm text-rose-700">{error}</p> : null}
    {notice ? <p role="status" className="mt-3 text-sm text-teal-700">{notice}</p> : null}
    {callingFilter && order.calling_status !== callingFilter ? (
      <p className="mt-2 text-sm text-slate-600">Saved outside the current calling status filter.</p>
    ) : null}
    {historyOpen ? <CallingHistory orderId={order.id} revision={order.calling_version} /> : null}
  </article>;
}

export default function CallingDashboard() {
  const [filter, setFilter] = useState('');
  const [callingFilter, setCallingFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const poller = useRef(null);
  const busyRef = useRef(0);
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState({ orders: [], pagination: { total: 0, totalPages: 1 } });
  const pendingSearch = searchInput.trim() !== search;
  const refreshing = loading || pendingSearch;
  useEffect(() => {
    const timer = setTimeout(() => { setSearch(searchInput.trim()); setPage(1); }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);
  useEffect(() => {
    if (pendingSearch) return undefined;
    setLoading(true); setError('');
    const current = createQueuePoller({
      fetchPage: signal => api.get('/calling/orders', { params: { page, limit: 25, production_status: filter || undefined, calling_status: callingFilter || undefined, search: search || undefined }, signal, timeout: 10000 }).then(response => response.data),
      isPaused: () => busyRef.current > 0,
      onLoading: setLoading,
      onData: result => {
        setError('');
        if (page > result.pagination.totalPages) { setPage(result.pagination.totalPages); return; }
        setData({ ...result, orders: uniqueCallingOrders(result.orders) });
      },
      onError: error => setError(error.response?.data?.message || 'Queue synchronization failed. Retrying automatically...')
    });
    poller.current = current;
    return () => { current.stop(); if (poller.current === current) poller.current = null; };
  }, [filter, callingFilter, page, search, pendingSearch]);

  function setDraft(orderId, draft) { setDrafts(current => ({ ...current, [orderId]: draft })); }
  function discardDraft(orderId) { setDrafts(current => { const next = { ...current }; delete next[orderId]; return next; }); }
  function changeBusy(delta) {
    busyRef.current = Math.max(0, busyRef.current + delta); setBusy(busyRef.current);
    if (busyRef.current) poller.current?.pause(); else poller.current?.refresh();
  }

  function applySavedStatus(orderId, result) {
    discardDraft(orderId);
    // Apply the acknowledged version immediately; then reconcile membership/order/counts with the server.
    setData((current) => ({
      ...current,
      orders: current.orders.map((order) => order.id === orderId ? {
        ...order, calling_status: result.calling_status, calling_version: result.calling_version
      } : order)
    }));
  }
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-xl font-semibold text-slate-950">Calling Agent Dashboard</h1>
        <p className="text-sm text-slate-500">{data.pagination.total} eligible orders · Not Called, Call Back, then No Answer; newest transitions first. Syncs every 5 seconds while visible.</p></div>
      <div className="flex flex-wrap gap-2">
        <select aria-label="Production status filter" className={inputClass} disabled={busy > 0} value={filter} onChange={(event) => { setFilter(event.target.value); setPage(1); }}>
          <option value="">All</option><option>Editing Send</option><option>Correction Send</option>
        </select>
        <select aria-label="Calling status filter" className={inputClass} disabled={busy > 0} value={callingFilter} onChange={(event) => { setCallingFilter(event.target.value); setPage(1); }}>
          <option value="">All Calling Statuses</option>
          {statuses.map((value) => <option key={value}>{value}</option>)}
        </select>
        <button disabled={refreshing || busy > 0} onClick={() => poller.current?.refresh()} className="rounded-md border bg-white px-4 py-2 text-sm disabled:opacity-50">Refresh</button>
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <input type="search" aria-label="Search orders" placeholder="Search by Order ID or Customer Name..."
        maxLength={120} disabled={busy > 0} value={searchInput}
        onChange={(event) => { setSearchInput(event.target.value); setPage(1); }}
        className={`${inputClass} min-w-0 flex-1 basis-64`} />
      <button type="button" disabled={busy > 0 || !searchInput}
        onClick={() => { setSearchInput(''); setSearch(''); setPage(1); }}
        className="min-h-11 rounded-md border bg-white px-4 py-2 text-sm disabled:opacity-50">Clear search</button>
    </div>
    {error ? <p role="alert" className="rounded bg-rose-50 p-3 text-rose-700">{error}</p> : null}
    {refreshing ? <p role="status" className="text-sm text-slate-500">Refreshing orders...</p> : null}
    <div aria-busy={refreshing} className={refreshing ? 'pointer-events-none opacity-60' : ''}>
      <div className="space-y-4">{data.orders.map((order) => <CallingOrder key={order.id} order={order} draft={drafts[order.id]} onDraft={draft => setDraft(order.id, draft)} onDiscard={() => discardDraft(order.id)} callingFilter={callingFilter} disabled={refreshing || busy > 0 || Boolean(error)} onSaved={applySavedStatus} onBusy={changeBusy} />)}</div>
    </div>
    {Object.entries(drafts).some(([id]) => !data.orders.some(order => String(order.id) === id)) ? <details className="rounded border border-amber-200 bg-amber-50 p-3">
      <summary className="cursor-pointer">Unsaved drafts outside this page or queue</summary>
      <p className="text-sm">Drafts remain in memory while this dashboard is open, even if an order moves pages or becomes ineligible. They are never submitted automatically.</p>
      {Object.entries(drafts).filter(([id]) => !data.orders.some(order => String(order.id) === id)).map(([id, draft]) => <div className="mt-3" key={id}>
        <p>{draft.orderNumber} - {draft.status}</p><textarea aria-label={`Retained notes for ${draft.orderNumber}`} readOnly value={draft.notes} className={inputClass}/>
        <button type="button" className="text-sm underline" onClick={() => discardDraft(id)}>Discard this draft</button>
      </div>)}
    </details> : null}
    {!refreshing && !error && !data.orders.length ? <p role="status" className="rounded-md border bg-white p-5 text-slate-500">No matching orders found</p> : null}
    <div className="flex items-center justify-between text-sm">
      <button disabled={refreshing || busy > 0 || page <= 1} onClick={() => setPage(page - 1)} className="rounded border bg-white px-4 py-2 disabled:opacity-50">Previous</button>
      <span>Page {page} of {data.pagination.totalPages}</span>
      <button disabled={refreshing || busy > 0 || page >= data.pagination.totalPages} onClick={() => setPage(page + 1)} className="rounded border bg-white px-4 py-2 disabled:opacity-50">Next</button>
    </div>
  </div>;
}
