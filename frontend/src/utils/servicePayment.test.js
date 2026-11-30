import { describe, expect, it } from 'vitest';
import { getServiceBookingStatus } from './servicePayment';

describe('customer service request status labels', () => {
  it('maps quotation states to queue workflow labels', () => {
    expect(['quote_requested', 'quoted', 'accepted', 'rejected', 'declined', 'cancelled'].map((quoteStatus) =>
      getServiceBookingStatus({ quoteStatus })
    )).toEqual([
      'Awaiting Quotation',
      'Awaiting Customer Approval',
      'Awaiting Payment',
      'Quotation Rejected',
      'Declined by Mechanic',
      'Cancelled'
    ]);
  });

  it('keeps cancelled queue requests cancelled even when quote metadata is the only terminal state', () => {
    expect(getServiceBookingStatus({ queueKey: 'key', quoteStatus: 'cancelled', paymentStatus: 'Payment Pending' })).toBe('Cancelled');
  });

  it('shows queue, assignment, payment, and active-work states without inventing a schedule', () => {
    expect(getServiceBookingStatus({ queueKey: 'key', status: 'pending', paymentStatus: 'Confirmed' })).toBe('Waiting in Queue');
    expect(getServiceBookingStatus({ queueKey: 'key', status: 'assigned', paymentStatus: 'Confirmed', mechanic: 'mechanic-id' })).toBe('Assigned to Mechanic');
    expect(getServiceBookingStatus({ queueKey: 'key', status: 'pending', paymentStatus: 'Payment Pending', paymentMethod: 'GCash' })).toBe('Awaiting Payment');
    expect(getServiceBookingStatus({ queueKey: 'key', status: 'pending', paymentStatus: 'Payment Pending', paymentMethod: 'Cash' })).toBe('Awaiting Cash Payment');
    expect(getServiceBookingStatus({ queueKey: 'key', status: 'in-progress' })).toBe('In Progress');
  });
});