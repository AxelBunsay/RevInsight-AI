const mongoose = require('mongoose');
const { randomUUID } = require('node:crypto');
const Product = require('../models/product');
const ServiceRequest = require('../models/serviceRequest');
const WalkIn = require('../models/walkIn');
const InventoryMovement = require('../models/inventoryMovement');
const { auditSnapshot, recordAuditChange } = require('../utils/adminAudit');
const { getAvailableStock } = require('../utils/inventory');
const { evaluateLowStockAlert } = require('../utils/lowStockAlerts');

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const validId = mongoose.isObjectIdOrHexString;

function actorDetails(req) {
  const actorId = req.admin?.id || req.user?.userId || req.user?.id;
  const actorRole = req.admin ? 'admin' : req.user?.role;
  if (!validId(actorId) || !['admin', 'mechanic'].includes(actorRole)) fail('An authorized staff account is required.', 401);
  return { actorId, actorRole };
}

function retainExistingEntryIdentity(request, material, reusedIds) {
  const previous = request.usedMaterials.find((line) => {
    if (material._id && String(material._id) === String(line._id)) return true;
    if (reusedIds.has(String(line._id))) return false;
    if (material.source !== line.source || Number(material.quantity) !== Number(line.quantity)
      || material.unitOfMeasure !== line.unitOfMeasure) return false;
    if (material.source === 'customer') return material.itemName === line.itemName;
    return String(material.productId) === String(line.productId)
      && String(material.variantId || '') === String(line.variantId || '')
      && material.billedByPOS === line.billedByPOS;
  });
  if (!previous) return material;
  reusedIds.add(String(previous._id));
  return {
    ...material,
    _id: previous._id,
    recordedBy: previous.recordedBy,
    recordedByRole: previous.recordedByRole,
    recordedAt: previous.recordedAt
  };
}

async function validatePosDeduction(request, productId, variantId, quantity, session) {
  if (!request.walkInId) fail('POS-deducted materials are only valid for a linked walk-in service.', 409);
  const visit = await WalkIn.findOne({ _id: request.walkInId, status: 'Paid' }).session(session);
  if (!visit) fail('The linked walk-in POS transaction is not paid.', 409);
  const soldQuantity = visit.items
    .filter((item) => String(item.productId) === String(productId)
      && String(item.variantId || '') === String(variantId || ''))
    .reduce((sum, item) => sum + Number(item.quantity || 0), 0);
  if (soldQuantity < quantity) fail('The POS transaction does not include enough of this item to cover its recorded use.', 409);
}

async function normalizeMaterials(request, entries, actor, session) {
  if (!Array.isArray(entries) || entries.length > 100) fail('Provide no more than 100 used-material entries.');
  const seenIds = new Set();
  const seenInventory = new Set();
  const seenCustomerMaterials = new Set();
  const reusedIds = new Set();
  const now = new Date();
  const normalized = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail('Each used-material entry must be an object.');
    const usageId = entry.usageId || entry._id;
    if (usageId && !validId(usageId)) fail('A material entry has an invalid ID.');
    if (usageId && !request.usedMaterials.id(usageId)) fail('A material entry ID does not belong to this service request.');
    if (usageId && seenIds.has(String(usageId))) fail('Material entry IDs must be unique.');
    if (usageId) seenIds.add(String(usageId));

    const quantity = Number(entry.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 99999) fail('Material quantities must be positive and no greater than 99,999.');
    const source = entry.source;
    if (!['shop', 'customer'].includes(source)) fail('Choose whether each material comes from shop inventory or the customer.');
    const unitOfMeasure = typeof entry.unitOfMeasure === 'string' ? entry.unitOfMeasure.trim() : '';
    if (unitOfMeasure.length > 40) fail('Unit of measure must be 40 characters or fewer.');

    if (source === 'customer') {
      const itemName = typeof entry.itemName === 'string' ? entry.itemName.trim() : '';
      if (!itemName || itemName.length > 120) fail('Enter a customer-provided material name of 1 to 120 characters.');
      const customerKey = `${itemName.toLocaleLowerCase()}:${unitOfMeasure.toLocaleLowerCase()}`;
      if (seenCustomerMaterials.has(customerKey)) fail('Combine duplicate customer-provided materials into one entry.');
      seenCustomerMaterials.add(customerKey);
      normalized.push(retainExistingEntryIdentity(request, {
        ...(usageId ? { _id: usageId } : { _id: new mongoose.Types.ObjectId() }),
        itemName,
        quantity,
        unitOfMeasure: unitOfMeasure || 'piece',
        source,
        billedByPOS: false,
        recordedBy: actor.actorId,
        recordedByRole: actor.actorRole,
        recordedAt: now
      }, reusedIds));
      continue;
    }

    if (!validId(entry.productId)) fail('Choose an inventory item for each shop-provided material.');
    if (!Number.isInteger(quantity)) fail('Shop inventory usage must use whole-number quantities, matching the inventory stock unit.');
    const product = await Product.findOne({ _id: entry.productId, isActive: { $ne: false } }).session(session);
    if (!product) fail('The selected inventory item is unavailable.', 409);
    const variantId = entry.variantId || null;
    const variant = variantId ? product.variants?.id(variantId) : null;
    if ((variantId && !variant) || (product.variants?.length && !variant)) fail('Choose a valid inventory variant.', 409);
    const key = `${product._id}:${variant?._id || ''}`;
    if (seenInventory.has(key)) fail('Combine duplicate inventory items into one material entry.');
    seenInventory.add(key);

    const previousPosEntry = request.usedMaterials.find((line) => line.source === 'shop'
      && line.billedByPOS
      && String(line.productId) === String(product._id)
      && String(line.variantId || '') === String(variant?._id || '')
      && (!usageId || String(line._id) === String(usageId)));
    const billedByPOS = entry.billedByPOS === true || Boolean(previousPosEntry);
    if (billedByPOS) await validatePosDeduction(request, product._id, variant?._id, quantity, session);

    normalized.push(retainExistingEntryIdentity(request, {
      ...(usageId ? { _id: usageId } : { _id: new mongoose.Types.ObjectId() }),
      productId: product._id,
      variantId: variant?._id || null,
      itemName: variant ? `${product.name} - ${variant.label}` : product.name,
      quantity,
      unitOfMeasure: unitOfMeasure || 'piece',
      source,
      billedByPOS,
      recordedBy: actor.actorId,
      recordedByRole: actor.actorRole,
      recordedAt: now
    }, reusedIds));
  }
  return normalized;
}

function inventoryIdentity(line) {
  return line?.source === 'shop' && !line.billedByPOS && line.productId
    ? `${line.productId}:${line.variantId || ''}`
    : null;
}

async function applyStockDelta({ line, delta, requestId, actor, action, reason, session }) {
  if (!delta) return null;
  const product = await Product.findById(line.productId).session(session);
  if (!product) fail('Inventory item for a recorded material no longer exists; resolve stock manually.', 409);
  const variant = line.variantId ? product.variants?.id(line.variantId) : null;
  if ((line.variantId && !variant) || (product.variants?.length && !variant)) {
    fail('Inventory variant for a recorded material no longer exists; resolve stock manually.', 409);
  }
  const stock = variant ? Number(variant.stock || 0) : Number(product.quantity || 0);
  const reserved = variant ? Number(variant.reservedQty || 0) : Number(product.reservedQty || 0);
  if (delta < 0 && (variant ? stock - reserved : getAvailableStock(product)) < -delta) {
    fail(`Insufficient available stock for ${line.itemName}.`, 409);
  }
  const nextStock = stock + delta;
  if (nextStock < 0) fail(`The stock adjustment would make ${line.itemName} negative.`, 409);
  if (variant) variant.stock = nextStock;
  else product.quantity = nextStock;
  await product.save({ session });

  await InventoryMovement.create([{
    eventId: randomUUID(),
    serviceRequestId: requestId,
    materialId: line._id,
    productId: product._id,
    variantId: variant?._id || null,
    itemName: line.itemName,
    quantityDelta: delta,
    stockBefore: stock,
    stockAfter: nextStock,
    unitOfMeasure: line.unitOfMeasure || 'piece',
    action,
    actorId: actor.actorId,
    actorRole: actor.actorRole,
    timestamp: new Date(),
    reason
  }], { session });
  return product._id;
}

async function applyMaterialChanges({ request, nextMaterials, actor, reason, session }) {
  const before = auditSnapshot(request);
  const previousById = new Map(request.usedMaterials.map((line) => [String(line._id), line]));
  const nextById = new Map(nextMaterials.map((line) => [String(line._id), line]));
  const changedProductIds = new Set();

  for (const usageId of new Set([...previousById.keys(), ...nextById.keys()])) {
    const previous = previousById.get(usageId);
    const next = nextById.get(usageId);
    const previousIdentity = inventoryIdentity(previous);
    const nextIdentity = inventoryIdentity(next);
    if (previousIdentity && previousIdentity === nextIdentity) {
      const delta = Number(previous.quantity) - Number(next.quantity);
      if (delta) {
        const productId = await applyStockDelta({
          line: next, delta, requestId: request._id, actor,
          action: 'service_usage_correction', reason, session
        });
        if (productId) changedProductIds.add(String(productId));
      }
      continue;
    }
    if (previousIdentity) {
      const productId = await applyStockDelta({
        line: previous, delta: Number(previous.quantity), requestId: request._id, actor,
        action: 'service_usage_correction', reason, session
      });
      if (productId) changedProductIds.add(String(productId));
    }
    if (nextIdentity) {
      const productId = await applyStockDelta({
        line: next, delta: -Number(next.quantity), requestId: request._id, actor,
        action: 'service_usage', reason, session
      });
      if (productId) changedProductIds.add(String(productId));
    }
  }

  request.usedMaterials = nextMaterials;
  request.materialVersion = Number(request.materialVersion || 0) + 1;
  await request.save({ session });
  await recordAuditChange({
    req: { admin: actor.actorRole === 'admin' ? { id: actor.actorId } : null,
      user: actor.actorRole === 'mechanic' ? { userId: actor.actorId, role: 'mechanic' } : null },
    session,
    recordType: 'service',
    before,
    after: request,
    action: 'service_materials_updated',
    reason
  });
  return [...changedProductIds];
}

const getInventoryMaterials = async (_req, res) => {
  try {
    const products = await Product.find({ isActive: { $ne: false } })
      .select('name category quantity reservedQty variants')
      .sort({ name: 1 })
      .lean();
    return res.json({
      products: products.map((product) => ({
        id: String(product._id),
        name: product.name,
        category: product.category,
        ...(product.variants?.length ? {
          variants: product.variants.map((variant) => ({
            id: String(variant._id),
            label: variant.label,
            available: Math.max(0, Number(variant.stock || 0) - Number(variant.reservedQty || 0))
          }))
        } : { available: getAvailableStock(product) })
      }))
    });
  } catch (error) {
    console.error('[getInventoryMaterials] error', error);
    return res.status(500).json({ message: 'Inventory materials could not be loaded.' });
  }
};

const saveServiceMaterials = async (req, res) => {
  let session;
  try {
    if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid service request ID.' });
    const actor = actorDetails(req);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 3 || reason.length > 300) return res.status(400).json({ message: 'Provide a reason between 3 and 300 characters.' });
    const expectedVersion = req.body?.expectedVersion;
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
      return res.status(400).json({ message: 'Refresh the service request before updating its materials.' });
    }
    session = await mongoose.startSession();
    let request;
    let changedProductIds = [];
    await session.withTransaction(async () => {
      request = await ServiceRequest.findById(req.params.id).session(session);
      if (!request) fail('Service request not found.', 404);
      if (Number(request.materialVersion || 0) !== expectedVersion) {
        fail('Service materials changed while you were editing. Refresh and try again.', 409);
      }
      if (['cancelled', 'declined'].includes(request.status) && actor.actorRole !== 'admin') {
        fail('Only an Admin can correct materials on a cancelled service request.', 403);
      }
      if (actor.actorRole === 'mechanic') {
        if (String(request.mechanic || request.mechanicId) !== String(actor.actorId)) fail('You can only record materials for your assigned service requests.', 403);
        if (request.status !== 'in-progress') fail('Materials can only be recorded while the service is in progress.', 409);
      } else if (!['in-progress', 'completed', 'cancelled'].includes(request.status)) {
        fail('Materials can only be recorded for an in-progress or completed service.', 409);
      }
      const nextMaterials = await normalizeMaterials(request, req.body?.materials, actor, session);
      if (request.status === 'cancelled'
        && nextMaterials.some((material) => !request.usedMaterials.id(material._id))) {
        fail('A cancelled service request can only correct previously recorded materials.', 409);
      }
      changedProductIds = await applyMaterialChanges({ request, nextMaterials, actor, reason, session });
    });
    await Promise.all(changedProductIds.map((productId) => evaluateLowStockAlert(productId)));
    return res.json({ serviceRequest: request });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error('[saveServiceMaterials] error', error);
    return res.status(500).json({ message: 'Service materials could not be saved.' });
  } finally {
    if (session) await session.endSession();
  }
};

const getServiceMaterialMovements = async (req, res) => {
  try {
    if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid service request ID.' });
    const request = await ServiceRequest.findById(req.params.id).select('_id mechanic mechanicId').lean();
    if (!request) return res.status(404).json({ message: 'Service request not found.' });
    if (req.user?.role === 'mechanic' && String(request.mechanic || request.mechanicId) !== String(req.user.userId)) {
      return res.status(403).json({ message: 'You can only view materials for your assigned service requests.' });
    }
    const movements = await InventoryMovement.find({ serviceRequestId: request._id }).sort({ timestamp: 1, _id: 1 }).lean();
    return res.json({ movements });
  } catch (error) {
    console.error('[getServiceMaterialMovements] error', error);
    return res.status(500).json({ message: 'Service material history could not be loaded.' });
  }
};

module.exports = {
  getInventoryMaterials,
  saveServiceMaterials,
  getServiceMaterialMovements
};
