import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WalkInPOS from './WalkInPOS';
import {
  addWalkInCartItem,
  createWalkInCheckoutPayload,
  getWalkInProductChoices,
  getWalkInTotal,
  searchWalkInProducts,
  setWalkInCartQuantity,
  shouldConfirmWalkInClose,
  trapWalkInModalTab
} from './walkInPosHelpers';

afterEach(() => {
  vi.unstubAllGlobals();
});

const products = [
  {
    _id: 'product-oil',
    name: 'Engine Oil',
    category: 'Lubricants',
    available: 2,
    price: 250,
    variants: [
      { _id: 'variant-small', label: 'Small', sku: 'OIL-S', price: 250, stock: 3, reservedQty: 1 },
      { _id: 'variant-large', label: 'Large', sku: 'OIL-L', price: 410, stock: 0, reservedQty: 0 }
    ]
  },
  {
    _id: 'product-chain',
    name: 'Drive Chain',
    category: 'Drivetrain',
    sku: 'CH-100',
    price: 800,
    available: 1
  }
];

describe('Walk-in POS catalog and cart behavior', () => {
  it('creates catalog rows from actual product and variant stock, price, SKU, and category fields', () => {
    const choices = getWalkInProductChoices(products);

    expect(choices.map(({ id, price, available }) => ({ id, price, available }))).toEqual([
      { id: 'variant-small', price: 250, available: 2 },
      { id: 'variant-large', price: 410, available: 0 },
      { id: 'product-chain', price: 800, available: 1 }
    ]);
  });

  it.each([
    ['engine', 'Engine Oil'],
    ['OIL-L', 'Large'],
    ['lubricants', 'Engine Oil'],
    ['CH-100', 'Drive Chain']
  ])('searches product name, SKU, and category for %s', (query, expectedName) => {
    const choices = getWalkInProductChoices(products);
    expect(searchWalkInProducts(choices, query).some((choice) =>
      choice.productName === expectedName || choice.variantLabel === expectedName
    )).toBe(true);
  });

  it('adds products, increments quantity, and never exceeds available stock', () => {
    const [availableChoice, unavailableChoice] = getWalkInProductChoices(products);
    const emptyCart = [];
    const first = addWalkInCartItem(emptyCart, availableChoice);
    const second = addWalkInCartItem(first, availableChoice);

    expect(first).toHaveLength(1);
    expect(second[0].quantity).toBe(2);
    expect(addWalkInCartItem(second, availableChoice)).toBe(second);
    expect(addWalkInCartItem(emptyCart, unavailableChoice)).toBe(emptyCart);
  });

  it('allows only positive whole cart quantities within the available stock', () => {
    const [choice] = getWalkInProductChoices(products);
    const cart = addWalkInCartItem([], choice);

    expect(setWalkInCartQuantity(cart, choice.id, 2)[0].quantity).toBe(2);
    expect(setWalkInCartQuantity(cart, choice.id, 3)).toEqual(cart);
    expect(setWalkInCartQuantity(cart, choice.id, 0)).toEqual(cart);
    expect(setWalkInCartQuantity(cart, choice.id, 1.5)).toEqual(cart);
  });

  it('calculates the display total and builds a backend-authoritative checkout payload', () => {
    const [choice] = getWalkInProductChoices(products);
    const cart = setWalkInCartQuantity(addWalkInCartItem([], choice), choice.id, 2);
    const service = { _id: 'service-1', price: 500, mechanicFee: 200 };

    expect(getWalkInTotal(cart, service)).toBe(1200);
    expect(createWalkInCheckoutPayload({
      requestKey: 'visit-request-key',
      method: 'GCash',
      items: cart,
      serviceId: service._id
    })).toEqual({
      requestKey: 'visit-request-key',
      method: 'GCash',
      items: [{ productId: 'product-oil', variantId: 'variant-small', quantity: 2 }],
      serviceId: 'service-1'
    });
    expect(createWalkInCheckoutPayload({
      requestKey: 'service-only-key',
      method: 'Cash',
      items: [],
      serviceId: service._id
    }).items).toEqual([]);
  });

  it('requires confirmation before closing a non-empty cart or service-only selection', () => {
    expect(shouldConfirmWalkInClose([], '')).toBe(false);
    expect(shouldConfirmWalkInClose([{ id: 'item' }], '')).toBe(true);
    expect(shouldConfirmWalkInClose([], 'service-1')).toBe(true);
  });
});

describe('Walk-in POS modal access and focus behavior', () => {
  it('shows a modal launcher while keeping the POS dialog closed initially', () => {
    const markup = renderToStaticMarkup(createElement(WalkInPOS, { onChange: vi.fn() }));

    expect(markup).toContain('Walk-in POS');
    expect(markup).toContain('walk-in-pos__launch');
    expect(markup).not.toContain('role="dialog"');
    expect(markup).not.toContain('Current cart');
  });

  it('traps forward and reverse Tab navigation at the dialog boundaries', () => {
    const first = { focus: vi.fn(), hidden: false, getAttribute: () => null };
    const last = { focus: vi.fn(), hidden: false, getAttribute: () => null };
    const dialog = {
      querySelectorAll: () => [first, last],
      contains: () => true,
      focus: vi.fn()
    };
    vi.stubGlobal('document', { activeElement: last });
    const forwardEvent = { key: 'Tab', shiftKey: false, preventDefault: vi.fn() };

    trapWalkInModalTab(forwardEvent, dialog);
    expect(forwardEvent.preventDefault).toHaveBeenCalledOnce();
    expect(first.focus).toHaveBeenCalledOnce();

    vi.stubGlobal('document', { activeElement: first });
    const reverseEvent = { key: 'Tab', shiftKey: true, preventDefault: vi.fn() };
    trapWalkInModalTab(reverseEvent, dialog);
    expect(reverseEvent.preventDefault).toHaveBeenCalledOnce();
    expect(last.focus).toHaveBeenCalledOnce();
  });
});
