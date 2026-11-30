import { Link } from 'react-router-dom';
import { formatServiceName, serviceUnitSummary } from '../../utils/servicePricing';
import { getServiceBookingStatus, getServicePaymentSummary } from '../../utils/servicePayment';
import ProductImage from './ProductImage';
import CustomerQuoteActions from './CustomerQuoteActions';
import '../styles/customer-flow.css';

const money = (value) => `₱${Number(value || 0).toLocaleString('en-PH', { maximumFractionDigits: 2 })}`;
const serviceMoney = (value) => `₱${Number(value || 0).toLocaleString('en-PH', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
})}`;
const statusClass = (status) => `status-${String(status || '').toLowerCase().replaceAll(' ', '-')}`;
const formatDate = (value) => value
  ? new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' }).format(new Date(value))
  : 'Date to be confirmed';

function itemName(item) {
  const name = item.name || item.productName || 'Product';
  return item.variantLabel && !String(name).includes(item.variantLabel)
    ? `${name} - ${item.variantLabel}`
    : name;
}

function serviceName(booking, prototype) {
  return prototype
    ? booking.name
    : formatServiceName(booking.serviceType || 'Service request', booking.units, booking.unitLabel);
}

function serviceReference(booking, prototype) {
  return prototype ? booking.id : booking.code || booking._id;
}

function serviceStatus(booking, prototype) {
  return prototype ? booking.status : getServiceBookingStatus(booking);
}

function serviceDate(booking, prototype) {
  return prototype ? booking.bookingDate : booking.scheduledDate;
}

function serviceTotal(booking, prototype) {
  return prototype ? booking.price : booking.estimatedPrice;
}

export function ItemReservationCard({ reservation, showType = false }) {
  const keyDate = reservation.status === 'Pending Down Payment'
    ? `Pay by ${formatDate(reservation.paymentDueAt)}`
    : reservation.status === 'Payment Submitted'
      ? `Payment submitted ${formatDate(reservation.submittedAt)}`
      : reservation.status === 'Reserved'
        ? `Reserved until ${formatDate(reservation.reservedUntil)}`
        : reservation.status === 'Completed'
          ? `Picked up ${formatDate(reservation.completedAt)}`
          : reservation.status === 'Expired'
            ? `Expired ${formatDate(reservation.expiredAt)}`
            : `Cancelled ${formatDate(reservation.cancelledAt)}`;

  return <article className="customer-reservation-card">
    <div className="customer-reservation-card-top">
      <div>
        <span className="customer-cart-item-kind">
          {showType && <span className="customer-purchase-type">Item</span>}
          RESERVATION · {reservation.code}
        </span>
        <div className="customer-reservation-item-list">
          {(reservation.items || []).map((item) => <span className="customer-reservation-item-row" key={item.variantId || item.productId}>
            <ProductImage src={item.imageUrl} alt="" className="customer-inline-product-image" fallback={<span className="customer-inline-product-placeholder" aria-hidden="true">▣</span>} />
            <strong>{itemName(item)} × {item.qty}</strong>
          </span>)}
        </div>
        <p>{keyDate}</p>
        {showType && <small className="customer-purchase-date">Created {formatDate(reservation.createdAt)}</small>}
      </div>
      <span className={`customer-status-pill ${statusClass(reservation.status)}`}>{reservation.paymentMethod === 'Cash' && reservation.status === 'Pending Down Payment' ? 'Pending cash payment' : reservation.status}</span>
    </div>
    <div className="customer-reservation-card-finances customer-purchase-card-finances">
      <span>Total <strong>{money(reservation.total)}</strong></span>
      <span>Paid <strong>{money(reservation.amountPaid)}</strong></span>
      <span>Balance <strong>{money(reservation.balanceDue)}</strong></span>
    </div>
    <div className="customer-reservation-card-bottom">
      <Link to={`/customer/reservations/${reservation._id}`}>View reservation <span aria-hidden="true">→</span></Link>
    </div>
  </article>;
}

export function ServiceBookingCard({
  booking,
  prototype = false,
  showType = false,
  settings,
  onBookingUpdate,
  redirectAfterAccept = false
}) {
  const reference = serviceReference(booking, prototype);
  const status = serviceStatus(booking, prototype);
  const date = serviceDate(booking, prototype);
  const bookingTime = prototype
    ? booking.timeSlot
    : [booking.startTime, booking.endTime].filter(Boolean).join(' - ');
  const pathId = prototype ? booking.id : booking._id;
  const quotePending = !prototype && ['quote_requested', 'quoted'].includes(booking.quoteStatus);
  const payment = getServicePaymentSummary(booking);
  const hasPaymentSnapshot = booking.downPaymentAmount !== undefined && booking.downPaymentAmount !== null
    && booking.balanceDue !== undefined && booking.balanceDue !== null;
  const total = prototype ? serviceTotal(booking, true)
    : booking.quoteStatus === 'quoted' ? Number(booking.quotedPrice || 0) : payment.totalAmount;
  const recordedPaid = prototype ? total : payment.amountPaid;
  const paymentStatus = booking.paymentStatus || 'Payment Pending';
  const pendingPayment = ['Payment Pending', 'Payment Submitted'].includes(paymentStatus);
  const paymentStatusConflict = !prototype && (
    recordedPaid > total + 0.01
    || total > 0 && recordedPaid >= total && !['Confirmed', 'Paid at shop'].includes(paymentStatus)
  );
  const paid = paymentStatusConflict && pendingPayment ? 0 : recordedPaid;
  const expectedBalance = Math.max(0, hasPaymentSnapshot && pendingPayment
    ? total - payment.downPaymentAmount
    : total - paid);
  const paymentSnapshotConflict = !prototype && hasPaymentSnapshot
    && Math.abs(payment.balanceDue - expectedBalance) >= 0.01;
  const paymentNeedsReview = paymentSnapshotConflict || paymentStatusConflict;
  const balance = paymentNeedsReview || booking.quoteCheckout === 'pay-at-shop' || !hasPaymentSnapshot
    ? expectedBalance
    : payment.balanceDue;
  const mechanicFee = Number(booking.mechanicFeeTotal || 0);
  const servicePrice = booking.quoteStatus === 'accepted' ? Number(booking.quotedPrice || total)
    : booking.servicePriceTotal === undefined
    ? Number(total || 0) - mechanicFee
    : Number(booking.servicePriceTotal);

  return <article className="customer-reservation-card">
    <div className="customer-reservation-card-top">
      <div>
        <span className="customer-cart-item-kind">
          {showType && <span className="customer-purchase-type">Service</span>}
          SERVICE REQUEST · {reference}
        </span>
        {booking.partsSource === 'customer' && <span className="customer-parts-source-tag">Own parts</span>}
        <h2>{serviceName(booking, prototype)}</h2>
        <p>{!prototype && booking.pricePerUnit ? `${serviceUnitSummary(booking.units || 1, booking.unitLabel)} · ` : ''}{booking.queueKey ? 'Service queue · no service date confirmed' : date ? `Legacy schedule: ${formatDate(date)} · not guaranteed` : 'Service date to be confirmed'}{!booking.queueKey && bookingTime ? ` · ${bookingTime}` : ''}{booking.vehicle ? ` · ${booking.vehicle}` : ''}</p>
        {!prototype && booking.description && <p>{booking.description}</p>}
        {!prototype && booking.quoteStatus && booking.customerPartsNote && <p><strong>Parts you will bring:</strong> {booking.customerPartsNote}</p>}
        {showType && !prototype && <small className="customer-purchase-date">Created {formatDate(booking.createdAt)}</small>}
      </div>
      <span className={`customer-status-pill ${statusClass(status)}`}>{status}</span>
    </div>
    {booking.queueKey && booking.status !== 'cancelled' && booking.paymentStatus === 'Payment Pending' && booking.paymentDueAt && <p>Pay by {new Date(booking.paymentDueAt).toLocaleString('en-PH')}</p>}
    {booking.quoteCheckout && <small>{booking.paymentStatus === 'Payment Pending' && booking.quoteCheckout === 'pay-at-shop' ? 'Payment due' : booking.paymentStatus}</small>}
    {paymentNeedsReview && <p className="customer-error" role="alert">
      {paymentSnapshotConflict
        ? `Payment summary needs review: recorded balance ${serviceMoney(payment.balanceDue)} differs from the calculated balance ${serviceMoney(expectedBalance)}.`
        : `Payment status (${paymentStatus}) conflicts with the recorded paid amount ${serviceMoney(recordedPaid)}. Please check this service request with the shop.`}
    </p>}
    {!quotePending && <p className="customer-service-booking-price-line">
      {booking.quoteStatus === 'accepted'
        ? `Labor quote ${serviceMoney(servicePrice)}`
        : `Service ${serviceMoney(servicePrice)} + Mechanic fee ${serviceMoney(mechanicFee)}`}
    </p>}
    {(quotePending || booking.quoteCheckout === 'awaiting')
      ? <CustomerQuoteActions
        booking={booking}
        settings={settings}
        onBookingUpdate={onBookingUpdate}
        redirectAfterAccept={redirectAfterAccept}
      />
      : <div className="customer-reservation-card-finances customer-purchase-card-finances customer-service-booking-finances">
        <span>Total <strong>{serviceMoney(total)}</strong></span>
        <span>Paid <strong>{serviceMoney(paid)}</strong></span>
        <span>Balance due <strong>{serviceMoney(balance)}</strong></span>
      </div>}
    <div className="customer-reservation-card-bottom customer-service-booking-card-bottom">
      <Link to={`/customer/reservations/${pathId}`}>View service request <span aria-hidden="true">→</span></Link>
    </div>
  </article>;
}
