const mongoose = require('mongoose');
const MechanicSchedule = require('../models/mechanicSchedule');
const Mechanic = require('../models/mechanic');
const ServiceRequest = require('../models/serviceRequest');
const Notification = require('../models/notification');
const { formatManilaDate, getManilaDayRange, parseManilaDate } = require('../utils/manilaDate');
const { activeStatuses, getManilaAssignmentStart } = require('../utils/mechanicScheduling');
const { auditSnapshot, recordAuditChange } = require('../utils/adminAudit');

const dateOnly = (value) => parseManilaDate(value);
const actorIdFor = (req) => req.admin?.id || req.user?.userId || req.user?.id;

async function createAdminAlert({ dedupeKey, recordId, message, link = `/admin/service-requests?requestId=${recordId}`, session = null }) {
  try {
    await Notification.updateOne({ dedupeKey }, {
      $setOnInsert: {
        audience: 'admin', type: 'mechanic_schedule_attention', message, link,
        recordId, recordType: 'service', dedupeKey
      }
    }, { upsert: true, ...(session ? { session } : {}) });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
}

async function getMySchedule(req, res) {
  try {
    const today = getManilaDayRange(formatManilaDate(new Date()));
    const entries = await MechanicSchedule.find({
      mechanicId: req.user.userId,
      endDate: { $gte: today.start }
    }).sort({ startDate: 1, createdAt: -1 }).lean();
    res.json({ entries });
  } catch (error) {
    console.error('[getMySchedule] error', error);
    res.status(500).json({ message: 'Mechanic schedule could not be loaded.' });
  }
}

async function createScheduleEntry(req, res) {
  let session;
  try {
    const { startDate, endDate, returnToWorkDate, type, reason = '', notes = '' } = req.body || {};
    const start = dateOnly(startDate);
    const end = dateOnly(endDate || startDate);
    const returnDate = returnToWorkDate ? dateOnly(returnToWorkDate) : null;
    if (!start || !end || end < start || (returnToWorkDate && (!returnDate || returnDate < end))) {
      return res.status(400).json({ message: 'Enter valid Manila dates and a return date on or after the unavailable period.' });
    }
    if (!['leave', 'day-off', 'unavailable'].includes(type)) {
      return res.status(400).json({ message: 'Choose leave, day off, or unavailable.' });
    }
    if (typeof reason !== 'string' || reason.length > 500 || typeof notes !== 'string' || notes.length > 1000) {
      return res.status(400).json({ message: 'Reason or notes are too long.' });
    }
    const mechanicId = req.user.userId;
    let entry;
    let conflicts;
    const lastDay = getManilaDayRange(end);
    session = await mongoose.startSession();
    await session.withTransaction(async () => {
      const mechanic = await Mechanic.findOneAndUpdate(
        { _id: mechanicId, isActive: { $ne: false } },
        { $inc: { __v: 1 } },
        { new: true, session }
      );
      if (!mechanic) throw Object.assign(new Error('Mechanic account is unavailable.'), { status: 404 });
      [entry] = await MechanicSchedule.create([{
        mechanicId,
        startDate: start,
        endDate: end,
        returnToWorkDate: returnDate,
        type,
        reason: reason.trim(),
        notes: notes.trim(),
        status: 'pending',
        requestedBy: mechanicId,
        requestedByRole: 'mechanic',
        auditTrail: [{ action: 'submitted', actorId: mechanicId, actorRole: 'mechanic', note: reason.trim().slice(0, 300) }]
      }], { session });
      conflicts = await ServiceRequest.find({
        $or: [{ mechanic: mechanicId }, { mechanicId }],
        scheduledDate: { $gte: start, $lt: lastDay.end },
        status: { $in: activeStatuses }
      }).select('_id serviceType scheduledDate startTime').session(session);
    });
    await Promise.all(conflicts.map((request) => createAdminAlert({
      dedupeKey: `leave-conflict:${entry._id}:${request._id}`,
      recordId: request._id,
      message: `Schedule request ${entry._id} conflicts with ${request.serviceType} on ${formatManilaDate(request.scheduledDate)} at ${request.startTime || 'time not set'}. Review and reassign or contact the customer.`
    })));
    res.status(201).json({ entry, conflictingAssignments: conflicts.length });
  } catch (error) {
    console.error('[createScheduleEntry] error', error);
    res.status(error.status || 500).json({ message: error.status ? error.message : 'Schedule request could not be submitted.' });
  } finally {
    if (session) await session.endSession();
  }
}

async function listAdminSchedule(req, res) {
  try {
    const entries = await MechanicSchedule.find({})
      .populate('mechanicId', 'firstName lastName specialization availabilityStatus')
      .sort({ status: 1, startDate: 1, createdAt: -1 }).lean();
    res.json({ entries });
  } catch (error) {
    console.error('[listAdminSchedule] error', error);
    res.status(500).json({ message: 'Mechanic schedules could not be loaded.' });
  }
}

async function reviewScheduleEntry(req, res) {
  let session;
  try {
    const { status, note = '' } = req.body || {};
    if (!['approved', 'rejected'].includes(status) || typeof note !== 'string' || note.length > 300) {
      return res.status(400).json({ message: 'Choose approve or reject and provide a note under 300 characters.' });
    }
    session = await mongoose.startSession();
    let entry;
    await session.withTransaction(async () => {
      entry = await MechanicSchedule.findById(req.params.id).session(session);
      if (!entry) throw Object.assign(new Error('Schedule entry not found.'), { status: 404 });
      if (!['pending', 'approved'].includes(entry.status)) {
        throw Object.assign(new Error('This schedule entry has already been resolved.'), { status: 409 });
      }
      const actorId = actorIdFor(req);
      const changedToApproved = status === 'approved' && entry.status !== 'approved';
      entry.status = status;
      entry.reviewedBy = actorId;
      entry.reviewedAt = new Date();
      entry.auditTrail.push({ action: status, actorId, actorRole: 'admin', note: note.trim() });
      await entry.save({ session });

      if (changedToApproved) {
        const day = getManilaDayRange(entry.endDate);
        const assignments = await ServiceRequest.find({
          $or: [{ mechanic: entry.mechanicId }, { mechanicId: entry.mechanicId }],
          scheduledDate: { $gte: getManilaDayRange(entry.startDate).start, $lt: day.end },
          status: { $in: activeStatuses },
          'workSchedule.status': 'confirmed'
        }).session(session);
        for (const request of assignments) {
          const before = auditSnapshot(request);
          request.workSchedule.status = 'needs-admin-attention';
          request.workSchedule.reviewedBy = actorId;
          request.workSchedule.reviewedAt = entry.reviewedAt;
          request.workSchedule.reviewReason = 'The assigned mechanic has an approved schedule exception.';
          request.workScheduleHistory.push({
            action: 'schedule-invalidated',
            serviceRequestId: request._id,
            serviceReference: request.code || `SRV-${String(request._id).slice(-6).toUpperCase()}`,
            mechanicId: entry.mechanicId,
            actorId,
            actorRole: 'admin',
            adminId: actorId,
            proposedDate: request.workSchedule.proposedDate,
            proposedStartTime: request.workSchedule.proposedStartTime,
            confirmedDate: request.workSchedule.confirmedDate,
            confirmedStartTime: request.workSchedule.confirmedStartTime,
            previousDate: request.scheduledDate,
            previousStartTime: request.startTime,
            timestamp: entry.reviewedAt,
            note: 'Approved mechanic schedule exception conflicts with the confirmed work schedule.'
          });
          await request.save({ session });
          await recordAuditChange({
            req,
            session,
            recordType: 'service',
            before,
            after: request,
            action: 'work_schedule_invalidated',
            reason: 'Approved mechanic schedule exception conflicts with the confirmed work schedule.'
          });
        }
      }
    });
    res.json({ entry });
  } catch (error) {
    if (!error.status) console.error('[reviewScheduleEntry] error', error);
    res.status(error.status || 500).json({ message: error.status ? error.message : 'Schedule entry could not be reviewed.' });
  } finally {
    if (session) await session.endSession();
  }
}

async function overrideScheduleEntry(req, res) {
  try {
    const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
    if (note.length < 3 || note.length > 300) return res.status(400).json({ message: 'Provide an override reason between 3 and 300 characters.' });
    const entry = await MechanicSchedule.findById(req.params.id);
    if (!entry) return res.status(404).json({ message: 'Schedule entry not found.' });
    const actorId = actorIdFor(req);
    entry.status = 'overridden';
    entry.reviewedBy = actorId;
    entry.reviewedAt = new Date();
    entry.auditTrail.push({ action: 'admin_override', actorId, actorRole: 'admin', note });
    await entry.save();
    res.json({ entry });
  } catch (error) {
    console.error('[overrideScheduleEntry] error', error);
    res.status(500).json({ message: 'Schedule entry could not be overridden.' });
  }
}

async function updateAttendance(req, res) {
  try {
    const { action } = req.params;
    const request = await ServiceRequest.findById(req.params.id);
    if (!request) return res.status(404).json({ message: 'Service request not found.' });
    const mechanicId = request.mechanic || request.mechanicId;
    const isAdmin = req.user?.role === 'admin' || Boolean(req.admin);
    if (!isAdmin && String(mechanicId) !== String(req.user?.userId)) {
      return res.status(403).json({ message: 'You can only update attendance for your assigned service.' });
    }
    if (!['assigned', 'confirmed', 'accepted'].includes(request.status)) {
      return res.status(409).json({ message: 'Attendance is only available for an upcoming assigned service.' });
    }
    const now = new Date();
    if (action === 'unavailable' && !isAdmin) {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (reason.length < 3 || reason.length > 500) return res.status(400).json({ message: 'Provide an unavailability reason between 3 and 500 characters.' });
      request.attendance.confirmationStatus = 'reported-unavailable';
      request.attendance.unavailableReportedAt = now;
      request.attendance.unavailableReason = reason;
      await request.save();
      const date = formatManilaDate(request.scheduledDate || now);
      const day = dateOnly(date);
      await MechanicSchedule.findOneAndUpdate({ linkedRequestId: request._id }, {
        $setOnInsert: {
          mechanicId,
          startDate: day,
          endDate: day,
          type: 'sudden-unavailability',
          reason,
          status: 'approved',
          linkedRequestId: request._id,
          requestedBy: mechanicId,
          requestedByRole: 'mechanic',
          auditTrail: [{ action: 'reported', actorId: mechanicId, actorRole: 'mechanic', note: reason.slice(0, 300) }]
        }
      }, { upsert: true, new: true, setDefaultsOnInsert: true });
      await createAdminAlert({
        dedupeKey: `mechanic-unavailable:${request._id}`,
        recordId: request._id,
        message: `${request.serviceType} on ${request.scheduledDate ? formatManilaDate(request.scheduledDate) : 'the service queue'}: mechanic reported unavailable. ${reason} Reassign or contact the customer.`
      });
      return res.json({ serviceRequest: request });
    }
    if (action === 'check-in') {
      if (request.scheduledDate && formatManilaDate(request.scheduledDate) !== formatManilaDate(now)) {
        return res.status(409).json({ message: 'Check-in is available on the scheduled Manila calendar day.' });
      }
      if (request.scheduledDate) {
        const mechanic = await Mechanic.findById(mechanicId);
        const { validateScheduledMechanicAssignment } = require('../utils/mechanicScheduling');
        if (mechanic) await validateScheduledMechanicAssignment(mechanic, request);
      }
      request.attendance.checkedInAt = now;
      request.attendance.confirmationStatus = 'confirmed';
      request.attendance.confirmedAt ||= now;
    } else if (action === 'confirm' && !isAdmin) {
      if (request.attendance.confirmationStatus === 'reported-unavailable') {
        return res.status(409).json({ message: 'This assignment was reported unavailable. Ask an Admin to resolve it.' });
      }
      if (request.scheduledDate) {
        const mechanic = await Mechanic.findById(mechanicId);
        const { validateScheduledMechanicAssignment } = require('../utils/mechanicScheduling');
        if (mechanic) await validateScheduledMechanicAssignment(mechanic, request);
      }
      request.attendance.confirmationStatus = 'confirmed';
      request.attendance.confirmedAt ||= now;
    } else if (action === 'admin-confirm' && isAdmin) {
      request.attendance.confirmationStatus = 'confirmed';
      request.attendance.confirmedByAdminAt = now;
      request.attendance.confirmedByAdmin = actorIdFor(req);
      request.attendance.confirmedAt ||= now;
    } else {
      return res.status(400).json({ message: 'Unsupported attendance action.' });
    }
    await request.save();
    res.json({ serviceRequest: request });
  } catch (error) {
    console.error('[updateAttendance] error', error);
    res.status(500).json({ message: 'Attendance could not be updated.' });
  }
}

async function respondToScheduleChange(req, res) {
  const session = await mongoose.startSession();
  try {
    let request;
    await session.withTransaction(async () => {
      request = await ServiceRequest.findOne({ _id: req.params.id, user: req.user.userId }).session(session);
      if (!request) throw Object.assign(new Error('Service request not found.'), { status: 404 });
      if (request.scheduleChange?.status !== 'pending') throw Object.assign(new Error('There is no pending schedule change.'), { status: 409 });
      const accept = req.body?.accept === true;
      let before;
      if (accept) {
        before = auditSnapshot(request);
        const mechanicId = request.mechanic || request.mechanicId;
        const mechanic = await Mechanic.findOne({
          _id: mechanicId,
          isActive: { $ne: false },
          availabilityStatus: { $nin: ['busy', 'on-leave'] }
        }).session(session);
        if (!mechanic) throw Object.assign(new Error('Assigned mechanic is no longer available.'), { status: 409 });
        const replacement = {
          ...request.toObject(),
          scheduledDate: request.scheduleChange.scheduledDate,
          startTime: request.scheduleChange.startTime
        };
        if (new Date(`${formatManilaDate(replacement.scheduledDate)}T${replacement.startTime}:00+08:00`) <= new Date()) {
          throw Object.assign(new Error('The proposed schedule has already passed.'), { status: 409 });
        }
        const startMinutes = Number(replacement.startTime.slice(0, 2)) * 60 + Number(replacement.startTime.slice(3));
        const duration = Number(replacement.durationMinutes || 60);
        const endMinutes = startMinutes + duration;
        if (endMinutes > 24 * 60) throw Object.assign(new Error('The proposed service time exceeds the day.'), { status: 400 });
        replacement.endTime = `${String(Math.floor(endMinutes / 60)).padStart(2, '0')}:${String(endMinutes % 60).padStart(2, '0')}`;
        const { validateScheduledMechanicAssignment } = require('../utils/mechanicScheduling');
        await validateScheduledMechanicAssignment(mechanic, replacement, session);
        const previousDate = request.scheduledDate;
        const previousStartTime = request.startTime;
        request.scheduledDate = replacement.scheduledDate;
        request.startTime = replacement.startTime;
        request.endTime = replacement.endTime;
        request.assignmentVersion = Number(request.assignmentVersion || 0) + 1;
        request.attendance = { confirmationStatus: 'unconfirmed' };
        request.scheduleChange.status = 'accepted';
        const adminId = request.scheduleChange.proposedBy;
        request.workSchedule = {
          ...(request.workSchedule?.toObject?.() || request.workSchedule || {}),
          status: 'confirmed',
          mechanicId,
          confirmedDate: replacement.scheduledDate,
          confirmedStartTime: replacement.startTime,
          confirmedEndTime: replacement.endTime,
          confirmedBy: adminId || null,
          confirmedAt: new Date()
        };
        request.workScheduleHistory.push({
          action: 'customer-accepted-reschedule',
          serviceRequestId: request._id,
          serviceReference: request.code || `SRV-${String(request._id).slice(-6).toUpperCase()}`,
          mechanicId,
          actorId: adminId || mechanicId,
          actorRole: adminId ? 'admin' : 'mechanic',
          adminId: adminId || null,
          confirmedDate: replacement.scheduledDate,
          confirmedStartTime: replacement.startTime,
          previousDate,
          previousStartTime,
          timestamp: new Date(),
          note: 'Customer accepted the Admin-proposed schedule change.'
        });
        const reference = request.code || `SRV-${String(request._id).slice(-6).toUpperCase()}`;
        const dateLabel = `${formatManilaDate(replacement.scheduledDate)} at ${replacement.startTime}`;
        await Notification.create([
          {
            audience: 'customer',
            customerId: request.customerId || request.user,
            type: 'service_work_schedule_confirmed',
            message: `Schedule change confirmed for ${reference}: ${dateLabel}.`,
            link: `/customer/reservations/${request._id}`,
            recordId: request._id,
            recordType: 'service',
            dedupeKey: `service-reschedule-accepted:${request._id}:${request.scheduleChange.proposedAt?.getTime?.() || Date.now()}:customer`
          },
          {
            audience: 'mechanic',
            mechanicId,
            type: 'service_work_schedule_confirmed',
            message: `The customer accepted the revised work schedule for ${reference}: ${dateLabel}.`,
            link: `/mechanic/jobs?requestId=${request._id}`,
            recordId: request._id,
            recordType: 'service',
            dedupeKey: `service-reschedule-accepted:${request._id}:${request.scheduleChange.proposedAt?.getTime?.() || Date.now()}:mechanic`
          }
        ], { session, ordered: true });
      } else {
        request.scheduleChange.status = 'declined';
      }
      request.scheduleChange.respondedAt = new Date();
      await request.save({ session });
      if (accept) {
        await recordAuditChange({
          req,
          session,
          recordType: 'service',
          before,
          after: request,
          action: 'customer_accepted_reschedule'
        });
      }
    });
    res.json({ serviceRequest: request });
  } catch (error) {
    if (!error.status) console.error('[respondToScheduleChange] error', error);
    res.status(error.status || 500).json({ message: error.status ? error.message : 'Schedule response could not be saved.' });
  } finally {
    await session.endSession();
  }
}

async function processAttendanceAlerts(now = new Date()) {
  const leadHours = Math.max(1, Number(process.env.MECHANIC_CONFIRMATION_LEAD_HOURS) || 24);
  const configuredGraceMinutes = Number(process.env.MECHANIC_CHECKIN_GRACE_MINUTES);
  const graceMinutes = Number.isFinite(configuredGraceMinutes) ? Math.max(0, configuredGraceMinutes) : 15;
  const requests = await ServiceRequest.find({
    scheduledDate: { $ne: null },
    status: { $in: activeStatuses },
    $or: [{ mechanic: { $ne: null } }, { mechanicId: { $ne: null } }]
  }).select('_id mechanic mechanicId serviceType scheduledDate startTime attendance');
  for (const request of requests) {
    const mechanicId = request.mechanic || request.mechanicId;
    const start = getManilaAssignmentStart(request);
    if (!start) continue;
    const confirmationDue = new Date(start.getTime() - leadHours * 60 * 60 * 1000);
    const checkInDue = new Date(start.getTime() + graceMinutes * 60 * 1000);
    const attendance = request.attendance || {};
    const dateLabel = formatManilaDate(request.scheduledDate);
    if (!attendance.confirmedAt && now >= confirmationDue && !attendance.confirmationAlertedAt) {
      const timing = now < start ? 'upcoming' : 'scheduled';
      await createAdminAlert({
        dedupeKey: `assignment-unconfirmed:${request._id}`,
        recordId: request._id,
        message: `${request.serviceType} on ${dateLabel} at ${request.startTime || '09:00'} is an ${timing} assignment that was not confirmed. Contact the mechanic or reassign.`
      });
      await ServiceRequest.updateOne({ _id: request._id, 'attendance.confirmationAlertedAt': null }, {
        $set: { 'attendance.confirmationAlertedAt': now }
      });
    }
    if (!attendance.checkedInAt && now >= checkInDue && !attendance.checkInAlertedAt) {
      await createAdminAlert({
        dedupeKey: `assignment-checkin-missed:${request._id}`,
        recordId: request._id,
        message: `${request.serviceType} on ${dateLabel} at ${request.startTime || '09:00'} has no check-in. Needs Admin Attention; confirm attendance or reassign.`
      });
      await ServiceRequest.updateOne({ _id: request._id, 'attendance.checkInAlertedAt': null }, {
        $set: { 'attendance.checkInAlertedAt': now }
      });
    }
  }
}

module.exports = {
  createScheduleEntry,
  getMySchedule,
  listAdminSchedule,
  overrideScheduleEntry,
  createAdminAlert,
  processAttendanceAlerts,
  respondToScheduleChange,
  reviewScheduleEntry,
  updateAttendance
};