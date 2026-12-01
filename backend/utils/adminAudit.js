const { getManilaDateParts } = require('./revenue');
const { randomUUID } = require('crypto');
const AdminAudit = require('../models/adminAudit');
const fields = ['status', 'paymentStatus', 'mechanic', 'mechanicId', 'scheduledDate', 'assignmentVersion', 'amountPaid', 'balanceDue', 'totalPrice', 'refundDecision', 'completedAt', 'reviewVersion', 'confirmedZeroSales', 'createdAt', 'materialVersion', 'usedMaterials', 'workSchedule'];
function auditSnapshot(record) {
  return Object.fromEntries(fields.map(key => {
    const value = record?.[key];
    if (key === 'workSchedule' && value) {
      const schedule = value.toObject ? value.toObject() : value;
      return [key, JSON.stringify({
        status: schedule.status,
        mechanicId: schedule.mechanicId,
        proposedDate: schedule.proposedDate,
        proposedStartTime: schedule.proposedStartTime,
        proposedDurationMinutes: schedule.proposedDurationMinutes,
        confirmedDate: schedule.confirmedDate,
        confirmedStartTime: schedule.confirmedStartTime,
        confirmedEndTime: schedule.confirmedEndTime,
        confirmedBy: schedule.confirmedBy,
        confirmedAt: schedule.confirmedAt,
        reviewedBy: schedule.reviewedBy,
        reviewedAt: schedule.reviewedAt
      })];
    }
    return [key, value == null ? null : value instanceof Date ? value.toISOString()
      : Array.isArray(value) ? JSON.stringify(value.map(item => item?.toObject ? item.toObject() : item))
        : typeof value === 'object' ? String(value._id || value) : value];
  }));
}
function redactAuditReason(reason) {
  return String(reason || '')
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted]')
    .replace(/\b(password|token|secret|otp|api[-_ ]?key|authorization)\b["']?\s*[:=]\s*.*$/gim, '$1=[redacted]')
    .replace(/https?:\/\/\S+/gi, '[link redacted]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email redacted]')
    .replace(/(?:\+?\d[\d ()-]{8,}\d)/g, '[number redacted]')
    .trim().slice(0, 300);
}
function affectedRevenueMonths(recordType, before, after) {
  const eligible = { order: ['completed','Paid'], reservation: ['Completed'], service: ['completed'] }[recordType];
  if (!eligible) return [];
  const dateField = recordType === 'order' ? 'createdAt' : 'completedAt';
  return [...new Set([before,after].flatMap(record => {
    if (!eligible.includes(record?.status) || !record[dateField]) return [];
    const date = getManilaDateParts(record[dateField]);
    return date ? [date.dateLabel.slice(0,7)] : [];
  }))].sort();
}
async function recordAuditChange({ req, session, recordType, before, after, action, reason = '' }) {
  if (!session?.inTransaction()) throw new Error('Audit writes require the action transaction.');
  const current = auditSnapshot(after);
  const changes = Object.fromEntries(fields.filter(key => before[key] !== current[key]).map(key => [key, { from: before[key], to: current[key] }]));
  if (!Object.keys(changes).length) return;
  const actorId = req.admin?.id || req.user?.userId || req.user?.id;
  const actorRole = req.admin ? 'admin' : req.user?.role;
  await AdminAudit.create([{
    eventId: randomUUID(), actorId, actorRole, timestamp: new Date(),
    recordType, recordId: after._id, action, changes, revenueMonths: affectedRevenueMonths(recordType, before, after), reason: redactAuditReason(reason)
  }], { session });
}
module.exports = { auditSnapshot, recordAuditChange, redactAuditReason };
