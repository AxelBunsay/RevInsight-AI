export const getMaterialQuantityConstraints = (source) => ({
  min: source === 'shop' ? 1 : 0.001,
  max: 99999,
  step: source === 'shop' ? 1 : 'any'
});

export const isValidMaterialQuantity = (value, source) => {
  const quantity = Number(value);
  return Number.isFinite(quantity)
    && quantity >= getMaterialQuantityConstraints(source).min
    && quantity <= 99999
    && (source !== 'shop' || Number.isInteger(quantity));
};

export const changeMaterialSource = (material, source) => ({
  ...material,
  source,
  itemName: '',
  productId: '',
  variantId: '',
  quantity: 1,
  billedByPOS: false
});
