import { useEffect, useState } from 'react';
import './ServiceMaterialsPanel.css';
import {
  changeMaterialSource,
  getMaterialQuantityConstraints,
  isValidMaterialQuantity
} from './serviceMaterialsQuantity.js';

const emptyEntry = () => ({
  source: 'customer',
  itemName: '',
  productId: '',
  variantId: '',
  quantity: 1,
  unitOfMeasure: 'piece',
  billedByPOS: false
});

const normalizeMaterials = (materials = []) => materials.map((material) => ({
  usageId: material._id,
  source: material.source || 'customer',
  itemName: material.itemName || '',
  productId: material.productId ? String(material.productId) : '',
  variantId: material.variantId ? String(material.variantId) : '',
  quantity: material.quantity ?? 1,
  unitOfMeasure: material.unitOfMeasure || 'piece',
  billedByPOS: Boolean(material.billedByPOS)
}));

export function ServiceMaterialsList({ materials = [] }) {
  if (!materials.length) return <p className="service-materials-empty">No parts or materials recorded.</p>;
  return <ul className="service-materials-list">
    {materials.map((material) => <li key={material._id || `${material.itemName}-${material.quantity}`}>
      <span><strong>{material.itemName}</strong> · {material.quantity} {material.unitOfMeasure || 'piece'}</span>
      <small>{material.source === 'customer' ? 'Customer-provided' : material.billedByPOS ? 'Shop item · POS charged' : 'Shop inventory · billing not itemized'}</small>
    </li>)}
  </ul>;
}

export default function ServiceMaterialsPanel({
  serviceRequest,
  editable,
  loadInventory,
  saveMaterials,
  onSaved
}) {
  const [materials, setMaterials] = useState(() => normalizeMaterials(serviceRequest.usedMaterials || []));
  const [inventory, setInventory] = useState([]);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!editable) return undefined;
    let active = true;
    loadInventory()
      .then((response) => { if (active) setInventory(response.products || []); })
      .catch((loadError) => { if (active) setError(loadError.message || 'Inventory could not be loaded.'); })
    return () => { active = false; };
  }, [editable, loadInventory]);

  const updateMaterial = (index, changes) => setMaterials((current) => current.map((item, itemIndex) =>
    itemIndex === index ? { ...item, ...changes } : item));

  const submit = async (event) => {
    event.preventDefault();
    const trimmedReason = reason.trim();
    if (trimmedReason.length < 3) {
      setError('Provide a reason for recording or correcting the materials.');
      return;
    }
    if (materials.some((material) => !isValidMaterialQuantity(material.quantity, material.source))) {
      setError('Enter a valid quantity: shop inventory requires whole units; customer-provided materials may be fractional.');
      return;
    }
    setError('');
    setSaving(true);
    try {
      const response = await saveMaterials(serviceRequest._id, {
        reason: trimmedReason,
        expectedVersion: Number(serviceRequest.materialVersion) || 0,
        materials: materials.map((material) => ({
          ...material,
          quantity: Number(material.quantity),
          productId: material.productId || undefined,
          variantId: material.variantId || undefined
        }))
      });
      setMaterials(normalizeMaterials(response.serviceRequest.usedMaterials || []));
      onSaved(response.serviceRequest);
      setReason('');
    } catch (saveError) {
      setError(saveError.message || 'Materials could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  return <section className="service-materials-panel" aria-label="Service parts and materials">
    <h3>Parts and materials used</h3>
    <ServiceMaterialsList materials={serviceRequest.usedMaterials || []} />
    {!editable ? <p className="service-materials-note">Only authorized staff can record materials while the service is in progress or after completion.</p> : <>
      {serviceRequest.status === 'cancelled' && <p className="service-materials-note">Admin-only correction: recorded stock remains deducted unless you correct or remove items confirmed unused or returned.</p>}
      {error && <p className="service-materials-error" role="alert">{error}</p>}
      <form onSubmit={submit}>
        {materials.map((material, index) => {
          const product = inventory.find((item) => item.id === material.productId);
          const variants = product?.variants || [];
          const currentVariant = variants.find((variant) => variant.id === material.variantId);
          return <div className="service-material-row" key={material.usageId || `new-${index}`}>
            <label>Source
              <select value={material.source} onChange={(event) => updateMaterial(index, changeMaterialSource(material, event.target.value))}>
                <option value="customer">Customer-provided</option>
                <option value="shop">Shop inventory</option>
              </select>
            </label>
            {material.source === 'shop' ? <>
              <label>Inventory item
                <select value={material.productId} onChange={(event) => updateMaterial(index, { productId: event.target.value, variantId: '' })}>
                  <option value="">Select item</option>
                  {inventory.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
                  {material.productId && !product && <option value={material.productId}>{material.itemName} (unavailable)</option>}
                </select>
              </label>
              {variants.length > 0 && <label>Variant
                <select value={material.variantId} onChange={(event) => updateMaterial(index, { variantId: event.target.value })}>
                  <option value="">Select variant</option>
                  {variants.map((variant) => <option value={variant.id} key={variant.id}>{variant.label || 'Variant'} · {variant.available} available</option>)}
                  {material.variantId && !currentVariant && <option value={material.variantId}>Previously recorded variant</option>}
                </select>
              </label>}
              <small>{currentVariant ? `${currentVariant.available} available` : product?.available !== undefined ? `${product.available} available` : 'Stock will be validated when saved.'}</small>
              <label className="service-material-checkbox"><input type="checkbox" checked={material.billedByPOS} onChange={(event) => updateMaterial(index, { billedByPOS: event.target.checked })} /> Already deducted by linked walk-in POS</label>
            </> : <label>Material name
              <input value={material.itemName} maxLength={120} onChange={(event) => updateMaterial(index, { itemName: event.target.value })} placeholder="e.g. customer-provided engine oil" />
            </label>}
            <label>Quantity
              <input
                type="number"
                {...getMaterialQuantityConstraints(material.source)}
                required
                value={material.quantity}
                onChange={(event) => updateMaterial(index, { quantity: event.target.value })}
              />
            </label>
            <label>Unit
              <input value={material.unitOfMeasure} maxLength={40} onChange={(event) => updateMaterial(index, { unitOfMeasure: event.target.value })} placeholder="piece, liter..." />
            </label>
            <button type="button" className="service-material-remove" onClick={() => setMaterials((current) => current.filter((_, itemIndex) => itemIndex !== index))}>Remove</button>
          </div>;
        })}
        {serviceRequest.status !== 'cancelled' && <button type="button" onClick={() => setMaterials((current) => [...current, emptyEntry()])}>Add part or material</button>}
        <label className="service-material-reason">Reason for this entry or correction
          <input value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={300} required />
        </label>
        <button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save materials'}</button>
      </form>
    </>}
  </section>;
}
