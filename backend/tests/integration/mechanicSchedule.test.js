import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import supertest from 'supertest';

const require = createRequire(import.meta.url);
const {
  app,
  BusinessRecord,
  Mechanic,
  MechanicSchedule,
  Notification,
  NotificationOutbox,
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
    startTime: options.startTime || '10:00',
    endTime: options.endTime || '11:00',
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
  });
});
