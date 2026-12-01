import '../styles/walk-in-pos.css';
import { createPortal } from 'react-dom';
import { useEffect, useMemo, useRef, useState } from 'react';
import { adminApi as api } from '../services/adminApi';
import useAdminModalEffects from '../components/useAdminModalEffects';
import {
  addWalkInCartItem,
  createWalkInCheckoutPayload,
  getWalkInProductChoices,
  getWalkInTotal,
  searchWalkInProducts,
  setWalkInCartQuantity,
  shouldConfirmWalkInClose,
  trapWalkInModalTab
} from './walkInPosHelpers';

const money = n => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(n);

export default function WalkInPOS({ onChange }) {
  const [open, setOpen] = useState(false);
  const [products, setProducts] = useState([]);
  const [services, setServices] = useState([]);
  const [visits, setVisits] = useState([]);
  const [visit, setVisit] = useState(null);
  const [items, setItems] = useState([]);
  const [productSearch, setProductSearch] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [method, setMethod] = useState('Cash');
  const [activeView, setActiveView] = useState('sell');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [proofUrl, setProofUrl] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const launchRef = useRef(null);
  const dialogRef = useRef(null);
  const searchRef = useRef(null);
  const receiptIdRef = useRef(null);
  const confirmRef = useRef(null);

  const choices = useMemo(() => getWalkInProductChoices(products), [products]);
  const matchingProducts = useMemo(
    () => searchWalkInProducts(choices, productSearch),
    [choices, productSearch]
  );
  const selectedService = services.find((service) => String(service._id) === serviceId) || null;
  const total = getWalkInTotal(items, selectedService);

  const requestClose = () => {
    if (busy) return;
    if (confirmClose) {
      setConfirmClose(false);
      return;
    }
    if (shouldConfirmWalkInClose(items, serviceId)) {
      setConfirmClose(true);
      return;
    }
    setOpen(false);
  };

  useAdminModalEffects(open, requestClose);

  useEffect(() => {
    if (!open) return undefined;
    const trigger = launchRef.current;
    return () => trigger?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (confirmClose) confirmRef.current?.querySelector('button')?.focus();
    else if (activeView === 'receipt' && !visit) receiptIdRef.current?.focus();
    else if (!visit) searchRef.current?.focus();
    else dialogRef.current?.focus();
  }, [open, activeView, visit, confirmClose, loading]);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    Promise.all([api.getPosInventory(), api.getServices(), api.walkIn()])
      .then(([inventory, catalog, data]) => {
        if (active) {
          setProducts(inventory);
          setServices(catalog.services);
          setVisits(data.visits);
        }
      })
      .catch((err) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [open]);

  const startNew = () => {
    setVisit(null);
    setItems([]);
    setServiceId('');
    setProofUrl('');
    setReason('');
    setKey(crypto.randomUUID());
    setError('');
    setConfirmClose(false);
    setActiveView('sell');
  };

  async function submit(suffix, body) {
    setBusy(true);
    setError('');
    try {
      const result = await api.walkIn(suffix, body);
      setVisit(result.visit);
      setActiveView('receipt');
      setItems([]);
      setServiceId('');
      setProofUrl('');
      setReason('');
      setVisits(rows => result.visit.status === 'Paid' ? rows.filter(row => row._id !== result.visit._id)
        : [result.visit, ...rows.filter(row => row._id !== result.visit._id)]);
      onChange();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const addProduct = (choice) => {
    const updated = addWalkInCartItem(items, choice);
    if (updated === items) {
      setError(choice.available < 1 ? 'This item is out of stock.' : 'The cart has reached the available stock for this item.');
      return;
    }
    setItems(updated);
    setError('');
  };

  const discardAndClose = () => {
    setItems([]);
    setServiceId('');
    setConfirmClose(false);
    setOpen(false);
  };

  const findReceipt = async (event) => {
    event.preventDefault();
    const id = new FormData(event.currentTarget).get('visitId').trim();
    try {
      setVisit((await api.walkIn('/' + encodeURIComponent(id))).visit);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  };

  const receiptView = visit && <div className="walk-in-pos__receipt-details">
    <h3>Visit {visit._id}</h3>
    <p>Customer: {visit.customer || 'Walk-in Guest'}</p>
    <p>Handled by: {visit.handledByName || 'Staff not recorded'}</p>
    {visit.items.map(i => <p key={i._id}>{i.productName} × {i.quantity} · {money(i.price * i.quantity)}</p>)}
    {visit.jobId && <p>{visit.serviceName} · {money(visit.serviceTotal)} · Job {visit.jobId}</p>}
    <p className="walk-in-pos__receipt-total"><strong>{money(visit.total)}</strong> · {visit.method} · {visit.status === 'Paid' ? 'Paid in full' : visit.status}</p>
    {visit.submissions?.at(-1)?.status === 'Rejected' && <p className="walk-in-pos__error">Receipt rejected: {visit.submissions.at(-1).reason}</p>}
    {visit.method === 'GCash' && visit.status === 'Unpaid' && <form className="walk-in-pos__receipt-form" onSubmit={e => { e.preventDefault(); submit('/'+visit._id+'/receipt', new FormData(e.currentTarget)); }}>
      <label className="walk-in-pos__field" htmlFor="walk-in-pos-gcash-reference">GCash reference
        <input id="walk-in-pos-gcash-reference" required pattern="[0-9]{10,20}" name="reference" />
      </label>
      <label className="walk-in-pos__field" htmlFor="walk-in-pos-gcash-proof">Receipt
        <input id="walk-in-pos-gcash-proof" required type="file" name="proof" accept="image/png,image/jpeg" />
      </label>
      <button className="btn-small" type="submit" disabled={busy}>Submit receipt for review</button>
    </form>}
    {visit.status === 'Payment submitted' && <>
      <p>GCash reference {visit.reference}</p>
      <button className="btn-small" type="button" disabled={busy} onClick={async () => { try { setProofUrl((await api.walkIn('/'+visit._id+'/receipt')).url); } catch (err) { setError(err.message); } }}>View receipt</button>
      {proofUrl && <a href={proofUrl} target="_blank" rel="noreferrer">Open submitted receipt</a>}
      <label className="walk-in-pos__field" htmlFor="walk-in-pos-rejection-reason">Reason for rejection
        <input id="walk-in-pos-rejection-reason" disabled={busy} value={reason} maxLength={300} onChange={e => setReason(e.target.value)} />
      </label>
      <button className="btn-small walk-in-pos__danger" type="button" disabled={busy || reason.trim().length < 3} onClick={() => submit('/'+visit._id+'/reject', { reason })}>Reject receipt</button>
    </>}
    {visit.status !== 'Paid' && (visit.method === 'Cash' || visit.status === 'Payment submitted') && <button className="btn-small walk-in-pos__checkout" type="button" disabled={busy} onClick={() => submit('/'+visit._id+'/confirm', {})}>{visit.method === 'Cash' ? 'Confirm cash received' : 'Confirm verified GCash payment'}</button>}
    <button className="btn-small" type="button" disabled={busy} onClick={startNew}>New visit</button>
  </div>;

  const openModal = () => {
    setConfirmClose(false);
    setLoading(true);
    setOpen(true);
  };

  const modal = open && <div className="admin-root admin-modal-portal walk-in-pos-portal">
    <div className="admin-management-page">
      <div className="walk-in-pos__backdrop" onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}>
        <section
          ref={dialogRef}
          id="walk-in-pos-dialog"
          className="walk-in-pos__dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="walk-in-pos-title"
          tabIndex={-1}
          onKeyDown={(event) => trapWalkInModalTab(event, dialogRef.current)}
        >
          <header className="walk-in-pos__header">
            <div>
              <p className="walk-in-pos__eyebrow">Admin · Transactions</p>
              <h2 id="walk-in-pos-title">{visit ? 'Walk-in receipt' : 'Walk-in POS'}</h2>
            </div>
            <button className="walk-in-pos__close" type="button" aria-label="Close walk-in POS" disabled={busy} onClick={requestClose}>×</button>
          </header>

          <div className="walk-in-pos__body">
            {error && <p className="walk-in-pos__error" role="alert">{error}</p>}
            <nav className="walk-in-pos__tabs" aria-label="Walk-in POS options">
              <button type="button" disabled={busy} className={activeView === 'sell' ? 'is-active' : ''} aria-current={activeView === 'sell' ? 'page' : undefined} onClick={() => { setActiveView('sell'); setVisit(null); setError(''); }}>Sell items</button>
              <button type="button" disabled={busy} className={activeView === 'receipt' ? 'is-active' : ''} aria-current={activeView === 'receipt' ? 'page' : undefined} onClick={() => { setActiveView('receipt'); setError(''); }}>Find receipt</button>
            </nav>

            {loading ? <div className="walk-in-pos__state" role="status">Loading products and services…</div>
              : visit ? <section className="walk-in-pos__receipt-view" aria-label="Walk-in visit receipt">{receiptView}</section>
                : activeView === 'receipt' ? <section className="walk-in-pos__receipt-view" aria-label="Visit receipt lookup">
                {!visit ? <>
                  <form className="walk-in-pos__receipt-form" onSubmit={findReceipt}>
                    <label className="walk-in-pos__field" htmlFor="walk-in-pos-visit-id">Visit ID</label>
                    <div className="walk-in-pos__inline-controls">
                      <input ref={receiptIdRef} id="walk-in-pos-visit-id" required name="visitId" placeholder="Enter visit ID" disabled={busy} />
                      <button className="btn-small" type="submit" disabled={busy}>Find receipt</button>
                    </div>
                  </form>
                  {visits.length > 0 && <label className="walk-in-pos__field" htmlFor="walk-in-pos-resume">
                    Resume payment
                    <select id="walk-in-pos-resume" value="" disabled={busy} onChange={e => setVisit(visits.find(v => v._id === e.target.value))}>
                      <option value="">Choose a visit</option>
                      {visits.map(v => <option key={v._id} value={v._id}>{v._id} · {money(v.total)} · {v.status}</option>)}
                    </select>
                  </label>}
                </> : receiptView}
              </section> : <>
                <div className="walk-in-pos__workspace">
                  <section className="walk-in-pos__catalog" aria-label="Product catalog">
                    <div className="walk-in-pos__catalog-heading">
                      <div>
                        <h3>Products</h3>
                        <p>{choices.length} items</p>
                      </div>
                    </div>
                    <label className="walk-in-pos__search">
                      <span className="walk-in-pos__search-icon" aria-hidden="true">⌕</span>
                      <span className="visually-hidden">Search products by name, SKU, or category</span>
                      <input
                        ref={searchRef}
                        type="search"
                        value={productSearch}
                        onChange={(event) => { setProductSearch(event.target.value); setError(''); }}
                        placeholder="Search name, SKU, category…"
                        aria-label="Search products by name, SKU, or category"
                      />
                    </label>
                    {choices.length === 0 ? <div className="walk-in-pos__state">No products are available in the catalog.</div>
                      : matchingProducts.length === 0 ? <div className="walk-in-pos__state">No matching products found.</div>
                        : <div className="walk-in-pos__product-list">
                          {matchingProducts.map((choice) => {
                            const inCart = items.find((item) => item.id === choice.id)?.quantity || 0;
                            const unavailable = choice.available < 1 || inCart >= choice.available;
                            return <article className={`walk-in-pos__product${unavailable ? ' is-unavailable' : ''}`} key={choice.id}>
                              <div className="walk-in-pos__product-info">
                                <h4>{choice.productName}</h4>
                                {choice.variantLabel && <p className="walk-in-pos__variant">{choice.variantLabel}</p>}
                                <p className="walk-in-pos__product-meta">
                                  {choice.category}{choice.sku ? ` · SKU ${choice.sku}` : ''}
                                </p>
                                <p className="walk-in-pos__product-stock">
                                  {choice.available > 0 ? `${choice.available} available` : 'Out of stock'}
                                  {inCart > 0 && ` · ${inCart} in cart`}
                                </p>
                              </div>
                              <div className="walk-in-pos__product-action">
                                <strong>{money(choice.price)}</strong>
                                <button className="walk-in-pos__add" type="button" disabled={busy || unavailable} onClick={() => addProduct(choice)}>
                                  {inCart ? 'Add one' : 'Add'}
                                </button>
                              </div>
                            </article>;
                          })}
                        </div>}
                  </section>

                  <aside className="walk-in-pos__cart" aria-label="Current cart">
                    <div className="walk-in-pos__cart-heading">
                      <h3>Current cart</h3>
                      <span>{items.reduce((count, item) => count + item.quantity, 0)}</span>
                    </div>
                    {items.length === 0 ? <div className="walk-in-pos__cart-empty">Your cart is empty. Add a product or choose a service.</div>
                      : <ul className="walk-in-pos__cart-list">
                        {items.map((item) => <li key={item.id} className="walk-in-pos__cart-item">
                          <div className="walk-in-pos__cart-item-info">
                            <strong>{item.productName}</strong>
                            {item.variantLabel && <span>{item.variantLabel}</span>}
                            <span>{money(item.price)} each · {money(item.price * item.quantity)}</span>
                          </div>
                          <div className="walk-in-pos__quantity" aria-label={`Quantity for ${item.name}`}>
                            <button type="button" aria-label={`Decrease ${item.productName} quantity`} disabled={busy || item.quantity <= 1} onClick={() => setItems(current => setWalkInCartQuantity(current, item.id, item.quantity - 1))}>−</button>
                            <span aria-live="polite">{item.quantity}</span>
                            <button type="button" aria-label={`Increase ${item.productName} quantity`} disabled={busy || item.quantity >= item.available} onClick={() => setItems(current => setWalkInCartQuantity(current, item.id, item.quantity + 1))}>+</button>
                          </div>
                          <button className="walk-in-pos__remove" type="button" disabled={busy} onClick={() => setItems(current => current.filter(line => line.id !== item.id))}>Remove</button>
                        </li>)}
                      </ul>}

                    <label className="walk-in-pos__field" htmlFor="walk-in-pos-service">Optional service
                      <select id="walk-in-pos-service" value={serviceId} disabled={busy} onChange={e => setServiceId(e.target.value)}>
                        <option value="">No service</option>
                        {services.map(service => <option key={service._id} value={service._id}>{service.name} · {money(service.price + (service.mechanicFee || 0))}</option>)}
                      </select>
                    </label>
                    <label className="walk-in-pos__field" htmlFor="walk-in-pos-payment">Payment method
                      <select id="walk-in-pos-payment" value={method} disabled={busy} onChange={e => setMethod(e.target.value)}>
                        <option>Cash</option>
                        <option>GCash</option>
                      </select>
                    </label>
                  </aside>
                </div>
              </>}
          </div>

          {activeView === 'sell' && !loading && !visit && <footer className="walk-in-pos__footer">
            <div className="walk-in-pos__total">
              <span>Total</span>
              <strong>{money(total)}</strong>
            </div>
            <button
              className="walk-in-pos__checkout"
              type="button"
              disabled={busy || (!items.length && !serviceId)}
              onClick={() => submit('', createWalkInCheckoutPayload({ requestKey: key, method, items, serviceId }))}
            >
              {busy ? 'Opening checkout…' : serviceId ? 'Queue service and open checkout' : 'Open checkout'}
            </button>
          </footer>}

          {confirmClose && <div className="walk-in-pos__confirm-backdrop">
            <section
              ref={confirmRef}
              className="walk-in-pos__confirm"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="walk-in-pos-confirm-title"
              onKeyDown={(event) => {
                if (event.key === 'Tab') {
                  event.stopPropagation();
                  trapWalkInModalTab(event, confirmRef.current);
                }
              }}
            >
              <h3 id="walk-in-pos-confirm-title">Discard this cart?</h3>
              <p>Your current cart and service selection will be cleared.</p>
              <div>
                <button className="btn-small" type="button" onClick={() => setConfirmClose(false)}>Keep working</button>
                <button className="btn-small walk-in-pos__confirm-discard" type="button" onClick={discardAndClose}>Discard cart</button>
              </div>
            </section>
          </div>}
        </section>
      </div>
    </div>
  </div>;

  return <>
    <section className="walk-in-pos-launcher">
      <button ref={launchRef} className="walk-in-pos__launch" type="button" aria-haspopup="dialog" aria-expanded={open} aria-controls="walk-in-pos-dialog" onClick={openModal}>
        <span className="walk-in-pos__launch-icon" aria-hidden="true">＋</span>
        <span>Walk-in POS</span>
      </button>
    </section>
    {modal && (typeof document === 'undefined' ? modal : createPortal(modal, document.body))}
  </>;
}
