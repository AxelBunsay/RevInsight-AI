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
  ServiceRequest,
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
const serviceRequestController = require('../../controllers/serviceRequestController');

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
  beforeAll(async () => startReplicaSet());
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
      estimatedPrice: 1250
    });

    await api.put('/api/service-requests/reassign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requestId: request._id, mechanicId: replacement._id, reason: 'Original mechanic unavailable' })
      .expect(200);

    const reassigned = await ServiceRequest.findById(request._id);
    expect(String(reassigned.mechanicId)).toBe(String(replacement._id));
    expect(await Notification.countDocuments({
      audience: 'customer', type: 'service_assignment_changed', recordId: request._id
    })).toBe(1);
    expect(await BusinessRecord.countDocuments({ recordType: 'service', sourceId: request._id })).toBe(0);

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
      .send({ requestId: request._id, mechanicId: replacement._id, reason: 'Availability conflict' })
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
      .send({ requestId: request._id, mechanicId: replacement._id, reason: 'Concurrent test' });

    await Promise.all([assign(first), assign(second)]);
    const assignedToReplacement = await ServiceRequest.countDocuments({
      $or: [{ mechanic: replacement._id }, { mechanicId: replacement._id }],
      scheduledDate: first.scheduledDate,
      status: { $in: ['assigned', 'confirmed', 'accepted'] }
    });
    expect(assignedToReplacement).toBe(1);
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
