const mongoose = require('mongoose');

const inventoryMovementSchema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true, immutable: true },
  serviceRequestId: { type: mongoose.Schema.Types.ObjectId, ref: 'ServiceRequest', required: true, immutable: true },
  materialId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true, immutable: true },
  variantId: { type: mongoose.Schema.Types.ObjectId, default: null, immutable: true },
  itemName: { type: String, required: true, immutable: true },
  quantityDelta: { type: Number, required: true, validate: Number.isInteger, immutable: true },
  stockBefore: { type: Number, required: true, immutable: true },
  stockAfter: { type: Number, required: true, immutable: true },
  unitOfMeasure: { type: String, default: 'piece', immutable: true },
  action: { type: String, enum: ['service_usage', 'service_usage_correction'], required: true, immutable: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  actorRole: { type: String, enum: ['admin', 'mechanic'], required: true, immutable: true },
  timestamp: { type: Date, required: true, default: Date.now, immutable: true },
  reason: { type: String, trim: true, maxlength: 300, default: '', immutable: true }
}, { versionKey: false });

inventoryMovementSchema.index({ serviceRequestId: 1, timestamp: -1 });

module.exports = mongoose.model('InventoryMovement', inventoryMovementSchema);
