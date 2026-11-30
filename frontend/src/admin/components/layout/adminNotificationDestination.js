export function getAdminNotificationDestination(notification) {
  if (notification.type === 'low_stock' || notification.type === 'out_of_stock') {
    return '/admin/inventory';
  }
  if (typeof notification.link === 'string'
    && notification.link.startsWith('/')
    && !notification.link.startsWith('//')) {
    return notification.link;
  }
  const tab = notification.recordType === 'service' ? 'services' : 'items';
  return `/admin/transactions?type=${tab}&review=${notification.recordId}`;
}
