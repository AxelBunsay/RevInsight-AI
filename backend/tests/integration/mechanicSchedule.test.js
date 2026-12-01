import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import supertest from 'supertest';

const require = createRequire(import.meta.url);
const {
  app,
  BusinessRecord,
  InventoryMovement,
  Mechanic,
  MechanicSchedule,
  Notification,
  NotificationOutbox,
  Product,
  ServiceRequest,
  User,
  startReplicaSet,
  stopReplicaSet,
  clearCollections,
  createFixtures,
  signCustomer,
  signMechanic,
  signAdmin
} = require('./helpers');
const { parseManilaDate } = require('../../utils/manilaDate');
const { processAttendanceAlerts } = require('../../controllers/mechanicScheduleController');
const { dispatchReassignmentNotificationOutbox } = require('../../utils/reassignmentNotificationOutbox');
const serviceRequestController = require('../../controllers/serviceRequestController');
const AdminAudit = require('../../models/adminAudit');

const api = supertest(app);
let fixtures;
let mechanicToken;
let customerToken;
let adminToken;

function dateOffset(days) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  const target = new Date(`${today}T00:00:00+08:00`);
  target.setTime(target.getTime() + days * 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(target);
}

async function createMechanic(username) {
  return Mechanic.create({
    username,
    email: `${username}@example.com`,
    password: 'MechanicPass1',
    firstName: username,
    lastName: 'Mechanic',
    phoneNumber: '09201234567',
    specialization: 'general',
    yearsOfExperience: 4,
    createdBy: fixtures.admin._id
  });
}

async function createAssignedRequest(mechanic, options = {}) {
  const date = options.date || dateOffset(4);
  const startTime = options.startTime || '10:00';
  const [hours, minutes] = startTime.split(':').map(Number);
  const endMinutes = hours * 60 + minutes + 60;
  const endTime = options.endTime || `${String(Math.floor(endMinutes / 60)).padStart(2, '0')}:${String(endMinutes % 60).padStart(2, '0')}`;
  return ServiceRequest.create({
    user: fixtures.customer._id,
    customerId: fixtures.customer._id,
    serviceId: fixtures.service._id,
    mechanic: mechanic._id,
    mechanicId: mechanic._id,
    serviceType: options.serviceType || 'Tune-up',
    description: 'Scheduled mechanic service',
    status: options.status || 'assigned',
    paymentStatus: 'Confirmed',
    estimatedPrice: 1250,
    scheduledDate: parseManilaDate(date),
    startTime,
    endTime,
    durationMinutes: 60
  });
}

describe('mechanic schedule, attendance, and reassignment', () => {
  beforeAll(async () => {
    await startReplicaSet();
    await Promise.all([Notification.init(), NotificationOutbox.init(), AdminAudit.init()]);
  });
  afterAll(async () => stopReplicaSet());

  beforeEach(async () => {
    await clearCollections();
    fixtures = await createFixtures();
    mechanicToken = signMechanic(fixtures.mechanic);
    customerToken = signCustomer(fixtures.customer);
    adminToken = signAdmin(fixtures.admin);
    process.env.MECHANIC_CONFIRMATION_LEAD_HOURS = '24';
    process.env.MECHANIC_CHECKIN_GRACE_MINUTES = '15';
  });

  it('lets the assigned mechanic propose an idempotent work schedule and alerts Admin without changing financial records', async () => {
    const request = await createAssignedRequest(fixtures.mechanic);
    request.quoteStatus = 'accepted';
    request.quotedPrice = 1180;
    request.amountPaid = 375;
    request.downPaymentAmount = 375;
    request.balanceDue = 805;
    await request.save();
    const productBefore = await Product.findById(fixtures.product._id).lean();
    const inventoryMovementCount = await InventoryMovement.countDocuments();
    const proposedDate = dateOffset(6);
    const body = { scheduledDate: proposedDate, startTime: '12:00', notes: 'Parts ready' };
    const propose = () => api.post(`/api/service-requests/${request._id}/work-schedule/propose`)
      .set('Authorization', `Bearer ${mechanicToken}`).send(body);

    await propose().expect(200);
    const repeated = await propose().expect(200);
    expect(repeated.body.duplicateProposal).toBe(true);
    const updated = await ServiceRequest.findById(request._id);
    expect(updated.workSchedule).toMatchObject({
      status: 'pending-review',
      proposedStartTime: '12:00',
      proposedNotes: 'Parts ready'
    });
    expect(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(updated.workSchedule.proposedDate)).toBe(proposedDate);
    expect(updated.scheduledDate.getTime()).toBe(request.scheduledDate.getTime());
    expect(updated.paymentStatus).toBe(request.paymentStatus);
    expect(updated.estimatedPrice).toBe(request.estimatedPrice);
    expect(updated.quotedPrice).toBe(1180);
    expect(updated.amountPaid).toBe(375);
    expect(updated.balanceDue).toBe(805);
    expect(updated.status).toBe(request.status);
    expect(await BusinessRecord.countDocuments({ recordType: 'service', sourceId: request._id })).toBe(0);
    expect(await InventoryMovement.countDocuments()).toBe(inventoryMovementCount);
    expect(await Product.findById(fixtures.product._id).lean()).toMatchObject({
      quantity: productBefore.quantity,
      reservedQty: productBefore.reservedQty
    });
    expect(await Notification.countDocuments({ audience: 'admin', recordId: request._id, type: 'service_work_schedule_review' })).toBe(1);
    const adminNotice = await Notification.findOne({ audience: 'admin', recordId: request._id });
    expect(adminNotice.link).toBe(`/admin/service-requests?requestId=${request._id}`);
    expect(adminNotice.message).toContain(`${proposedDate} at 12:00`);
    expect(updated.workScheduleHistory).toHaveLength(1);
    expect(updated.workScheduleHistory[0].serviceReference).toBe(request.code || `SRV-${String(request._id).slice(-6).toUpperCase()}`);
    const proposalAudit = await AdminAudit.findOne({ recordType: 'service', recordId: request._id, action: 'work_schedule_proposed' });
    expect(proposalAudit).toMatchObject({ actorRole: 'mechanic', changes: { workSchedule: { from: expect.any(String), to: expect.any(String) } } });
    const adminBell = await api.get('/api/admin/notifications').set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect(adminBell.body.notifications.some((item) => item._id === String(adminNotice._id))).toBe(true);
  });

  it('does not let a different mechanic propose a schedule for the assigned service', async () => {
    const request = await createAssignedRequest(fixtures.mechanic);
    const otherMechanic = await createMechanic('notassigned');
    await api.post(`/api/service-requests/${request._id}/work-schedule/propose`)
      .set('Authorization', `Bearer ${signMechanic(otherMechanic)}`)
      .send({ scheduledDate: dateOffset(5), startTime: '12:00' })
      .expect(403);
    expect((await ServiceRequest.findById(request._id)).workSchedule.status).toBe('not-proposed');
    expect(await Notification.countDocuments({ recordId: request._id })).toBe(0);
  });

  it('rejects past, outside-hours, pending-leave, and overlapping work schedule proposals', async () => {
    const request = await createAssignedRequest(fixtures.mechanic);
    const propose = (scheduledDate, startTime) => api.post(`/api/service-requests/${request._id}/work-schedule/propose`)
      .set('Authorization', `Bearer ${mechanicToken}`).send({ scheduledDate, startTime });
    await propose(dateOffset(-1), '12:00').expect(409);
    await propose(dateOffset(6), '17:30').expect(409);

    const leave = await api.post('/api/mechanics/schedule')
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ startDate: dateOffset(6), endDate: dateOffset(6), type: 'day-off' })
      .expect(201);
    expect(leave.body.entry.status).toBe('pending');
    await propose(dateOffset(6), '12:00').expect(409);

    const overlapping = await createAssignedRequest(fixtures.mechanic, { date: dateOffset(7), startTime: '12:00' });
    const conflict = await api.post(`/api/service-requests/${request._id}/work-schedule/propose`)
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ scheduledDate: dateOffset(7), startTime: '12:30' })
      .expect(409);
    expect(conflict.body.message).toContain('conflicting assignment');
    expect((await ServiceRequest.findById(request._id)).workSchedule.status).toBe('not-proposed');
    expect(overlapping).toBeTruthy();
  });

  it('allows Admin to confirm a valid proposal and notifies the customer and assigned mechanic once', async () => {
    const request = await createAssignedRequest(fixtures.mechanic);
    const proposedDate = dateOffset(6);
    await api.post(`/api/service-requests/${request._id}/work-schedule/propose`)
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ scheduledDate: proposedDate, startTime: '12:00' })
      .expect(200);
    const response = await api.post(`/api/service-requests/${request._id}/work-schedule/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'confirm' })
      .expect(200);

    expect(response.body.serviceRequest.workSchedule).toMatchObject({
      status: 'confirmed',
      confirmedStartTime: '12:00',
      confirmedBy: String(fixtures.admin._id)
    });
    const confirmed = await ServiceRequest.findById(request._id);
    expect(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(confirmed.scheduledDate)).toBe(proposedDate);
    expect(confirmed.startTime).toBe('12:00');
    expect(confirmed.attendance.confirmationStatus).toBe('unconfirmed');
    expect(confirmed.paymentStatus).toBe(request.paymentStatus);
    expect(confirmed.estimatedPrice).toBe(request.estimatedPrice);
    expect(confirmed.quotedPrice).toBe(request.quotedPrice);
    expect(confirmed.amountPaid).toBe(request.amountPaid);
    expect(confirmed.balanceDue).toBe(request.balanceDue);
    expect(confirmed.status).toBe(request.status);
    expect(confirmed.workScheduleHistory.at(-1)).toMatchObject({
      action: 'confirmed',
      actorId: fixtures.admin._id,
      actorRole: 'admin',
      adminId: fixtures.admin._id,
      mechanicId: fixtures.mechanic._id,
      previousStartTime: '10:00'
    });
    expect(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(confirmed.workScheduleHistory.at(-1).previousDate)).toBe(dateOffset(4));
    const confirmationAudit = await AdminAudit.findOne({ recordType: 'service', recordId: request._id, action: 'work_schedule_confirmed' });
    expect(confirmationAudit).toMatchObject({ actorRole: 'admin', changes: { workSchedule: { from: expect.any(String), to: expect.any(String) } } });
    expect(await BusinessRecord.countDocuments({ recordType: 'service', sourceId: request._id })).toBe(0);
    const customerNotice = await Notification.findOne({ audience: 'customer', recordId: request._id });
    const mechanicNotice = await Notification.findOne({ audience: 'mechanic', recordId: request._id });
    expect(customerNotice).toMatchObject({ link: `/customer/reservations/${request._id}`, type: 'service_work_schedule_confirmed' });
    expect(customerNotice.message).toContain(`${proposedDate} at 12:00`);
    expect(customerNotice.message).toContain(`${fixtures.mechanic.firstName} ${fixtures.mechanic.lastName}`);
    expect(mechanicNotice).toMatchObject({ link: `/mechanic/jobs?requestId=${request._id}`, type: 'service_work_schedule_confirmed' });
    expect(await Notification.countDocuments({ recordId: request._id, type: 'service_work_schedule_confirmed' })).toBe(2);
    const customerBell = await api.get('/api/notifications').set('Authorization', `Bearer ${customerToken}`).expect(200);
    const mechanicBell = await api.get('/api/mechanics/notifications').set('Authorization', `Bearer ${mechanicToken}`).expect(200);
    expect(customerBell.body.notifications.some((item) => item.recordId === String(request._id)
      && item.type === 'service_work_schedule_confirmed'
      && item.link === `/customer/reservations/${request._id}`)).toBe(true);
    expect(mechanicBell.body.notifications.some((item) => item.recordId === String(request._id)
      && item.type === 'service_work_schedule_confirmed'
      && item.link === `/mechanic/jobs?requestId=${request._id}`)).toBe(true);
    const customerRequests = await api.get('/api/service-requests/my')
      .set('Authorization', `Bearer ${customerToken}`).expect(200);
    const customerWorkSchedule = customerRequests.body.requests.find((item) => String(item._id) === String(request._id)).workSchedule;
    expect(customerWorkSchedule.confirmedStartTime).toBe('12:00');
    expect(customerWorkSchedule.proposedNotes).toBeUndefined();
    expect(customerWorkSchedule.confirmedBy).toBeUndefined();
    await api.post(`/api/service-requests/${request._id}/work-schedule/review`)
      .set('Authorization', `Bearer ${adminToken}`).send({ action: 'confirm' }).expect(409);
    expect(await Notification.countDocuments({ recordId: request._id, type: 'service_work_schedule_confirmed' })).toBe(2);
  });

  it('preserves a confirmed work schedule and its history when Admin reassigns the mechanic', async () => {
    const request = await createAssignedRequest(fixtures.mechanic);
    const scheduledDate = dateOffset(6);
    await api.post(`/api/service-requests/${request._id}/work-schedule/propose`)
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ scheduledDate, startTime: '12:00' }).expect(200);
    await api.post(`/api/service-requests/${request._id}/work-schedule/review`)
      .set('Authorization', `Bearer ${adminToken}`).send({ action: 'confirm' }).expect(200);
    const replacement = await createMechanic('scheduledreplacement');
    await api.put('/api/service-requests/reassign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        requestId: request._id,
        mechanicId: replacement._id,
        assignmentVersion: 0,
        reason: 'Admin resolved mechanic availability'
      }).expect(200);

    const reassigned = await ServiceRequest.findById(request._id);
    expect(reassigned.workSchedule.status).toBe('confirmed');
    expect(String(reassigned.workSchedule.mechanicId)).toBe(String(replacement._id));
    expect(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(reassigned.workSchedule.confirmedDate)).toBe(scheduledDate);
    expect(reassigned.workScheduleHistory.at(-1)).toMatchObject({
      action: 'mechanic-reassigned',
      actorId: fixtures.admin._id,
      mechanicId: replacement._id
    });
  });

  it.each([
    ['reject', 'Rejected: slot unavailable', 'service_work_schedule_rejected'],
    ['request-changes', 'Please select a later time', 'service_work_schedule_changes_requested']
  ])('notifies the mechanic when Admin chooses %s', async (action, reason, notificationType) => {
    const request = await createAssignedRequest(fixtures.mechanic);
    await api.post(`/api/service-requests/${request._id}/work-schedule/propose`)
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ scheduledDate: dateOffset(6), startTime: '12:00' })
      .expect(200);
    await api.post(`/api/service-requests/${request._id}/work-schedule/review`)
      .set('Authorization', `Bearer ${adminToken}`).send({ action, reason }).expect(200);

    const updated = await ServiceRequest.findById(request._id);
    expect(updated.workSchedule.status).toBe(action === 'reject' ? 'rejected' : 'changes-requested');
    expect(updated.workSchedule.reviewReason).toBe(reason);
    const notification = await Notification.findOne({ audience: 'mechanic', recordId: request._id, type: notificationType });
    expect(notification.message).toContain(reason);
    expect(notification.message).toContain('submit another proposal');
    expect(await Notification.countDocuments({ audience: 'customer', recordId: request._id })).toBe(0);
    if (action === 'request-changes') {
      await api.post(`/api/service-requests/${request._id}/work-schedule/propose`)
        .set('Authorization', `Bearer ${mechanicToken}`)
        .send({ scheduledDate: dateOffset(7), startTime: '13:00' }).expect(200);
      const reproposed = await ServiceRequest.findById(request._id);
      expect(reproposed.workSchedule.status).toBe('pending-review');
      expect(reproposed.workScheduleHistory.map((entry) => entry.action)).toEqual(['proposed', 'changes-requested', 'proposed']);
    }
  });

  it('revalidates approved leave and conflicting assignments when Admin confirms a proposed schedule', async () => {
    const request = await createAssignedRequest(fixtures.mechanic);
    const proposedDate = dateOffset(6);
    await api.post(`/api/service-requests/${request._id}/work-schedule/propose`)
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ scheduledDate: proposedDate, startTime: '12:00' })
      .expect(200);
    const leave = await api.post('/api/mechanics/schedule')
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ startDate: proposedDate, endDate: proposedDate, type: 'leave', reason: 'Private leave' })
      .expect(201);
    await api.post(`/api/mechanics/schedule/${leave.body.entry._id}/review`)
      .set('Authorization', `Bearer ${adminToken}`).send({ status: 'approved' }).expect(200);
    const leaveConflict = await api.post(`/api/service-requests/${request._id}/work-schedule/review`)
      .set('Authorization', `Bearer ${adminToken}`).send({ action: 'confirm' }).expect(409);
    expect(leaveConflict.body.message).toContain('schedule exception');
    expect((await ServiceRequest.findById(request._id)).workSchedule.status).toBe('pending-review');

    const nextRequest = await createAssignedRequest(fixtures.mechanic);
    const nextDate = dateOffset(7);
    await api.post(`/api/service-requests/${nextRequest._id}/work-schedule/propose`)
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ scheduledDate: nextDate, startTime: '12:00' })
      .expect(200);
    await createAssignedRequest(fixtures.mechanic, { date: nextDate, startTime: '12:30' });
    const conflict = await api.post(`/api/service-requests/${nextRequest._id}/work-schedule/review`)
      .set('Authorization', `Bearer ${adminToken}`).send({ action: 'confirm' }).expect(409);
    expect(conflict.body.message).toContain('conflicting assignment');
    expect((await ServiceRequest.findById(nextRequest._id)).workSchedule.status).toBe('pending-review');
  });

  it('flags a confirmed schedule for Admin attention when leave is approved and retains its audit history', async () => {
    const request = await createAssignedRequest(fixtures.mechanic);
    const scheduledDate = dateOffset(6);
    await api.post(`/api/service-requests/${request._id}/work-schedule/propose`)
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ scheduledDate, startTime: '12:00' }).expect(200);
    await api.post(`/api/service-requests/${request._id}/work-schedule/review`)
      .set('Authorization', `Bearer ${adminToken}`).send({ action: 'confirm' }).expect(200);

    const leave = await api.post('/api/mechanics/schedule')
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ startDate: scheduledDate, endDate: scheduledDate, type: 'leave', reason: 'Private leave reason' })
      .expect(201);
    await api.post(`/api/mechanics/schedule/${leave.body.entry._id}/review`)
      .set('Authorization', `Bearer ${adminToken}`).send({ status: 'approved' }).expect(200);

    const updated = await ServiceRequest.findById(request._id);
    expect(updated.workSchedule.status).toBe('needs-admin-attention');
    expect(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(updated.workSchedule.confirmedDate)).toBe(scheduledDate);
    expect(updated.workScheduleHistory.at(-1)).toMatchObject({
      action: 'schedule-invalidated',
      actorId: fixtures.admin._id,
      actorRole: 'admin'
    });
    const customerRequests = await api.get('/api/service-requests/my')
      .set('Authorization', `Bearer ${customerToken}`).expect(200);
    const customerSchedule = customerRequests.body.requests.find((item) => String(item._id) === String(request._id)).workSchedule;
    expect(customerSchedule.status).toBe('needs-admin-attention');
    expect(customerSchedule.proposedNotes).toBeUndefined();
    expect(JSON.stringify(customerSchedule)).not.toContain('Private leave reason');
  });

  it('allows only one concurrent overlapping schedule confirmation for the same mechanic', async () => {
    fixtures.settings.slotCapacity = 2;
    await fixtures.settings.save();
    const first = await createAssignedRequest(fixtures.mechanic);
    const second = await createAssignedRequest(fixtures.mechanic);
    const scheduledDate = dateOffset(8);
    for (const request of [first, second]) {
      await api.post(`/api/service-requests/${request._id}/work-schedule/propose`)
        .set('Authorization', `Bearer ${mechanicToken}`)
        .send({ scheduledDate, startTime: '12:00' }).expect(200);
    }
    const confirm = (request) => api.post(`/api/service-requests/${request._id}/work-schedule/review`)
      .set('Authorization', `Bearer ${adminToken}`).send({ action: 'confirm' });
    const results = await Promise.all([confirm(first), confirm(second)]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(await ServiceRequest.countDocuments({
      mechanic: fixtures.mechanic._id,
      scheduledDate: parseManilaDate(scheduledDate),
      startTime: '12:00',
      status: { $in: ['assigned', 'confirmed', 'accepted'] },
      'workSchedule.status': 'confirmed'
    })).toBe(1);
    expect(await Notification.countDocuments({
      audience: 'customer', type: 'service_work_schedule_confirmed'
    })).toBe(1);
  });

  it('alerts Admin when leave overlaps an assigned scheduled service', async () => {
    const request = await createAssignedRequest(fixtures.mechanic, { date: dateOffset(5) });
    const response = await api.post('/api/mechanics/schedule')
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ startDate: dateOffset(5), endDate: dateOffset(6), type: 'leave', reason: 'Family leave' })
      .expect(201);

    expect(response.body.conflictingAssignments).toBe(1);
    expect(await Notification.countDocuments({
      audience: 'admin', recordId: request._id, dedupeKey: { $regex: `^leave-conflict:${response.body.entry._id}:` }
    })).toBe(1);
    const adminNotifications = await api.get('/api/admin/notifications')
      .set('Authorization', `Bearer ${adminToken}`).expect(200);
    const conflictAlert = adminNotifications.body.notifications.find((item) => item.recordId === String(request._id));
    expect(conflictAlert.link).toBe(`/admin/service-requests?requestId=${request._id}`);
    expect(adminNotifications.body.unreadCount).toBe(1);
    await api.post(`/api/admin/notifications/${conflictAlert._id}/read`)
      .set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect((await api.get('/api/admin/notifications').set('Authorization', `Bearer ${adminToken}`)).body.unreadCount).toBe(0);
    await api.post(`/api/mechanics/schedule/${response.body.entry._id}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved', note: 'Approved after review' })
      .expect(200);
    const reviewed = await MechanicSchedule.findById(response.body.entry._id);
    expect(reviewed.status).toBe('approved');
    expect(reviewed.auditTrail.map((item) => item.action)).toEqual(['submitted', 'approved']);
  });

  it('blocks future assignment when a mechanic has a pending date exception', async () => {
    const date = dateOffset(5);
    await api.post('/api/mechanics/schedule')
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ startDate: date, endDate: date, type: 'day-off', reason: 'Day off' })
      .expect(201);
    const request = await ServiceRequest.create({
      user: fixtures.customer._id,
      serviceId: fixtures.service._id,
      serviceType: 'Scheduled brakes',
      description: 'Future assignment',
      status: 'pending',
      paymentStatus: 'Confirmed',
      scheduledDate: parseManilaDate(date),
      startTime: '10:00',
      endTime: '11:00'
    });

    const response = await api.put('/api/service-requests/assign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requestId: request._id, mechanicId: fixtures.mechanic._id })
      .expect(409);
    expect(response.body.message).toContain('schedule exception');
    expect((await ServiceRequest.findById(request._id)).status).toBe('pending');
  });

  it('records sudden unavailability and creates only one Admin alert', async () => {
    const request = await createAssignedRequest(fixtures.mechanic);
    const report = () => api.post(`/api/service-requests/${request._id}/attendance/unavailable`)
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ reason: 'Unexpected illness' });

    await report().expect(200);
    await report().expect(200);
    expect((await ServiceRequest.findById(request._id)).attendance.confirmationStatus).toBe('reported-unavailable');
    expect(await MechanicSchedule.countDocuments({ linkedRequestId: request._id, status: 'approved' })).toBe(1);
    expect(await Notification.countDocuments({ dedupeKey: `mechanic-unavailable:${request._id}` })).toBe(1);
  });

  it('alerts Admin when a mechanic changes current availability to on leave', async () => {
    const request = await createAssignedRequest(fixtures.mechanic);
    await api.put('/api/mechanics/profile')
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({ availabilityStatus: 'on-leave' })
      .expect(200);
    const alert = await Notification.findOne({
      audience: 'admin',
      recordId: request._id,
      dedupeKey: { $regex: /^mechanic-status-unavailable:/ }
    });
    expect(alert.message).toContain(request.serviceType);
    expect(alert.message).toContain('assigned mechanic is on leave');
  });

  it('alerts once for an unconfirmed upcoming assignment', async () => {
    const date = dateOffset(5);
    const request = await createAssignedRequest(fixtures.mechanic, { date });
    const startsAt = new Date(`${date}T10:00:00+08:00`);

    await processAttendanceAlerts(new Date(startsAt.getTime() - 24 * 60 * 60 * 1000));
    await processAttendanceAlerts(new Date(startsAt.getTime() - 24 * 60 * 60 * 1000));

    expect(await Notification.countDocuments({ dedupeKey: `assignment-unconfirmed:${request._id}` })).toBe(1);
  });

  it('flags missing check-in as attention without marking the mechanic absent', async () => {
    const date = dateOffset(4);
    const request = await createAssignedRequest(fixtures.mechanic, { date });
    const startsAt = new Date(`${date}T10:00:00+08:00`);
    await processAttendanceAlerts(new Date(startsAt.getTime() + 16 * 60 * 1000));

    const updated = await ServiceRequest.findById(request._id);
    expect(updated.attendance.confirmationStatus).toBe('unconfirmed');
    expect(updated.attendance.checkedInAt).toBeNull();
    expect(updated.attendance.checkInAlertedAt).toBeInstanceOf(Date);
    expect((await Notification.findOne({ dedupeKey: `assignment-checkin-missed:${request._id}` })).message).toContain('Needs Admin Attention');
  });

  it('records mechanic confirmation and day-of check-in timestamps', async () => {
    const request = await createAssignedRequest(fixtures.mechanic, { date: dateOffset(0) });
    await api.post(`/api/service-requests/${request._id}/attendance/confirm`)
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({})
      .expect(200);
    await api.post(`/api/service-requests/${request._id}/attendance/check-in`)
      .set('Authorization', `Bearer ${mechanicToken}`)
      .send({})
      .expect(200);

    const updated = await ServiceRequest.findById(request._id);
    expect(updated.attendance.confirmationStatus).toBe('confirmed');
    expect(updated.attendance.confirmedAt).toBeInstanceOf(Date);
    expect(updated.attendance.checkedInAt).toBeInstanceOf(Date);
  });

  it('reassigns to an available mechanic, notifies the customer, and retains one revenue record', async () => {
    const replacement = await createMechanic('replacement');
    const request = await ServiceRequest.create({
      user: fixtures.customer._id,
      customerId: fixtures.customer._id,
      serviceId: fixtures.service._id,
      mechanic: fixtures.mechanic._id,
      mechanicId: fixtures.mechanic._id,
      serviceType: 'Queue tune-up',
      description: 'Queue assignment',
      status: 'assigned',
      paymentStatus: 'Confirmed',
      estimatedPrice: 1250,
      quoteStatus: 'accepted',
      quotedPrice: 1180,
      quoteCheckout: 'pay-at-shop',
      amountPaid: 0,
      balanceDue: 1180
    });

    await api.put('/api/service-requests/reassign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requestId: request._id, mechanicId: replacement._id, assignmentVersion: 0, reason: 'Original mechanic unavailable' })
      .expect(200);

    const reassigned = await ServiceRequest.findById(request._id);
    expect(String(reassigned.mechanicId)).toBe(String(replacement._id));
    expect(reassigned).toMatchObject({
      paymentStatus: 'Confirmed',
      estimatedPrice: 1250,
      quoteStatus: 'accepted',
      quotedPrice: 1180,
      quoteCheckout: 'pay-at-shop',
      amountPaid: 0,
      balanceDue: 1180
    });
    const notifications = await Notification.find({ recordId: request._id }).lean();
    expect(notifications).toHaveLength(3);
    const originalNotice = notifications.find((item) => String(item.mechanicId) === String(fixtures.mechanic._id));
    const replacementNotice = notifications.find((item) => String(item.mechanicId) === String(replacement._id));
    const customerNotice = notifications.find((item) => item.audience === 'customer');
    expect(originalNotice.message).toContain(request.code);
    expect(originalNotice.message).not.toContain('Customer');
    expect(replacementNotice).toMatchObject({ link: `/mechanic/jobs?requestId=${request._id}` });
    expect(replacementNotice.message).toContain(request.code);
    expect(customerNotice).toMatchObject({ link: `/customer/reservations/${request._id}` });
    expect(customerNotice.message).toContain(`${replacement.firstName} ${replacement.lastName}`);
    expect(customerNotice.message).not.toContain('unavailable');
    expect(await NotificationOutbox.countDocuments({ recordId: request._id, status: 'delivered' })).toBe(3);
    expect(await BusinessRecord.countDocuments({ recordType: 'service', sourceId: request._id })).toBe(0);

    const audit = await AdminAudit.findOne({ recordId: request._id, action: 'mechanic_reassigned' }).lean();
    expect(audit).toMatchObject({
      actorId: fixtures.admin._id,
      actorRole: 'admin',
      reason: 'Original mechanic unavailable',
      changes: { mechanic: { from: String(fixtures.mechanic._id), to: String(replacement._id) } }
    });
    expect(audit.timestamp).toBeInstanceOf(Date);

    await dispatchReassignmentNotificationOutbox();
    expect(await Notification.countDocuments({ recordId: request._id })).toBe(3);

    const originalNotifications = await api.get('/api/mechanics/notifications')
      .set('Authorization', `Bearer ${mechanicToken}`).expect(200);
    const replacementNotifications = await api.get('/api/mechanics/notifications')
      .set('Authorization', `Bearer ${signMechanic(replacement)}`).expect(200);
    const customerNotifications = await api.get('/api/notifications')
      .set('Authorization', `Bearer ${customerToken}`).expect(200);
    expect(originalNotifications.body.notifications.some((item) => item.type === 'service_assignment_removed')).toBe(true);
    expect(replacementNotifications.body.notifications.some((item) => item.type === 'service_booking_assigned')).toBe(true);
    expect(customerNotifications.body.notifications.some((item) => item.type === 'service_assignment_changed')).toBe(true);
    expect(originalNotifications.body.unreadCount).toBe(1);
    expect(replacementNotifications.body.unreadCount).toBe(1);
    expect(customerNotifications.body.unreadCount).toBe(1);
    expect(replacementNotifications.body.notifications.some((item) => item.link === `/mechanic/jobs?requestId=${request._id}`)).toBe(true);
    await api.post(`/api/mechanics/notifications/${replacementNotifications.body.notifications[0]._id}/read`)
      .set('Authorization', `Bearer ${signMechanic(replacement)}`).expect(200);
    await api.post(`/api/notifications/${customerNotifications.body.notifications[0]._id}/read`)
      .set('Authorization', `Bearer ${customerToken}`).expect(200);
    expect((await api.get('/api/mechanics/notifications').set('Authorization', `Bearer ${signMechanic(replacement)}`)).body.unreadCount).toBe(0);
    expect((await api.get('/api/notifications').set('Authorization', `Bearer ${customerToken}`)).body.unreadCount).toBe(0);
    const unrelatedMechanic = await createMechanic('othermechanic');
    const wrongMechanicNotifications = await api.get('/api/mechanics/notifications')
      .set('Authorization', `Bearer ${signMechanic(unrelatedMechanic)}`).expect(200);
    expect(wrongMechanicNotifications.body.notifications).toHaveLength(0);
    const otherCustomerNotifications = await api.get('/api/notifications')
      .set('Authorization', `Bearer ${signCustomer(fixtures.secondCustomer)}`).expect(200);
    expect(otherCustomerNotifications.body.notifications).toHaveLength(0);

    const originalJobs = await api.get('/api/service-requests/mechanic')
      .set('Authorization', `Bearer ${mechanicToken}`).expect(200);
    const replacementJobs = await api.get('/api/service-requests/mechanic')
      .set('Authorization', `Bearer ${signMechanic(replacement)}`).expect(200);
    expect(originalJobs.body.jobs.some((item) => String(item._id) === String(request._id))).toBe(false);
    expect(replacementJobs.body.jobs.some((item) => String(item._id) === String(request._id))).toBe(true);
    const customerRequests = await api.get('/api/service-requests/my')
      .set('Authorization', `Bearer ${customerToken}`).expect(200);
    expect(String(customerRequests.body.requests.find((item) => String(item._id) === String(request._id)).mechanic._id))
      .toBe(String(replacement._id));
    const adminRequests = await api.get('/api/service-requests')
      .set('Authorization', `Bearer ${adminToken}`).expect(200);
    expect(String(adminRequests.body.requests.find((item) => String(item._id) === String(request._id)).mechanic._id))
      .toBe(String(replacement._id));

    reassigned.status = 'completed';
    reassigned.completedAt = new Date();
    await serviceRequestController.syncCompletedServiceBusinessRecord(reassigned);
    await serviceRequestController.syncCompletedServiceBusinessRecord(reassigned);
    expect(await BusinessRecord.countDocuments({ recordType: 'service', sourceId: request._id })).toBe(1);
  });

  it('rejects reassignment when the replacement has an overlapping assignment', async () => {
    const replacement = await createMechanic('busyreplacement');
    const date = dateOffset(6);
    const request = await createAssignedRequest(fixtures.mechanic, { date });
    await createAssignedRequest(replacement, { date, serviceType: 'Existing repair' });

    const response = await api.put('/api/service-requests/reassign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requestId: request._id, mechanicId: replacement._id, assignmentVersion: request.assignmentVersion, reason: 'Availability conflict' })
      .expect(409);

    expect(response.body.message).toContain('conflicting assignment');
    expect(String((await ServiceRequest.findById(request._id)).mechanicId)).toBe(String(fixtures.mechanic._id));
    const alternatives = await api.get(`/api/service-requests/${request._id}/replacements`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(alternatives.body.mechanics.map((mechanic) => mechanic.id)).not.toContain(String(replacement._id));
  });

  it('rejects concurrent overlapping reassignments to the same mechanic', async () => {
    fixtures.settings.slotCapacity = 2;
    await fixtures.settings.save();
    const replacement = await createMechanic('concrepl');
    const date = dateOffset(7);
    const first = await createAssignedRequest(fixtures.mechanic, { date });
    const second = await createAssignedRequest(fixtures.mechanic, { date, serviceType: 'Second request' });
    const assign = (request) => api.put('/api/service-requests/reassign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requestId: request._id, mechanicId: replacement._id, assignmentVersion: request.assignmentVersion, reason: 'Concurrent test' });

    await Promise.all([assign(first), assign(second)]);
    const assignedToReplacement = await ServiceRequest.countDocuments({
      $or: [{ mechanic: replacement._id }, { mechanicId: replacement._id }],
      scheduledDate: first.scheduledDate,
      status: { $in: ['assigned', 'confirmed', 'accepted'] }
    });
    expect(assignedToReplacement).toBe(1);
  });

  it('allows only Admin to reassign and rejects stale assignment versions', async () => {
    const replacement = await createMechanic('authreplacement');
    const request = await createAssignedRequest(fixtures.mechanic);
    const body = { requestId: request._id, mechanicId: replacement._id, assignmentVersion: 0, reason: 'Admin review' };
    await api.put('/api/service-requests/reassign').send(body).expect(401);
    await api.put('/api/service-requests/reassign').set('Authorization', `Bearer ${customerToken}`).send(body).expect(403);
    await api.put('/api/service-requests/reassign').set('Authorization', `Bearer ${mechanicToken}`).send(body).expect(403);
    await api.put('/api/service-requests/reassign').set('Authorization', `Bearer ${adminToken}`).send(body).expect(200);
    const otherReplacement = await createMechanic('staleversion');
    const staleBody = { ...body, mechanicId: otherReplacement._id };
    const stale = await api.put('/api/service-requests/reassign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(staleBody)
      .expect(409);
    expect(stale.body.message).toContain('changed');
    expect(await Notification.countDocuments({ recordId: request._id })).toBe(3);
  });

  it('allows only one concurrent reassignment of the same assignment version', async () => {
    const firstReplacement = await createMechanic('racefirst');
    const secondReplacement = await createMechanic('racesecond');
    const request = await createAssignedRequest(fixtures.mechanic);
    const reassign = (mechanic) => api.put('/api/service-requests/reassign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requestId: request._id, mechanicId: mechanic._id, assignmentVersion: 0, reason: 'Concurrent Admin review' });
    const responses = await Promise.all([reassign(firstReplacement), reassign(secondReplacement)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(await NotificationOutbox.countDocuments({ recordId: request._id })).toBe(3);
    expect(Number((await ServiceRequest.findById(request._id)).assignmentVersion)).toBe(1);
  });

  it('rejects unavailable replacements without changing the assignment or creating notices', async () => {
    const replacement = await createMechanic('leavecandidate');
    replacement.availabilityStatus = 'on-leave';
    await replacement.save();
    const request = await createAssignedRequest(fixtures.mechanic);
    await api.put('/api/service-requests/reassign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requestId: request._id, mechanicId: replacement._id, assignmentVersion: 0, reason: 'Admin review' })
      .expect(409);
    expect(String((await ServiceRequest.findById(request._id)).mechanic)).toBe(String(fixtures.mechanic._id));
    expect(await NotificationOutbox.countDocuments({ recordId: request._id })).toBe(0);
    expect(await Notification.countDocuments({ recordId: request._id })).toBe(0);
  });

  it('records inactive customer notification failure and retries it without reassigning', async () => {
    const replacement = await createMechanic('retryreplacement');
    const request = await createAssignedRequest(fixtures.mechanic);
    await User.updateOne({ _id: fixtures.customer._id }, { $set: { isActive: false } });
    await api.put('/api/service-requests/reassign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requestId: request._id, mechanicId: replacement._id, assignmentVersion: 0, reason: 'Admin review' })
      .expect(200);
    const failed = await NotificationOutbox.findOne({ recordId: request._id, audience: 'customer' });
    expect(failed.status).toBe('failed');
    expect(failed.lastError).toContain('inactive');
    expect(await Notification.countDocuments({ recordId: request._id, audience: 'customer' })).toBe(0);

    await User.updateOne({ _id: fixtures.customer._id }, { $set: { isActive: true } });
    failed.nextAttemptAt = new Date(0);
    await failed.save();
    await dispatchReassignmentNotificationOutbox();
    expect(String((await ServiceRequest.findById(request._id)).mechanic)).toBe(String(replacement._id));
    expect(await Notification.countDocuments({ recordId: request._id, audience: 'customer' })).toBe(1);
    expect((await NotificationOutbox.findById(failed._id)).status).toBe('delivered');
  });

  it('records a missing customer account as a retryable notification failure', async () => {
    const replacement = await createMechanic('missingaccount');
    const missingCustomerId = new (require('mongoose').Types.ObjectId)();
    const request = await ServiceRequest.create({
      customerId: missingCustomerId,
      user: missingCustomerId,
      serviceId: fixtures.service._id,
      mechanic: fixtures.mechanic._id,
      mechanicId: fixtures.mechanic._id,
      serviceType: 'Queue tune-up',
      description: 'Missing customer account fixture',
      status: 'assigned',
      paymentStatus: 'Confirmed'
    });
    await api.put('/api/service-requests/reassign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requestId: request._id, mechanicId: replacement._id, assignmentVersion: 0, reason: 'Admin review' })
      .expect(200);
    const customerDelivery = await NotificationOutbox.findOne({ recordId: request._id, audience: 'customer' });
    expect(customerDelivery.status).toBe('failed');
    expect(customerDelivery.lastError).toContain('missing or inactive');
    expect(String((await ServiceRequest.findById(request._id)).mechanic)).toBe(String(replacement._id));
  });

  it('rejects a service whose replacement lacks its required specialization', async () => {
    const replacement = await createMechanic('wrongskill');
    replacement.specialization = 'engine';
    await replacement.save();
    const request = await createAssignedRequest(fixtures.mechanic, { serviceType: 'Brake repair' });
    await api.put('/api/service-requests/reassign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requestId: request._id, mechanicId: replacement._id, assignmentVersion: 0, reason: 'Admin review' })
      .expect(409);
    expect(await NotificationOutbox.countDocuments({ recordId: request._id })).toBe(0);
  });

  it('keeps a proposed customer reschedule pending until accepted', async () => {
    const request = await createAssignedRequest(fixtures.mechanic, { date: dateOffset(4) });
    const proposedDate = dateOffset(8);
    await api.post(`/api/service-requests/${request._id}/schedule/propose`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ scheduledDate: proposedDate, startTime: '13:00' })
      .expect(200);
    expect((await ServiceRequest.findById(request._id)).scheduleChange.status).toBe('pending');

    await api.post(`/api/service-requests/${request._id}/schedule/respond`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ accept: true })
      .expect(200);
    const accepted = await ServiceRequest.findById(request._id);
    expect(accepted.scheduleChange.status).toBe('accepted');
    expect(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(accepted.scheduledDate)).toBe(proposedDate);
    expect(accepted.workSchedule.status).toBe('confirmed');
    expect(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(accepted.workSchedule.confirmedDate)).toBe(proposedDate);
    expect(accepted.workScheduleHistory.at(-1).action).toBe('customer-accepted-reschedule');
    expect(await Notification.countDocuments({
      recordId: request._id,
      type: 'service_work_schedule_confirmed',
      audience: { $in: ['customer', 'mechanic'] }
    })).toBe(2);
  });
});
