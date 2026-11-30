const Mechanic = require('../models/mechanic');
const Notification = require('../models/notification');
const NotificationOutbox = require('../models/notificationOutbox');
const User = require('../models/user');

const RETRY_BASE_MS = 60 * 1000;
const RETRY_MAX_MS = 60 * 60 * 1000;
const PROCESSING_TIMEOUT_MS = 5 * 60 * 1000;

async function dispatchReassignmentNotificationOutbox(now = new Date(), limit = 100) {
  const staleProcessingAt = new Date(now.getTime() - PROCESSING_TIMEOUT_MS);
  const dueFilter = {
    $or: [
      { status: { $in: ['pending', 'failed'] }, nextAttemptAt: { $lte: now } },
      { status: 'processing', processingAt: { $lte: staleProcessingAt } }
    ]
  };
  const dueItems = await NotificationOutbox.find(dueFilter)
    .sort({ createdAt: 1, _id: 1 })
    .limit(limit)
    .lean();
  let delivered = 0;
  let failed = 0;

  for (const item of dueItems) {
    const claimed = await NotificationOutbox.findOneAndUpdate(
      { _id: item._id, ...dueFilter },
      { $set: { status: 'processing', processingAt: now }, $inc: { attempts: 1 } },
      { new: true }
    );
    if (!claimed) continue;

    try {
      if (claimed.audience === 'customer') {
        const customer = claimed.customerId && await User.exists({
          _id: claimed.customerId,
          isActive: { $ne: false },
          isDeleted: { $ne: true }
        });
        if (!customer) throw new Error('Customer account is missing or inactive.');
      } else {
        const mechanic = claimed.mechanicId && await Mechanic.exists({
          _id: claimed.mechanicId,
          isActive: { $ne: false }
        });
        if (!mechanic) throw new Error('Mechanic account is missing or inactive.');
      }

      const dedupeKey = claimed.dedupeKey;
      await Notification.updateOne({ dedupeKey }, {
        $setOnInsert: {
          audience: claimed.audience,
          ...(claimed.customerId ? { customerId: claimed.customerId } : {}),
          ...(claimed.mechanicId ? { mechanicId: claimed.mechanicId } : {}),
          type: claimed.type,
          message: claimed.message,
          link: claimed.link,
          recordId: claimed.recordId,
          recordType: 'service',
          dedupeKey
        }
      }, { upsert: true });
      await NotificationOutbox.updateOne(
        { _id: claimed._id, status: 'processing' },
        { $set: { status: 'delivered', deliveredAt: now, lastError: '', processingAt: null } }
      );
      delivered += 1;
    } catch (error) {
      const delay = Math.min(RETRY_BASE_MS * (2 ** Math.min(claimed.attempts - 1, 6)), RETRY_MAX_MS);
      try {
        await NotificationOutbox.updateOne(
          { _id: claimed._id, status: 'processing' },
          {
            $set: {
              status: 'failed',
              lastError: String(error.message || error).slice(0, 500),
              nextAttemptAt: new Date(now.getTime() + delay),
              processingAt: null
            }
          }
        );
      } catch (recordError) {
        console.error('[reassignment notification outbox] failed to record delivery failure', recordError);
      }
      failed += 1;
    }
  }

  return { delivered, failed };
}

module.exports = { dispatchReassignmentNotificationOutbox };
