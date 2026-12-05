// Single-flight polling. Hidden tabs perform no requests; return-to-tab refreshes immediately.
export function createQueuePoller({ fetchPage, onData, onError, onLoading = () => {},
  isPaused = () => false, visibility = document, timers = window, interval = 5000 }) {
  let stopped = false, running = false, queued = false, timer, controller;
  const visible = () => visibility.visibilityState === 'visible';
  const schedule = () => { timers.clearTimeout(timer); if (!stopped && visible()) timer = timers.setTimeout(() => run(false), interval); };
  async function run(foreground = false) {
    if (stopped || !visible() || isPaused()) { schedule(); return; }
    if (running) { queued = true; return; }
    running = true; queued = false; controller = new AbortController();
    const signal = controller.signal;
    if (foreground) onLoading(true);
    try { const result = await fetchPage(signal); if (!stopped && !signal.aborted && !isPaused()) onData(result); }
    catch (error) { if (!stopped && !signal.aborted) onError(error); }
    finally {
      running = false;
      if (!stopped) { onLoading(false); if (queued && visible() && !isPaused()) { queued = false; void run(false); } else schedule(); }
    }
  }
  const changed = () => { timers.clearTimeout(timer); if (visible()) void run(false); else controller?.abort(); };
  visibility.addEventListener('visibilitychange', changed);
  void run(true);
  return { refresh: () => { timers.clearTimeout(timer); void run(false); },
    pause: () => { controller?.abort(); },
    stop: () => { stopped = true; timers.clearTimeout(timer); controller?.abort(); visibility.removeEventListener('visibilitychange', changed); } };
}
export function editCallingDraft(order, draft, changes) {
  return { ...(draft || { status: order.calling_status, notes: '', baseVersion: Number(order.calling_version), orderNumber: order.order_number }), ...changes };
}
export function prepareCallingSave(draft, createId) {
  const payload = { status: draft.status, notes: draft.notes.trim(), expected_version: draft.baseVersion };
  const signature = JSON.stringify(payload);
  return draft.request?.signature === signature ? draft : { ...draft, request: { signature, body: { ...payload, request_id: createId() } } };
}
export function rebaseCallingDraft(draft, order) { return { ...draft, baseVersion: Number(order.calling_version), request: null }; }
export const uniqueCallingOrders = orders => [...new Map(orders.map(order => [order.id, order])).values()];
