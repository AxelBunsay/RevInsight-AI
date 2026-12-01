const mongoose = require('mongoose');
const { SERVICE_CATEGORIES } = require('../utils/serviceCategories');

const paymentSubmissionSchema = new mongoose.Schema({
  reference: { type: String, required: true },
  paymentProofPublicId: { type: String, required: true },
  format: { type: String, default: 'jpg' },
  submittedAt: { type: Date, required: true },
  status: { type: String, enum: ['Payment Submitted', 'Confirmed', 'Rejected'], default: 'Payment Submitted' },
  rejectionReason: { type: String, default: '' },
  amount: { type: Number, min: 0 },
  reviewedAt: { type: Date, default: null },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null }
}, { _id: true });

const serviceMaterialSchema = new mongoose.Schema({
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
  variantId: { type: mongoose.Schema.Types.ObjectId, default: null },
  itemName: { type: String, required: true, trim: true, maxlength: 120 },
  quantity: { type: Number, required: true, min: 0.001, max: 99999 },
  unitOfMeasure: { type: String, trim: true, maxlength: 40, default: 'piece' },
  source: { type: String, enum: ['shop', 'customer'], required: true },
  billedByPOS: { type: Boolean, default: false },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, required: true },
  recordedByRole: { type: String, enum: ['admin', 'mechanic'], required: true },
  recordedAt: { type: Date, required: true, default: Date.now }
}, { _id: true });

const workScheduleHistorySchema = new mongoose.Schema({
  action: { type: String, enum: ['proposed', 'confirmed', 'rejected', 'changes-requested', 'mechanic-reassigned', 'customer-accepted-reschedule', 'schedule-invalidated'], required: true },
  serviceRequestId: { type: mongoose.Schema.Types.ObjectId, required: true },
  serviceReference: { type: String, required: true },
  mechanicId: { type: mongoose.Schema.Types.ObjectId, ref: 'Mechanic', required: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, required: true },
  actorRole: { type: String, enum: ['mechanic', 'admin'], required: true },
  adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  proposedDate: { type: Date, default: null },
  proposedStartTime: { type: String, default: null },
  confirmedDate: { type: Date, default: null },
  confirmedStartTime: { type: String, default: null },
  previousDate: { type: Date, default: null },
  previousStartTime: { type: String, default: null },
  timestamp: { type: Date, default: Date.now },
  note: { type: String, default: '', maxlength: 300 }
}, { _id: false });

const workScheduleSchema = new mongoose.Schema({
  status: {
    type: String,
    enum: ['not-proposed', 'pending-review', 'confirmed', 'rejected', 'changes-requested', 'needs-admin-attention'],
    default: 'not-proposed'
  },
  mechanicId: { type: mongoose.Schema.Types.ObjectId, ref: 'Mechanic', default: null },
  proposedDate: { type: Date, default: null },
  proposedStartTime: { type: String, default: null },
  proposedDurationMinutes: { type: Number, min: 1, default: null },
  proposedNotes: { type: String, default: '', maxlength: 500 },
  proposedAt: { type: Date, default: null },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  reviewedAt: { type: Date, default: null },
  reviewReason: { type: String, default: '', maxlength: 300 },
  confirmedDate: { type: Date, default: null },
  confirmedStartTime: { type: String, default: null },
  confirmedEndTime: { type: String, default: null },
  confirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  confirmedAt: { type: Date, default: null }
}, { _id: false });

const serviceRequestSchema = new mongoose.Schema({
  queueKey: String,
  walkInId: { type: mongoose.Schema.Types.ObjectId, ref: 'WalkIn' },
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required() { return !this.walkInId; }
  },
  customerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  serviceId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Service',
    default: null
  },
  serviceCategory: {
    type: String,
    enum: SERVICE_CATEGORIES,
    trim: true
  },
  partsSource: {
    type: String,
    enum: ['shop', 'customer'],
    default: 'shop'
  },
  materialVersion: { type: Number, min: 0, default: 0, validate: Number.isInteger },
  usedMaterials: { type: [serviceMaterialSchema], default: [] },
  quoteStatus: {
    type: String,
    enum: ['', 'quote_requested', 'quoted', 'accepted', 'rejected', 'declined', 'cancelled'],
    default: ''
  },
  quoteCheckout: { type: String, enum: ['awaiting', 'pay-at-shop', 'gcash', 'cash'] },
  quotedPrice: { type: Number, min: 0, default: null },
  quoteNote: { type: String, trim: true, maxlength: 1000, default: '' },
  quotedAt: { type: Date, default: null },
  respondedAt: { type: Date, default: null },
  declineReason: { type: String, trim: true, maxlength: 500, default: '' },
  customerPartsNote: { type: String, trim: true, maxlength: 1000, default: '' },
  mechanicRating: {
    type: Number,
    min: 1,
    max: 5,
    validate: { validator: Number.isInteger, message: 'Mechanic rating must be a whole number.' }
  },
  mechanicRatingComment: { type: String, trim: true, maxlength: 300 },
  mechanicRatedAt: { type: Date },
  laborPriceMinSnapshot: { type: Number, min: 0, default: null },
  laborPriceMaxSnapshot: { type: Number, min: 0, default: null },
  mechanic: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Mechanic',
    default: null // Assigned later
  },
  mechanicId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Mechanic',
    default: null
  },
  serviceType: {
    type: String,
    required: true
  },
  description: {
    type: String,
    required: true
  },
  estimatedPrice: {
    type: Number,
    min: 0,
    default: 0
  },
  totalAmount: { type: Number, min: 0 },
  downPaymentPercent: { type: Number, min: 0, max: 100 },
  downPaymentAmount: { type: Number, min: 0 },
  balanceDue: { type: Number, min: 0 },
  amountPaid: { type: Number, min: 0 },
  units: { type: Number, min: 1, max: 10, default: 1 },
  pricePerUnit: { type: Boolean, default: false },
  unitLabel: { type: String, trim: true, maxlength: 40, default: 'unit' },
  unitPrice: { type: Number, min: 0, default: 0 },
  unitMechanicFee: { type: Number, min: 0, default: 0 },
  servicePriceTotal: { type: Number, min: 0 },
  mechanicFeeTotal: { type: Number, min: 0 },
  durationMinutes: { type: Number, min: 1, default: 60 },
  code: { type: String, default: '' },
  paymentStatus: {
    type: String,
    enum: ['Payment Pending', 'Payment Submitted', 'Confirmed', 'Paid at shop'],
    default: 'Payment Pending',
    index: true
  },
  paymentDueAt: { type: Date, default: null, index: true },
  paymentMethod: { type: String, default: '' },
  paymentReference: { type: String, default: '' },
  paymentProofPublicId: { type: String, default: '' },
  paymentProofFormat: { type: String, default: 'jpg' },
  paymentSubmissions: { type: [paymentSubmissionSchema], default: [] },
  paymentSubmittedAt: { type: Date, default: null },
  paymentConfirmedAt: { type: Date, default: null },
  paymentConfirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  paymentRejectedAt: { type: Date, default: null },
  paymentRejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  paymentRejectionReason: { type: String, default: '' },
  refundDecision: { type: String, enum: ['refunded', 'forfeited', null], default: null },
  refundDecisionBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  refundDecisionAt: { type: Date, default: null },
  laborFee: {
    type: Number,
    min: 0,
    default: 0
  },
  completedAt: {
    type: Date,
    default: null
  },
  status: {
    type: String,
    enum: ['pending', 'assigned', 'confirmed', 'accepted', 'in-progress', 'completed', 'declined', 'cancelled'],
    default: 'pending'
  },
  statusHistory: [{
    status: {
      type: String,
      required: true
    },
    timestamp: {
      type: Date,
      default: Date.now
    },
    note: {
      type: String,
      default: ''
    }
  }],
  startTime: {
    type: String, // e.g., '08:00', '14:30'
    default: null,
    validate: {
      validator: function(v) {
        return !v || /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
      },
      message: 'Start time must use 24-hour HH:mm format.'
    }
  },
  endTime: {
    type: String,
    default: null,
    validate: {
      validator: function(v) {
        return !v || /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
      },
      message: 'End time must use 24-hour HH:mm format.'
    }
  },
  notes: {
    type: String,
    default: ''
  },
  cancelReason: { type: String, default: '' },
  vehicle: {
    type: String,
    default: ''
  },
  scheduledDate: {
    type: Date,
    default: null
  },
  assignmentVersion: { type: Number, default: 0 },
  attendance: {
    confirmationStatus: { type: String, enum: ['unconfirmed', 'confirmed', 'reported-unavailable'], default: 'unconfirmed' },
    confirmedAt: { type: Date, default: null },
    confirmedByAdminAt: { type: Date, default: null },
    confirmedByAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    checkedInAt: { type: Date, default: null },
    unavailableReportedAt: { type: Date, default: null },
    unavailableReason: { type: String, default: '', maxlength: 500 },
    confirmationAlertedAt: { type: Date, default: null },
    checkInAlertedAt: { type: Date, default: null }
  },
  scheduleChange: {
    status: { type: String, enum: ['pending', 'accepted', 'declined', null], default: null },
    scheduledDate: { type: Date, default: null },
    startTime: { type: String, default: null },
    proposedAt: { type: Date, default: null },
    proposedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    respondedAt: { type: Date, default: null }
  },
  workSchedule: { type: workScheduleSchema, default: () => ({}) },
  workScheduleHistory: { type: [workScheduleHistorySchema], default: [] },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

serviceRequestSchema.index({ user: 1, queueKey: 1 }, { unique: true, partialFilterExpression: { queueKey: { $type: 'string' } } });

serviceRequestSchema.pre('save', function(next) {
  if (!this.code) this.code = `SRV-${String(this._id).slice(-6).toUpperCase()}`;
  if (this.isModified('status')) {
    const lastStatus = this.statusHistory[this.statusHistory.length - 1];
    if (!lastStatus || lastStatus.status !== this.status) {
      this.statusHistory.push({
        status: this.status,
        timestamp: new Date(),
        note: `Status updated to ${this.status}`
      });
    }
  }

  this.updatedAt = Date.now();
  next();
});

module.exports = mongoose.model('ServiceRequest', serviceRequestSchema);
