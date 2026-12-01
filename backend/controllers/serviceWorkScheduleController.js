const mongoose = require('mongoose');
const Mechanic = require('../models/mechanic');
const Notification = require('../models/notification');
const ServiceRequest = require('../models/serviceRequest');
const ReservationSettings = require('../models/reservationSettings');
const { formatManilaDate, parseManilaDate } = require('../utils/manilaDate');
const { activeStatuses, validateScheduledMechanicAssignment } = require('../utils/mechanicScheduling');
const { auditSnapshot, recordAuditChange } = require('../utils/adminAudit');

const serviceLink = (requestId) => `/customer/reservations/${requestId}`;
const adminLink = (requestId) => `/admin/service-requests?requestId=${requestId}`;

function getActorId(req) {
  return req.admin?.id || req.user?.userId || req.user?.id;
}

function formatSchedule(date, time) {
  return `${formatManilaDate(date)} at ${time}`;
}

function getEndTime(startTime, durationMinutes) {
  const start = Number(startTime.slice(0, 2)) * 60 + Number(startTime.slice(3));
  const end = start + durationMinutes;
  if (end > 24 * 60) return null;
  return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
}

async function notifyOnce(notification, session) {
  try {
    await Notification.updateOne(
      { dedupeKey: notification.dedupeKey },
      { $setOnInsert: notification },
      { upsert: true, session }
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
}

function addScheduleHistory(request, {
  action, actorId, actorRole, mechanicId, adminId = null, note = '',
  previousDate = request.scheduledDate, previousStartTime = request.startTime
}) {
  request.workScheduleHistory.push({
    action,
    serviceRequestId: request._id,
    serviceReference: request.code || `SRV-${String(request._id).slice(-6).toUpperCase()}`,
    mechanicId,
    actorId,
    actorRole,
    adminId,
    proposedDate: request.workSchedule.proposedDate,
    proposedStartTime: request.workSchedule.proposedStartTime,
    confirmedDate: request.workSchedule.confirmedDate,
    confirmedStartTime: request.workSchedule.confirmedStartTime,
    previousDate,
    previousStartTime,
    timestamp: new Date(),
    note
  });
}

async function proposeWorkSchedule(req, res) {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return res.status(404).json({ message: 'Service request not found.' });
  }
  const { scheduledDate, startTime, notes = '' } = req.body || {};
  const date = parseManilaDate(scheduledDate);
  if (!date || !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime || '')
    || typeof notes !== 'string' || notes.length > 500) {
    return res.status(400).json({ message: 'Provide a valid Manila date, 24-hour start time, and notes under 500 characters.' });
  }
  if (new Date(`${scheduledDate}T${startTime}:00+08:00`) <= new Date()) {
    return res.status(409).json({ message: 'The proposed work schedule must be in the future.' });
  }

  let session;
  try {
    session = await mongoose.startSession();
    let updatedRequest;
    let duplicateProposal = false;
    let noticeKey;
    await session.withTransaction(async () => {
      const request = await ServiceRequest.findById(req.params.id).session(session);
      if (!request) throw Object.assign(new Error('Service request not found.'), { status: 404 });
      const assignedMechanicId = request.mechanic || request.mechanicId;
      if (String(assignedMechanicId) !== String(req.user.userId)) {
        throw Object.assign(new Error('Only the assigned mechanic may propose a work schedule.'), { status: 403 });
      }
      if (!['assigned', 'confirmed', 'accepted'].includes(request.status)) {
        throw Object.assign(new Error('A work schedule can only be proposed for an upcoming assigned service.'), { status: 409 });
      }
      const mechanic = await Mechanic.findOneAndUpdate(
        { _id: assignedMechanicId, isActive: { $ne: false }, availabilityStatus: { $ne: 'on-leave' } },
        { $inc: { __v: 1 } },
        { new: true, session }
      );
      if (!mechanic) throw Object.assign(new Error('Mechanic account is unavailable or on leave.'), { status: 409 });

      const durationMinutes = Number(request.durationMinutes || 60);
      const endTime = getEndTime(startTime, durationMinutes);
      if (!endTime) throw Object.assign(new Error('The proposed work duration must finish on the same Manila calendar day.'), { status: 400 });
      const settings = await ReservationSettings.getDefaults();
      if (startTime < settings.openTime || endTime > settings.closeTime) {
        throw Object.assign(new Error(`Propose a work time within shop hours (${settings.openTime}–${settings.closeTime}).`), { status: 409 });
      }
      const candidate = {
        ...request.toObject(),
        scheduledDate: date,
        startTime,
        endTime,
        durationMinutes
      };
      await validateScheduledMechanicAssignment(mechanic, candidate, session);

      const previous = request.workSchedule || {};
      if (previous.status === 'pending-review'
        && formatManilaDate(previous.proposedDate) === scheduledDate
        && previous.proposedStartTime === startTime
        && previous.proposedNotes === notes.trim()) {
        duplicateProposal = true;
        updatedRequest = request;
        return;
      }

      const before = auditSnapshot(request);
      const proposedAt = new Date();
      request.workSchedule = {
        ...previous.toObject?.() || previous,
        status: 'pending-review',
        mechanicId: assignedMechanicId,
        proposedDate: date,
        proposedStartTime: startTime,
        proposedDurationMinutes: durationMinutes,
        proposedNotes: notes.trim(),
        proposedAt,
        reviewedBy: null,
        reviewedAt: null,
        reviewReason: ''
      };
      addScheduleHistory(request, {
        action: 'proposed',
        actorId: req.user.userId,
        actorRole: 'mechanic',
        mechanicId: assignedMechanicId,
        note: notes.trim().slice(0, 300)
      });
      await request.save({ session });
      await recordAuditChange({
        req,
        session,
        recordType: 'service',
        before,
        after: request,
        action: 'work_schedule_proposed',
        reason: notes.trim()
      });
      noticeKey = `work-schedule-proposed:${request._id}:${proposedAt.getTime()}:${request.workScheduleHistory.length}`;
      const reference = request.code || `SRV-${String(request._id).slice(-6).toUpperCase()}`;
      await notifyOnce({
        audience: 'admin',
        type: 'service_work_schedule_review',
        message: `${reference} · ${request.serviceType}: proposed work schedule ${formatSchedule(date, startTime)} needs review.`,
        link: adminLink(request._id),
        recordId: request._id,
        recordType: 'service',
        dedupeKey: noticeKey
      }, session);
      updatedRequest = request;
    });
    res.status(200).json({ serviceRequest: updatedRequest, duplicateProposal });
  } catch (error) {
    if (!error.status) console.error('[proposeWorkSchedule] error', error);
    res.status(error.status || 500).json({ message: error.status ? error.message : 'Work schedule could not be proposed.' });
  } finally {
    if (session) await session.endSession();
  }
}

async function reviewWorkSchedule(req, res) {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return res.status(404).json({ message: 'Service request not found.' });
  }
  const { action, reason = '' } = req.body || {};
  if (!['confirm', 'reject', 'request-changes'].includes(action)
    || typeof reason !== 'string' || reason.length > 300
    || (action !== 'confirm' && reason.trim().length < 3)) {
    return res.status(400).json({ message: 'Choose confirm, reject, or request-changes; include a reason for rejection or changes.' });
  }

  let session;
  try {
    session = await mongoose.startSession();
    let updatedRequest;
    await session.withTransaction(async () => {
      const request = await ServiceRequest.findById(req.params.id).session(session);
      if (!request) throw Object.assign(new Error('Service request not found.'), { status: 404 });
      if (request.workSchedule?.status !== 'pending-review') {
        throw Object.assign(new Error('There is no pending work schedule to review.'), { status: 409 });
      }
      const mechanicId = request.mechanic || request.mechanicId;
      if (!mechanicId || String(request.workSchedule.mechanicId) !== String(mechanicId)) {
        throw Object.assign(new Error('The mechanic assignment changed. Review the current assignment before scheduling.'), { status: 409 });
      }
      if (!activeStatuses.includes(request.status)) {
        throw Object.assign(new Error('This service is no longer eligible for schedule review.'), { status: 409 });
      }
      const before = auditSnapshot(request);
      const adminId = getActorId(req);
      const proposedDate = request.workSchedule.proposedDate;
      const proposedTime = request.workSchedule.proposedStartTime;
      const reference = request.code || `SRV-${String(request._id).slice(-6).toUpperCase()}`;
      let mechanic;
      if (action === 'confirm') {
        mechanic = await Mechanic.findOneAndUpdate(
          { _id: mechanicId, isActive: { $ne: false }, availabilityStatus: { $ne: 'on-leave' } },
          { $inc: { __v: 1 } },
          { new: true, session }
        );
        if (!mechanic) throw Object.assign(new Error('Assigned mechanic is unavailable or on leave.'), { status: 409 });
      } else {
        mechanic = await Mechanic.findById(mechanicId).session(session);
        if (!mechanic) throw Object.assign(new Error('Assigned mechanic could not be found.'), { status: 409 });
      }

      if (action === 'confirm') {
        if (new Date(`${formatManilaDate(proposedDate)}T${proposedTime}:00+08:00`) <= new Date()) {
          throw Object.assign(new Error('The proposed work schedule has passed. Ask the mechanic for a new proposal.'), { status: 409 });
        }
        const durationMinutes = Number(request.workSchedule.proposedDurationMinutes || request.durationMinutes || 60);
        const endTime = getEndTime(proposedTime, durationMinutes);
        if (!endTime) throw Object.assign(new Error('The proposed work duration must finish on the same Manila calendar day.'), { status: 409 });
        const settings = await ReservationSettings.getDefaults();
        if (proposedTime < settings.openTime || endTime > settings.closeTime) {
          throw Object.assign(new Error(`The proposed work time is outside shop hours (${settings.openTime}–${settings.closeTime}).`), { status: 409 });
        }
        const candidate = {
          ...request.toObject(),
          scheduledDate: proposedDate,
          startTime: proposedTime,
          endTime,
          durationMinutes
        };
        await validateScheduledMechanicAssignment(mechanic, candidate, session);

        const previousDate = request.scheduledDate;
        const previousStartTime = request.startTime;
        request.scheduledDate = proposedDate;
        request.startTime = proposedTime;
        request.endTime = endTime;
        request.durationMinutes = durationMinutes;
        request.workSchedule.status = 'confirmed';
        request.workSchedule.confirmedDate = proposedDate;
        request.workSchedule.confirmedStartTime = proposedTime;
        request.workSchedule.confirmedEndTime = endTime;
        request.workSchedule.mechanicId = mechanicId;
        request.workSchedule.confirmedBy = adminId;
        request.workSchedule.confirmedAt = new Date();
        request.attendance = { confirmationStatus: 'unconfirmed' };
        request.workSchedule.reviewedBy = adminId;
        request.workSchedule.reviewedAt = request.workSchedule.confirmedAt;
        request.workSchedule.reviewReason = '';
        addScheduleHistory(request, {
          action: 'confirmed',
          actorId: adminId,
          actorRole: 'admin',
          mechanicId,
          adminId,
          previousDate,
          previousStartTime,
          note: previousDate ? `Previous schedule: ${formatSchedule(previousDate, previousStartTime || 'time not set')}` : ''
        });
        await request.save({ session });

        const customerId = request.customerId || request.user;
        await notifyOnce({
          audience: 'customer',
          customerId,
          type: 'service_work_schedule_confirmed',
          message: `Work schedule confirmed for ${reference}: ${formatSchedule(proposedDate, proposedTime)} with ${mechanic.firstName} ${mechanic.lastName}. This is the confirmed internal work schedule for your service request.`,
          link: serviceLink(request._id),
          recordId: request._id,
          recordType: 'service',
          dedupeKey: `work-schedule-confirmed:${request._id}:${request.workSchedule.confirmedAt.getTime()}:customer`
        }, session);
        await notifyOnce({
          audience: 'mechanic',
          mechanicId,
          type: 'service_work_schedule_confirmed',
          message: `Admin confirmed your proposed work schedule for ${reference}: ${formatSchedule(proposedDate, proposedTime)}.`,
          link: `/mechanic/jobs?requestId=${request._id}`,
          recordId: request._id,
          recordType: 'service',
          dedupeKey: `work-schedule-confirmed:${request._id}:${request.workSchedule.confirmedAt.getTime()}:mechanic`
        }, session);
      } else {
        request.workSchedule.status = action === 'reject' ? 'rejected' : 'changes-requested';
        request.workSchedule.reviewedBy = adminId;
        request.workSchedule.reviewedAt = new Date();
        request.workSchedule.reviewReason = reason.trim();
        addScheduleHistory(request, {
          action: action === 'reject' ? 'rejected' : 'changes-requested',
          actorId: adminId,
          actorRole: 'admin',
          mechanicId,
          adminId,
          note: reason.trim()
        });
        await request.save({ session });
        await notifyOnce({
          audience: 'mechanic',
          mechanicId,
          type: action === 'reject' ? 'service_work_schedule_rejected' : 'service_work_schedule_changes_requested',
          message: `${reference}: Admin ${action === 'reject' ? 'rejected' : 'requested changes to'} your proposed work schedule. ${reason.trim()} Please submit another proposal.`,
          link: `/mechanic/jobs?requestId=${request._id}`,
          recordId: request._id,
          recordType: 'service',
          dedupeKey: `work-schedule-${action}:${request._id}:${request.workSchedule.reviewedAt.getTime()}`
        }, session);
      }
      await recordAuditChange({
        req,
        session,
        recordType: 'service',
        before,
        after: request,
        action: action === 'confirm' ? 'work_schedule_confirmed' : `work_schedule_${action.replace('-', '_')}`,
        reason: action === 'confirm' ? '' : reason.trim()
      });
      updatedRequest = request;
    });
    res.json({ serviceRequest: updatedRequest });
  } catch (error) {
    if (!error.status) console.error('[reviewWorkSchedule] error', error);
    res.status(error.status || 500).json({ message: error.status ? error.message : 'Work schedule review could not be saved.' });
  } finally {
    if (session) await session.endSession();
  }
}

module.exports = { proposeWorkSchedule, reviewWorkSchedule };
