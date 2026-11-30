const mongoose = require('mongoose');

const notificationOutboxSchema = new mongoose.Schema({
  audience: { type: String, enum: ['customer', 'mechanic'], required: true },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  mechanicId: { type: mongoose.Schema.Types.ObjectId, ref: 'Mechanic', default: null },
  type: { type: String, required: true },
  message: { type: String, required: true },
  link: { type: String, default: '' },
  recordId: { type: mongoose.Schema.Types.ObjectId, required: true },
  dedupeKey: { type: String, required: true, unique: true },
  status: { type: String, enum: ['pending', 'processing', 'delivered', 'failed'], default: 'pending', index: true },
  attempts: { type: Number, default: 0 },
  lastError: { type: String, default: '' },
  nextAttemptAt: { type: Date, default: Date.now, index: true },
  processingAt: { type: Date, default: null },
  deliveredAt: { type: Date, default: null }
}, { timestamps: true });

notificationOutboxSchema.index({ status: 1, nextAttemptAt: 1 });

module.exports = mongoose.model('NotificationOutbox', notificationOutboxSchema);
