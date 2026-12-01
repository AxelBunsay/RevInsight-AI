import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../services/api';
import { formatServiceName, serviceUnitSummary } from '../../utils/servicePricing';
import ServicePriceBreakdown from '../../components/ServicePriceBreakdown';
import { CustomerPage } from './CustomerLayout';
import ProductImage from './ProductImage';
import '../styles/customer-flow.css';

const money = (value) => `₱${Number(value || 0).toLocaleString('en-PH', { maximumFractionDigits: 2 })}`;
const statusClass = (status) => `status-${String(status || '').toLowerCase().replaceAll(' ', '-')}`;
const formatDate = (value) => value ? new Date(value).toLocaleString('en-PH') : '';
const reservationItemName = (item) => item.variantLabel && !String(item.name || '').includes(item.variantLabel)
  ? `${item.name || item.productName || 'Product'} - ${item.variantLabel}`
  : item.name || item.productName || 'Product';

function ItemReservationCard({ reservation }) {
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
        <span className="customer-cart-item-kind">RESERVATION · {reservation.code}</span>
        <div className="customer-reservation-item-list">{reservation.items.map((item) => <span className="customer-reservation-item-row" key={item.variantId || item.productId}><ProductImage src={item.imageUrl} alt="" className="customer-inline-product-image" fallback={<span className="customer-inline-product-placeholder" aria-hidden="true">▣</span>} /><strong>{reservationItemName(item)} × {item.qty}</strong></span>)}</div>
        <p>{keyDate}</p>
      </div>
      <span className={`customer-status-pill ${statusClass(reservation.status)}`}>{reservation.status}</span>
    </div>
    <div className="customer-reservation-card-finances">
      <span>Total <strong>{money(reservation.total)}</strong></span>
      <span>Paid <strong>{money(reservation.amountPaid)}</strong></span>
      <span>Balance <strong>{money(reservation.balanceDue)}</strong></span>
    </div>
    <div className="customer-reservation-card-bottom">
      <Link to={`/customer/reservations/${reservation._id}`}>View reservation <span aria-hidden="true">→</span></Link>
    </div>
  </article>;
}

function ServiceReservationCard({ reservation }) {
  return <article className="customer-reservation-card">
    <div className="customer-reservation-card-top">
      <div>
        <span className="customer-cart-item-kind">SERVICE · {reservation.id}</span>
        <h2>{reservation.name}</h2>
        <p>{reservation.pricePerUnit ? `${serviceUnitSummary(reservation.units, reservation.unitLabel)} · ` : ''}{reservation.scheduleStatus === 'needs-admin-attention' ? 'Work schedule needs Admin review' : reservation.confirmedDate ? 'Work schedule confirmed' : reservation.queueRequest ? 'Service queue · no work date confirmed' : `${reservation.bookingDate} at ${reservation.timeSlot}`} · {reservation.vehicle}</p>
        <p>Assigned mechanic: {reservation.mechanicName || 'Awaiting assignment'}</p>
        {reservation.confirmedDate && <p>Confirmed work schedule: {reservation.confirmedDate} at {reservation.confirmedStartTime}</p>}
        {reservation.scheduleStatus === 'pending-review' && <p role="status">Proposed work schedule: {reservation.proposedDate} at {reservation.proposedStartTime} · Pending Confirmation</p>}
        {reservation.scheduleStatus === 'needs-admin-attention' && <p role="status">The previous planned time needs Admin review. The shop will contact you before confirming any change.</p>}
      </div>
      <span className="customer-status-pill">{reservation.status}</span>
    </div>
    <div className="customer-reservation-card-bottom">
      <ServicePriceBreakdown
        servicePriceTotal={reservation.servicePriceTotal}
        mechanicFeeTotal={reservation.mechanicFeeTotal}
        estimatedPrice={reservation.price}
      />
      <Link to={`/customer/reservations/${reservation.id}`}>View booking <span aria-hidden="true">→</span></Link>
    </div>
  </article>;
}

export default function Reservations() {
  const [activeTab, setActiveTab] = useState('items');
  const [itemReservations, setItemReservations] = useState([]);
  const [serviceBookings, setServiceBookings] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let isMounted = true;
    Promise.allSettled([api.getCustomerReservations(), api.getCustomerServiceRequests()])
      .then(([reservationResult, bookingResult]) => {
        if (!isMounted) return;
        if (reservationResult.status === 'fulfilled') {
          setItemReservations(reservationResult.value.reservations || []);
        } else {
          setError(reservationResult.reason.message || 'Reservations could not be loaded.');
        }
        if (bookingResult.status === 'fulfilled') {
          setServiceBookings((bookingResult.value.requests || []).map((booking) => ({
            id: booking._id,
            name: formatServiceName(booking.serviceType || 'Service booking', booking.units, booking.unitLabel),
            bookingDate: booking.scheduledDate ? new Date(booking.scheduledDate).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila' }) : 'Date to be confirmed',
            timeSlot: [booking.startTime, booking.endTime].filter(Boolean).join(' - '),
            queueRequest: Boolean(booking.queueKey),
            mechanicName: [booking.mechanic?.firstName, booking.mechanic?.lastName].filter(Boolean).join(' '),
            scheduleStatus: booking.workSchedule?.status,
            confirmedDate: ['confirmed', 'pending-review'].includes(booking.workSchedule?.status) && booking.workSchedule?.confirmedDate
              ? new Date(booking.workSchedule.confirmedDate).toLocaleDateString('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' })
              : '',
            confirmedStartTime: booking.workSchedule?.confirmedStartTime || '',
            proposedDate: booking.workSchedule?.proposedDate
              ? new Date(booking.workSchedule.proposedDate).toLocaleDateString('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' })
              : '',
            proposedStartTime: booking.workSchedule?.proposedStartTime || '',
            vehicle: booking.vehicle || '',
            price: booking.estimatedPrice,
            servicePriceTotal: booking.servicePriceTotal,
            mechanicFeeTotal: booking.mechanicFeeTotal,
            units: booking.units || 1,
            unitLabel: booking.unitLabel || 'unit',
            pricePerUnit: booking.pricePerUnit === true,
            status: booking.paymentStatus === 'Payment Submitted'
              ? booking.paymentStatus
              : booking.paymentStatus === 'Payment Pending' && booking.paymentRejectionReason
                ? booking.paymentStatus
                : booking.paymentStatus === 'Confirmed' && booking.status === 'pending'
                  ? 'Confirmed'
                  : booking.status
          })));
        } else {
          setError(bookingResult.reason.message || 'Service bookings could not be loaded.');
        }
      }).finally(() => {
        if (isMounted) setIsLoading(false);
      });
    return () => { isMounted = false; };
  }, []);

  const records = activeTab === 'items' ? itemReservations : serviceBookings;
  return <CustomerPage title="My Purchases" description="Review item reservations and service bookings separately.">
    <div className="customer-flow-page customer-reservations-page">
      {error && <p className="customer-error" role="alert">{error}</p>}
      <div className="customer-flow-section-heading">
        <div><p className="customer-eyebrow">YOUR ACTIVITY</p><h2>Purchases and bookings</h2></div>
        <span>{records.length} {activeTab === 'services' ? 'bookings' : 'reservations'}</span>
      </div>
      <div className="customer-reservation-tabs" role="tablist" aria-label="Purchases and bookings">
        <button type="button" role="tab" aria-selected={activeTab === 'items'} className={activeTab === 'items' ? 'is-active' : ''} onClick={() => setActiveTab('items')}>Reservations <span>{itemReservations.length}</span></button>
        <button type="button" role="tab" aria-selected={activeTab === 'services'} className={activeTab === 'services' ? 'is-active' : ''} onClick={() => setActiveTab('services')}>My bookings <span>{serviceBookings.length}</span></button>
      </div>
      {isLoading
      ? <p className="customer-empty">Loading {activeTab === 'services' ? 'bookings' : 'reservations'}...</p>
        : !records.length
          ? <section className="customer-empty-cart">
            <span aria-hidden="true">{activeTab === 'services' ? '⌁' : '▱'}</span>
            <h2>{activeTab === 'services' ? 'No services availed yet' : 'No item reservations yet'}</h2>
            <p>{activeTab === 'services' ? 'Your service bookings will appear here.' : 'Your item reservations and pickup status will appear here.'}</p>
            <Link className="customer-primary-button" to={activeTab === 'services' ? '/customer/services' : '/customer/shop'}>{activeTab === 'services' ? 'Browse services' : 'Browse the shop'}</Link>
          </section>
          : <div className="customer-reservation-list">
            {activeTab === 'services'
              ? serviceBookings.map((reservation) => <ServiceReservationCard key={reservation.id} reservation={reservation} />)
              : itemReservations.map((reservation) => <ItemReservationCard key={reservation._id} reservation={reservation} />)}
          </div>}
    </div>
  </CustomerPage>;
}
