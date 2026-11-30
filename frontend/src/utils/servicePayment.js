export function calculateServicePayment(total, percent) {
  const totalAmount = Math.round((Number(total) + Number.EPSILON) * 100) / 100;
  const downPaymentPercent = Number(percent);
  const downPaymentAmount = Math.round((totalAmount * downPaymentPercent / 100 + Number.EPSILON) * 100) / 100;
  return {
    totalAmount,
    downPaymentPercent,
    downPaymentAmount,
    balanceDue: Math.round((totalAmount - downPaymentAmount + Number.EPSILON) * 100) / 100
  };
}

export function getServicePaymentSummary(booking = {}) {
  const totalAmount = Number(booking.totalAmount ?? booking.estimatedPrice ?? 0);
  if (booking.walkInId) {
    const amountPaid = Number(booking.amountPaid || 0);
    return { totalAmount, amountPaid, balanceDue: Math.max(0, totalAmount - amountPaid) };
  }
  const hasSnapshot = booking.downPaymentAmount !== undefined
    && booking.downPaymentAmount !== null
    && booking.balanceDue !== undefined
    && booking.balanceDue !== null;
  const paymentStatus = booking.paymentStatus || 'Payment Pending';
  const downPaymentAmount = hasSnapshot ? Number(booking.downPaymentAmount) : totalAmount;
  const balanceDue = hasSnapshot ? Number(booking.balanceDue) : 0;
  const downPaymentPercent = hasSnapshot ? Number(booking.downPaymentPercent ?? 100) : 100;
  const amountPaid = booking.amountPaid !== undefined && booking.amountPaid !== null
    ? Number(booking.amountPaid)
    : ['Confirmed', 'Paid at shop'].includes(paymentStatus)
      ? paymentStatus === 'Paid at shop' ? totalAmount : downPaymentAmount
      : 0;

  return {
    totalAmount,
    downPaymentPercent,
    downPaymentAmount,
    balanceDue,
    amountPaid
  };
}

export function getServiceBookingStatus(booking = {}) {
  if (booking.status === 'in-progress') return 'In Progress';
  if (['completed', 'cancelled', 'declined'].includes(booking.status)) {
    return booking.status === 'declined' ? 'Cancelled' : booking.status[0].toUpperCase() + booking.status.slice(1);
  }
  if (booking.quoteStatus === 'cancelled') return 'Cancelled';
  if (booking.quoteStatus === 'quote_requested') return 'Awaiting Quotation';
  if (booking.quoteStatus === 'quoted') return 'Awaiting Customer Approval';
  if (booking.quoteStatus === 'accepted' && booking.quoteCheckout === 'awaiting') return 'Awaiting Payment';
  if (booking.queueKey && booking.paymentStatus === 'Payment Pending' && booking.paymentMethod === 'Cash') return 'Awaiting Cash Payment';
  if (booking.queueKey && booking.paymentStatus === 'Payment Pending' && booking.paymentMethod === 'GCash') return 'Awaiting Payment';
  if ((booking.walkInId || booking.queueKey) && ['pending','accepted','confirmed'].includes(booking.status)) return 'Waiting in Queue';
  if ((booking.walkInId || booking.queueKey) && booking.status === 'assigned') return 'Assigned to Mechanic';
  if (booking.quoteStatus === 'accepted') {
    if (booking.quoteCheckout === 'awaiting') return 'Awaiting Payment';
    if (['confirmed', 'assigned'].includes(booking.status)) return 'Assigned to Mechanic';
    if (booking.paymentStatus === 'Payment Submitted') return 'Payment Submitted';
    if (['Confirmed', 'Paid at shop'].includes(booking.paymentStatus)) {
      return booking.mechanic ? 'Assigned to Mechanic' : 'Waiting in Queue';
    }
    return 'Awaiting Payment';
  }
  const quoteStatuses = {
    rejected: 'Quotation Rejected',
    declined: 'Declined by Mechanic'
  };
  if (quoteStatuses[booking.quoteStatus]) return quoteStatuses[booking.quoteStatus];
  if (booking.paymentStatus === 'Payment Submitted') return 'Payment Submitted';
  if (booking.paymentStatus === 'Payment Pending') return 'Awaiting Payment';
  if (['Confirmed', 'Paid at shop'].includes(booking.paymentStatus) && booking.mechanic) return 'Assigned to Mechanic';
  if (['Confirmed', 'Paid at shop'].includes(booking.paymentStatus)) return 'Waiting in Queue';
  return String(booking.status || 'pending').replace(/^./, (letter) => letter.toUpperCase());
}
