export function getVariantAvailability(variant) {
  return Math.max(0, Number(variant?.availableQuantity
    ?? variant?.availableStock
    ?? variant?.available
    ?? (Number(variant?.stock || 0) - Number(variant?.reservedQty || 0))));
}

export function getVariantAvailabilityStatus(variant) {
  if (['available', 'reserved', 'out-of-stock'].includes(variant?.availabilityStatus)) {
    return variant.availabilityStatus;
  }
  const available = getVariantAvailability(variant);
  if (available > 0) return 'available';
  return Number(variant?.physicalStock ?? variant?.stock ?? 0) > 0 ? 'reserved' : 'out-of-stock';
}

export function getProductAvailability(product) {
  const variants = product?.variants || [];
  const availableQuantity = variants.length
    ? variants.reduce((total, variant) => total + getVariantAvailability(variant), 0)
    : Math.max(0, Number(product?.availableQuantity
      ?? (Number(product?.quantity || 0) - Number(product?.reservedQty || 0))));
  const physicalQuantity = variants.length
    ? variants.reduce((total, variant) => total + Number(variant?.physicalStock ?? variant?.stock ?? 0), 0)
    : Number(product?.quantity || 0);
  const availabilityStatus = variants.length
    ? availableQuantity > 0 ? 'available'
      : variants.some((variant) => getVariantAvailabilityStatus(variant) === 'reserved') ? 'reserved' : 'out-of-stock'
    : ['available', 'reserved', 'out-of-stock'].includes(product?.availabilityStatus)
      ? product.availabilityStatus
      : availableQuantity > 0 ? 'available' : physicalQuantity > 0 ? 'reserved' : 'out-of-stock';
  return { availableQuantity, availabilityStatus };
}

export function getVariantControlLabel(variants) {
  const hasFitment = variants.some((variant) => variant.brand || variant.model);
  const hasSize = variants.some((variant) => variant.size);
  const hasColor = variants.some((variant) => variant.color);
  const attributeKinds = Number(hasFitment) + Number(hasSize) + Number(hasColor);
  if (attributeKinds > 1 || !attributeKinds) return 'Option';
  if (hasFitment) return 'Fits';
  if (hasSize) return 'Size';
  return 'Color';
}

export function getProductDetailSelection(product, selectedVariantId) {
  const variants = product?.variants || [];
  const selectedVariant = variants.find((variant) => String(variant._id) === String(selectedVariantId));
  const productAvailability = getProductAvailability(product);
  const availableStock = selectedVariant
    ? getVariantAvailability(selectedVariant)
    : productAvailability.availableQuantity;
  const availabilityStatus = selectedVariant
    ? getVariantAvailabilityStatus(selectedVariant)
    : productAvailability.availabilityStatus;
  return {
    variants,
    selectedVariant,
    availableStock,
    displayedPrice: Number(selectedVariant?.price ?? product?.price ?? 0),
    displayedImage: selectedVariant?.imageUrl || product?.imageUrl || product?.image,
    variantLabel: getVariantControlLabel(variants),
    availabilityStatus,
    isOutOfStock: availabilityStatus === 'out-of-stock',
    isUnavailable: availableStock <= 0
  };
}

export function getProductModalId(search) {
  return new URLSearchParams(search).get('product') || '';
}

export function getProductModalSearch(search, productId) {
  const params = new URLSearchParams(search);
  params.set('product', productId);
  return `?${params.toString()}`;
}

export function removeProductModalSearch(search) {
  const params = new URLSearchParams(search);
  params.delete('product');
  const result = params.toString();
  return result ? `?${result}` : '';
}
