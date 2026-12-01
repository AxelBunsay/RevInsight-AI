export function getWalkInProductChoices(products) {
  return (Array.isArray(products) ? products : []).flatMap((product) => {
    const variants = Array.isArray(product.variants) && product.variants.length
      ? product.variants
      : [null];

    return variants.map((variant) => {
      const variantLabel = variant?.label || '';
      const available = variant
        ? Math.max(0, Number(variant.stock || 0) - Number(variant.reservedQty || 0))
        : Math.max(0, Number(product.available ?? 0));

      return {
        id: String(variant?._id || product._id),
        productId: String(product._id),
        ...(variant?._id ? { variantId: String(variant._id) } : {}),
        productName: product.name,
        variantLabel,
        name: [product.name, variantLabel].filter(Boolean).join(' - '),
        sku: String(variant?.sku || product.sku || ''),
        category: String(product.category || ''),
        price: Number(variant?.price ?? product.price),
        available
      };
    });
  });
}

export function searchWalkInProducts(choices, search) {
  const query = String(search || '').trim().toLocaleLowerCase();
  if (!query) return choices;
  return choices.filter((choice) => [
    choice.productName,
    choice.variantLabel,
    choice.sku,
    choice.category
  ].some((value) => String(value || '').toLocaleLowerCase().includes(query)));
}

export function addWalkInCartItem(cart, choice) {
  if (!choice || !Number.isInteger(choice.available) || choice.available < 1) return cart;

  const existing = cart.find((line) => line.id === choice.id);
  if (existing) {
    if (existing.quantity >= choice.available) return cart;
    return cart.map((line) => line.id === choice.id
      ? { ...line, quantity: line.quantity + 1 }
      : line);
  }

  return [...cart, { ...choice, quantity: 1 }];
}

export function setWalkInCartQuantity(cart, id, quantity) {
  return cart.map((line) => line.id === id
    && Number.isInteger(quantity)
    && quantity >= 1
    && quantity <= line.available
    ? { ...line, quantity }
    : line);
}

export function getWalkInTotal(cart, service) {
  const productTotal = cart.reduce((total, line) => total + line.price * line.quantity, 0);
  const serviceTotal = service
    ? Number(service.price || 0) + Number(service.mechanicFee || 0)
    : 0;
  return productTotal + serviceTotal;
}

export function createWalkInCheckoutPayload({ requestKey, method, items, serviceId }) {
  return {
    requestKey,
    method,
    items: items.map(({ productId, variantId, quantity }) => ({
      productId,
      ...(variantId ? { variantId } : {}),
      quantity
    })),
    serviceId
  };
}

export function shouldConfirmWalkInClose(items, serviceId) {
  return items.length > 0 || Boolean(serviceId);
}

export function trapWalkInModalTab(event, dialog) {
  if (event.key !== 'Tab' || !dialog) return;

  const focusable = [...dialog.querySelectorAll(
    'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
  )].filter((element) => !element.hidden && element.getAttribute('aria-hidden') !== 'true');
  if (!focusable.length) {
    event.preventDefault();
    dialog.focus();
    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
    event.preventDefault();
    first.focus();
  }
}
