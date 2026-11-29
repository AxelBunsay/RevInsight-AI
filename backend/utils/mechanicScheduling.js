const ServiceRequest = require('../models/serviceRequest');
const MechanicSchedule = require('../models/mechanicSchedule');
const ReservationSettings = require('../models/reservationSettings');
const { formatManilaDate, getManilaDayRange } = require('./manilaDate');

const activeStatuses = ['pending', 'assigned', 'confirmed', 'accepted', 'in-progress'];

function serviceRequiresSpecialization(serviceRequest) {
  const serviceDetails = [serviceRequest.serviceCategory, serviceRequest.serviceType, serviceRequest.description]
    .filter(Boolean).join(' ').toLowerCase();
  const matches = {
    engine: /\bengine\b/,
    transmission: /\btransmission\b/,
    electrical: /\belectrical\b/,
    suspension: /\bsuspension\b/,
    brakes: /\bbrakes?\b/
  };
  return Object.entries(matches).find(([, pattern]) => pattern.test(serviceDetails))?.[0] || null;
}

async function validateScheduledMechanicAssignment(mechanic, serviceRequest, session) {
  if (!serviceRequest.scheduledDate) return;
  const day = getManilaDayRange(serviceRequest.scheduledDate);
  if (!day) throw Object.assign(new Error('Scheduled date is invalid.'), { status: 400 });

  const requiredSpecialization = serviceRequiresSpecialization(serviceRequest);
  if (requiredSpecialization && !['general', requiredSpecialization].includes(mechanic.specialization)) {
    throw Object.assign(new Error('Mechanic does not have the required service specialization.'), { status: 409 });
  }

  let scheduleQuery = MechanicSchedule.exists({
    mechanicId: mechanic._id,
    startDate: { $lt: day.end },
    endDate: { $gte: day.start },
    status: { $in: ['pending', 'approved'] }
  });
  if (session) scheduleQuery = scheduleQuery.session(session);
  if (await scheduleQuery) {
    throw Object.assign(new Error('Mechanic has a schedule exception on this date.'), { status: 409 });
  }

  const sameMechanicQuery = ServiceRequest.find({
    _id: { $ne: serviceRequest._id },
    $or: [{ mechanic: mechanic._id }, { mechanicId: mechanic._id }],
    scheduledDate: { $gte: day.start, $lt: day.end },
    status: { $in: activeStatuses }
  }).select('startTime endTime');
  if (session) sameMechanicQuery.session(session);
  const sameDayAssignments = await sameMechanicQuery.lean();
  if (!serviceRequest.startTime || !serviceRequest.endTime) {
    if (sameDayAssignments.length) {
      throw Object.assign(new Error('Mechanic already has an assignment on this date.'), { status: 409 });
    }
  } else if (sameDayAssignments.some((assignment) => !assignment.startTime || !assignment.endTime
    || (assignment.startTime < serviceRequest.endTime && assignment.endTime > serviceRequest.startTime))) {
    throw Object.assign(new Error('Mechanic has a conflicting assignment at this time.'), { status: 409 });
  }

  const settings = await ReservationSettings.getDefaults();
  let capacityQuery = ServiceRequest.countDocuments({
    _id: { $ne: serviceRequest._id },
    scheduledDate: { $gte: day.start, $lt: day.end },
    status: { $in: activeStatuses },
    ...(serviceRequest.startTime && serviceRequest.endTime ? {
      startTime: { $lt: serviceRequest.endTime },
      endTime: { $gt: serviceRequest.startTime }
    } : {})
  });
  if (session) capacityQuery = capacityQuery.session(session);
  const activeInSlot = await capacityQuery;
  if (activeInSlot >= Number(settings.slotCapacity || 1)) {
    throw Object.assign(new Error('This service time has reached its booking capacity.'), { status: 409 });
  }
}

function getManilaAssignmentStart(serviceRequest, fallbackTime = '09:00') {
  const date = formatManilaDate(serviceRequest.scheduledDate);
  if (!date) return null;
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(serviceRequest.startTime || '')
    ? serviceRequest.startTime
    : fallbackTime;
  return new Date(`${date}T${time}:00+08:00`);
}

module.exports = { activeStatuses, getManilaAssignmentStart, validateScheduledMechanicAssignment };