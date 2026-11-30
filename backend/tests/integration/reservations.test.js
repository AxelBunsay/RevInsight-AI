import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import supertest from 'supertest';

const require = createRequire(import.meta.url);
const mongoose = require('mongoose');
const {
  app,
  BusinessRecord,
  Order,
  Product,
  Reservation,
  ServiceRequest,
  startReplicaSet,
  stopReplicaSet,
  clearCollections,
  mockCloudinary,
  createFixtures,
  signCustomer,
  signAdmin
} = require('./helpers');
const Cart = require('../../models/orderingModels/cart');
const { getRevenueEntries } = require('../../utils/revenue');

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pWQAAAAASUVORK5CYII=',
  'base64'
);
const api = supertest(app);

let fixtures;
let customerToken;
let secondCustomerToken;
let adminToken;

async function makeReservation(token, productId, qty = 1, itemFields = {}) {
  return api
    .post('/api/reservations')
    .set('Authorization', `Bearer ${token}`)
    .send({ items: [{ productId: String(productId), qty, ...itemFields }] });
}

async function makeMultiReservation(token, items) {
  return api.post('/api/reservations')
    .set('Authorization', 'Bearer ' + token)
    .send({ items });
}

const adminPost = (path) => api.post(path).set('Authorization', 'Bearer ' + adminToken);
const adminPut = (path) => api.put(path).set('Authorization', 'Bearer ' + adminToken);
const adminGet = (path) => api.get(path).set('Authorization', 'Bearer ' + adminToken);
const customerGet = (path) => api.get(path).set('Authorization', 'Bearer ' + customerToken);

async function submitPayment(token, reservationId, reference) {
  return api
    .post(`/api/reservations/${reservationId}/payment`)
    .set('Authorization', `Bearer ${token}`)
    .field('reference', reference)
    .attach('proof', png, { filename: 'receipt.png', contentType: 'image/png' });
}

async function createSubmittedReservation(token, qty = 1, reference = '1234567890') {
  const created = await makeReservation(token, fixtures.product._id, qty);
  expect(created.status).toBe(201);
  const submitted = await submitPayment(token, created.body.reservation._id, reference);
  expect(submitted.status).toBe(200);
  return submitted.body.reservation;
}

async function confirmReservation(reservationId) {
  return api
    .post(`/api/admin/reservations/${reservationId}/confirm`)
    .set('Authorization', `Bearer ${adminToken}`);
}

async function createVariantProduct(variants) {
  return Product.create({
    name: 'Integration Variant Part',
    price: 100,
    quantity: 0,
    category: 'Electrical',
    variants
  });
}

async function createConfirmedVariantReservation(product, variant, reference = '1234567890') {
  const created = await makeReservation(customerToken, product._id, 1, {
    variantId: String(variant._id)
  });
  expect(created.status).toBe(201);
  const submitted = await submitPayment(customerToken, created.body.reservation._id, reference);
  expect(submitted.status).toBe(200);
  expect((await confirmReservation(created.body.reservation._id)).status).toBe(200);
  return created.body.reservation;
}

describe('reservation business flow integration', () => {
  beforeAll(async () => {
    await startReplicaSet();
  });

  afterAll(async () => {
    await stopReplicaSet();
  });

  beforeEach(async () => {
    await clearCollections();
    await Cart.deleteMany({});
    mockCloudinary();
    fixtures = await createFixtures();
    customerToken = signCustomer(fixtures.customer);
    secondCustomerToken = signCustomer(fixtures.secondCustomer);
    adminToken = signAdmin(fixtures.admin);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates a reservation with computed total, down payment, and balance', async () => {
    const response = await makeReservation(customerToken, fixtures.product._id, 2);

    expect(response.status).toBe(201);
    expect(response.body.reservation).toMatchObject({
      total: 2000,
      downPaymentPercent: 30,
      downPaymentAmount: 600,
      balanceDue: 2000,
      status: 'Pending Down Payment'
    });

    const saved = await Reservation.findById(response.body.reservation._id).lean();
    expect(saved.total).toBe(2000);
    expect(saved.downPaymentAmount).toBe(600);
  });

  it('reserves only selected saved-cart quantities and keeps the remaining cart items', async () => {
    const otherProduct = await Product.create({
      name: 'Other Saved Cart Part',
      price: 75,
      quantity: 5,
      category: 'Electrical'
    });
    const cart = await Cart.create({
      customerName: 'Casey Customer',
      customerPhone: fixtures.customer.phoneNumber,
      items: [
        { productId: fixtures.product._id, productName: fixtures.product.name, price: fixtures.product.price, quantity: 3 },
        { productId: otherProduct._id, productName: otherProduct.name, price: otherProduct.price, quantity: 2 }
      ],
      totalPrice: fixtures.product.price * 3 + otherProduct.price * 2
    });

    const response = await api.post('/api/orders/checkout')
      .set('Authorization', 'Bearer ' + customerToken)
      .send({ items: [{ productId: String(fixtures.product._id), qty: 1 }] });

    expect(response.status).toBe(201);
    expect(response.body.reservation.items).toHaveLength(1);
    expect(String(response.body.reservation.items[0].productId)).toBe(String(fixtures.product._id));
    const savedCart = await Cart.findById(cart._id);
    expect(savedCart.items.map((item) => [String(item.productId), item.quantity])).toEqual([
      [String(fixtures.product._id), 2],
      [String(otherProduct._id), 2]
    ]);
  });

  it('rejects selected saved-cart quantities greater than the stored quantity', async () => {
    const cart = await Cart.create({
      customerName: 'Casey Customer',
      customerPhone: fixtures.customer.phoneNumber,
      items: [{ productId: fixtures.product._id, productName: fixtures.product.name, price: fixtures.product.price, quantity: 1 }],
      totalPrice: fixtures.product.price
    });

    const response = await api.post('/api/orders/checkout')
      .set('Authorization', 'Bearer ' + customerToken)
      .send({ items: [{ productId: String(fixtures.product._id), qty: 2 }] });

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/not available in your saved cart/i);
    expect(await Reservation.countDocuments()).toBe(0);
    expect((await Cart.findById(cart._id)).items[0].quantity).toBe(1);
  });

  it('reserves only the selected variant and uses its server price', async () => {
    const product = await createVariantProduct([
      { brand: 'Honda', model: 'TMX 125', price: 250, stock: 3 },
      { brand: 'Yamaha', model: 'YTX 125', price: 400, stock: 4 }
    ]);
    const [variantA, variantB] = product.variants;
    const created = await makeReservation(customerToken, product._id, 1, {
      variantId: String(variantA._id),
      price: 0
    });

    expect(created.status).toBe(201);
    expect(created.body.reservation).toMatchObject({
      total: 250,
      items: [{
        variantId: String(variantA._id),
        variantLabel: 'Honda TMX 125',
        name: 'Integration Variant Part - Honda TMX 125',
        unitPrice: 250
      }]
    });
    const submitted = await submitPayment(customerToken, created.body.reservation._id, '1234567890');
    expect(submitted.status).toBe(200);
    expect((await confirmReservation(created.body.reservation._id)).status).toBe(200);

    const savedProduct = await Product.findById(product._id);
    expect(savedProduct.variants.id(variantA._id).reservedQty).toBe(1);
    expect(savedProduct.variants.id(variantB._id).reservedQty).toBe(0);
    expect(savedProduct).toMatchObject({ quantity: 7, reservedQty: 1 });
  });

  it('rejects a reservation for an out-of-stock variant with 409', async () => {
    const product = await createVariantProduct([
      { size: '70/90-17', price: 500, stock: 0 }
    ]);
    const response = await makeReservation(customerToken, product._id, 1, {
      variantId: String(product.variants[0]._id)
    });

    expect(response.status).toBe(409);
  });

  it('requires a variant ID when reserving a product with variants', async () => {
    const product = await createVariantProduct([
      { color: 'Black', price: 300, stock: 2 }
    ]);
    const response = await makeReservation(customerToken, product._id);

    expect(response.status).toBe(400);
    expect(response.body.message).toContain('Choose a variant');
  });

  it('continues to reserve products without variants using server price and stock', async () => {
    const response = await makeReservation(customerToken, fixtures.product._id, 1, { price: 1 });

    expect(response.status).toBe(201);
    expect(response.body.reservation).toMatchObject({
      total: 1000,
      items: [{ unitPrice: 1000, name: 'Integration Brake Pad' }]
    });
  });

  it('returns available variant stock and filters by case-insensitive fitment', async () => {
    const product = await createVariantProduct([
      { brand: 'Honda', model: 'TMX 125', price: 250, stock: 3 },
      { size: '1 L', price: 90, stock: 2 }
    ]);
    product.variants[0].reservedQty = 1;
    await product.save();

    const response = await api.get('/api/products?brand=honda&model=tmx%20125');

    expect(response.status).toBe(200);
    expect(response.body.products).toHaveLength(1);
    expect(response.body.products[0].variants[0]).toMatchObject({
      brand: 'Honda',
      model: 'TMX 125',
      label: 'Honda TMX 125',
      price: 250,
      stock: 2,
      availableStock: 2,
      availabilityStatus: 'available'
    });
    expect(response.body.products[0].variants[0]).not.toHaveProperty('reservedQty');
  });

  it('serves guest catalog data with accurate purchasable, reserved, and out-of-stock states', async () => {
    await Product.create([
      { name: 'Public Available Item', price: 100, quantity: 5, reservedQty: 2, category: 'Electrical' },
      { name: 'Public Reserved Item', price: 100, quantity: 4, reservedQty: 4, category: 'Electrical' },
      { name: 'Public Empty Item', price: 100, quantity: 0, reservedQty: 0, category: 'Electrical' }
    ]);
    const reservedVariantProduct = await createVariantProduct([
      { size: 'Reserved size', price: 100, stock: 3, reservedQty: 3 }
    ]);

    const [
      productsResponse,
      servicesResponse,
      profileResponse,
      reservationsResponse,
      mechanicsResponse,
      mechanicProfileResponse,
      mechanicsAdminResponse,
      adminResponse,
      productMutationResponse,
      serviceRequestResponse,
      checkoutResponse
    ] = await Promise.all([
      api.get('/api/products?limit=50'),
      api.get('/api/services'),
      api.get('/api/users/profile'),
      api.get('/api/reservations'),
      api.get('/api/mechanics/available'),
      api.get('/api/mechanics/profile'),
      api.get('/api/mechanics/all'),
      api.get('/api/admin/reservations'),
      api.post('/api/products').send({
        name: 'Unauthorized Guest Product',
        price: 100,
        quantity: 1,
        category: 'Electrical'
      }),
      api.post('/api/services/bookings').send([]),
      api.post('/api/orders/checkout').send({})
    ]);

    expect(productsResponse.status).toBe(200);
    expect(servicesResponse.status).toBe(200);
    expect(productsResponse.body.products.find((item) => item.name === 'Public Available Item')).toMatchObject({
      availableQuantity: 3,
      availabilityStatus: 'available'
    });
    expect(productsResponse.body.products.find((item) => item.name === 'Public Reserved Item')).toMatchObject({
      availableQuantity: 0,
      availabilityStatus: 'reserved'
    });
    expect(productsResponse.body.products.find((item) => item.name === 'Public Empty Item')).toMatchObject({
      availableQuantity: 0,
      availabilityStatus: 'out-of-stock'
    });
    const reservedVariant = productsResponse.body.products
      .find((item) => item._id === String(reservedVariantProduct._id)).variants[0];
    expect(reservedVariant).toMatchObject({
      stock: 0,
      availableStock: 0,
      availabilityStatus: 'reserved'
    });
    expect(profileResponse.status).toBe(401);
    expect(reservationsResponse.status).toBe(401);
    expect(mechanicsResponse.status).toBe(401);
    expect(mechanicProfileResponse.status).toBe(401);
    expect(mechanicsAdminResponse.status).toBe(401);
    expect(adminResponse.status).toBe(401);
    expect(productMutationResponse.status).toBe(401);
    expect(serviceRequestResponse.status).toBe(401);
    expect(checkoutResponse.status).toBe(401);
  });

  it('returns stable product pages without repeating products across page boundaries', async () => {
    await Product.create([
      { _id: new mongoose.Types.ObjectId('000000000000000000000003'), name: 'Page Part C', price: 30, quantity: 1, category: 'Electrical' },
      { _id: new mongoose.Types.ObjectId('000000000000000000000001'), name: 'Page Part A', price: 10, quantity: 1, category: 'Electrical' },
      { _id: new mongoose.Types.ObjectId('000000000000000000000002'), name: 'Page Part B', price: 20, quantity: 1, category: 'Electrical' }
    ]);
    const expectedIds = (await Product.find({ isActive: { $ne: false } }).sort({ _id: 1 }).select('_id').lean())
      .map((product) => String(product._id));
    const pages = await Promise.all(expectedIds.map((_, index) => api.get(`/api/products?page=${index + 1}&limit=1`)));
    const pagedIds = pages.flatMap((response) => response.body.products.map((product) => product._id));

    expect(pages.every((response) => response.status === 200)).toBe(true);
    expect(pagedIds).toEqual(expectedIds);
    expect(new Set(pagedIds).size).toBe(expectedIds.length);
  });

  it('normalizes and rejects product categories through both inventory controllers', async () => {
    const inventoryCreate = await adminPost('/api/dashboard/inventory').send({
      name: 'Mixed Case Inventory',
      price: 100,
      quantity: 2,
      category: 'bRAkEs'
    });
    const productCreate = await adminPost('/api/products').send({
      name: 'Mixed Case Product',
      price: 200,
      quantity: 3,
      category: 'oIl & fLuIdS'
    });

    expect(inventoryCreate.status).toBe(201);
    expect(inventoryCreate.body.data.category).toBe('Brakes');
    expect(productCreate.status).toBe(201);
    expect(productCreate.body.product.category).toBe('Oil & Fluids');

    const inventoryUpdate = await adminPut(`/api/dashboard/inventory/${inventoryCreate.body.data._id}`).send({
      name: 'Mixed Case Inventory',
      price: 100,
      quantity: 2,
      category: 'sEaT wOrKs'
    });
    const productUpdate = await adminPut(`/api/products/${productCreate.body.product._id}`).send({
      name: 'Mixed Case Product',
      price: 200,
      quantity: 3,
      category: 'tIrEs & wHeElS'
    });

    expect(inventoryUpdate.status).toBe(200);
    expect(inventoryUpdate.body.data.category).toBe('Seat Works');
    expect(productUpdate.status).toBe(200);
    expect(productUpdate.body.product.category).toBe('Tires & Wheels');

    const rejectedResponses = await Promise.all([
      adminPost('/api/dashboard/inventory').send({
        name: 'Unknown Inventory Category',
        price: 100,
        quantity: 1,
        category: 'Parts'
      }),
      adminPost('/api/products').send({
        name: 'Unknown Product Category',
        price: 100,
        quantity: 1,
        category: 'Accessories'
      }),
      adminPut(`/api/dashboard/inventory/${inventoryCreate.body.data._id}`).send({
        name: 'Mixed Case Inventory',
        price: 100,
        quantity: 2,
        category: 'Parts'
      }),
      adminPut(`/api/products/${productCreate.body.product._id}`).send({
        name: 'Mixed Case Product',
        price: 200,
        quantity: 3,
        category: 'Accessories'
      })
    ]);

    rejectedResponses.forEach((response) => {
      expect(response.status).toBe(400);
      expect(response.body.fieldErrors.category).toContain('Choose a category from:');
    });
  });

  it('creates inventory variants with computed labels and ignores client labels and reserved stock', async () => {
    const response = await adminPost('/api/products').send({
      name: 'New Variant Product',
      category: 'Tires & Wheels',
      variants: [
        {
          brand: 'Honda',
          model: 'TMX 125',
          price: 1,
          stock: 4,
          reservedQty: 3,
          label: 'Client supplied label'
        }
      ]
    });

    expect(response.status).toBe(201);
    expect(response.body.product).toMatchObject({
      price: 1,
      quantity: 4,
      variants: [{
        brand: 'Honda',
        model: 'TMX 125',
        label: 'Honda TMX 125',
        stock: 4,
      }]
    });
    const savedProduct = await Product.findById(response.body.product._id);
    expect(savedProduct.reservedQty).toBe(0);
    expect(savedProduct.variants[0].reservedQty).toBe(0);
  });

  it('uploads variant photos through the existing Cloudinary product-image handling', async () => {
    const response = await adminPost('/api/products')
      .field('name', 'Variant Image Product')
      .field('category', 'Accessory')
      .field('variants', JSON.stringify([{ color: 'Red', price: 50, stock: 1 }]))
      .attach('variantImage_0', png, { filename: 'variant.png', contentType: 'image/png' });

    expect(response.status).toBe(201);
    expect(response.body.product.variants[0]).toMatchObject({
      imageUrl: 'https://cloudinary.invalid/receipt-1.png'
    });
    const product = await Product.findById(response.body.product._id);
    expect(product.variants[0].imagePublicId).toBe('integration/receipt-1');
  });

  it('updates variant inventory through the admin inventory endpoint', async () => {
    const product = await createVariantProduct([
      { brand: 'Honda', model: 'TMX 125', price: 250, stock: 3 }
    ]);
    const variant = product.variants[0];
    const response = await adminPut(`/api/dashboard/inventory/${product._id}`).send({
      name: product.name,
      category: product.category,
      price: 9999,
      quantity: 999,
      variants: [{
        _id: String(variant._id),
        brand: 'Yamaha',
        model: 'YTX 125',
        price: 400,
        stock: 5,
        reservedQty: 4,
        label: 'Untrusted label'
      }]
    });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      price: 400,
      quantity: 5,
      reservedQty: 0,
      variants: [{
        brand: 'Yamaha',
        model: 'YTX 125',
        price: 400,
        stock: 5,
        reservedQty: 0,
        label: 'Yamaha YTX 125'
      }]
    });
  });

  it('returns variants from the admin inventory list and detail endpoints', async () => {
    const product = await createVariantProduct([
      { brand: 'Honda', size: '1 L', price: 250, stock: 3 }
    ]);

    const [list, detail] = await Promise.all([
      adminGet('/api/dashboard/inventory'),
      adminGet(`/api/dashboard/inventory/${product._id}`)
    ]);

    for (const response of [list, detail]) {
      expect(response.status).toBe(200);
      const item = response === list
        ? response.body.data.find((entry) => entry._id === String(product._id))
        : response.body.data;
      expect(item.variants[0]).toMatchObject({
        brand: 'Honda',
        model: '',
        size: '1 L',
        color: '',
        label: 'Honda - 1 L',
        price: 250,
        stock: 3,
        reservedQty: 0,
        imageUrl: ''
      });
    }
  });

  it('paginates admin inventory deterministically and reports the full search total', async () => {
    const createdProducts = await Product.create(Array.from({ length: 25 }, (_, index) => ({
      _id: new mongoose.Types.ObjectId(String(index + 1).padStart(24, '0')),
      name: `Inventory Page Test ${index + 1}`,
      price: 100 + index,
      quantity: 1,
      category: 'Electrical'
    })));
    expect(createdProducts.every((product) => product.createdAt === undefined)).toBe(true);

    const pages = await Promise.all([1, 2, 3].map((page) => adminGet(
      `/api/dashboard/inventory?page=${page}&limit=12&search=Inventory%20Page%20Test`
    )));
    const pageIds = pages.flatMap((response) => response.body.data.map((product) => product._id));
    const expectedIds = createdProducts
      .map((product) => String(product._id))
      .sort((left, right) => right.localeCompare(left));

    expect(pages.every((response) => response.status === 200)).toBe(true);
    expect(pages.map((response) => response.body.data.length)).toEqual([12, 12, 1]);
    expect(pages[0].body.pagination).toMatchObject({ totalRecords: 25, totalPages: 3 });
    expect(pageIds).toEqual(expectedIds);
    expect(new Set(pageIds).size).toBe(createdProducts.length);
  });

  it('rejects reducing a variant stock below its reserved quantity', async () => {
    const product = await createVariantProduct([
      { brand: 'Honda', model: 'TMX 125', price: 250, stock: 3 }
    ]);
    const variant = product.variants[0];
    await createConfirmedVariantReservation(product, variant);

    const response = await adminPut(`/api/dashboard/inventory/${product._id}`).send({
      name: product.name,
      category: product.category,
      price: 250,
      quantity: 0,
      variants: [{
        _id: String(variant._id),
        brand: 'Honda',
        model: 'TMX 125',
        price: 250,
        stock: 0
      }]
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toContain('reserved units');
  });

  it('decrements only the selected variant stock when pickup is completed', async () => {
    const product = await createVariantProduct([
      { brand: 'Honda', model: 'TMX 125', price: 250, stock: 3 },
      { brand: 'Yamaha', model: 'YTX 125', price: 400, stock: 4 }
    ]);
    const [variantA, variantB] = product.variants;
    const reservation = await createConfirmedVariantReservation(product, variantA);

    const response = await adminPost(`/api/admin/reservations/${reservation._id}/complete`);

    expect(response.status).toBe(200);
    const savedProduct = await Product.findById(product._id);
    expect(savedProduct.variants.id(variantA._id).toObject()).toMatchObject({ stock: 2, reservedQty: 0 });
    expect(savedProduct.variants.id(variantB._id).toObject()).toMatchObject({ stock: 4, reservedQty: 0 });
    expect(await BusinessRecord.findOne({ sourceId: reservation._id })).toMatchObject({
      category: 'Electrical',
      itemName: 'Integration Variant Part - Honda TMX 125'
    });
  });

  it('records completed reservation sales by category and remains idempotent', async () => {
    const electrical = await Product.create({
      name: 'Integration Electrical Part',
      price: 500,
      quantity: 2,
      category: 'Electrical'
    });
    const created = await makeMultiReservation(customerToken, [
      { productId: String(fixtures.product._id), qty: 1 },
      { productId: String(electrical._id), qty: 1 }
    ]);
    expect(created.status).toBe(201);
    const submitted = await submitPayment(customerToken, created.body.reservation._id, '1234567890');
    expect(submitted.status).toBe(200);
    expect((await confirmReservation(created.body.reservation._id)).status).toBe(200);

    const completed = await adminPost(`/api/admin/reservations/${created.body.reservation._id}/complete`);
    expect(completed.status).toBe(200);
    const records = await BusinessRecord.find({ sourceId: created.body.reservation._id }).sort({ category: 1 }).lean();
    expect(records.map(({ category, amount }) => ({ category, amount }))).toEqual([
      { category: 'Brakes', amount: 1000 },
      { category: 'Electrical', amount: 500 }
    ]);
    expect(records.reduce((sum, record) => sum + record.amount, 0)).toBe(completed.body.reservation.total);

    const transactions = await adminGet('/api/dashboard/business-records?type=item&limit=10');
    expect(transactions.status).toBe(200);
    expect(transactions.body.data.filter((record) => record.isReservation)).toHaveLength(1);
    expect(transactions.body.pagination.totalRecords).toBe(1);
    expect(transactions.body.counts).toMatchObject({ all: 1, items: 1 });
    expect(transactions.body.totalAmount).toBe(completed.body.reservation.total);

    const repeated = await adminPost(`/api/admin/reservations/${created.body.reservation._id}/complete`);
    expect(repeated.status).toBe(409);
    expect(await BusinessRecord.countDocuments({ sourceId: created.body.reservation._id })).toBe(2);

    const entries = await getRevenueEntries({
      Order,
      Reservation,
      ServiceRequest,
      Product
    });
    const reservationEntries = entries.filter((entry) => entry.recordId === String(created.body.reservation._id));
    expect(reservationEntries.reduce((sum, entry) => sum + entry.revenue, 0)).toBe(completed.body.reservation.total);
  });

  it('releases the selected variant hold when a confirmed reservation is cancelled', async () => {
    const product = await createVariantProduct([
      { size: '1 L', price: 90, stock: 5 },
      { color: 'Black', price: 300, stock: 2 }
    ]);
    const [variantA, variantB] = product.variants;
    const reservation = await createConfirmedVariantReservation(product, variantA);

    const response = await adminPost(`/api/admin/reservations/${reservation._id}/cancel`)
      .send({ reason: 'Customer changed their mind.', refundDecision: 'refunded' });

    expect(response.status).toBe(200);
    const savedProduct = await Product.findById(product._id);
    expect(savedProduct.variants.id(variantA._id).reservedQty).toBe(0);
    expect(savedProduct.variants.id(variantB._id).reservedQty).toBe(0);
  });

  it('releases the selected variant hold when its reservation expires', async () => {
    const product = await createVariantProduct([
      { size: '1 L', price: 90, stock: 5 },
      { color: 'Black', price: 300, stock: 2 }
    ]);
    const [variantA] = product.variants;
    const reservation = await createConfirmedVariantReservation(product, variantA);

    await Reservation.updateOne({ _id: reservation._id }, { $set: { reservedUntil: new Date(Date.now() - 1) } });
    const response = await customerGet('/api/reservations');

    expect(response.status).toBe(200);
    expect((await Reservation.findById(reservation._id)).status).toBe('Expired');
    const savedProduct = await Product.findById(product._id);
    expect(savedProduct.variants.id(variantA._id).reservedQty).toBe(0);
    expect(savedProduct.variants.id(variantA._id).stock).toBe(5);
  });

  it('keeps the checkout hold while a rejected payment awaits resubmission', async () => {
    const product = await createVariantProduct([
      { color: 'Red', price: 100, stock: 2 }
    ]);
    const variant = product.variants[0];
    const created = await makeReservation(customerToken, product._id, 1, {
      variantId: String(variant._id)
    });
    const submitted = await submitPayment(customerToken, created.body.reservation._id, '1234567890');
    expect(submitted.status).toBe(200);

    const response = await adminPost(`/api/admin/reservations/${created.body.reservation._id}/reject`)
      .send({ reason: 'Receipt details are not legible.' });

    expect(response.status).toBe(200);
    expect((await Product.findById(product._id)).variants[0].reservedQty).toBe(1);
  });

  it('prevents a second customer from reserving more than remaining stock', async () => {
    const first = await createSubmittedReservation(customerToken, 4);
    const confirmed = await confirmReservation(first._id);
    expect(confirmed.status).toBe(200);

    const response = await makeReservation(secondCustomerToken, fixtures.product._id, 2);

    expect(response.status).toBe(409);
    expect(response.body.message).toContain('Only 1');
  });

  it('moves a reservation to Payment Submitted with a reference and receipt', async () => {
    const created = await makeReservation(customerToken, fixtures.product._id);
    const response = await submitPayment(
      customerToken,
      created.body.reservation._id,
      '1234567890'
    );

    expect(response.status).toBe(200);
    expect(response.body.reservation).toMatchObject({
      status: 'Payment Submitted',
      paymentReference: '1234567890'
    });
    const saved = await Reservation.findById(created.body.reservation._id).lean();
    expect(saved.paymentProofPublicId).toBe('integration/receipt-1');
    expect(saved.paymentSubmissions).toHaveLength(1);
  });

  it('rejects a duplicate payment reference number', async () => {
    await createSubmittedReservation(customerToken, 1, '1234567890');
    const second = await makeReservation(secondCustomerToken, fixtures.product._id);

    const response = await submitPayment(
      secondCustomerToken,
      second.body.reservation._id,
      '1234567890'
    );

    expect(response.status).toBe(409);
    expect(response.body.message).toBe('This reference number was already used.');
  });

  it('admin confirmation reserves the requested product stock', async () => {
    const submitted = await createSubmittedReservation(customerToken, 2);

    const response = await confirmReservation(submitted._id);

    expect(response.status).toBe(200);
    expect(response.body.reservation.status).toBe('Reserved');
    const product = await Product.findById(fixtures.product._id).lean();
    expect(product.reservedQty).toBe(2);
  });

  it('admin rejection returns the reservation to Pending Down Payment with a reason', async () => {
    const submitted = await createSubmittedReservation(customerToken);

    const response = await api
      .post(`/api/admin/reservations/${submitted._id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Receipt details are not legible.' });

    expect(response.status).toBe(200);
    expect(response.body.reservation).toMatchObject({
      status: 'Pending Down Payment',
      rejectionReason: 'Receipt details are not legible.'
    });
    const saved = await Reservation.findById(submitted._id).lean();
    expect(saved.paymentDueAt).toBeInstanceOf(Date);
  });

  it('completes pickup, lowers stock, clears balance, and creates one revenue record', async () => {
    const submitted = await createSubmittedReservation(customerToken, 2);
    const confirmed = await confirmReservation(submitted._id);
    expect(confirmed.status).toBe(200);

    const completed = await api
      .post(`/api/admin/reservations/${submitted._id}/complete`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(completed.status).toBe(200);
    expect(completed.body.reservation).toMatchObject({ status: 'Completed', balanceDue: 0 });
    const product = await Product.findById(fixtures.product._id).lean();
    expect(product).toMatchObject({ quantity: 3, reservedQty: 0 });
    expect(await BusinessRecord.countDocuments({
      recordType: 'product',
      sourceId: submitted._id
    })).toBe(1);
  });

  it('expires an unpaid reservation after its payment deadline', async () => {
    const created = await makeReservation(customerToken, fixtures.product._id);

    await Reservation.updateOne({ _id: created.body.reservation._id }, { $set: { paymentDueAt: new Date(Date.now() - 1) } });
    const response = await api
      .get('/api/reservations')
      .set('Authorization', `Bearer ${customerToken}`);

    expect(response.status).toBe(200);
    const reservation = await Reservation.findById(created.body.reservation._id).lean();
    expect(reservation.status).toBe('Expired');
    expect(reservation.cancelReason).toBe('The down payment deadline passed.');
  });

  it('expires a Reserved reservation after hold days and releases its stock', async () => {
    const submitted = await createSubmittedReservation(customerToken, 2);
    expect((await confirmReservation(submitted._id)).status).toBe(200);

    await Reservation.updateOne({ _id: submitted._id }, { $set: { reservedUntil: new Date(Date.now() - 1) } });
    const response = await api
      .get('/api/reservations')
      .set('Authorization', `Bearer ${customerToken}`);

    expect(response.status).toBe(200);
    const reservation = await Reservation.findById(submitted._id).lean();
    const product = await Product.findById(fixtures.product._id).lean();
    expect(reservation.status).toBe('Expired');
    expect(product.reservedQty).toBe(0);
  });

  it('does not allow a customer to cancel while payment is submitted', async () => {
    const submitted = await createSubmittedReservation(customerToken);

    const response = await api
      .post(`/api/reservations/${submitted._id}/cancel`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ reason: 'Please cancel this.' });

    expect(response.status).toBe(409);
    expect(response.body.message).toBe(
      'The shop is reviewing your payment. Contact the shop to cancel.'
    );
    expect((await Reservation.findById(submitted._id).lean()).status).toBe('Payment Submitted');
  });

  it('does not allow a customer to read another customer reservation', async () => {
    const created = await makeReservation(customerToken, fixtures.product._id);

    const response = await api
      .get(`/api/reservations/${created.body.reservation._id}`)
      .set('Authorization', `Bearer ${secondCustomerToken}`);

    expect(response.status).toBe(404);
    expect(response.body.message).toBe('Reservation not found.');
  });

  const reservationSettingsPayload = (overrides = {}) => ({
    downPaymentPercent: 30,
    pendingPaymentHours: 24,
    holdDays: 3,
    paymentInstructions: {
      methodName: 'GCash',
      accountName: 'Integration Shop',
      accountNumber: '09170000000'
    },
    pickupAddress: '',
    pickupHours: '',
    contactNumber: '09000000000',
    ...overrides
  });

  it('rejects pickup addresses over 150 characters with a field-specific error', async () => {
    const response = await adminPut('/api/admin/reservations/settings')
      .send(reservationSettingsPayload({ pickupAddress: 'A'.repeat(151) }));

    expect(response.status).toBe(400);
    expect(response.body.fieldErrors.pickupAddress).toBe('Pickup address must be 150 characters or fewer.');
    expect(response.body.message).toBe('Pickup address must be 150 characters or fewer.');
  });

  it('rejects pickup hours over 80 characters with a field-specific error', async () => {
    const response = await adminPut('/api/admin/reservations/settings')
      .send(reservationSettingsPayload({ pickupHours: 'H'.repeat(81) }));

    expect(response.status).toBe(400);
    expect(response.body.fieldErrors.pickupHours).toBe('Pickup hours must be 80 characters or fewer.');
    expect(response.body.message).toBe('Pickup hours must be 80 characters or fewer.');
  });

  it('rejects shop contact numbers that do not match the mobile format', async () => {
    const tooLong = await adminPut('/api/admin/reservations/settings')
      .send(reservationSettingsPayload({ contactNumber: '1'.repeat(41) }));
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.fieldErrors.contactNumber).toBe('Enter a valid mobile number (11 digits, starts with 09)');

    const invalid = await adminPut('/api/admin/reservations/settings')
      .send(reservationSettingsPayload({ contactNumber: '0917-ABC-1234' }));
    expect(invalid.status).toBe(400);
    expect(invalid.body.fieldErrors.contactNumber)
      .toBe('Enter a valid mobile number (11 digits, starts with 09)');
  });

  it('saves and returns the pickup address, hours and shop contact number', async () => {
    const pickupAddress = 'Unit 4, 44 Long Road, Barangay San Isidro, Quezon City';
    const response = await adminPut('/api/admin/reservations/settings')
      .send(reservationSettingsPayload({
        pickupAddress,
        pickupHours: 'Mon-Sat 9:00 AM to 6:00 PM',
        contactNumber: '09171234567'
      }));

    expect(response.status).toBe(200);
    expect(response.body.settings).toMatchObject({
      pickupAddress,
      pickupHours: 'Mon-Sat 9:00 AM to 6:00 PM',
      contactNumber: '09171234567'
    });

    const customerSettings = await api.get('/api/reservations/shop-settings');
    expect(customerSettings.status).toBe(200);
    expect(customerSettings.body.settings).toMatchObject({
      pickupAddress,
      pickupHours: 'Mon-Sat 9:00 AM to 6:00 PM',
      contactNumber: '09171234567'
    });
  });

  it('includes the saved shop contact number when loading the admin reservation settings form', async () => {
    const response = await adminGet('/api/admin/reservations/settings');

    expect(response.status).toBe(200);
    expect(response.body.settings.contactNumber).toBe(fixtures.settings.contactNumber);
  });
});
