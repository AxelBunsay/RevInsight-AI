import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../services/api';
import { CustomerPage } from './CustomerLayout';
import { useCustomerPrototype } from './useCustomerPrototype';
import { formatServiceName } from '../../utils/servicePricing';
import { calculateServiceAmounts } from '../../utils/servicePricing';
import ServicePriceBreakdown from '../../components/ServicePriceBreakdown';
import { readCustomerAuthAction, saveCustomerAuthAction } from './customerAuthAction';
import { getAuthToken } from '../../auth/authSession';
import {
  runWithBookingLock
} from './serviceBookingTime';
import { getServicePartsSource } from './servicePartsMode';
import '../styles/customer-flow.css';

function formatDuration(minutes) {
  const value = Number(minutes) || 60;
  if (value < 60) return `${value} min`;
  const hours = value / 60;
  return `${hours} ${hours === 1 ? 'hr' : 'hrs'}`;
}

function VehicleForm({ value, onChange, onSave, submitLabel = 'Save motorcycle' }) {
  return <form className="customer-vehicle-inline-form" onSubmit={onSave}>
    <label>Make<input required value={value.make} onChange={(event) => onChange({ ...value, make: event.target.value })} placeholder="Honda" /></label>
    <label>Model<input required value={value.model} onChange={(event) => onChange({ ...value, model: event.target.value })} placeholder="Click 160" /></label>
    <label>Year<input inputMode="numeric" value={value.year} onChange={(event) => onChange({ ...value, year: event.target.value })} placeholder="2024" /></label>
    <label>Plate number<input value={value.plate} onChange={(event) => onChange({ ...value, plate: event.target.value })} placeholder="ABC 1234" /></label>
    <button type="submit" className="customer-secondary-button">{submitLabel}</button>
  </form>;
}

export default function ServiceBookingForm({ service: providedService = null, partsSource: providedPartsSource, isModal = false }) {
  const { serviceId: routeServiceId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const serviceId = providedService?._id || routeServiceId;
  const { addCartItem, replaceCartItem, vehicles, addVehicle, cart } = useCustomerPrototype();
  const editCartKey = location.state?.editCartKey || location.state?.replaceBookingKey;
  const editingCartItem = cart.find((item) => item.key === editCartKey);
  const partsSource = providedPartsSource || editingCartItem?.partsSource || getServicePartsSource(location.search);
  const [service, setService] = useState(providedService);
  const [serviceError, setServiceError] = useState('');
  const [loadedServiceId, setLoadedServiceId] = useState('');
  const [serviceRetryKey, setServiceRetryKey] = useState(0);
  const isLoadingService = !providedService && loadedServiceId !== serviceId;
  const [requestKey] = useState(() => editingCartItem?.requestKey || crypto.randomUUID());
  const [vehicle, setVehicle] = useState(editingCartItem?.vehicle || '');
  const [availableMechanics, setAvailableMechanics] = useState([]);
  const [mechanicsLoadError, setMechanicsLoadError] = useState('');
  const [selectedMechanicId, setSelectedMechanicId] = useState(editingCartItem?.mechanicId || '');
  const [mechanicError, setMechanicError] = useState('');
  const [notes, setNotes] = useState(editingCartItem?.notes || '');
  const [customerPartsNote, setCustomerPartsNote] = useState(editingCartItem?.customerPartsNote || '');
  const [units, setUnits] = useState(editingCartItem?.units || 1);
  const [bookingError, setBookingError] = useState(location.state?.message || '');
  const [bookingSuccess, setBookingSuccess] = useState('');
  const [isSendingBooking, setIsSendingBooking] = useState(false);
  const [showVehicleForm, setShowVehicleForm] = useState(false);
  const [vehicleForm, setVehicleForm] = useState({ make: '', model: '', year: '', plate: '' });
  const bookingSendingRef = useRef(false);
  useEffect(() => {
    const customerToken = getAuthToken('customer');
    if (!customerToken || customerToken === 'prototype-guest') return undefined;
    let active = true;
    api.getAvailableMechanics().then((response) => {
      if (!active) return;
      setAvailableMechanics(response.mechanics || []);
      setMechanicsLoadError('');
    }).catch((error) => {
      if (active) setMechanicsLoadError(error.message || 'Mechanics could not be loaded.');
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (providedService) {
      return undefined;
    }
    let active = true;
    api.getService(serviceId).then((response) => {
      if (active) {
        setUnits(editingCartItem?.units || 1);
        setVehicle(editingCartItem?.vehicle || (location.state?.resumeAction && readCustomerAuthAction()?.motorcycle) || '');
        setNotes(editingCartItem?.notes || '');
        setCustomerPartsNote(editingCartItem?.customerPartsNote || '');
        setService(response.service);
        setServiceError('');
      }
    }).catch((error) => {
      if (!active) return;
      setService(null);
      setServiceError(error.status === 404 ? 'not-found' : error.message || 'Could not load service.');
    }).finally(() => {
      if (active) setLoadedServiceId(serviceId);
    });
    return () => { active = false; };
  }, [
    editingCartItem?.bookingDate,
    editingCartItem?.customerPartsNote,
    editingCartItem?.notes,
    editingCartItem?.startTime,
    editingCartItem?.units,
    editingCartItem?.vehicle,
    location.state?.bookingDate,
    location.state?.resumeAction,
    providedService,
    serviceId,
    serviceRetryKey
  ]);

  const canAddBooking = Boolean(vehicle.trim());

  if (isLoadingService) return <CustomerPage title="Loading service" description="Loading service details." />;
  if (serviceError === 'not-found') return <CustomerPage title="Service not found" description="This service could not be found."><Link to="/customer/services">Back to Services</Link></CustomerPage>;
  if (serviceError || !service) return <CustomerPage title="Could not load service" description={serviceError || 'Could not load service.'}><button type="button" className="customer-secondary-button" onClick={() => {
    setLoadedServiceId('');
    setService(null);
    setServiceError('');
    setServiceRetryKey((key) => key + 1);
  }}>Try again</button></CustomerPage>;

  const durationMinutes = Number(service.durationMinutes || 60) * (service.pricePerUnit && service.scaleDuration !== false ? units : 1);
  const durationLabel = formatDuration(durationMinutes);
  const quoteRequired = partsSource === 'customer'
    && (isModal || service.laborPriceMin != null || service.laborPriceMax != null || service.laborOnlyPrice == null || service.laborOnlyPrice === '');
  const laborEstimate = service.laborPriceMin != null || service.laborPriceMax != null
    ? `Est. PHP ${Number(service.laborPriceMin || 0).toLocaleString('en-PH')} - PHP ${Number(service.laborPriceMax || service.laborPriceMin || 0).toLocaleString('en-PH')}`
    : 'Price set by mechanic';
  const unitPrice = partsSource === 'customer' ? Number(service.laborOnlyPrice || 0) : Number(service.price || 0);
  const selectedMechanic = availableMechanics.find((mechanic) => mechanic.id === selectedMechanicId);
  const selectedMechanicStatus = selectedMechanic?.availabilityStatus || 'available';
  const mechanicStatusLabel = (status) => ({
    available: 'Available',
    busy: 'Busy',
    'on-leave': 'On leave'
  }[status] || 'Available');
  const serviceAmounts = calculateServiceAmounts(unitPrice, service.mechanicFee, units);
  const unitPromptLabel = (service.unitLabel || 'unit').endsWith('s')
    ? service.unitLabel
    : `${service.unitLabel || 'unit'}s`;
  const saveVehicle = (event) => {
    event.preventDefault();
    const name = `${vehicleForm.year} ${vehicleForm.make} ${vehicleForm.model}`.trim();
    addVehicle({ ...vehicleForm, name });
    setVehicle(name);
    setShowVehicleForm(false);
    setVehicleForm({ make: '', model: '', year: '', plate: '' });
  };

  const submitBooking = async () => {
    setBookingError('');
    try {
      if (quoteRequired) {
        const response = await api.createServiceBookings([{
          serviceId: service._id,
          partsSource: 'customer',
          requestQuote: true,
          ...(selectedMechanicId ? { mechanicId: selectedMechanicId } : {}),
          queue: true, requestKey,
          ...(service.pricePerUnit ? { units } : {}),
          vehicle: vehicle.trim(),
          notes: notes.trim(),
          customerPartsNote: customerPartsNote.trim()
        }]);
        const result = response.results?.[0];
        if (!result?.ok) {
          if (result?.message === 'This mechanic is currently on leave. Please choose another mechanic.') {
            setSelectedMechanicId('');
            setMechanicError(result.message);
            return;
          }
          throw new Error(result?.message || 'Quote request could not be sent.');
        }
        setBookingSuccess(`Quote request submitted · ${result.serviceRequest?.code || result.serviceRequest?._id || 'service reference'}. No payment is due yet.`);
        setBookingError('');
        return;
      }
      const cartItem = {
        kind: 'service',
        id: service._id,
        serviceId: service._id,
        partsSource,
        mechanicId: selectedMechanicId || '',
        name: formatServiceName(service.name, service.pricePerUnit ? units : 1, service.unitLabel),
        price: serviceAmounts.servicePriceTotal,
        unitPrice,
        mechanicFee: serviceAmounts.mechanicFeeTotal,
        unitMechanicFee: Number(service.mechanicFee),
        ...serviceAmounts,
        ...(service.pricePerUnit ? { units, unitLabel: service.unitLabel } : {}),
        category: service.category,
        duration: durationLabel,
        durationMinutes: service.durationMinutes,
        queue: true, requestKey, timeSlot: "Service queue",
        vehicle: vehicle.trim(),
        notes
      };
      if (editCartKey) replaceCartItem(editCartKey, cartItem);
      else addCartItem(cartItem);
      navigate('/customer/cart', { state: { message: editCartKey ? 'Service request updated.' : `${service.name} added to your service request cart.` } });
    } catch (error) {
      if (error.message === 'This mechanic is currently on leave. Please choose another mechanic.') {
        setSelectedMechanicId('');
        setMechanicError(error.message);
        setBookingError('');
        return;
      }
      setBookingError(error.message || 'The queue request could not be submitted. Please try again.');

    }
  };

  const addBooking = async () => {
    if (!canAddBooking || (quoteRequired && !customerPartsNote.trim()) || bookingSendingRef.current) return;
    const customerToken = getAuthToken('customer');
    if (!customerToken || customerToken === 'prototype-guest') {
      const returnPath = isModal
        ? `/customer/services/${service._id}${partsSource === 'customer' ? '?parts=own' : ''}`
        : `${location.pathname}${location.search}`;
      saveCustomerAuthAction({
        type: 'service',
        returnPath,
        serviceId: service._id,
        motorcycle: vehicle.trim()
      });
      const redirectParams = new URLSearchParams({ redirect: returnPath, returnTo: returnPath });
      navigate(`/customer/login?${redirectParams.toString()}`);
      return;
    }
    return runWithBookingLock(bookingSendingRef, setIsSendingBooking, submitBooking);
  };

  const previewHint = 'Choose a motorcycle for your service request.';
  const summary = canAddBooking ? 'Service queue - ' + vehicle : '';

  const bookingForm = <>
      {isModal && <header className="customer-service-booking-modal-heading">
        <p className="customer-service-modal-category">{service.category || 'General'}</p>
        <h1>{service.name}</h1>
        <div className="customer-service-modal-chips">
          <span>Code: {service.code || 'N/A'}</span>
          <span>{formatDuration(Number(service.durationMinutes || 60) * (service.pricePerUnit && service.scaleDuration !== false ? units : 1))}</span>
        </div>
        {service.description && <p className="customer-service-modal-description">{service.description}</p>}
        {!canAddBooking && <p className="customer-booking-preview-hint">{previewHint}</p>}
      </header>}
      {!isModal && partsSource === 'customer' && <p className="customer-labor-only-note">
        Labor only: you bring your own parts.{' '}
        <Link to={`/customer/services/${service._id}`}>Switch to shop-parts version</Link>
      </p>}
      {!isModal && <nav className="customer-breadcrumbs" aria-label="Breadcrumb"><Link to="/customer/services">Services</Link><span>/</span><span>{service.category || 'General'}</span><span>/</span><span>{service.name}</span></nav>}
      {!isModal && <section className="customer-detail-layout customer-service-detail">
        <div className="customer-detail-art tone-sun" aria-label={`${service.name} service illustration`}><svg viewBox="0 0 48 48" aria-hidden="true"><path d="M29.8 6.5a13 13 0 0 0-17.1 17.1L5.5 30.8a4.1 4.1 0 0 0 5.8 5.8l7.2-7.2a13 13 0 0 0 17.1-17.1l-8.1 8.1-7.2-7.2 8.1-8.1Z" /></svg><small>{durationLabel}</small></div>
        <div className="customer-detail-copy"><p className="customer-eyebrow">{service.category || 'General'} · {durationLabel}</p><h1>{service.name}</h1><p>{service.description}</p><strong className="customer-detail-price">{quoteRequired ? laborEstimate : `${partsSource === 'customer' ? 'Labor-only total' : 'Total'} ₱${Number(serviceAmounts.estimatedPrice).toLocaleString('en-PH')}`}</strong>
          <h2>What&apos;s included</h2><ul className="customer-inclusion-list"><li>{service.description || 'Service details available at the shop.'}</li></ul>
        </div>
      </section>}
      <section className={`customer-booking-panel${isModal ? ' is-modal' : ''}`}>
        {!isModal &&         <div className="customer-flow-section-heading"><div><p className="customer-eyebrow">SERVICE REQUEST</p><h2>Join the service queue</h2></div><span>{durationLabel} estimated work time</span></div>}
        {!isModal && partsSource === 'shop' && (service.laborOnlyPrice != null || service.laborPriceMin != null || service.laborPriceMax != null) && <p className="customer-labor-only-switch"><Link to={`/customer/services/${service._id}?parts=own`}>Request labor-only service (I have my own parts)</Link></p>}
        {service.pricePerUnit && !quoteRequired && <p className="customer-service-unit-price">{`${partsSource === 'customer' ? 'Labor-only ' : ''}₱${unitPrice.toLocaleString('en-PH')} + ₱${Number(service.mechanicFee || 0).toLocaleString('en-PH')} mechanic fee per ${service.unitLabel}`}</p>}
        {service.pricePerUnit && <label className="customer-service-units">How many {unitPromptLabel}?
          <span className="customer-quantity-control">
            <button type="button" aria-label="Decrease service units" disabled={units <= 1} onClick={() => setUnits((value) => Math.max(1, value - 1))}>−</button>
            <output>{units}</output>
            <button type="button" aria-label="Increase service units" disabled={units >= Number(service.maxUnits || 2)} onClick={() => setUnits((value) => Math.min(Number(service.maxUnits || 2), value + 1))}>+</button>
          </span>
        </label>}
        <div className="customer-booking-fields">
          <div className="customer-mechanic-field">
            <label htmlFor="service-mechanic">Mechanic</label>
            <div className="customer-mechanic-select-wrap">
              <span
                className={`customer-mechanic-status-dot is-${selectedMechanicStatus}`}
                aria-hidden="true"
              />
              <select
                id="service-mechanic"
                value={selectedMechanicId}
                aria-describedby={mechanicError ? 'service-mechanic-error' : selectedMechanicStatus === 'busy' ? 'service-mechanic-busy-note' : undefined}
                onChange={(event) => {
                  setSelectedMechanicId(event.target.value);
                  setMechanicError('');
                  setBookingError('');
                }}
              >
                <option value="">Any available mechanic</option>
                {availableMechanics.map((mechanic) => {
                  const status = mechanic.availabilityStatus || 'available';
                  const onLeave = status === 'on-leave';
                  return <option key={mechanic.id} value={mechanic.id} disabled={onLeave || status === 'busy'}>
                    {`${mechanic.displayName} - ${mechanicStatusLabel(status)}${onLeave ? ' (On leave)' : ''}`}
                  </option>;
                })}
              </select>
            </div>
            {mechanicsLoadError && <small className="customer-field-error" role="alert">{mechanicsLoadError}</small>}
            {mechanicError && <small className="customer-field-error" id="service-mechanic-error" role="alert">{mechanicError}</small>}
            {!mechanicError && selectedMechanicStatus === 'busy' && <small className="customer-mechanic-busy-note" id="service-mechanic-busy-note">This mechanic is busy right now. Choose another mechanic or leave the request unassigned.</small>}
            {selectedMechanicStatus === 'on-leave' && <small className="customer-mechanic-busy-note">On leave</small>}
          </div>
          <div className="customer-motorcycle-field">
            <label htmlFor="service-motorcycle">Motorcycle</label>
            {vehicles.length > 0 && !showVehicleForm
              ? <select id="service-motorcycle" value={vehicle} onChange={(event) => {
                if (event.target.value === '__add_new__') {
                  setVehicle('');
                  setShowVehicleForm(true);
                } else {
                  setVehicle(event.target.value);
                }
              }}>
                <option value="">Select a motorcycle</option>
                {vehicles.map((item) => <option key={item.id} value={item.name}>{item.name}</option>)}
                <option value="__add_new__">Add new motorcycle</option>
              </select>
              : <VehicleForm value={vehicleForm} onChange={setVehicleForm} onSave={saveVehicle} />}
            {vehicles.length > 0 && showVehicleForm && <button className="customer-vehicle-cancel" type="button" onClick={() => { setShowVehicleForm(false); setVehicle(vehicles[0].name); }}>Choose a saved motorcycle</button>}
          </div>
        </div>
        {bookingError && <p className="customer-error" role="alert">{bookingError}</p>}
        {quoteRequired && <p className="customer-quote-payment-note">No payment now. The mechanic will send you a price first.</p>}
        {quoteRequired && <label className="customer-notes-field">Parts you will bring<textarea required value={customerPartsNote} onChange={(event) => { setCustomerPartsNote(event.target.value); setBookingSuccess(''); }} rows="3" placeholder="For example: Brake pads" /><small>Tell the mechanic which parts you will provide.</small></label>}
        <label className="customer-notes-field">Notes{quoteRequired ? ' (optional)' : ' for the mechanic'}<textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows="3" placeholder="Anything the mechanic should know?" />{!quoteRequired && <small>{service.pricePerUnit ? 'Notes do not change the price. Choose the quantity above.' : 'Notes do not change the service price.'}</small>}</label>
        {bookingSuccess && <>
          <p className="customer-success" role="status">{bookingSuccess}</p>
          <Link className="customer-primary-button" to="/my-purchases?tab=services">View My Service Requests</Link>
        </>}
        <div className="customer-booking-summary">
          {summary && <p>{summary}</p>}
          {!isModal && !canAddBooking && <p>{previewHint}</p>}
          {!quoteRequired && <ServicePriceBreakdown {...serviceAmounts} className={isModal ? 'is-modal-summary' : ''} />}
          <div className="customer-booking-footer">{!quoteRequired && <p>Estimated total <strong>₱{Number(serviceAmounts.estimatedPrice).toLocaleString('en-PH')}</strong></p>}<button type="button" className="customer-primary-button" disabled={isSendingBooking || !canAddBooking || (quoteRequired && !customerPartsNote.trim()) || Boolean(bookingSuccess)} onClick={addBooking}>{quoteRequired ? (isSendingBooking ? 'Sending...' : 'Send quote request') : editCartKey ? 'Update service request' : 'Add request to cart'}</button></div>
          {quoteRequired && !customerPartsNote.trim() && <small className="customer-field-error" role="status">Describe the parts you will provide.</small>}
        </div>
      </section>
  </>;

  if (isModal) return <div className="customer-service-booking-form">{bookingForm}</div>;

  return <CustomerPage title={service.name} description="Service details and queue request options.">
    <div className="customer-flow-page">
      {bookingForm}
    </div>
  </CustomerPage>;
}
