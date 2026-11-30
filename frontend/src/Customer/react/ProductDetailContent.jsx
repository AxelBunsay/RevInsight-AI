import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useCustomerPrototype } from './useCustomerPrototype';
import { api } from '../../services/api';
import ProductImage from './ProductImage';
import { clearCustomerAuthAction, readCustomerAuthAction, saveCustomerAuthAction } from './customerAuthAction';
import { getAuthToken } from '../../auth/authSession';
import { getProductAvailability, getProductDetailSelection, getVariantAvailability, getVariantAvailabilityStatus } from './productDetailHelpers';
import '../styles/customer-flow.css';

const formatPrice = (price) => `₱${Number(price || 0).toLocaleString('en-PH', { maximumFractionDigits: 2 })}`;

const variantDisplayLabel = (variant) => {
  const attributes = [variant?.brand, variant?.model, variant?.size, variant?.color]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join(' · ');
  return String(variant?.model || '').trim().toLowerCase() === 'universal'
    ? attributes
    : variant?.label || attributes;
};

export default function ProductDetailContent({
  productId,
  isModal = false,
  headingId = 'product-detail-title',
  onProductLoaded
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { addCartItem } = useCustomerPrototype();
  const [quantity, setQuantity] = useState(1);
  const [selectedVariantId, setSelectedVariantId] = useState('');
  const [product, setProduct] = useState(null);
  const [error, setError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const [downPaymentPercent, setDownPaymentPercent] = useState(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const resumedActionRef = useRef('');
  const returnPath = `${location.pathname}${location.search}`;

  useEffect(() => {
    let active = true;
    api.getProduct(productId).then((response) => {
      if (!active) return;
      const item = response.product;
      setProduct({
        ...item,
        availableQuantity: getProductAvailability(item).availableQuantity
      });
      onProductLoaded?.(item);
      setSelectedVariantId('');
    }).catch((requestError) => {
      if (active) setError(requestError.message || 'This item could not be loaded.');
    });
    return () => { active = false; };
  }, [onProductLoaded, productId]);

  useEffect(() => {
    let active = true;
    api.getShopSettings().then((response) => {
      if (active) setDownPaymentPercent(Number(response.settings?.downPaymentPercent));
    }).catch(() => {
      if (active) setDownPaymentPercent(null);
    }).finally(() => {
      if (active) setSettingsLoaded(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!actionNotice || actionNotice === 'Added to Reservation Cart') return undefined;
    const timeout = window.setTimeout(() => setActionNotice(''), 5000);
    return () => window.clearTimeout(timeout);
  }, [actionNotice]);

  useEffect(() => {
    if (isModal || !location.state?.resumeAction || !product) return undefined;
    const action = readCustomerAuthAction();
    if (!action || action.type !== 'item' || action.itemId !== productId || action.returnPath !== returnPath) {
      clearCustomerAuthAction();
      navigate(returnPath, { replace: true, state: null });
      return undefined;
    }
    const actionKey = `${action.createdAt}:${action.itemId}:${action.variantId || ''}`;
    if (resumedActionRef.current === actionKey) return undefined;
    resumedActionRef.current = actionKey;
    let active = true;
    api.getProduct(productId).then((response) => {
      if (!active) return;
      const latest = response.product;
      const variant = action.variantId
        ? (latest.variants || []).find((item) => String(item._id) === String(action.variantId))
        : null;
      if (latest.variants?.length && !variant) {
        setActionNotice('The selected variant is no longer available. Please choose another option.');
        return;
      }
      const available = variant
        ? getVariantAvailability(variant)
        : getProductAvailability(latest).availableQuantity;
      if (available < action.quantity) {
        setActionNotice('This item is no longer available in the requested quantity. Please choose another item or quantity.');
        return;
      }
      addCartItem({
        kind: 'product',
        id: latest._id,
        ...(variant ? { variantId: variant._id, variantLabel: variantDisplayLabel(variant) } : {}),
        name: variantDisplayLabel(variant) ? `${latest.name} - ${variantDisplayLabel(variant)}` : latest.name,
        price: Number(variant?.price ?? latest.price),
        stock: available,
        category: latest.category,
        icon: latest.icon,
        imageUrl: variant?.imageUrl || latest.imageUrl || latest.image || '',
        quantity: action.quantity
      });
      setActionNotice('Added to Reservation Cart');
    }).catch((requestError) => {
      if (active) setActionNotice(requestError.message || 'This item is no longer available. Please choose another item.');
    }).finally(() => {
      if (active) {
        clearCustomerAuthAction();
        navigate(returnPath, { replace: true, state: null });
      }
    });
    return () => { active = false; };
  }, [addCartItem, isModal, location.state, navigate, product, productId, returnPath]);

  const {
    variants,
    selectedVariant,
    availableStock,
    displayedPrice,
    displayedImage,
    variantLabel,
    availabilityStatus,
    isOutOfStock,
    isUnavailable
  } = getProductDetailSelection(product, selectedVariantId);
  const downPayment = Number.isFinite(downPaymentPercent)
    ? Math.round((displayedPrice * downPaymentPercent / 100 + Number.EPSILON) * 100) / 100
    : null;

  const addProduct = (goToCart = false) => {
    if (variants.length && !selectedVariant) {
      setActionNotice(`Choose a variant for ${product.name}.`);
      return;
    }
    if (!product || availableStock <= 0) return;
    const customerToken = getAuthToken('customer');
    if (!customerToken || customerToken === 'prototype-guest') {
      saveCustomerAuthAction({
        type: 'item',
        returnPath,
        itemId: product._id,
        ...(selectedVariant ? { variantId: selectedVariant._id } : {}),
        quantity
      });
      navigate('/customer/login');
      return;
    }
    addCartItem({
      kind: 'product',
      id: product._id,
      ...(selectedVariant ? { variantId: selectedVariant._id, variantLabel: variantDisplayLabel(selectedVariant) } : {}),
      name: selectedVariant ? `${product.name} - ${variantDisplayLabel(selectedVariant)}` : product.name,
      price: displayedPrice,
      stock: availableStock,
      category: product.category,
      icon: product.icon,
      imageUrl: displayedImage || '',
      quantity
    });
    if (goToCart) {
      navigate('/customer/cart', { state: { message: `${product.name} added to your Reservation Cart.` } });
      return;
    }
    setActionNotice('Added to Reservation Cart');
  };

  const detailActions = <div className="customer-detail-actions">
    <button type="button" className="customer-primary-button" disabled={isUnavailable} onClick={() => addProduct()}>Add to cart</button>
    <button type="button" className="customer-secondary-button" disabled={isUnavailable} onClick={() => addProduct(true)}>Reserve now</button>
  </div>;

  if (!product) {
    return <section className="customer-product-detail-state" aria-live="polite">
      <h1 id={headingId}>{error ? 'Product unavailable' : 'Loading product details'}</h1>
      {error
        ? <p className="customer-error" role="alert">{error}</p>
        : <p>Loading product details...</p>}
      {error && <Link to="/customer/shop">Back to Shop</Link>}
    </section>;
  }

  return <div className={`customer-product-detail-content${isModal ? ' is-modal' : ''}`}>
    {actionNotice && actionNotice !== 'Added to Reservation Cart' && <p className="customer-error" role="alert">{actionNotice}</p>}
    <section className="customer-detail-layout">
      <div className={`customer-detail-art product-tone-${product.category}`} aria-label={`${product.name} product image`}>
        <ProductImage
          src={displayedImage}
          alt={product.name}
          className="customer-detail-product-image"
          loading="eager"
          fallback={isModal
            ? <svg className="customer-product-placeholder-icon" viewBox="0 0 56 56" aria-hidden="true">
              <path d="M6 17.5 28 7l22 10.5v21L28 49 6 38.5v-21Z" />
              <path d="M6.5 18 28 28.5 49.5 18M28 29v19M17 12.5l22 11" />
            </svg>
            : <><span aria-hidden="true">{product.icon}</span><small>{product.category}</small></>}
        />
      </div>
      <div className="customer-detail-copy">
        <p className="customer-eyebrow">{product.category}</p>
        <h1 id={headingId}>{product.name}</h1>
        {product.description && <p>{product.description}</p>}
        {variants.length > 0 && <label className="customer-detail-variant-select">
          <span>{variantLabel}:</span>
          <select
            aria-label={`${variantLabel} for ${product.name}`}
            value={selectedVariant ? String(selectedVariant._id) : ''}
            onChange={(event) => {
              const nextVariant = variants.find((variant) => String(variant._id) === event.target.value);
              setSelectedVariantId(event.target.value);
              setQuantity((current) => Math.min(current, Math.max(1, getVariantAvailability(nextVariant))));
            }}
          >
            <option value="" disabled>Choose a variant</option>
            {variants.map((variant) => (
              <option key={variant._id} value={String(variant._id)} disabled={getVariantAvailability(variant) === 0}>
                {variantDisplayLabel(variant)}
                {getVariantAvailability(variant) === 0
                  ? ` — ${getVariantAvailabilityStatus(variant) === 'reserved' ? 'Reserved' : 'Out of stock'}`
                  : ''}
              </option>
            ))}
          </select>
        </label>}
        <strong className="customer-detail-price">{formatPrice(displayedPrice)}</strong>
        <p className={`${isUnavailable ? 'customer-stock is-out' : 'customer-stock'}${availabilityStatus === 'reserved' ? ' is-reserved' : ''}`}>
          {availabilityStatus === 'reserved' ? 'Reserved' : isOutOfStock ? 'Out of stock' : `Available: ${availableStock}`}
        </p>
        <p className="customer-detail-down-payment">
          {downPayment === null || !settingsLoaded
            ? 'Reserve now: unavailable'
            : `Reserve now: ${formatPrice(downPayment)} (${downPaymentPercent}%)`}
        </p>
        <div className="customer-quantity-control">
          <span>Quantity</span>
          <div>
            <button type="button" aria-label="Decrease quantity" disabled={isUnavailable || quantity <= 1} onClick={() => setQuantity((value) => Math.max(1, value - 1))}>−</button>
            <output>{quantity}</output>
            <button type="button" aria-label="Increase quantity" disabled={isUnavailable || quantity >= availableStock} onClick={() => setQuantity((value) => Math.min(availableStock, value + 1))}>+</button>
          </div>
        </div>
        {detailActions}
        {actionNotice === 'Added to Reservation Cart' && <div className={isModal ? 'customer-detail-success' : 'shop-added-toast'} role="status" aria-live="polite">
          <span>Added to Reservation Cart</span>
          <Link to="/customer/cart">View cart</Link>
          {!isModal && <button type="button" aria-label="Dismiss notification" onClick={() => setActionNotice('')}>×</button>}
        </div>}
      </div>
    </section>
  </div>;
}
