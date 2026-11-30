const mongoose = require('mongoose');

const auditEntrySchema = new mongoose.Schema({
  action: { type: String, required: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, required: true },
  actorRole: { type: String, enum: ['mechanic', 'admin'], required: true },
  timestamp: { type: Date, default: Date.now },
  note: { type: String, default: '', maxlength: 300 }
}, { _id: false });

const mechanicScheduleSchema = new mongoose.Schema({
  mechanicId: { type: mongoose.Schema.Types.ObjectId, ref: 'Mechanic', required: true, index: true },
  startDate: { type: Date, required: true },
  endDate: { type: Date, required: true },
  returnToWorkDate: { type: Date, default: null },
  type: { type: String, enum: ['leave', 'day-off', 'unavailable', 'sudden-unavailability'], required: true },
  reason: { type: String, default: '', maxlength: 500 },
  notes: { type: String, default: '', maxlength: 1000 },
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'overridden'], default: 'pending', index: true },
  linkedRequestId: { type: mongoose.Schema.Types.ObjectId, ref: 'ServiceRequest', default: null },
  requestedBy: { type: mongoose.Schema.Types.ObjectId, required: true },
  requestedByRole: { type: String, enum: ['mechanic', 'admin'], required: true },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  reviewedAt: { type: Date, default: null },
  auditTrail: { type: [auditEntrySchema], default: [] }
}, { timestamps: true });

mechanicScheduleSchema.index({ mechanicId: 1, startDate: 1, endDate: 1, status: 1 });

module.exports = mongoose.model('MechanicSchedule', mechanicScheduleSchema);