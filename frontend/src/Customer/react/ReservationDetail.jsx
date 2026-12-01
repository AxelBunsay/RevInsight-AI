import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { api } from '../../services/api';
import { CustomerPage } from './CustomerLayout';
import { useCustomerPrototype } from './useCustomerPrototype';
import ReservationPaymentForm from './ReservationPaymentForm';
import CustomerModalPortal from './CustomerModalPortal';
import useCustomerModalEffects from './useCustomerModalEffects';
import { formatServiceName, serviceUnitSummary } from '../../utils/servicePricing';
import ServicePriceBreakdown from '../../components/ServicePriceBreakdown';
import ServicePaymentBreakdown from '../../components/ServicePaymentBreakdown';
import { getServiceBookingStatus, getServicePaymentSummary } from '../../utils/servicePayment';
import ProductImage from './ProductImage';
import CustomerQuoteActions from './CustomerQuoteActions';
import { ServiceMaterialsList } from '../../components/ServiceMaterialsPanel';
import '../styles/customer-flow.css';

const money = (value) => `₱${Number(value || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const statusClass = (status) => `status-${String(status || '').toLowerCase().replaceAll(' ', '-')}`;
const formatDate = (value) => value ? new Date(value).toLocaleString('en-PH') : 'Not yet';
const formatManilaDate = (value) => value ? new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium', timeZone: 'Asia/Manila'
}).format(new Date(value)) : '';
const reservationItemName = (item) => item.variantLabel && !String(item.name || '').includes(item.variantLabel)
  ? `${item.name || item.productName || 'Product'} - ${item.variantLabel}`
  : item.name || item.productName || 'Product';

function countdownUntil(value) {
  const remaining = Math.max(0, new Date(value).getTime() - Date.now());
  const hours = Math.floor(remaining / 3600000);
  const minutes = Math.floor((remaining % 3600000) / 60000);
  return `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

export default function ReservationDetail() {
  const { reservationId } = useParams();
  const location = useLocation();
  const { reservations } = useCustomerPrototype();
  const serviceReservation = reservations.find((item) => item.id === reservationId);
  const [reservation, setReservation] = useState(null);
  const [serviceBooking, setServiceBooking] = useState(null);
  const [settings, setSettings] = useState(null);
  const [isLoading, setIsLoading] = useState(!serviceReservation);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState(location.state?.message || '');
  const [countdown, setCountdown] = useState('');
  const [showPaymentForm, setShowPaymentForm] = useState(Boolean(location.state?.showPayment));
  const [showCancelDialog, setShowCancelDialog] = useState(false);
  const expiryChecked = useRef(false);

  useCustomerModalEffects(showCancelDialog, () => setShowCancelDialog(false));

  useEffect(() => {
    if (serviceReservation) return undefined;
    let isMounted = true;
    Promise.allSettled([
      api.getCustomerReservation(reservationId),
      api.getReservationSettings(),
      api.getCustomerServiceRequests()
    ]).then(([reservationResult, settingsResult, bookingResult]) => {
      if (!isMounted) return;
      if (settingsResult.status === 'fulfilled') setSettings(settingsResult.value.settings);
      if (reservationResult.status === 'fulfilled') {
        setReservation(reservationResult.value.reservation);
        return;
      }
      const serviceRequest = bookingResult.status === 'fulfilled'
        ? (bookingResult.value.requests || []).find((booking) => booking._id === reservationId)
        : null;
      if (serviceRequest) setServiceBooking(serviceRequest);
      else setError(reservationResult.reason?.message || 'Reservation could not be loaded.');
    }).finally(() => {
      if (isMounted) setIsLoading(false);
    });
    return () => { isMounted = false; };
  }, [reservationId, serviceReservation]);

  useEffect(() => {
    if (!serviceBooking?._id) return undefined;
    let active = true;
    const refreshServiceBooking = async () => {
      try {
        const response = await api.getCustomerServiceRequests();
        const current = (response.requests || []).find((request) => request._id === serviceBooking._id);
        if (active && current) setServiceBooking(current);
      } catch (refreshError) {
        if (active) setError(refreshError.message || 'Service details could not be refreshed.');
      }
    };
    const timer = window.setInterval(refreshServiceBooking, 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, [serviceBooking?._id]);

  useEffect(() => {
    if (!reservation?.paymentDueAt || reservation.status !== 'Pending Down Payment') return undefined;
    expiryChecked.current = false;
    const updateCountdown = () => {
      const remaining = new Date(reservation.paymentDueAt).getTime() - Date.now();
      setCountdown(countdownUntil(reservation.paymentDueAt));
      if (remaining <= 0 && !expiryChecked.current) {
        expiryChecked.current = true;
        api.getCustomerReservation(reservation._id).then((response) => setReservation(response.reservation)).catch((requestError) => {
          setError(requestError.message || 'Reservation status could not be refreshed.');
        });
      }
    };
    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [reservation?._id, reservation?.paymentDueAt, reservation?.status]);

  const submitPayment = async ({ reference, proof }) => {
    setError('');
    setMessage('');
    setIsSaving(true);
    try {
      if (serviceBooking) {
        const response = await api.submitServiceRequestPayment(serviceBooking._id, { reference, proof });
        setServiceBooking(response.serviceRequest);
        setShowPaymentForm(false);
        setMessage('Payment sent. The shop will check it shortly.');
        return;
      }
      const response = await api.submitReservationPayment(reservation._id, { reference, proof });
      setReservation(response.reservation);
      setShowPaymentForm(false);
      setMessage('Payment sent. The shop will check it shortly.');
    } catch (requestError) {
      setError(requestError.message || 'Payment could not be submitted.');
    } finally {
      setIsSaving(false);
    }
  };

  const cancelReservation = async () => {
    setError('');
    setMessage('');
    setIsSaving(true);
    try {
      const response = await api.cancelCustomerReservation(reservation._id, 'Cancelled by customer');
      setReservation(response.reservation);
      setShowCancelDialog(false);
      setMessage('Reservation cancelled.');
    } catch (requestError) {
      setError(requestError.message || 'Reservation could not be cancelled.');
    } finally {
      setIsSaving(false);
    }
  };

  const respondToReschedule = async (accept) => {
    setError('');
    setIsSaving(true);
    try {
      const response = await api.respondToServiceScheduleChange(serviceBooking._id, accept);
      setServiceBooking(response.serviceRequest);
      setMessage(accept ? 'The proposed schedule is confirmed.' : 'The proposed schedule was declined. Your existing schedule remains unchanged.');
    } catch (requestError) {
      setError(requestError.message || 'Schedule response could not be saved.');
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) return <CustomerPage title="Reservation" description="Loading reservation details."><p>Loading...</p></CustomerPage>;

  if (serviceReservation) return <CustomerPage title="Service Request Details" description="Review this historical service record and its progress.">
    <div className="customer-flow-page"><nav className="customer-breadcrumbs" aria-label="Breadcrumb"><Link to="/my-purchases?tab=services">My Service Requests</Link><span>/</span><span>{serviceReservation.id}</span></nav>
      <section className="customer-reservation-detail-card"><div className="customer-reservation-card-top"><div><p className="customer-eyebrow">SERVICE REQUEST · {serviceReservation.id}</p><h1>{serviceReservation.name}</h1><p>Historical requested schedule: {serviceReservation.bookingDate} at {serviceReservation.timeSlot} · not a guaranteed future appointment · {serviceReservation.vehicle}</p></div><span className="customer-status-pill">{serviceReservation.status}</span></div><div className="customer-reservation-detail-meta"><div><span>Estimated total</span><strong>{money(serviceReservation.price)}</strong></div><div><span>Duration</span><strong>{serviceReservation.duration}</strong></div><div><span>Service reference</span><strong>{serviceReservation.orderId}</strong></div></div><h2>Request progress</h2><ol className="customer-reservation-timeline">{serviceReservation.timeline.map((event) => <li className={event.complete ? 'is-complete' : ''} key={event.label}><span className="customer-timeline-marker">{event.complete ? '✓' : ''}</span><div><strong>{event.label}</strong><small>{event.complete ? new Date(event.date).toLocaleString('en-PH') : 'Pending update'}</small></div></li>)}</ol><Link className="customer-secondary-button" to="/customer/services">Request another service</Link></section>
    </div>
  </CustomerPage>;

  if (serviceBooking) {
    const quotePending = ['quote_requested', 'quoted'].includes(serviceBooking.quoteStatus);
    const workSchedule = serviceBooking.workSchedule || {};
    const paymentPending = serviceBooking.paymentMethod !== 'Cash' && !['awaiting','pay-at-shop'].includes(serviceBooking.quoteCheckout) && !quotePending && (serviceBooking.paymentStatus || 'Payment Pending') === 'Payment Pending'
      && !['cancelled', 'declined', 'completed'].includes(serviceBooking.status);
    const serviceStatus = getServiceBookingStatus(serviceBooking);
    return <CustomerPage title="Service Request Details" description="Track your queue request, assignment, quotation, and payment status.">
      <div className="customer-flow-page">
        <nav className="customer-breadcrumbs" aria-label="Breadcrumb"><Link to="/my-purchases?tab=services">My Service Requests</Link><span>/</span><span>{serviceBooking.code || serviceBooking._id}</span></nav>
        {error && <p className="customer-error" role="alert">{error}</p>}
        {message && <p className="customer-success" role="status">{message}</p>}
        <section className="customer-reservation-detail-card">
          <div className="customer-reservation-card-top"><div><p className="customer-eyebrow">SERVICE REQUEST · {serviceBooking.code || serviceBooking._id}</p><h1>{formatServiceName(serviceBooking.serviceType, serviceBooking.units, serviceBooking.unitLabel)}</h1><p>{serviceBooking.pricePerUnit ? `${serviceUnitSummary(serviceBooking.units || 1, serviceBooking.unitLabel)} · ` : ''}{workSchedule.status === 'needs-admin-attention' ? 'Work schedule needs Admin review' : workSchedule.confirmedDate ? 'Work schedule confirmed' : serviceBooking.queueKey ? 'Service queue · no service date confirmed' : serviceBooking.scheduledDate ? `Legacy schedule: ${formatDate(serviceBooking.scheduledDate)} · not guaranteed` : 'Service date to be confirmed'}{!workSchedule.confirmedDate && !serviceBooking.queueKey && serviceBooking.startTime ? ` · ${serviceBooking.startTime} - ${serviceBooking.endTime}` : ''}{serviceBooking.vehicle ? ` · ${serviceBooking.vehicle}` : ''}</p></div><span className={`customer-status-pill ${statusClass(serviceStatus)}`}>{serviceStatus}</span></div>
          {serviceBooking.partsSource === 'customer' && <span className="customer-parts-source-tag">Own parts</span>}
          <section aria-label="Parts and materials used">
            <h2>Parts and materials used</h2>
            <ServiceMaterialsList materials={serviceBooking.usedMaterials || []} />
          </section>
          <section className="customer-work-schedule" aria-label="Work schedule">
            <h2>Work schedule</h2>
            {workSchedule.status === 'needs-admin-attention'
              ? <p role="status">The previous planned work schedule needs Admin review and is no longer confirmed. The shop will contact you before confirming a replacement time.</p>
              : workSchedule.confirmedDate && ['confirmed', 'pending-review'].includes(workSchedule.status)
              ? <p><strong>Confirmed planned start:</strong> {formatManilaDate(workSchedule.confirmedDate)} at {workSchedule.confirmedStartTime}. Timing may vary with service progress.</p>
              : serviceBooking.queueKey
                ? <p>This request remains in the service queue. No work schedule has been confirmed.</p>
                : <p>A work schedule has not been confirmed.</p>}
            {workSchedule.status === 'pending-review' && <p role="status"><strong>Proposed schedule — Pending Admin confirmation:</strong> {formatManilaDate(workSchedule.proposedDate)} at {workSchedule.proposedStartTime}. This is not yet a confirmed appointment.</p>}
          </section>
          <div className="customer-reservation-detail-meta"><div><span>Parts</span><strong>{serviceBooking.partsSource === 'customer' ? 'Customer brings own parts' : 'From the shop'}</strong></div>{!quotePending && <><ServicePriceBreakdown servicePriceTotal={serviceBooking.servicePriceTotal} mechanicFeeTotal={serviceBooking.mechanicFeeTotal} estimatedPrice={serviceBooking.estimatedPrice} /><ServicePaymentBreakdown booking={serviceBooking} /></>}<div><span>Mechanic</span><strong>{[serviceBooking.mechanic?.firstName,serviceBooking.mechanic?.lastName].filter(Boolean).join(' ') || 'Awaiting assignment'}</strong></div><div><span>Payment</span><strong>{serviceBooking.paymentStatus === 'Payment Pending' && serviceBooking.quoteCheckout === 'pay-at-shop' ? 'Payment due' : serviceBooking.paymentStatus}</strong></div><div><span>Service reference</span><strong>{serviceBooking.code || serviceBooking._id}</strong></div>{serviceBooking.paymentReference && <div><span>Payment reference</span><strong>{serviceBooking.paymentReference}</strong></div>}</div>
          {serviceBooking.scheduledDate && serviceBooking.attendance?.confirmationStatus !== 'confirmed' && <p className="customer-booking-not-confirmed">The scheduled mechanic assignment is not confirmed yet. The shop will update you if it changes.</p>}
          {serviceBooking.scheduleChange?.status === 'pending' && <div className="customer-schedule-change" role="status"><strong>Proposed schedule change</strong><p>{new Date(serviceBooking.scheduleChange.scheduledDate).toLocaleDateString('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' })} at {serviceBooking.scheduleChange.startTime}. Your current schedule remains until you accept.</p><div><button className="customer-primary-button" type="button" disabled={isSaving} onClick={() => respondToReschedule(true)}>Accept new time</button><button className="customer-secondary-button" type="button" disabled={isSaving} onClick={() => respondToReschedule(false)}>Decline</button></div></div>}
          {serviceBooking.quoteStatus && serviceBooking.customerPartsNote && <p><strong>Parts you will bring:</strong> {serviceBooking.customerPartsNote}</p>}
          {(quotePending || serviceBooking.quoteCheckout === 'awaiting') && <CustomerQuoteActions
            booking={serviceBooking}
            settings={settings}
            onBookingUpdate={setServiceBooking}
            onAccepted={() => setShowPaymentForm(true)}
          />}
          {serviceBooking.paymentRejectionReason && <p className="customer-error" role="alert">Payment needs attention: {serviceBooking.paymentRejectionReason}</p>}
          {serviceBooking.queueKey && ['pending','assigned','confirmed'].includes(serviceBooking.status) && serviceBooking.paymentStatus === 'Payment Pending' && <button type="button" onClick={async () => {
            try { setServiceBooking((await api.cancelQueueRequest(serviceBooking._id)).serviceRequest); } catch (err) { setError(err.message); }
          }}>Cancel queue request</button>}
          {!['cancelled','declined'].includes(serviceBooking.status) && serviceBooking.paymentMethod === 'Cash' && serviceBooking.paymentStatus === 'Payment Pending' && <p>Pending cash payment - Due {new Date(serviceBooking.paymentDueAt).toLocaleString('en-PH')}</p>}
          {paymentPending && !showPaymentForm && <button className="customer-primary-button" type="button" onClick={() => setShowPaymentForm(true)}>Pay with GCash</button>}
          {showPaymentForm && paymentPending && <ReservationPaymentForm reservation={serviceBooking} amount={getServicePaymentSummary(serviceBooking).downPaymentAmount} settings={settings} showServiceBreakdown onSubmit={submitPayment} onClose={() => setShowPaymentForm(false)} isSaving={isSaving} />}
          <Link className="customer-secondary-button" to="/my-purchases?tab=services">Back to My Service Requests</Link>
        </section>
      </div>
    </CustomerPage>;
  }

  if (!reservation) return <CustomerPage title="Details not found" description={error || 'This record is not in your account.'}>{error && <p className="customer-error" role="alert">{error}</p>}<Link to="/my-purchases?tab=all">Back to My Purchases</Link></CustomerPage>;

  const canSubmitPayment = reservation.paymentMethod !== 'Cash' && reservation.status === 'Pending Down Payment';
  const canCustomerCancel = ['Pending Down Payment', 'Payment Submitted'].includes(reservation.status);
  const currentStep = {
    'Pending Down Payment': 0,
    'Payment Submitted': 1,
    Reserved: 2,
    Completed: 3
  }[reservation.status];
  const timeline = [
    { label: 'Reservation placed', date: reservation.createdAt },
    { label: 'Down payment submitted', date: reservation.submittedAt },
    { label: 'Down payment confirmed (Reserved)', date: reservation.verifiedAt },
    { label: 'Picked up (Completed)', date: reservation.completedAt }
  ];
  const timelineStep = currentStep ?? (reservation.verifiedAt ? 2 : reservation.submittedAt ? 1 : 0);
  const pickupAddress = settings?.pickupAddress;
  const pickupHours = settings?.pickupHours;

  return <CustomerPage title="Reservation details" description="Submit your down payment and track your pickup reservation.">
    <div className="customer-flow-page">
      <nav className="customer-breadcrumbs" aria-label="Breadcrumb"><Link to="/my-purchases?tab=items">My Purchases</Link><span>/</span><span>{reservation.code}</span></nav>
      {error && <p className="customer-error" role="alert">{error}</p>}
      {message && <p className="customer-success" role="status">{message}</p>}
      <section className="customer-reservation-detail-card">
        <div className="customer-reservation-card-top"><div><p className="customer-eyebrow">ITEM RESERVATION · {reservation.code}</p><h1>{reservation.items.map(reservationItemName).join(', ')}</h1><p>Created {formatDate(reservation.createdAt)}</p></div><span className={`customer-status-pill ${statusClass(reservation.status)}`}>{reservation.status}</span></div>
        <div className="customer-review-lines">{reservation.items.map((item) => <div key={item.variantId || item.productId}><span className="customer-reservation-item-row"><ProductImage src={item.imageUrl} alt="" className="customer-inline-product-image" fallback={<span className="customer-inline-product-placeholder" aria-hidden="true">▣</span>} /><span><strong>{reservationItemName(item)}</strong><small>{money(item.unitPrice)} each × {item.qty}</small></span></span><strong>{money(item.lineTotal)}</strong></div>)}</div>
        <div className="customer-reservation-detail-meta customer-reservation-money">
          <div><span>Total</span><strong>{money(reservation.total)}</strong></div>
          <div><span>Down payment</span><strong>{money(reservation.downPaymentAmount)}</strong></div>
          <div><span>Paid</span><strong>{money(reservation.amountPaid)}</strong></div>
          <div><span>Balance due at pickup</span><strong>{money(reservation.balanceDue)}</strong></div>
        </div>
        {pickupAddress && <p className="customer-pickup-location">Pickup at {pickupAddress}{pickupHours ? ` · ${pickupHours}` : ''}</p>}
        {reservation.paymentMethod === 'Cash' && reservation.status === 'Pending Down Payment' && <p>Pending cash payment - Pay the deposit at the shop by {new Date(reservation.paymentDueAt).toLocaleString('en-PH')}.</p>}
        {canSubmitPayment && !showPaymentForm && <p className="customer-payment-countdown">Pay within {countdown}</p>}
        {reservation.status === 'Reserved' && <p className="customer-reservation-note">Bring your reservation code <strong>{reservation.code}</strong> at pickup and pay the balance of {money(reservation.balanceDue)}.</p>}
        {['Cancelled', 'Expired'].includes(reservation.status) && <p className="customer-reservation-terminal-reason"><strong>{reservation.status} reason:</strong> {reservation.cancelReason || 'No reason was provided.'}</p>}
        {reservation.rejectionReason && <p className="customer-error">Payment needs attention: {reservation.rejectionReason}</p>}
        {reservation.refundDecision && <p className="customer-reservation-note">Refund decision: {reservation.refundDecision}.</p>}
        <h2>Reservation timeline</h2><ol className="customer-reservation-timeline">{timeline.map((event, index) => <li className={index < timelineStep ? 'is-complete' : index === timelineStep ? 'is-current' : ''} key={event.label}><span className="customer-timeline-marker">{index < timelineStep ? '✓' : index + 1}</span><div><strong>{event.label}</strong><small>{event.date ? formatDate(event.date) : currentStep !== undefined && index === currentStep ? 'In progress' : index > timelineStep || currentStep === undefined ? 'Not reached' : 'Pending'}</small></div></li>)}</ol>
        {canSubmitPayment && !showPaymentForm && <button className="customer-primary-button" type="button" onClick={() => setShowPaymentForm(true)}>Pay with GCash</button>}
        {canSubmitPayment && showPaymentForm && <ReservationPaymentForm reservation={reservation} settings={settings} onSubmit={submitPayment} onClose={() => setShowPaymentForm(false)} isSaving={isSaving} />}
        {canCustomerCancel && <button className="customer-secondary-button" type="button" onClick={() => setShowCancelDialog(true)} disabled={isSaving}>Cancel reservation</button>}
        <Link className="customer-secondary-button" to="/my-purchases?tab=items">Back to My Purchases</Link>
      </section>
      {showCancelDialog && <CustomerModalPortal><div className="customer-confirmation-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !isSaving) setShowCancelDialog(false); }}><section className="customer-confirmation-dialog" role="dialog" aria-modal="true" aria-labelledby="cancel-reservation-title">
        <header className="customer-modal-header"><h2 id="cancel-reservation-title">Cancel reservation?</h2><button type="button" className="customer-modal-close" aria-label="Close reservation cancellation dialog" onClick={() => setShowCancelDialog(false)} disabled={isSaving}>×</button></header>
        <div className="customer-modal-body"><p>Cancel reservation {reservation.code}? This cannot be undone.</p></div>
        <footer className="customer-modal-footer"><button type="button" className="customer-secondary-button" onClick={() => setShowCancelDialog(false)} disabled={isSaving}>Keep reservation</button><button type="button" className="customer-danger-button" onClick={cancelReservation} disabled={isSaving}>{isSaving ? 'Cancelling...' : 'Cancel reservation'}</button></footer>
      </section></div></CustomerModalPortal>}
    </div>
  </CustomerPage>;
}
