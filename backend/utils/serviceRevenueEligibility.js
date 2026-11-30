const PAID_SERVICE_STATUSES = Object.freeze(['Confirmed', 'Paid at shop']);
const DEFERRED_PAYMENT_CHECKOUT = 'pay-at-shop';

function isEligibleCompletedService(request) {
  return request?.status === 'completed'
    && (PAID_SERVICE_STATUSES.includes(request.paymentStatus)
      || request.quoteCheckout === DEFERRED_PAYMENT_CHECKOUT);
}

function buildServiceRevenueEligibilityMatch() {
  return {
    status: 'completed',
    $or: [
      { paymentStatus: { $in: [...PAID_SERVICE_STATUSES] } },
      { quoteCheckout: DEFERRED_PAYMENT_CHECKOUT }
    ]
  };
}

module.exports = {
  PAID_SERVICE_STATUSES,
  isEligibleCompletedService,
  buildServiceRevenueEligibilityMatch
};
