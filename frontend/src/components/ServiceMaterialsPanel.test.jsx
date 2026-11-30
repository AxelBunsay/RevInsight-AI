import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ServiceMaterialsPanel from './ServiceMaterialsPanel';
import {
  changeMaterialSource,
  getMaterialQuantityConstraints,
  isValidMaterialQuantity
} from './serviceMaterialsQuantity.js';

const renderPanel = (material) => renderToStaticMarkup(
  <ServiceMaterialsPanel
    serviceRequest={{ _id: 'request-1', status: 'in-progress', usedMaterials: [material] }}
    editable
    loadInventory={() => Promise.resolve({ products: [] })}
    saveMaterials={() => Promise.resolve({})}
    onSaved={() => {}}
  />
);

describe('service material quantity input', () => {
  it('accepts the default whole quantity for shop inventory', () => {
    const material = {
      _id: 'usage-1',
      source: 'shop',
      productId: 'product-1',
      itemName: 'Brake pad',
      quantity: 1,
      unitOfMeasure: 'piece'
    };

    expect(getMaterialQuantityConstraints('shop')).toEqual({ min: 1, max: 99999, step: 1 });
    expect(isValidMaterialQuantity(1, 'shop')).toBe(true);
    expect(renderPanel(material)).toContain('type="number" min="1" max="99999" step="1" required="" value="1"');
  });

  it('allows fractional customer-provided quantities', () => {
    const material = {
      _id: 'usage-2',
      source: 'customer',
      itemName: 'Engine oil',
      quantity: 0.75,
      unitOfMeasure: 'liter'
    };

    expect(getMaterialQuantityConstraints('customer')).toEqual({ min: 0.001, max: 99999, step: 'any' });
    expect(isValidMaterialQuantity(0.75, 'customer')).toBe(true);
    expect(renderPanel(material)).toContain('type="number" min="0.001" max="99999" step="any" required="" value="0.75"');
  });

  it.each(['', 'not-a-number', 'NaN', 0, -1, 100000])('rejects invalid customer quantity %s', (quantity) => {
    expect(isValidMaterialQuantity(quantity, 'customer')).toBe(false);
  });

  it('rejects fractional shop quantities and resets quantity when the source changes', () => {
    const material = { source: 'customer', itemName: 'Oil', quantity: 0.75, unitOfMeasure: 'liter' };

    expect(isValidMaterialQuantity(0.75, 'shop')).toBe(false);
    const changed = changeMaterialSource(material, 'shop');
    expect(changed).toMatchObject({
      source: 'shop',
      itemName: '',
      productId: '',
      variantId: '',
      quantity: 1,
      billedByPOS: false
    });
    expect(isValidMaterialQuantity(changed.quantity, changed.source)).toBe(true);
    expect(getMaterialQuantityConstraints(changed.source).step).toBe(1);
  });
});
