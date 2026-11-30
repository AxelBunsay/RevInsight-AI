import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Link, MemoryRouter } from 'react-router-dom';
import ShopProductCard from './ShopProductCard';
import { readFileSync } from 'node:fs';

const shopStyles = readFileSync(new URL('../styles/shop.css', import.meta.url), 'utf8');
const shopSource = readFileSync(new URL('./Shop.jsx', import.meta.url), 'utf8');
const customerLayoutSource = readFileSync(new URL('./CustomerLayout.jsx', import.meta.url), 'utf8');
const modalSource = readFileSync(new URL('./ProductDetailModal.jsx', import.meta.url), 'utf8');
const modalHelpersSource = readFileSync(new URL('./productDetailModalHelpers.js', import.meta.url), 'utf8');

const defaultProps = {
  product: { _id: 'part-123', name: 'Brake Cable', category: 'Cables' },
  to: { pathname: '/customer/shop', search: '?product=part-123' },
  variants: [],
  selectedStock: 10,
  price: 100,
  downPayment: 30,
  downPaymentPercent: 30,
  isOutOfStock: false,
  categoryIcon: () => '⚙'
};

const renderCard = (props) => renderToStaticMarkup(
  <MemoryRouter>
    <ShopProductCard
      {...defaultProps}
      {...props}
    />
  </MemoryRouter>
);

describe('shop product card', () => {
  it('opens the details modal from a single keyboard-accessible link and saves the shop view', () => {
    const onOpen = vi.fn();
    const card = ShopProductCard({ ...defaultProps, onOpen });
    expect(card.type).toBe(Link);
    expect(card.props.to).toEqual({ pathname: '/customer/shop', search: '?product=part-123' });
    card.props.onClick({ currentTarget: { focus() {} } });
    expect(onOpen).toHaveBeenCalledOnce();
    const preventDefault = vi.fn();
    const click = vi.fn();
    card.props.onKeyDown({ key: ' ', preventDefault, currentTarget: { click } });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();

    const markup = renderCard({});
    expect(markup).toContain('<a class="product-card" aria-label="Brake Cable, ₱100, Available" href="/customer/shop?product=part-123"');
    expect(markup).toContain('aria-label="Brake Cable, ₱100, Available"');
    expect(markup).toContain('Brake Cable</h2>');
    expect(markup).not.toContain('<button');
    expect(markup).not.toContain('<select');
    expect(markup).not.toContain('<a class="product-title-link"');
  });

  it('shows compact variant pricing and option count without an in-card selector', () => {
    const markup = renderCard({
      variants: [{ _id: 'v1', price: 100 }, { _id: 'v2', price: 120 }],
      price: 100
    });
    expect(markup).toContain('From ₱100');
    expect(markup).toContain('2 options');
    expect(markup).not.toContain('<select');
  });

  it('keeps out-of-stock products linked with a clear status', () => {
    const markup = renderCard({
      isOutOfStock: true,
      selectedStock: 0
    });
    expect(markup).toContain('href="/customer/shop?product=part-123"');
    expect(markup).toContain('Out of stock');
    expect(markup).toContain('is-out-of-stock');
  });

  it('labels fully reserved stock separately from out-of-stock inventory', () => {
    const markup = renderCard({ availabilityStatus: 'reserved', selectedStock: 0 });
    expect(markup).toContain('Reserved');
    expect(markup).not.toContain('Out of stock');
    expect(markup).toContain('is-reserved');
  });

  it('keeps catalog search, category filters, and sorting available on the public Shop route', () => {
    expect(shopSource).toContain('aria-label="Search products"');
    expect(shopSource).toContain('aria-label="Product categories"');
    expect(shopSource).toContain('aria-label="Sort products"');
    expect(shopSource).toContain("api.getProducts(1, 50)");
  });

  it('uses a compact left-aligned responsive grid with keyboard focus styling', () => {
    expect(shopStyles).toContain('grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));');
    expect(shopStyles).toContain('gap: 16px;');
    expect(shopStyles).toContain('.shop-page .product-card:focus-visible');
    expect(shopStyles).toContain('outline: 2px solid #ef701b;');
    expect(shopStyles).toContain('align-items: start;');
    expect(shopStyles).toContain('justify-content: start;');
    expect(shopSource).toContain('scrollY: window.scrollY');
    expect(shopSource).toContain('preserveScrollOnMount={Boolean(restoredShopView)}');
    expect(customerLayoutSource).toContain('if (!preserveScrollOnMount) window.scrollTo(0, 0);');
  });

  it('opens from the URL, closes through history or controls, and restores card focus and scroll', () => {
    expect(shopSource).toContain('getProductModalId(location.search)');
    expect(shopSource).toContain('<ProductDetailModal');
    expect(shopSource).toContain("search: removeProductModalSearch(location.search)");
    expect(modalHelpersSource).toContain("event.key === 'Escape'");
    expect(modalHelpersSource).toContain('event.target !== event.currentTarget');
    expect(modalHelpersSource).toContain("event.key !== 'Tab'");
    expect(modalSource).toContain('body.style.position = \'fixed\'');
    expect(modalSource).toContain('window.scrollTo(0, scrollY)');
    expect(modalSource).toContain('openerElement?.focus()');
    expect(modalSource).toContain('aria-modal="true"');
    expect(modalSource).toContain('aria-labelledby="product-detail-title"');
    expect(modalSource).toContain('Close product details');
  });
});
