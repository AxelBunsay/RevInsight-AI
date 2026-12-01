const { checkAvailableMechanic, releaseMechanic } = require('../utils/mechanicAvailability');
const { auditSnapshot, recordAuditChange } = require('../utils/adminAudit');
const ServiceRequest = require("../models/serviceRequest");
const Mechanic = require("../models/mechanic");
const BusinessRecord = require("../models/businessRecord");
const User = require("../models/user");
const Notification = require("../models/notification");
const NotificationOutbox = require("../models/notificationOutbox");
const { validateScheduledMechanicAssignment } = require('../utils/mechanicScheduling');
const { parseManilaDate } = require('../utils/manilaDate');
const { dispatchReassignmentNotificationOutbox } = require('../utils/reassignmentNotificationOutbox');
const mongoose = require("mongoose");
const ReservationSettings = require("../models/reservationSettings");
const {
  validateReceipt,
  validateReference,
  uploadReceipt,
  claimPaymentReference,
  getTemporaryReceiptUrl,
  removeReceipt
} = require("../utils/paymentReceipt");
const { createPaymentDecisionNotification } = require("../utils/paymentNotifications");
const { calculateServicePayment, getServicePaymentSummary } = require("../utils/servicePayment");
const { PAID_SERVICE_STATUSES, isEligibleCompletedService } = require("../utils/serviceRevenueEligibility");
const { serializeSlotBooking } = require('../utils/serviceSlotCapacity');
const EXPIRY_BATCH_SIZE = 200;
const MAX_EXPIRY_ROUNDS = 20;
const UNPAID_BOOKING_EXPIRY_STATUSES = ["pending", "assigned", "confirmed", "accepted"];
const hasServicePaymentToResolve = (request) => {
  const hasSnapshot = request.downPaymentPercent !== undefined
    && request.downPaymentAmount !== undefined
    && request.balanceDue !== undefined;
  return hasSnapshot
    ? getServicePaymentSummary(request).amountPaid > 0
    : PAID_SERVICE_STATUSES.includes(request.paymentStatus);
};

// Mechanic accepts a pending job, sets start time, and confirms
const mechanicAcceptJob = async (req, res) => {
  try {
    const { requestId, startTime } = req.body || {};
    const mechanicId = req.user?.userId;
    if (!mongoose.Types.ObjectId.isValid(requestId)) {
      return res.status(400).json({ message: "Request ID is required" });
    }
    const request = await ServiceRequest.findById(requestId);
    if (!request) return res.status(404).json({ message: "Service request not found" });
    if (!PAID_SERVICE_STATUSES.includes(request.paymentStatus)) {
      return res.status(409).json({ message: "Payment is not confirmed yet." });
    }
    const settings = await ReservationSettings.getDefaults();
    if (startTime) {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) {
        return res.status(400).json({ message: "Start time must use 24-hour HH:mm format." });
      }
      if (startTime < settings.openTime || startTime > settings.closeTime) {
        return res.status(400).json({
          message: `Start time must be between ${settings.openTime} and ${settings.closeTime}.`
        });
      }
    }
    const nextStatus = request.status === "pending" && !request.mechanic ? "assigned" : "accepted";
    const serviceRequest = await transitionServiceRequestStatus({
      requestId,
      mechanicId,
      status: nextStatus,
      startTime,
      requirePayment: true
    });
    res.status(200).json({
      message: "Job accepted and start time set",
      serviceRequest,
    });
  } catch (error) {
    console.error("[mechanicAcceptJob] error", error);
    if (error.status) return res.status(error.status).json({ message: error.message });
    res.status(500).json({ message: "Failed to accept job. Please try again." });
  }
};

const syncCompletedServiceBusinessRecord = async (serviceRequest, session = null) => {
  if (!isEligibleCompletedService(serviceRequest)) return null;

  const userQuery = User.findById(serviceRequest.user);
  const mechanicQuery = Mechanic.findById(
    serviceRequest.mechanicId || serviceRequest.mechanic,
  );
  const existingRecordQuery = BusinessRecord.findOne({
    recordType: "service",
    sourceId: serviceRequest._id,
  }).select("completedAt");
  if (session) {
    userQuery.session(session);
    mechanicQuery.session(session);
    existingRecordQuery.session(session);
  }
  const [user, mechanic, existingRecord] = await Promise.all([
    userQuery.lean(),
    mechanicQuery.lean(),
    existingRecordQuery.lean()
  ]);

  const customerName = user
    ? `${user.firstName || ""} ${user.lastName || ""}`.trim() ||
      user.email ||
      "Customer"
    : serviceRequest.walkInId ? "Walk-in Guest" : "Customer";
  const businessRecordData = {
    recordType: "service",
    sourceId: serviceRequest._id,
    customer: customerName,
    customerPhone: user?.phoneNumber || "",
    itemName: serviceRequest.pricePerUnit && Number(serviceRequest.units) > 1
      ? `${serviceRequest.serviceType} x${serviceRequest.units} ${serviceRequest.unitLabel || "unit"}${String(serviceRequest.unitLabel || "").endsWith("s") ? "" : "s"}`
      : serviceRequest.serviceType,
    category: "Service Booking",
    partsSource: serviceRequest.partsSource === 'customer' ? 'customer' : 'shop',
    mechanicId: serviceRequest.mechanicId || serviceRequest.mechanic || null,
    mechanicName: mechanic
      ? `${mechanic.firstName || ""} ${mechanic.lastName || ""}`.trim()
      : "",
    amount: Number(serviceRequest.quotedPrice ?? serviceRequest.estimatedPrice) || 0,
    laborFee: Number(serviceRequest.quoteStatus === 'accepted'
      ? serviceRequest.quotedPrice
      : serviceRequest.mechanicFeeTotal ?? serviceRequest.laborFee) || 0,
    servicePriceTotal: serviceRequest.quoteStatus === 'accepted' ? 0 : Number(serviceRequest.servicePriceTotal) || 0,
    mechanicFeeTotal: Number(serviceRequest.quoteStatus === 'accepted'
      ? serviceRequest.quotedPrice
      : serviceRequest.mechanicFeeTotal ?? serviceRequest.laborFee) || 0,
    estimatedPrice: Number(serviceRequest.quotedPrice ?? serviceRequest.estimatedPrice) || 0,
    ...(serviceRequest.walkInId ? { walkInId: serviceRequest.walkInId, paymentMethod: serviceRequest.paymentMethod } : {
      downPaymentAmount: Number(serviceRequest.downPaymentAmount) || 0,
      downPaymentPercent: Number(serviceRequest.downPaymentPercent ?? 100)
    }),
    amountPaid: Number(serviceRequest.amountPaid) || 0,
    balanceDue: Number(serviceRequest.balanceDue) || 0,
    status: serviceRequest.status,
    completedAt:
      serviceRequest.completedAt ||
      existingRecord?.completedAt ||
      new Date(serviceRequest.updatedAt || Date.now()),
    notes: serviceRequest.description || "Completed service request",
  };

  return BusinessRecord.findOneAndUpdate(
    { recordType: "service", sourceId: serviceRequest._id },
    businessRecordData,
    { upsert: true, new: true, setDefaultsOnInsert: true, ...(session ? { session } : {}) },
  );
};

const serviceStatusTransitions = {
  pending: ["assigned"],
  confirmed: ["accepted", "declined"],
  assigned: ["in-progress", "declined"],
  accepted: ["in-progress"],
  "in-progress": ["completed"]
};

const serviceAdminStatusTransitions = {
  ...serviceStatusTransitions,
  pending: ["assigned", "cancelled"],
  assigned: ["in-progress", "declined", "cancelled"],
  confirmed: ["accepted", "declined", "cancelled"],
  accepted: ["in-progress", "cancelled"],
  "in-progress": ["cancelled"]
};

const transitionServiceRequestStatus = async ({
  requestId,
  mechanicId,
  status,
  startTime,
  requirePayment = false
}) => {
  if (!mongoose.Types.ObjectId.isValid(requestId) || !mongoose.Types.ObjectId.isValid(mechanicId)) {
    throw Object.assign(new Error("Service request and mechanic IDs are required."), { status: 400 });
  }
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      const request = await ServiceRequest.findById(requestId).session(session);
      if (!request) throw Object.assign(new Error("Service request not found"), { status: 404 });
      const isUnassignedClaim = request.status === "pending" && status === "assigned"
        && !request.mechanic && !request.mechanicId;
      if (!isUnassignedClaim && String(request.mechanic || request.mechanicId) !== String(mechanicId)) {
        throw Object.assign(new Error("You can only update your assigned jobs"), { status: 403 });
      }
      const checkedOutQuote = request.quoteStatus === 'accepted' && ['gcash','cash','pay-at-shop'].includes(request.quoteCheckout);
      if (request.quoteCheckout === 'awaiting' || ['quoted','quote_requested'].includes(request.quoteStatus)) {
        throw Object.assign(new Error('Quote checkout is required.'), { status: 409 });
      }
      if ((requirePayment || (status !== "declined" && ["assigned", "accepted", "in-progress", "completed"].includes(status)))
        && request.quoteCheckout !== 'pay-at-shop' && !PAID_SERVICE_STATUSES.includes(request.paymentStatus)) {
        throw Object.assign(new Error("Payment is not confirmed yet."), { status: 409 });
      }
      if (!(checkedOutQuote && request.status === "confirmed" && status === "in-progress") && !serviceStatusTransitions[request.status]?.includes(status)) {
        throw Object.assign(new Error(`Cannot change status from ${request.status} to ${status}`), { status: 400 });
      }
      if (status === "declined" && PAID_SERVICE_STATUSES.includes(request.paymentStatus)
        && hasServicePaymentToResolve(request)) {
        throw Object.assign(new Error("An admin must record the refund decision before this paid service request can be declined."), { status: 409 });
      }
      if (startTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) {
        throw Object.assign(new Error("Start time must use 24-hour HH:mm format."), { status: 400 });
      }

      const now = new Date();
      const assignment = request.status === "pending" && status === "assigned";
      const needsScheduleRecheck = request.scheduledDate && (assignment || status === 'accepted' || status === 'in-progress');
      if (needsScheduleRecheck) {
        const mechanic = await Mechanic.findOne({
          _id: mechanicId,
          isActive: true,
          ...(status === 'in-progress' ? {} : { availabilityStatus: { $nin: ['busy', 'on-leave'] } })
        }).session(session);
        if (!mechanic) throw Object.assign(new Error('Mechanic is not available.'), { status: 409 });
        await validateScheduledMechanicAssignment(mechanic, request, session);
      }
      if (status === 'in-progress' || isUnassignedClaim) await checkAvailableMechanic(mechanicId, session, status === 'in-progress');
      result = await ServiceRequest.findOneAndUpdate(
        {
          _id: request._id,
          status: request.status,
          ...(assignment
            ? { $or: [{ mechanic: null }, { mechanic: { $exists: false } }] }
            : { $or: [{ mechanic: mechanicId }, { mechanicId }] })
        },
        {
          $set: {
            status,
            updatedAt: now,
            ...(assignment ? { mechanic: mechanicId, mechanicId } : {}),
            ...(startTime && !request.startTime ? { startTime } : {}),
            ...(status === "completed" ? { completedAt: now, mechanicId } : {})
          },
          $push: {
            statusHistory: {
              status,
              timestamp: now,
              note: `Status updated to ${status}`
            }
          }
        },
        { new: true, runValidators: true, session }
      );
      if (!result) {
        throw Object.assign(new Error("This job changed before the update could be saved."), { status: 409 });
      }
      if (status === "completed") {
        await releaseMechanic(mechanicId, session);
        await syncCompletedServiceBusinessRecord(result, session);
      } else if (["cancelled", "declined"].includes(status)) {
        await BusinessRecord.deleteOne({ recordType: "service", sourceId: result._id }, { session });
      }
      if (result.user && ["assigned", "accepted", "in-progress", "completed"].includes(status)) {
        const notificationCopy = {
          assigned: ["service_job_accepted", "A mechanic accepted your service request."],
          accepted: ["service_job_accepted", "Your mechanic accepted your service request."],
          "in-progress": ["service_job_started", "Work on your service request has started."],
          completed: ["service_job_completed", "Your service request is complete."]
        }[status];
        await Notification.create([{
          audience: "customer",
          customerId: result.customerId || result.user,
          type: notificationCopy[0],
          message: notificationCopy[1],
          link: `/customer/reservations/${result._id}`,
          recordId: result._id,
          recordType: "service"
        }], { session });
      }
    });
  } finally {
    await session.endSession();
  }
  return result;
};

const expireServiceBookings = async () => {
  const now = new Date();
  let settings;
  try {
    settings = await ReservationSettings.getDefaults();
  } catch (error) {
    console.error("[expireServiceBookings] unable to load reservation settings; skipping expiry pass", error);
    return;
  }

  for (let round = 0; round < MAX_EXPIRY_ROUNDS; round += 1) {
    let candidates;
    try {
      candidates = await ServiceRequest.find({
        walkInId: { $exists: false },
        status: { $in: UNPAID_BOOKING_EXPIRY_STATUSES },
        paymentStatus: "Payment Pending",
        quoteCheckout: { $nin: ["awaiting", "pay-at-shop"] },
        quoteStatus: { $nin: ['quote_requested', 'quoted'] },
        $or: [
          { paymentDueAt: { $lte: now } },
          {
            paymentDueAt: null,
            createdAt: { $lte: new Date(now.getTime() - settings.pendingPaymentHours * 60 * 60 * 1000) }
          }
        ]
      }).select("_id").limit(EXPIRY_BATCH_SIZE);
    } catch (error) {
      console.error("[expireServiceBookings] unable to load expired bookings; skipping expiry pass", error);
      return;
    }
    if (!candidates.length) return;

    for (const candidate of candidates) {
      let session;
      try {
        session = await mongoose.startSession();
        await session.withTransaction(async () => {
          const booking = await ServiceRequest.findOne({
            _id: candidate._id,
            status: { $in: UNPAID_BOOKING_EXPIRY_STATUSES },
            paymentStatus: "Payment Pending",
            quoteCheckout: { $nin: ["awaiting", "pay-at-shop"] },
            quoteStatus: { $nin: ['quote_requested', 'quoted'] }
          }).session(session);
          if (!booking) return;
          const dueAt = booking.paymentDueAt
            || new Date(new Date(booking.createdAt || now).getTime() + settings.pendingPaymentHours * 60 * 60 * 1000);
          if (dueAt > now) return;
          booking.status = "cancelled";
          booking.cancelReason = "The payment deadline passed.";
          booking.updatedAt = now;
          await booking.save({ session });
          await BusinessRecord.deleteOne({ recordType: "service", sourceId: booking._id }, { session });
        });
      } catch (error) {
        console.error(`[expireServiceBookings] failed to expire booking ${candidate._id}; continuing`, error);
      } finally {
        if (session) {
          try {
            await session.endSession();
          } catch (error) {
            console.error(`[expireServiceBookings] failed to close session for booking ${candidate._id}`, error);
          }
        }
      }
    }
    if (candidates.length < EXPIRY_BATCH_SIZE) return;
  }
  console.error("[expireServiceBookings] stopped after the maximum expiry rounds; more expired bookings may remain");
};

const customerServiceRequestPayload = (request) => {
  const value = request.toObject ? request.toObject() : { ...request };
  delete value.paymentProofPublicId;
  delete value.paymentProofUrl;
  delete value.paymentSubmissions;
  value.usedMaterials = (value.usedMaterials || []).map((material) => {
    const { recordedBy, recordedByRole, reversedBy, ...customerMaterial } = material;
    return customerMaterial;
  });
  if (value.workSchedule) {
    value.workSchedule = {
      status: value.workSchedule.status,
      proposedDate: value.workSchedule.proposedDate,
      proposedStartTime: value.workSchedule.proposedStartTime,
      confirmedDate: value.workSchedule.confirmedDate,
      confirmedStartTime: value.workSchedule.confirmedStartTime,
      confirmedEndTime: value.workSchedule.confirmedEndTime,
      confirmedAt: value.workSchedule.confirmedAt
    };
  }
  delete value.workScheduleHistory;
  return value;
};

const submitServicePayment = async (req, res) => {
  let uploadedReceipt;
  let session;
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Service request not found." });
    }
    const reference = validateReference(req.body?.reference);
    validateReceipt(req.file);
    const [settings, customer] = await Promise.all([
      ReservationSettings.getDefaults(),
      User.findById(req.user.userId)
    ]);
    if (!customer) return res.status(404).json({ message: "Customer account not found." });
    if (!settings.paymentInstructions.methodName || !settings.paymentInstructions.accountName || !settings.paymentInstructions.accountNumber) {
      return res.status(409).json({ message: "The shop payment instructions are not configured yet. Please contact the shop before submitting payment." });
    }
    const request = await ServiceRequest.findOne({
      _id: req.params.id,
      $or: [{ user: req.user.userId }, { customerId: req.user.userId }]
    });
    if (!request) return res.status(404).json({ message: "Service request not found." });
    if (["cancelled", "declined", "completed"].includes(request.status)) {
      return res.status(409).json({ message: "Payment cannot be submitted for a closed service request." });
    }
    if (getServicePaymentSummary(request).downPaymentAmount <= 0) {
      return res.status(409).json({ message: "No upfront payment is required for this service request." });
    }
    if (request.paymentMethod === 'Cash' || ['awaiting','pay-at-shop'].includes(request.quoteCheckout)) return res.status(409).json({ message:'GCash checkout is required before submitting payment.' });
    const submissionTime = new Date();
    const paymentDeadline = request.paymentDueAt
      || new Date(new Date(request.createdAt || submissionTime).getTime() + settings.pendingPaymentHours * 60 * 60 * 1000);
    if (paymentDeadline <= submissionTime) {
      return res.status(409).json({ message: "The payment deadline passed. Submit a new service request to continue." });
    }
    if ((request.paymentStatus || "Payment Pending") !== "Payment Pending") {
      return res.status(409).json({ message: "Payment can only be submitted for a service request awaiting payment." });
    }

    uploadedReceipt = await uploadReceipt(req.file);
    const submissionAttemptTime = new Date();
    session = await mongoose.startSession();
    let updatedRequest;
    await session.withTransaction(async () => {
      const current = await ServiceRequest.findOne({
        _id: req.params.id,
        $or: [{ user: req.user.userId }, { customerId: req.user.userId }],
        paymentStatus: { $in: ["Payment Pending", null] },
        status: { $nin: ["cancelled", "declined", "completed"] },
        $and: [{
          $or: [
            { paymentDueAt: { $gt: submissionAttemptTime } },
            {
              paymentDueAt: null,
              createdAt: { $gt: new Date(submissionAttemptTime.getTime() - settings.pendingPaymentHours * 60 * 60 * 1000) }
            }
          ]
        }]
      }).session(session);
      if (!current) throw Object.assign(new Error("Payment can only be submitted for a service request awaiting payment."), { status: 409 });
      const submittedAt = new Date();
      await claimPaymentReference({ reference, recordType: "service", recordId: current._id, session });
      current.code = current.code || `SRV-${String(current._id).slice(-6).toUpperCase()}`;
      current.paymentStatus = "Payment Submitted";
      current.paymentMethod = settings.paymentInstructions.methodName;
      current.paymentReference = reference;
      current.paymentProofPublicId = uploadedReceipt.publicId;
      current.paymentProofFormat = uploadedReceipt.format || 'jpg';
      current.paymentSubmittedAt = submittedAt;
      current.paymentRejectionReason = "";
      current.paymentSubmissions.push({
        reference,
        paymentProofPublicId: uploadedReceipt.publicId,
        format: uploadedReceipt.format || 'jpg',
        submittedAt,
        amount: getServicePaymentSummary(current).downPaymentAmount,
        status: "Payment Submitted"
      });
      updatedRequest = await current.save({ session });
      const customerName = `${customer.firstName || ""} ${customer.lastName || ""}`.trim() || customer.email || "Customer";
      await Notification.create([{
        audience: "admin",
        type: "payment_submitted",
        message: `New payment submitted: ${current.code} · ${customerName} · ₱${getServicePaymentSummary(current).downPaymentAmount.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        recordId: current._id,
        recordType: "service"
      }], { session });
    });
    res.json({ success: true, serviceRequest: customerServiceRequestPayload(updatedRequest) });
  } catch (error) {
    if (uploadedReceipt?.publicId) {
      try {
        await removeReceipt(uploadedReceipt.publicId);
      } catch (cleanupError) {
        console.error("[submitServicePayment] receipt cleanup failed", cleanupError);
      }
    }
    if (error.code === 11000) {
      return res.status(409).json({ message: "This reference number was already used." });
    }
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error("[submitServicePayment] error", error);
    res.status(500).json({ message: "Payment could not be submitted. Please try again." });
  } finally {
    if (session) await session.endSession();
  }
};

const reviewServicePayment = async (req, res) => {
  let session;
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Service request not found." });
    }
    const confirmed = req.method === "POST" && req.path.endsWith("/confirm-payment");
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (!confirmed && (reason.length < 3 || reason.length > 300)) {
      return res.status(400).json({ message: "Provide a rejection reason between 3 and 300 characters." });
    }
    const settings = await ReservationSettings.getDefaults();
    session = await mongoose.startSession();
    let serviceRequest;
    await session.withTransaction(async () => {
      serviceRequest = await ServiceRequest.findById(req.params.id).session(session);
      if (!serviceRequest) throw Object.assign(new Error("Service request not found."), { status: 404 });
      if (serviceRequest.paymentStatus !== "Payment Submitted") {
        throw Object.assign(new Error("Only submitted payments can be reviewed."), { status: 409 });
      }
      const before = auditSnapshot(serviceRequest);
      const reviewedAt = new Date();
      const latestSubmission = serviceRequest.paymentSubmissions[serviceRequest.paymentSubmissions.length - 1];
      if (confirmed) {
        serviceRequest.paymentStatus = "Confirmed";
        serviceRequest.amountPaid = getServicePaymentSummary(serviceRequest).downPaymentAmount;
        serviceRequest.paymentConfirmedAt = reviewedAt;
        serviceRequest.paymentConfirmedBy = req.admin.id;
        if (latestSubmission) latestSubmission.status = "Confirmed";
      } else {
        serviceRequest.paymentStatus = "Payment Pending";
        serviceRequest.paymentDueAt = new Date(
          reviewedAt.getTime() + settings.pendingPaymentHours * 60 * 60 * 1000
        );
        serviceRequest.paymentRejectedAt = reviewedAt;
        serviceRequest.paymentRejectedBy = req.admin.id;
        serviceRequest.paymentRejectionReason = reason;
        if (latestSubmission) {
          latestSubmission.status = "Rejected";
          latestSubmission.rejectionReason = reason;
        }
      }
      if (latestSubmission) {
        latestSubmission.reviewedAt = reviewedAt;
        latestSubmission.reviewedBy = req.admin.id;
      }
      serviceRequest = await serviceRequest.save({ session });
      await recordAuditChange({ req, session, recordType: 'service', before, after: serviceRequest, action: confirmed ? 'payment_approved' : 'payment_rejected', reason });
      await createPaymentDecisionNotification({
        customerId: serviceRequest.customerId || serviceRequest.user,
        recordId: serviceRequest._id,
        recordType: "service",
        code: serviceRequest.code || `SRV-${String(serviceRequest._id).slice(-6).toUpperCase()}`,
        confirmed,
        reason,
        session
      });
    });
    res.json({ success: true, serviceRequest });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error("[reviewServicePayment] error", error);
    res.status(500).json({ message: "Service payment could not be updated." });
  } finally {
    if (session) await session.endSession();
  }
};

const collectCashDeposit = async (req, res) => {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.status(400).json({ message: 'Invalid queue request.' });
  let booking;
  await mongoose.connection.transaction(async session => {
    booking = await ServiceRequest.findOne({
      _id: req.params.id, queueKey: { $exists: true }, paymentMethod: 'Cash', paymentStatus: 'Payment Pending',
      status: { $in: ['pending','assigned','confirmed','accepted'] }, paymentDueAt: { $gt: new Date() }
    }).session(session);
    if (!booking) throw Object.assign(new Error('No pending cash deposit for this service request.'), { status: 409 });
    const before = auditSnapshot(booking);
    booking.paymentStatus = 'Confirmed';
    booking.amountPaid = booking.downPaymentAmount;
    booking.paymentConfirmedBy = req.admin.id;
    booking.paymentConfirmedAt = new Date();
    await booking.save({ session });
    await recordAuditChange({ req, session, recordType: 'service', before, after: booking, action: 'payment_approved' });
    await createPaymentDecisionNotification({ customerId: booking.user, recordId: booking._id, recordType: 'service', code: booking.code, confirmed: true, session });
  });
  res.json({ serviceRequest: booking });
};

const markServicePaidAtShop = async (req, res) => {
  let session;
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid service request ID." });
    }
    session = await mongoose.startSession();
    let serviceRequest;
    await session.withTransaction(async () => {
      serviceRequest = await ServiceRequest.findOne(
        {
          _id: req.params.id,
          walkInId: { $exists: false },
          $nor: [{ paymentStatus: "Payment Pending", queueKey: { $exists: true } }],
          quoteCheckout: { $ne: "awaiting" },
          $or: [{status:{$ne:"completed"}},{quoteCheckout:"pay-at-shop"},{queueKey:{$exists:true},paymentStatus:'Confirmed',balanceDue:{$gt:0}}],
          paymentStatus: { $in: ["Payment Pending", "Confirmed"] },
          status: { $nin: ["declined", "cancelled"] }
        }
      ).session(session);
      if (!serviceRequest) {
        throw Object.assign(new Error("Only an active service request awaiting payment or balance collection can be marked paid at the shop."), { status: 409 });
      }
      serviceRequest.paymentStatus = "Paid at shop";
      if (!serviceRequest.queueKey) serviceRequest.paymentMethod = "Paid at shop";
      serviceRequest.amountPaid = getServicePaymentSummary(serviceRequest).totalAmount;
      serviceRequest.balanceDue = 0;
      serviceRequest.paymentConfirmedAt = new Date();
      serviceRequest.paymentConfirmedBy = req.admin.id;
      await serviceRequest.save({ session });
      if (serviceRequest.status === "completed") await syncCompletedServiceBusinessRecord(serviceRequest, session);
      await createPaymentDecisionNotification({
        customerId: serviceRequest.customerId || serviceRequest.user,
        recordId: serviceRequest._id,
        recordType: "service",
        code: serviceRequest.code || `SRV-${String(serviceRequest._id).slice(-6).toUpperCase()}`,
        confirmed: true,
        reason: "",
        session
      });
    });
    res.json({ success: true, serviceRequest });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error("[markServicePaidAtShop] error", error);
    res.status(500).json({ message: "Service payment could not be updated." });
  } finally {
    if (session) await session.endSession();
  }
};

// Admin assigns a mechanic to a job
const assignMechanic = async (req, res) => {
  let session;
  try {
    const { requestId, mechanicId } = req.body;
    if (!mongoose.Types.ObjectId.isValid(requestId) || !mongoose.Types.ObjectId.isValid(mechanicId)) {
      return res.status(400).json({ message: 'Choose a valid service request and mechanic.' });
    }
    const mechanic = await Mechanic.findOne({
      _id: mechanicId,
      isActive: true,
      availabilityStatus: { $nin: ['busy', 'on-leave'] },
    });
    if (!mechanic)
      return res.status(400).json({ message: "Mechanic is not available" });
    session = await mongoose.startSession();
    let serviceRequest;
    let changed = false;
    await session.withTransaction(async () => {
      changed = false;
      serviceRequest = await ServiceRequest.findById(requestId).session(session);
      if (!serviceRequest) throw Object.assign(new Error('Service request not found'), { status: 404 });
      if (serviceRequest.status !== 'pending') {
        // A repeated successful assignment is an idempotent no-op.
        if (serviceRequest.status === 'assigned' && String(serviceRequest.mechanic || serviceRequest.mechanicId) === String(mechanicId)) return;
        throw Object.assign(new Error('This service request can no longer be assigned.'), { status: 400 });
      }
      await checkAvailableMechanic(mechanicId, session);
      if (serviceRequest.scheduledDate) await validateScheduledMechanicAssignment(mechanic, serviceRequest, session);
      const before = auditSnapshot(serviceRequest);
      serviceRequest.mechanic = mechanicId;
      serviceRequest.mechanicId = mechanicId;
      serviceRequest.assignmentVersion = Number(serviceRequest.assignmentVersion || 0) + 1;
      serviceRequest.status = 'assigned';
      await serviceRequest.save({ session });
      changed = true;
      await recordAuditChange({ req, session, recordType: 'service', before, after: serviceRequest,
        action: (before.mechanic || before.mechanicId) && (before.mechanic || before.mechanicId) !== String(mechanicId) ? 'mechanic_reassigned' : 'mechanic_assigned' });
    });
    if (!changed) return res.status(200).json({ message: "Mechanic assigned", serviceRequest });
    try {
      const customer = await User.findById(serviceRequest.customerId || serviceRequest.user).select('firstName lastName name').lean();
      const customerName = [customer?.firstName, customer?.lastName].filter(Boolean).join(' ') || customer?.name || 'Customer';
      const serviceDate = serviceRequest.scheduledDate
        ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(serviceRequest.scheduledDate)
        : 'Service queue';
      await Notification.create({
        audience: 'mechanic',
        mechanicId,
        type: 'service_booking_assigned',
        message: `Service request assigned: ${serviceRequest.code || 'Service request'} · ${serviceRequest.serviceType}. ${serviceDate === 'Service queue' ? 'Service queue; date not confirmed' : `Legacy schedule: ${serviceDate}, time: ${serviceRequest.startTime || 'not set'}`}. Customer: ${customerName}. Labor-only: ${serviceRequest.partsSource === 'customer' ? 'Yes' : 'No'}.`,
        link: '/mechanic/jobs',
        recordId: serviceRequest._id,
        recordType: 'service'
      });
    } catch (notificationError) {
      console.error('[assignMechanic] mechanic notification failed', notificationError);
    }
    if (serviceRequest.quoteStatus === 'quote_requested') {
      try {
        await Notification.create({
          audience: 'mechanic',
          mechanicId,
          type: 'service_quote_requested',
          message: `New labor-only quote request: ${serviceRequest.serviceType}`,
          link: '/mechanic/jobs',
          recordId: serviceRequest._id,
          recordType: 'service'
        });
      } catch (notificationError) {
        console.error('[assignMechanic] quote notification failed', notificationError);
      }
    }

    res.status(200).json({
      message: "Mechanic assigned",
      serviceRequest,
    });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.status ? error.message : "Mechanic assignment could not be saved." });
  } finally {
    if (session) await session.endSession();
  }
};

const reassignMechanic = async (req, res) => {
  let session;
  try {
    const { requestId, mechanicId, assignmentVersion, reason = '' } = req.body || {};
    if (!mongoose.Types.ObjectId.isValid(requestId) || !mongoose.Types.ObjectId.isValid(mechanicId)) {
      return res.status(400).json({ message: 'Choose a valid service request and replacement mechanic.' });
    }
    if (!Number.isInteger(assignmentVersion) || assignmentVersion < 0) {
      return res.status(400).json({ message: 'Refresh the service request before reassigning it.' });
    }
    if (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 300) {
      return res.status(400).json({ message: 'Provide a reassignment reason between 3 and 300 characters.' });
    }
    session = await mongoose.startSession();
    let serviceRequest;
    let changed = false;
    await session.withTransaction(async () => {
      serviceRequest = await ServiceRequest.findById(requestId).session(session);
      if (!serviceRequest) throw Object.assign(new Error('Service request not found.'), { status: 404 });
      if (!['assigned', 'confirmed', 'accepted'].includes(serviceRequest.status)) {
        throw Object.assign(new Error('Only upcoming assigned requests can be reassigned.'), { status: 409 });
      }
      const currentMechanicId = serviceRequest.mechanic || serviceRequest.mechanicId;
      const currentVersion = Number(serviceRequest.assignmentVersion || 0);
      if (String(currentMechanicId) === String(mechanicId) && assignmentVersion === currentVersion) return;
      if (String(currentMechanicId) === String(mechanicId) && assignmentVersion + 1 === currentVersion) return;
      if (assignmentVersion !== currentVersion) {
        throw Object.assign(new Error('This assignment changed while you were reviewing it. Refresh and try again.'), { status: 409 });
      }
      if (!currentMechanicId) {
        throw Object.assign(new Error('The service request has no current mechanic assignment.'), { status: 409 });
      }
      const originalMechanic = await Mechanic.findById(currentMechanicId).session(session);
      if (!originalMechanic) throw Object.assign(new Error('The currently assigned mechanic could not be found.'), { status: 409 });
      const mechanic = await Mechanic.findOne({
        _id: mechanicId,
        isActive: true,
        availabilityStatus: { $nin: ['busy', 'on-leave'] }
      }).session(session);
      if (!mechanic) throw Object.assign(new Error('Replacement mechanic is not available.'), { status: 409 });
      await checkAvailableMechanic(mechanicId, session);
      await validateScheduledMechanicAssignment(mechanic, serviceRequest, session);

      const before = auditSnapshot(serviceRequest);
      if (['confirmed', 'needs-admin-attention'].includes(serviceRequest.workSchedule?.status)) {
        const adminId = req.admin?.id || req.user?.userId || req.user?.id;
        serviceRequest.workSchedule.mechanicId = mechanicId;
        serviceRequest.workSchedule.status = 'confirmed';
        serviceRequest.workSchedule.confirmedDate = serviceRequest.scheduledDate;
        serviceRequest.workSchedule.confirmedStartTime = serviceRequest.startTime;
        serviceRequest.workSchedule.confirmedEndTime = serviceRequest.endTime;
        serviceRequest.workSchedule.confirmedBy = adminId;
        serviceRequest.workSchedule.confirmedAt = new Date();
        serviceRequest.workSchedule.reviewReason = '';
        serviceRequest.workScheduleHistory.push({
          action: 'mechanic-reassigned',
          serviceRequestId: serviceRequest._id,
          serviceReference: serviceRequest.code || `SRV-${String(serviceRequest._id).slice(-6).toUpperCase()}`,
          mechanicId,
          actorId: adminId,
          actorRole: 'admin',
          adminId,
          proposedDate: serviceRequest.workSchedule.proposedDate,
          proposedStartTime: serviceRequest.workSchedule.proposedStartTime,
          confirmedDate: serviceRequest.workSchedule.confirmedDate,
          confirmedStartTime: serviceRequest.workSchedule.confirmedStartTime,
          previousDate: serviceRequest.scheduledDate,
          previousStartTime: serviceRequest.startTime,
          timestamp: new Date(),
          note: reason.trim()
        });
      }
      const nextAssignmentVersion = currentVersion + 1;
      const serviceReference = serviceRequest.code || `SRV-${String(serviceRequest._id).slice(-6).toUpperCase()}`;
      const scheduleLabel = serviceRequest.scheduledDate
        ? `${new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' }).format(serviceRequest.scheduledDate)} at ${serviceRequest.startTime || 'time to be confirmed'}`
        : 'Service queue';
      const newAssignmentDedupe = `service-reassignment:${serviceRequest._id}:${nextAssignmentVersion}`;
      serviceRequest.mechanic = mechanicId;
      serviceRequest.mechanicId = mechanicId;
      serviceRequest.assignmentVersion = nextAssignmentVersion;
      serviceRequest.attendance = { confirmationStatus: 'unconfirmed' };
      serviceRequest.statusHistory.push({
        status: serviceRequest.status,
        timestamp: new Date(),
        note: `Reassigned from ${originalMechanic.firstName} ${originalMechanic.lastName} to ${mechanic.firstName} ${mechanic.lastName}. ${reason.trim()}`
      });
      await serviceRequest.save({ session });
      await recordAuditChange({ req, session, recordType: 'service', before, after: serviceRequest, action: 'mechanic_reassigned', reason });
      const customerId = serviceRequest.customerId || serviceRequest.user || null;
      const scheduleText = serviceRequest.scheduledDate ? ` Scheduled ${scheduleLabel}.` : ' Your service remains in the queue.';
      await NotificationOutbox.create([
        {
          audience: 'mechanic',
          mechanicId: originalMechanic._id,
          type: 'service_assignment_removed',
          message: `Service ${serviceReference} is no longer assigned to you.`,
          link: '/mechanic/jobs',
          recordId: serviceRequest._id,
          dedupeKey: `${newAssignmentDedupe}:original-mechanic`
        },
        {
          audience: 'mechanic',
          mechanicId: mechanic._id,
          type: 'service_booking_assigned',
          message: `Service ${serviceReference} has been assigned to you.${scheduleText}`,
          link: `/mechanic/jobs?requestId=${serviceRequest._id}`,
          recordId: serviceRequest._id,
          dedupeKey: `${newAssignmentDedupe}:replacement-mechanic`
        },
        {
          audience: 'customer',
          customerId,
          type: 'service_assignment_changed',
          message: `The assigned mechanic for service ${serviceReference} has changed to ${mechanic.firstName} ${mechanic.lastName}.${scheduleText}`,
          link: `/customer/reservations/${serviceRequest._id}`,
          recordId: serviceRequest._id,
          dedupeKey: `${newAssignmentDedupe}:customer`
        }
      ], { session, ordered: true });
      changed = true;
    });
    try {
      await dispatchReassignmentNotificationOutbox();
    } catch (dispatchError) {
      console.error('[reassignMechanic] notification outbox dispatch failed; queued items remain retryable', dispatchError);
    }
    if (!changed) return res.json({ message: 'Request already has this mechanic.', serviceRequest });
    res.json({ message: 'Service request reassigned.', serviceRequest });
  } catch (error) {
    if (!error.status) console.error('[reassignMechanic] error', error);
    res.status(error.status || 500).json({ message: error.status ? error.message : 'Service request could not be reassigned.' });
  } finally {
    if (session) await session.endSession();
  }
};

const proposeServiceReschedule = async (req, res) => {
  try {
    const { scheduledDate, startTime } = req.body || {};
    const date = parseManilaDate(scheduledDate);
    if (!date || !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime || '')) {
      return res.status(400).json({ message: 'Provide a valid Manila date and 24-hour start time.' });
    }
    if (new Date(`${scheduledDate}T${startTime}:00+08:00`) <= new Date()) {
      return res.status(409).json({ message: 'The proposed schedule must be in the future.' });
    }
    const serviceRequest = await ServiceRequest.findById(req.params.id);
    if (!serviceRequest || !serviceRequest.scheduledDate || !['assigned', 'confirmed', 'accepted'].includes(serviceRequest.status)) {
      return res.status(409).json({ message: 'Only future scheduled assignments can be offered a new time.' });
    }
    const proposedAt = new Date();
    serviceRequest.scheduleChange = {
      status: 'pending', scheduledDate: date, startTime, proposedAt,
      proposedBy: req.admin?.id || req.user?.userId || req.user?.id, respondedAt: null
    };
    await serviceRequest.save();
    const dedupeKey = `service-reschedule:${serviceRequest._id}:${proposedAt.getTime()}`;
    await Notification.updateOne({ dedupeKey }, {
      $setOnInsert: {
        audience: 'customer',
        customerId: serviceRequest.customerId || serviceRequest.user,
        type: 'service_schedule_change',
        message: `A new time is proposed for ${serviceRequest.serviceType}: ${new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' }).format(date)} at ${startTime}. Accept or decline the change in your service request.`,
        link: `/customer/reservations/${serviceRequest._id}`,
        recordId: serviceRequest._id,
        recordType: 'service',
        dedupeKey
      }
    }, { upsert: true });
    res.json({ message: 'Reschedule offer sent for customer confirmation.', serviceRequest });
  } catch (error) {
    console.error('[proposeServiceReschedule] error', error);
    res.status(500).json({ message: 'Reschedule offer could not be sent.' });
  }
};

const getReplacementMechanics = async (req, res) => {
  try {
    const serviceRequest = await ServiceRequest.findById(req.params.id);
    if (!serviceRequest) return res.status(404).json({ message: 'Service request not found.' });
    if (!['assigned', 'confirmed', 'accepted'].includes(serviceRequest.status)) {
      return res.status(409).json({ message: 'Only upcoming assigned requests can be reassigned.' });
    }
    const currentMechanicId = serviceRequest.mechanic || serviceRequest.mechanicId;
    const mechanics = await Mechanic.find({
      _id: { $ne: currentMechanicId },
      isActive: true,
      availabilityStatus: { $nin: ['busy', 'on-leave'] }
    }).select('_id firstName lastName specialization availabilityStatus');
    const eligible = [];
    for (const mechanic of mechanics) {
      try {
        const hasActiveWork = await ServiceRequest.exists({
          status: 'in-progress',
          $or: [{ mechanic: mechanic._id }, { mechanicId: mechanic._id }]
        });
        if (hasActiveWork) continue;
        await validateScheduledMechanicAssignment(mechanic, serviceRequest);
        eligible.push({
          id: String(mechanic._id), firstName: mechanic.firstName, lastName: mechanic.lastName,
          specialization: mechanic.specialization, availabilityStatus: mechanic.availabilityStatus
        });
      } catch (error) {
        if (error.status !== 409) throw error;
      }
    }
    res.json({ mechanics: eligible });
  } catch (error) {
    console.error('[getReplacementMechanics] error', error);
    res.status(500).json({ message: 'Qualified replacement mechanics could not be loaded.' });
  }
};

// Get all service requests (admin)
const getAllServiceRequests = async (req, res) => {
  try {
    const shouldPaginate = req.query.page !== undefined || req.query.limit !== undefined;
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
    const filter = {};

    if (req.query.activeOnly === "true") {
      filter.status = { $in: ["pending", "assigned", "confirmed", "accepted", "in-progress"] };
    }

    if (req.query.reviewOnly === "true") {
      filter.$or = [
        { paymentStatus: "Payment Submitted" },
        { paymentStatus: "Payment Pending", paymentRejectionReason: { $exists: true, $ne: "" } }
      ];
    }

    if (req.query.partsSource === 'customer') {
      filter.$and = [...(filter.$and || []), { partsSource: 'customer' }];
    } else if (req.query.partsSource === 'shop') {
      filter.$and = [...(filter.$and || []), {
        $or: [{ partsSource: 'shop' }, { partsSource: { $exists: false } }, { partsSource: null }]
      }];
    }

    if (req.query.status) {
      const status = String(req.query.status);
      const statusFilter = status === "Payment Submitted"
        ? { paymentStatus: "Payment Submitted" }
        : status === "Payment Pending"
          ? { paymentStatus: "Payment Pending" }
          : status === "Confirmed"
              ? { paymentStatus: "Confirmed" }
              : status === "Paid at shop"
                ? { paymentStatus: "Paid at shop" }
              : { status };
      filter.$and = [...(filter.$and || []), statusFilter];
    }

    const search = String(req.query.search || "").trim();
    if (search) {
      const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const expression = new RegExp(escapedSearch, "i");
      const [matchingUsers, matchingMechanics] = await Promise.all([
        User.find({ $or: [{ firstName: expression }, { lastName: expression }, { email: expression }] }).distinct("_id"),
        Mechanic.find({ $or: [{ firstName: expression }, { lastName: expression }, { email: expression }] }).distinct("_id")
      ]);
      const searchFilter = {
        $or: [
          { code: expression },
          { serviceType: expression },
          { paymentReference: expression },
          { vehicle: expression },
          { user: { $in: matchingUsers } },
          { mechanic: { $in: matchingMechanics } },
          ...(mongoose.Types.ObjectId.isValid(search) ? [{ _id: search }] : [])
        ]
      };
      filter.$and = [...(filter.$and || []), searchFilter];
    }

    const [requests, totalRecords, totalAmountRows, paymentSubmittedCount] = await Promise.all([
      ServiceRequest.find(filter)
      .populate("user")
      .populate("mechanic")
      .sort({ paymentStatus: -1, createdAt: -1, _id: -1 })
      .skip(shouldPaginate ? (page - 1) * limit : 0)
      .limit(shouldPaginate ? limit : 0),
      shouldPaginate ? ServiceRequest.countDocuments(filter) : Promise.resolve(null),
      shouldPaginate
        ? ServiceRequest.aggregate([
          { $match: { $and: [filter, { status: 'completed' }] } },
          { $group: { _id: null, total: { $sum: "$estimatedPrice" } } }
        ])
        : Promise.resolve([]),
      shouldPaginate
        ? ServiceRequest.countDocuments({ paymentStatus: "Payment Submitted" })
        : Promise.resolve(null)
    ]);
    const response = { requests: requests.map((request) => {
      const value = request.toObject();
      value.paymentSubmissions = (value.paymentSubmissions || []).map((submission) => {
        const data = { ...submission };
        delete data.paymentProofPublicId;
        return data;
      });
      delete value.paymentProofPublicId;
      delete value.paymentProofFormat;
      delete value.paymentProofUrl;
      return value;
    }) };
    if (shouldPaginate) {
      response.pagination = {
        page,
        limit,
        totalRecords,
        totalPages: Math.max(1, Math.ceil(totalRecords / limit))
      };
      response.totalAmount = Number(totalAmountRows[0]?.total || 0);
      response.paymentSubmittedCount = paymentSubmittedCount;
    }
    res.status(200).json(response);
  } catch (error) {
    console.error("[getAllServiceRequests] error", error);
    res
      .status(500)
      .json({ message: "Failed to load service requests. Please try again." });
  }
};

const getAdminServiceRequestReceipts = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid service request ID.' });
    }
    const request = await ServiceRequest.findById(req.params.id)
      .select('paymentProofPublicId paymentProofFormat paymentSubmittedAt paymentSubmissions')
      .lean();
    if (!request) return res.status(404).json({ success: false, message: 'Service request not found.' });

    let submissions = (request.paymentSubmissions || []).map((submission) => ({
      ...submission,
      receiptUrl: getTemporaryReceiptUrl(submission.paymentProofPublicId, submission.format || 'jpg')
    }));
    if (!submissions.length && request.paymentProofPublicId) {
      submissions = [{
        submittedAt: request.paymentSubmittedAt,
        status: 'Payment Submitted',
        receiptUrl: getTemporaryReceiptUrl(request.paymentProofPublicId, request.paymentProofFormat || 'jpg')
      }];
    }
    res.json({ success: true, paymentSubmissions: submissions });
  } catch (error) {
    console.error('[getAdminServiceRequestReceipts] error', error);
    res.status(500).json({ success: false, message: 'Payment receipts could not be loaded.' });
  }
};

// Mechanic updates job status
const updateJobStatus = async (req, res) => {
  try {
    const { requestId, status } = req.body;
    const validStatuses = Object.values(serviceStatusTransitions).flat();
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ message: "Invalid status" });
    }
    const serviceRequest = await transitionServiceRequestStatus({
      requestId,
      mechanicId: req.user.userId,
      status
    });
    res.status(200).json({
      message: "Job status updated",
      serviceRequest,
    });
  } catch (error) {
    console.error("[updateJobStatus] error", error);
    if (error.status) return res.status(error.status).json({ message: error.message });
    res
      .status(500)
      .json({ message: "Failed to update job status. Please try again." });
  }
};

// Admin updates the booking status while monitoring the schedule.
const updateBookingStatus = async (req, res) => {
  let session;
  try {
    const { requestId, status, reason, refundDecision } = req.body || {};
    if (!mongoose.Types.ObjectId.isValid(requestId)) {
      return res.status(400).json({ message: "Invalid service request ID." });
    }
    if (status === "completed") {
      return res.status(400).json({ message: "Only the assigned mechanic can complete this service request." });
    }
    if (!Object.values(serviceAdminStatusTransitions).flat().includes(status)) {
      return res.status(400).json({ message: "Invalid booking status" });
    }

    session = await mongoose.startSession();
    let serviceRequest;
    await session.withTransaction(async () => {
      serviceRequest = await ServiceRequest.findById(requestId).session(session);
      if (!serviceRequest) throw Object.assign(new Error("Service request not found"), { status: 404 });
      if (serviceRequest.status === "completed") {
        throw Object.assign(new Error("A completed service request cannot be changed."), { status: 409 });
      }
      if (!serviceAdminStatusTransitions[serviceRequest.status]?.includes(status)) {
        throw Object.assign(new Error(`Cannot change status from ${serviceRequest.status} to ${status}`), { status: 400 });
      }
      if (status === "assigned" && !serviceRequest.mechanic) {
        throw Object.assign(new Error("Assign a mechanic before setting this request to Assigned."), { status: 400 });
      }
      if (status === "in-progress" && !PAID_SERVICE_STATUSES.includes(serviceRequest.paymentStatus)) {
        throw Object.assign(new Error("Payment is not confirmed yet."), { status: 409 });
      }
      const cancelReason = typeof reason === "string" ? reason.trim() : "";
      if (serviceRequest.status === "in-progress" && status === "cancelled"
        && (cancelReason.length < 3 || cancelReason.length > 300)) {
        throw Object.assign(new Error("Provide a cancellation reason between 3 and 300 characters."), { status: 400 });
      }
      const before = auditSnapshot(serviceRequest);
      const hasPaymentToResolve = hasServicePaymentToResolve(serviceRequest);
      if (["cancelled", "declined"].includes(status)
        && PAID_SERVICE_STATUSES.includes(serviceRequest.paymentStatus) && hasPaymentToResolve) {
        if (!["refunded", "forfeited"].includes(refundDecision)) {
          throw Object.assign(new Error("Choose whether the service payment was refunded or forfeited."), { status: 400 });
        }
        serviceRequest.refundDecision = refundDecision;
        serviceRequest.refundDecisionBy = req.admin?.id || req.user?.userId || req.user?.id;
        serviceRequest.refundDecisionAt = new Date();
      }
      if (["cancelled", "declined"].includes(status) && refundDecision && !hasPaymentToResolve) {
        throw Object.assign(new Error("Refund decisions only apply after a service payment has been confirmed."), { status: 400 });
      }
      const previousStatus = serviceRequest.status;
      const ownerId = serviceRequest.mechanicId || serviceRequest.mechanic;
      if (status === 'in-progress') await checkAvailableMechanic(ownerId, session, true);
      serviceRequest.status = status;
      if (cancelReason) serviceRequest.cancelReason = cancelReason;
      await serviceRequest.save({ session });
      if (previousStatus === 'in-progress' && status === 'cancelled') await releaseMechanic(ownerId, session);
      await recordAuditChange({ req, session, recordType: 'service', before, after: serviceRequest, action: ['cancelled', 'declined'].includes(status) ? 'service_cancelled' : 'service_status_changed', reason: cancelReason });
      if (["cancelled", "declined"].includes(status)) {
        await BusinessRecord.deleteOne({ recordType: "service", sourceId: serviceRequest._id }, { session });
      }
    });
    res.status(200).json({ message: "Service request status updated", serviceRequest });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error("[updateBookingStatus] error", error);
    res.status(500).json({ message: "Failed to update service request status. Please try again." });
  } finally {
    if (session) await session.endSession();
  }
};

const getMechanicQuoteRequests = async (req, res) => {
  try {
    const mechanicId = req.user?.userId;
    const requests = await ServiceRequest.find({
      quoteStatus: 'quote_requested',
      $or: [{ mechanic: mechanicId }, { mechanicId }]
    }).populate('user', 'firstName lastName email').sort({ createdAt: -1 });
    res.status(200).json({ requests });
  } catch (error) {
    console.error('[getMechanicQuoteRequests] error', error);
    res.status(500).json({ message: 'Quote requests could not be loaded.' });
  }
};

const submitMechanicQuote = async (req, res) => {
  const price = Number(req.body?.price);
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  if (typeof req.body?.price === "boolean" || Number(price.toFixed(2)) !== price || !Number.isFinite(price) || price <= 0 || price > 999999.99) {
    return res.status(400).json({ message: 'Quote price must be greater than zero.' });
  }
  if (!note || note.length > 1000) {
    return res.status(400).json({ message: 'Provide a quote note up to 1,000 characters.' });
  }

  const session = await mongoose.startSession();
  let request;
  try {
    await session.withTransaction(async () => {
      request = await ServiceRequest.findById(req.params.id).session(session);
      if (!request) throw Object.assign(new Error('Service request not found.'), { status: 404 });
      if (String(request.mechanic || request.mechanicId) !== String(req.user.userId)) {
        throw Object.assign(new Error('You can only quote requests assigned to you.'), { status: 403 });
      }
      if (request.quoteStatus !== 'quote_requested') {
        throw Object.assign(new Error('This quote request is no longer awaiting a quote.'), { status: 409 });
      }
      request.quoteStatus = 'quoted';
      request.quotedPrice = price;
      request.quoteNote = note;
      request.quotedAt = new Date();
      request.respondedAt = null;
      await request.save({ session });
      await Notification.create([{
        audience: 'customer',
        customerId: request.customerId || request.user,
        type: 'service_quote_ready',
        message: `Quote ready: ${request.serviceType} - PHP ${price.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}. Accept or reject.`,
        link: `/customer/reservations/${request._id}`,
        recordId: request._id,
        recordType: 'service'
      }], { session });
    });
    res.status(200).json({ message: 'Quote submitted.', serviceRequest: request });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error('[submitMechanicQuote] error', error);
    res.status(500).json({ message: 'Quote could not be submitted.' });
  } finally {
    await session.endSession();
  }
};

const checkoutQuote = async (req, res) => {
  const { amount } = req.body;
  const method = req.body.method === 'Cash at pickup' ? 'Cash' : req.body.method;
  if (!['GCash','Cash'].includes(method)) return res.status(400).json({ message:'Choose a payment method.' });
  const session = await mongoose.startSession();
  try {
    let booking;
    await session.withTransaction(async () => {
      booking = await ServiceRequest.findOne({ _id:req.params.id, user:req.user.userId }).session(session);
      if (!booking) throw Object.assign(new Error('Service request not found.'), { status:404 });
      if (booking.quoteStatus !== 'accepted' || amount !== booking.quotedPrice || amount !== booking.totalAmount ||
          !(amount > 0) || ['cancelled','declined'].includes(booking.status)) {
        throw Object.assign(new Error('The accepted quote is no longer available at this price.'), { status:409 });
      }
      if (booking.quoteCheckout !== 'awaiting') {
        if (['gcash','cash','pay-at-shop'].includes(booking.quoteCheckout) && booking.paymentMethod === method) return;
        throw Object.assign(new Error('Checkout is no longer pending.'), { status:409 });
      }
      const dateKey = booking.queueKey ? 'Service queue' : new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(booking.scheduledDate);
      if (!booking.queueKey && new Date(dateKey + 'T' + booking.startTime + ':00+08:00') <= new Date()) throw Object.assign(new Error('The scheduled time has passed.'), {status:409});
      if (!booking.queueKey) await serializeSlotBooking({ dateKey,startTime:booking.startTime,endTime:booking.endTime,session });
      const owner = await Mechanic.findOne({_id:booking.mechanicId, isActive:{$ne:false}, availabilityStatus:{$nin:['busy','on-leave']}}).session(session);
      const conflict = !booking.queueKey && await ServiceRequest.exists({_id:{$ne:booking._id}, $or:[{mechanic:booking.mechanicId},{mechanicId:booking.mechanicId}],
        scheduledDate:booking.scheduledDate,startTime:{$lt:booking.endTime},endTime:{$gt:booking.startTime},status:{$nin:['cancelled','declined']}}).session(session);
      if (!owner || conflict) throw Object.assign(new Error('The assigned mechanic is unavailable for this time.'), {status:409});
      await validateScheduledMechanicAssignment(owner, booking, session);
      booking.quoteCheckout = method === 'GCash' ? 'gcash' : booking.queueKey ? 'cash' : 'pay-at-shop';
      if (booking.quoteCheckout === 'pay-at-shop') {
        booking.downPaymentAmount = 0;
        booking.downPaymentPercent = 0;
        booking.balanceDue = amount;
        booking.paymentStatus = 'Payment Pending';
      }
      booking.paymentMethod = method;
      booking.status = booking.queueKey && booking.paymentStatus === 'Payment Pending' ? 'assigned' : 'confirmed';
      const settings = await ReservationSettings.getDefaults();
      booking.paymentDueAt = (booking.queueKey || method === 'GCash') && booking.downPaymentAmount > 0 ? new Date(Date.now()+settings.pendingPaymentHours*3600000) : null;
      booking.statusHistory.push({status:booking.status,timestamp:new Date(),note:'Customer completed service request quote checkout.'});
      await booking.save({session});
      await Notification.create([{audience:'admin',type:'service_quote_checkout',recordType:'service',recordId:booking._id,
        link:'/admin/transactions?type=services',message:[booking.serviceType,owner.firstName+' '+owner.lastName,'PHP '+amount.toFixed(2),dateKey,booking.startTime,method,booking.paymentStatus].join(' | ')}],{session});
    });
    res.json({serviceRequest:customerServiceRequestPayload(booking)});
  } catch (error) { res.status(error.status || 500).json({message:error.status ? error.message : 'Checkout could not be completed. Please retry.'}); }
  finally { await session.endSession(); }
};

const declineMechanicQuoteRequest = async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (reason.length < 3 || reason.length > 500) {
    return res.status(400).json({ message: 'Provide a decline reason between 3 and 500 characters.' });
  }
  const session = await mongoose.startSession();
  let request;
  try {
    await session.withTransaction(async () => {
      request = await ServiceRequest.findById(req.params.id).session(session);
      if (!request) throw Object.assign(new Error('Service request not found.'), { status: 404 });
      if (String(request.mechanic || request.mechanicId) !== String(req.user.userId)) {
        throw Object.assign(new Error('You can only update requests assigned to you.'), { status: 403 });
      }
      if (request.quoteStatus !== 'quote_requested') {
        throw Object.assign(new Error('This quote request is no longer awaiting a response.'), { status: 409 });
      }
      const now = new Date();
      request.quoteStatus = 'declined';
      request.status = 'declined';
      request.declineReason = reason;
      request.respondedAt = now;
      request.statusHistory.push({ status: 'declined', timestamp: now, note: 'Mechanic declined the quote request.' });
      await request.save({ session });
      await Notification.create([{
        audience: 'customer',
        customerId: request.customerId || request.user,
        type: 'service_quote_declined',
        message: `Your mechanic declined the quote request for ${request.serviceType}. ${reason}`,
        link: `/customer/reservations/${request._id}`,
        recordId: request._id,
        recordType: 'service'
      }], { session });
    });
    res.status(200).json({ message: 'Quote request declined.', serviceRequest: request });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error('[declineMechanicQuoteRequest] error', error);
    res.status(500).json({ message: 'Quote request could not be declined.' });
  } finally {
    await session.endSession();
  }
};

const respondToServiceQuote = async (req, res) => {
  const action = req.params.action || req.path.split('/').pop();
  if (!['accept', 'reject', 'cancel'].includes(action)) {
    return res.status(404).json({ message: 'Quote action not found.' });
  }
  const session = await mongoose.startSession();
  let request;
  try {
    await session.withTransaction(async () => {
      request = await ServiceRequest.findById(req.params.id).session(session);
      if (!request) throw Object.assign(new Error('Service request not found.'), { status: 404 });
      if (String(request.user) !== String(req.user.userId)
        && String(request.customerId) !== String(req.user.userId)) {
        throw Object.assign(new Error('Service request not found.'), { status: 404 });
      }
      const expectedStatus = action === 'cancel' ? 'quote_requested' : 'quoted';
      if (request.quoteStatus !== expectedStatus) {
        throw Object.assign(new Error('This quote is no longer available for a response.'), { status: 409 });
      }

      const now = new Date();
      request.respondedAt = now;
      if (action === 'accept') {
        const mechanicId = request.mechanicId || request.mechanic;
        if (!mechanicId) throw Object.assign(new Error('A mechanic must be assigned before accepting this quote.'), { status: 409 });
        const settings = await ReservationSettings.getDefaults();
        const payment = getServicePaymentSummary(calculateServicePayment(
          request.quotedPrice,
          settings.serviceDownPaymentPercent ?? settings.downPaymentPercent
        ));
        request.quoteStatus = 'accepted';
        request.quoteCheckout = 'awaiting';
        request.totalAmount = payment.totalAmount;
        request.estimatedPrice = payment.totalAmount;
        request.servicePriceTotal = 0;
        request.mechanicFeeTotal = payment.totalAmount;
        request.laborFee = payment.totalAmount;
        request.downPaymentPercent = payment.downPaymentPercent;
        request.downPaymentAmount = payment.downPaymentAmount;
        request.balanceDue = payment.balanceDue;
        request.amountPaid = 0;
        request.paymentStatus = payment.downPaymentAmount === 0 ? 'Confirmed' : 'Payment Pending';
        request.paymentMethod = payment.downPaymentAmount === 0 ? 'No upfront payment required' : '';
        request.paymentDueAt = payment.downPaymentAmount === 0
          ? null
          : new Date(now.getTime() + settings.pendingPaymentHours * 60 * 60 * 1000);
        await request.save({ session });
        await Notification.create([{
          audience: 'mechanic',
          mechanicId,
          type: 'service_quote_accepted',
          message: `Customer accepted your quote for ${request.serviceType}.`,
          link: '/mechanic/jobs',
          recordId: request._id,
          recordType: 'service'
        }], { session });
      } else {
        request.quoteStatus = action === 'reject' ? 'rejected' : 'cancelled';
        request.status = 'cancelled';
        request.cancelReason = action === 'reject' ? 'Customer rejected the quote.' : 'Customer cancelled before a quote was submitted.';
        request.statusHistory.push({ status: 'cancelled', timestamp: now, note: request.cancelReason });
        await request.save({ session });
        const mechanicId = request.mechanicId || request.mechanic;
        if (mechanicId) {
          await Notification.create([{
            audience: 'mechanic',
            mechanicId,
            type: action === 'reject' ? 'service_quote_rejected' : 'service_quote_cancelled',
            message: action === 'reject'
              ? `Customer rejected your quote for ${request.serviceType}.`
              : `Customer cancelled the quote request for ${request.serviceType}.`,
            link: '/mechanic/jobs',
            recordId: request._id,
            recordType: 'service'
          }], { session });
        }
      }
    });
    res.status(200).json({ message: `Quote ${action}ed.`, serviceRequest: request });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error('[respondToServiceQuote] error', error);
    res.status(500).json({ message: 'Quote response could not be saved.' });
  } finally {
    await session.endSession();
  }
};

// User gets their own service requests
const getUserServiceRequests = async (req, res) => {
  try {
    const userId = req.user.userId;
    const requests = await ServiceRequest.find({ $or: [{ user: userId }, { customerId: userId }] }).populate(
      "mechanic",
      "firstName lastName specialization",
    );
    res.status(200).json({ requests: requests.map(customerServiceRequestPayload) });
  } catch (error) {
    console.error("[getUserServiceRequests] error", error);
    res.status(500).json({
      message: "Failed to load your service requests. Please try again.",
    });
  }
};

const rateServiceRequest = async (req, res) => {
  const { id } = req.params;
  const rating = req.body?.rating;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(404).json({ message: 'Service request not found.' });
  }
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ message: 'Rating must be a whole number from 1 to 5.' });
  }
  if (req.body?.comment !== undefined && typeof req.body.comment !== 'string') {
    return res.status(400).json({ message: 'Rating comment must be text.' });
  }
  const comment = (req.body?.comment || '').trim();
  if (comment.length > 300) {
    return res.status(400).json({ message: 'Rating comment must be 300 characters or fewer.' });
  }

  const session = await mongoose.startSession();
  let updatedRequest;
  try {
    await session.withTransaction(async () => {
      const request = await ServiceRequest.findOne({
        _id: id,
        $or: [{ user: req.user.userId }, { customerId: req.user.userId }]
      }).session(session);
      if (!request) throw Object.assign(new Error('Service request not found.'), { status: 404 });
      if (request.status !== 'completed') {
        throw Object.assign(new Error('You can rate a mechanic only after the service is completed.'), { status: 400 });
      }
      if (request.mechanicRating != null) {
        throw Object.assign(new Error('You have already rated this service.'), { status: 400 });
      }
      const mechanicId = request.mechanicId || request.mechanic;
      if (!mechanicId) {
        throw Object.assign(new Error('This completed service has no assigned mechanic to rate.'), { status: 400 });
      }

      updatedRequest = await ServiceRequest.findOneAndUpdate({
        _id: id,
        status: 'completed',
        $and: [
          { $or: [{ user: req.user.userId }, { customerId: req.user.userId }] },
          { $or: [{ mechanicRating: { $exists: false } }, { mechanicRating: null }] }
        ]
      }, {
        $set: {
          mechanicRating: rating,
          mechanicRatingComment: comment,
          mechanicRatedAt: new Date()
        }
      }, { new: true, runValidators: true, session });
      if (!updatedRequest) {
        throw Object.assign(new Error('This service has already been rated.'), { status: 400 });
      }

      const [summary] = await ServiceRequest.aggregate([
        {
          $match: {
            status: 'completed',
            mechanicRating: { $gte: 1, $lte: 5 },
            $or: [{ mechanic: mechanicId }, { mechanicId }]
          }
        },
        { $group: { _id: null, average: { $avg: '$mechanicRating' }, count: { $sum: 1 } } }
      ]).session(session);
      if (!summary) throw new Error('Mechanic rating summary could not be calculated.');
      const averageRating = Math.round(summary.average * 10) / 10;
      const mechanic = await Mechanic.findByIdAndUpdate(mechanicId, {
        $set: { averageRating, ratingCount: summary.count }
      }, { new: true, session });
      if (!mechanic) throw Object.assign(new Error('Assigned mechanic could not be found.'), { status: 404 });

      await Notification.create([{
        audience: 'mechanic',
        mechanicId,
        type: 'mechanic_rating_received',
        message: `You received a new rating: ${rating}/5 stars.`,
        link: '/mechanic/profile#performance',
        recordId: updatedRequest._id,
        recordType: 'service'
      }], { session });
    });
    return res.status(200).json({
      message: 'Your rating was submitted.',
      serviceRequest: customerServiceRequestPayload(updatedRequest)
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error('[rateServiceRequest] error', error);
    return res.status(500).json({ message: 'Your rating could not be submitted. Please try again.' });
  } finally {
    await session.endSession();
  }
};

// Mechanic gets their assigned jobs
const getMechanicJobs = async (req, res) => {
  try {
    const mechanicId = req.user.userId;
    const jobs = await ServiceRequest.find({
      $or: [
        { mechanic: mechanicId },
        { mechanicId },
        { mechanic: null, mechanicId: null, status: "pending" },
      ],
      quoteStatus: { $nin: ['quote_requested', 'quoted', 'rejected', 'declined', 'cancelled'] }
    })
      .populate("user", "firstName lastName email")
      .sort({ createdAt: -1 });
    const formattedJobs = jobs.map((job) => {
      const request = job.toObject();
      request.customerName =
        `${request.user?.firstName || ""} ${request.user?.lastName || ""}`.trim() ||
        request.user?.email ||
        (request.walkInId ? 'Walk-in Guest' : 'Customer');
      return request;
    });
    res.status(200).json({
      jobs: formattedJobs.filter((job) => String(job.mechanic || job.mechanicId) === String(mechanicId)),
      availableJobs: formattedJobs.filter((job) => !job.mechanic && !job.mechanicId)
    });
  } catch (error) {
    console.error("[getMechanicJobs] error", error);
    res
      .status(500)
      .json({ message: "Failed to load your jobs. Please try again." });
  }
};

module.exports = {
  collectCashDeposit,
  submitServicePayment,
  reviewServicePayment,
  assignMechanic,
  reassignMechanic,
  proposeServiceReschedule,
  getReplacementMechanics,
  getAllServiceRequests,
  getAdminServiceRequestReceipts,
  markServicePaidAtShop,
  expireServiceBookings,
  updateJobStatus,
  getUserServiceRequests,
  rateServiceRequest,
  getMechanicJobs,
  getMechanicQuoteRequests,
  submitMechanicQuote,
  declineMechanicQuoteRequest,
  respondToServiceQuote,
  checkoutQuote,
  mechanicAcceptJob,
  updateBookingStatus,
  syncCompletedServiceBusinessRecord,
  transitionServiceRequestStatus,
};
