import { describe, expect, it } from 'vitest';
import { getAdminNotificationDestination } from './adminNotificationDestination';

describe('admin notification destinations', () => {
  it('opens service scheduling alerts in the related Service Queue request', () => {
    expect(getAdminNotificationDestination({
      type: 'mechanic_schedule_attention',
      recordType: 'service',
      recordId: 'service-id',
      link: '/admin/service-requests?requestId=service-id'
    })).toBe('/admin/service-requests?requestId=service-id');
  });

  it('keeps inventory alerts and legacy transaction fallback destinations', () => {
    expect(getAdminNotificationDestination({ type: 'low_stock', recordId: 'item-id' }))
      .toBe('/admin/inventory');
    expect(getAdminNotificationDestination({ recordType: 'service', recordId: 'service-id' }))
      .toBe('/admin/transactions?type=services&review=service-id');
  });

  it('does not navigate to an external notification link', () => {
    expect(getAdminNotificationDestination({
      recordType: 'service',
      recordId: 'service-id',
      link: '//example.invalid'
    })).toBe('/admin/transactions?type=services&review=service-id');
  });
});
