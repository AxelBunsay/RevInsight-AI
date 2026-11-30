import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import supertest from 'supertest';

const require = createRequire(import.meta.url);
const {
  app,
  Product,
  ServiceRequest,
  InventoryMovement,
  BusinessRecord,
  startReplicaSet,
  stopReplicaSet,
  clearCollections,
  createFixtures,
  signAdmin,
  signMechanic,
  signCustomer
} = require('./helpers');
const AdminAudit = require('../../models/adminAudit');
const serviceRequestController = require('../../controllers/serviceRequestController');

const api = supertest(app);
let fixtures;
let adminToken;
let mechanicToken;
let customerToken;

async function createActiveRequest(overrides = {}) {
  return ServiceRequest.create({
    user: fixtures.customer._id,
    mechanic: fixtures.mechanic._id,
    serviceType: 'Brake repair',
    description: 'Integration service materials test',
    status: 'in-progress',
    paymentStatus: 'Confirmed',
    ...overrides
  });
}

function materialsRequest(request, token, body) {
  return api.put(`/api/service-requests/${request._id}/materials`)
    .set('Authorization', `Bearer ${token}`)
    .send({ expectedVersion: Number(request.materialVersion) || 0, ...body });
}

describe('service parts and materials integration', () => {
  beforeAll(async () => { await startReplicaSet(); });
  afterAll(async () => { await stopReplicaSet(); });

  beforeEach(async () => {
    await clearCollections();
    fixtures = await createFixtures();
    adminToken = signAdmin(fixtures.admin);
    mechanicToken = signMechanic(fixtures.mechanic);
    customerToken = signCustomer(fixtures.customer);
  });

  it('deducts shop inventory once and makes repeated saves idempotent', async () => {
    const request = await createActiveRequest();
    const body = {
      reason: 'Record parts installed',
      materials: [{ source: 'shop', productId: String(fixtures.product._id), quantity: 2, unitOfMeasure: 'piece' }]
    };

    const first = await materialsRequest(request, adminToken, body);
    expect(first.status).toBe(200);
    expect(first.body.serviceRequest.usedMaterials).toHaveLength(1);
    expect((await Product.findById(fixtures.product._id)).quantity).toBe(3);
    expect(await InventoryMovement.countDocuments({ serviceRequestId: request._id, action: 'service_usage' })).toBe(1);

    const repeated = await materialsRequest(request, adminToken, body);
    expect(repeated.status).toBe(409);
    expect((await Product.findById(fixtures.product._id)).quantity).toBe(3);
    expect(await InventoryMovement.countDocuments({ serviceRequestId: request._id })).toBe(1);
    expect(await AdminAudit.countDocuments({ recordId: request._id, action: 'service_materials_updated' })).toBe(1);
  });

  it('records customer-provided parts, several inventory items, and consumables without charging customer stock', async () => {
    const oil = await Product.create({ name: 'Engine Oil', price: 250, quantity: 8, category: 'Consumables' });
    const request = await createActiveRequest({ partsSource: 'customer' });
    const response = await materialsRequest(request, mechanicToken, {
      reason: 'Record service materials',
      materials: [
        { source: 'customer', itemName: 'Customer engine oil', quantity: 0.8, unitOfMeasure: 'liter' },
        { source: 'shop', productId: String(fixtures.product._id), quantity: 1, unitOfMeasure: 'piece' },
        { source: 'shop', productId: String(oil._id), quantity: 2, unitOfMeasure: 'bottle' }
      ]
    });

    expect(response.status).toBe(200);
    expect(response.body.serviceRequest.usedMaterials).toHaveLength(3);
    expect((await Product.findById(fixtures.product._id)).quantity).toBe(4);
    expect((await Product.findById(oil._id)).quantity).toBe(6);
    expect(await InventoryMovement.countDocuments({ serviceRequestId: request._id })).toBe(2);
  });

  it('does not save or deduct stock when the available quantity is insufficient', async () => {
    const request = await createActiveRequest();
    const response = await materialsRequest(request, adminToken, {
      reason: 'Record unavailable stock',
      materials: [{ source: 'shop', productId: String(fixtures.product._id), quantity: 6, unitOfMeasure: 'piece' }]
    });

    expect(response.status).toBe(409);
    expect((await Product.findById(fixtures.product._id)).quantity).toBe(5);
    expect((await ServiceRequest.findById(request._id)).usedMaterials).toHaveLength(0);
    expect(await InventoryMovement.countDocuments({ serviceRequestId: request._id })).toBe(0);
  });

  it('retains consumed stock on cancellation and restores only an Admin-confirmed correction', async () => {
    const request = await createActiveRequest();
    const first = await materialsRequest(request, adminToken, {
      reason: 'Record installed parts',
      materials: [{ source: 'shop', productId: String(fixtures.product._id), quantity: 2, unitOfMeasure: 'piece' }]
    });
    const material = first.body.serviceRequest.usedMaterials[0];
    const correction = await materialsRequest(request, adminToken, {
      expectedVersion: first.body.serviceRequest.materialVersion,
      reason: 'Correct actual quantity',
      materials: [{ usageId: material._id, source: 'shop', productId: String(fixtures.product._id), quantity: 1, unitOfMeasure: 'piece' }]
    });
    expect(correction.status).toBe(200);
    expect((await Product.findById(fixtures.product._id)).quantity).toBe(4);

    const cancelled = await api.put('/api/service-requests/status/admin')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requestId: String(request._id), status: 'cancelled', reason: 'Work was stopped', refundDecision: 'refunded' });
    expect(cancelled.status).toBe(200);
    expect((await Product.findById(fixtures.product._id)).quantity).toBe(4);
    expect(await InventoryMovement.countDocuments({ serviceRequestId: request._id, action: 'service_usage_reversal' })).toBe(0);

    const correctionAfterCancellation = await materialsRequest(request, adminToken, {
      expectedVersion: correction.status === 200 ? correction.body.serviceRequest.materialVersion : 0,
      reason: 'Correct unused returned part',
      materials: []
    });
    expect(correctionAfterCancellation.status, correctionAfterCancellation.body.message).toBe(200);
    expect((await Product.findById(fixtures.product._id)).quantity).toBe(5);
    expect(await InventoryMovement.countDocuments({
      serviceRequestId: request._id,
      action: 'service_usage_correction',
      quantityDelta: 1
    })).toBe(2);
  });

  it('recognizes a paid walk-in POS deduction without deducting it a second time', async () => {
    const visit = await api.post('/api/dashboard/walk-ins')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        requestKey: 'materials-pos-test-001',
        method: 'Cash',
        items: [{ productId: String(fixtures.product._id), quantity: 2 }],
        serviceId: String(fixtures.service._id)
      });
    expect(visit.status).toBe(200);
    expect((await Product.findById(fixtures.product._id)).quantity).toBe(5);
    const payment = await api.post(`/api/dashboard/walk-ins/${visit.body.visit._id}/confirm`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(payment.status).toBe(200);
    expect((await Product.findById(fixtures.product._id)).quantity).toBe(3);
    const request = await ServiceRequest.findById(visit.body.visit.jobId);
    request.mechanic = fixtures.mechanic._id;
    request.mechanicId = fixtures.mechanic._id;
    request.status = 'in-progress';
    await request.save();
    const response = await materialsRequest(request, mechanicToken, {
      reason: 'Link POS-billed parts to completed work',
      materials: [{
        source: 'shop',
        productId: String(fixtures.product._id),
        quantity: 2,
        unitOfMeasure: 'piece',
        billedByPOS: true
      }]
    });
    expect(response.status).toBe(200);
    expect((await Product.findById(fixtures.product._id)).quantity).toBe(3);
    expect(await InventoryMovement.countDocuments({ serviceRequestId: request._id })).toBe(0);
    expect(response.body.serviceRequest.usedMaterials[0].billedByPOS).toBe(true);
  });

  it('keeps completed-service revenue unchanged when recording consumed materials', async () => {
    const request = await createActiveRequest({ status: 'completed', amountPaid: 900, estimatedPrice: 900, completedAt: new Date() });
    await serviceRequestController.syncCompletedServiceBusinessRecord(request);
    const before = await BusinessRecord.findOne({ recordType: 'service', sourceId: request._id }).lean();
    const response = await materialsRequest(request, adminToken, {
      reason: 'Record materials after completion',
      materials: [{ source: 'shop', productId: String(fixtures.product._id), quantity: 1, unitOfMeasure: 'piece' }]
    });

    expect(response.status).toBe(200);
    const after = await BusinessRecord.find({ recordType: 'service', sourceId: request._id }).lean();
    expect(after).toHaveLength(1);
    expect(after[0].amount).toBe(before.amount);
    expect(await InventoryMovement.countDocuments({ serviceRequestId: request._id })).toBe(1);
  });

  it('keeps the same in-progress service and materials consistent across the portal APIs', async () => {
    const request = await createActiveRequest({
      code: 'SRV-QA-PORTALS',
      queueKey: 'qa-portal-consistency',
      totalAmount: 900,
      estimatedPrice: 900,
      servicePriceTotal: 600,
      mechanicFeeTotal: 300,
      laborFee: 300,
      downPaymentPercent: 30,
      downPaymentAmount: 270,
      amountPaid: 270,
      balanceDue: 630,
      paymentStatus: 'Confirmed',
      paymentSubmissions: [{
        reference: '1234567890',
        paymentProofPublicId: 'private/qa-proof',
        submittedAt: new Date(),
        amount: 270,
        status: 'Confirmed'
      }]
    });
    const paymentBefore = {
      amountPaid: request.amountPaid,
      balanceDue: request.balanceDue,
      paymentStatus: request.paymentStatus,
      paymentSubmissionCount: request.paymentSubmissions.length
    };

    const saved = await materialsRequest(request, adminToken, {
      reason: 'Record portal consistency test materials',
      materials: [
        { source: 'shop', productId: String(fixtures.product._id), quantity: 1, unitOfMeasure: 'piece' },
        { source: 'customer', itemName: 'Customer brake fluid', quantity: 0.5, unitOfMeasure: 'liter' }
      ]
    });
    expect(saved.status).toBe(200);

    const [adminQueue, adminTransactions, mechanicJobs, customerRequests] = await Promise.all([
      api.get('/api/service-requests?page=1&limit=100').set('Authorization', `Bearer ${adminToken}`),
      api.get('/api/service-requests?page=1&limit=100').set('Authorization', `Bearer ${adminToken}`),
      api.get('/api/service-requests/mechanic').set('Authorization', `Bearer ${mechanicToken}`),
      api.get('/api/service-requests/my').set('Authorization', `Bearer ${customerToken}`)
    ]);
    expect([adminQueue.status, adminTransactions.status, mechanicJobs.status, customerRequests.status]).toEqual([200, 200, 200, 200]);
    const adminQueueRequest = adminQueue.body.requests.find((item) => item._id === String(request._id));
    const adminTransactionRequest = adminTransactions.body.requests.find((item) => item._id === String(request._id));
    const mechanicRequest = mechanicJobs.body.jobs.find((item) => item._id === String(request._id));
    const customerRequest = customerRequests.body.requests.find((item) => item._id === String(request._id));
    const portalRecords = [adminQueueRequest, adminTransactionRequest, mechanicRequest, customerRequest];

    expect(portalRecords.every(Boolean)).toBe(true);
    for (const portalRecord of portalRecords) {
      expect(portalRecord).toMatchObject({
        code: 'SRV-QA-PORTALS',
        status: 'in-progress',
        estimatedPrice: 900,
        totalAmount: 900,
        servicePriceTotal: 600,
        mechanicFeeTotal: 300,
        amountPaid: 270,
        balanceDue: 630,
        paymentStatus: 'Confirmed'
      });
      expect(String(portalRecord.mechanic?._id || portalRecord.mechanic)).toBe(String(fixtures.mechanic._id));
      expect(portalRecord.usedMaterials).toHaveLength(2);
    }

    expect(adminQueueRequest.usedMaterials).toEqual(adminTransactionRequest.usedMaterials);
    expect(customerRequest.usedMaterials[0]).not.toHaveProperty('recordedBy');
    expect((await Product.findById(fixtures.product._id)).quantity).toBe(4);
    expect(await InventoryMovement.countDocuments({ serviceRequestId: request._id })).toBe(1);
    expect(await BusinessRecord.countDocuments({ recordType: 'service', sourceId: request._id })).toBe(0);
    const persistedRequest = await ServiceRequest.findById(request._id).lean();
    expect(persistedRequest).toMatchObject({
      amountPaid: paymentBefore.amountPaid,
      balanceDue: paymentBefore.balanceDue,
      paymentStatus: paymentBefore.paymentStatus
    });
    expect(persistedRequest.paymentSubmissions).toHaveLength(paymentBefore.paymentSubmissionCount);
  });

  it('preserves consumed materials and stock when an upcoming request is reassigned', async () => {
    const request = await createActiveRequest();
    const saved = await materialsRequest(request, adminToken, {
      reason: 'Record installed part',
      materials: [{ source: 'shop', productId: String(fixtures.product._id), quantity: 1, unitOfMeasure: 'piece' }]
    });
    expect(saved.status).toBe(200);
    request.status = 'assigned';
    await request.save();
    const { Mechanic } = require('./helpers');
    const replacement = await Mechanic.create({
      username: 'replacement',
      email: 'replacement.material@example.com',
      password: 'MechanicPass1',
      firstName: 'Replacement',
      lastName: 'Mechanic',
      phoneNumber: '09211234567',
      specialization: 'general',
      yearsOfExperience: 3,
      createdBy: fixtures.admin._id
    });
    const reassigned = await api.put('/api/service-requests/reassign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        requestId: String(request._id),
        mechanicId: String(replacement._id),
        assignmentVersion: 0,
        reason: 'Balance service workload'
      });

    expect(reassigned.status).toBe(200);
    expect((await Product.findById(fixtures.product._id)).quantity).toBe(4);
    expect(await InventoryMovement.countDocuments({ serviceRequestId: request._id })).toBe(1);
    expect(reassigned.body.serviceRequest.usedMaterials).toHaveLength(1);
  });

  it('rejects invalid POS claims and prevents mechanics from editing another mechanic’s service', async () => {
    const request = await createActiveRequest();
    const invalidPos = await materialsRequest(request, adminToken, {
      reason: 'Attempt to skip deduction',
      materials: [{
        source: 'shop',
        productId: String(fixtures.product._id),
        quantity: 1,
        unitOfMeasure: 'piece',
        billedByPOS: true
      }]
    });
    expect(invalidPos.status).toBe(409);

    const otherMechanic = await require('../../models/mechanic').create({
      username: 'other.material',
      email: 'other.material.mechanic@example.com',
      password: 'MechanicPass1',
      firstName: 'Other',
      lastName: 'Mechanic',
      phoneNumber: '09201234567',
      specialization: 'general',
      yearsOfExperience: 3,
      createdBy: fixtures.admin._id
    });
    const otherToken = signMechanic(otherMechanic);
    const forbidden = await materialsRequest(request, otherToken, {
      reason: 'Attempt unauthorized recording',
      materials: [{ source: 'customer', itemName: 'Oil', quantity: 1, unitOfMeasure: 'liter' }]
    });
    expect(forbidden.status).toBe(403);
  });
});
