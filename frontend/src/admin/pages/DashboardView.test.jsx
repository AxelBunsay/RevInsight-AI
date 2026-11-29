import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import DashboardView, {
  BusinessAtGlance,
  DashboardAskAI,
  DashboardSearchControls,
  ConcentrationRiskResult
} from './DashboardView';
import { closeDashboardAskAIOnEscape, toggleDashboardAskAI } from './dashboardAskAI';
import { recognizeRevenueSearch } from './dashboardAnalytics';

const noop = () => {};
const dashboardViewSource = readFileSync(new URL('./DashboardView.jsx', import.meta.url), 'utf8');

function renderSearchControls(overrides = {}) {
  return renderToStaticMarkup(<DashboardSearchControls
    query=""
    activeCategory={null}
    filterId=""
    quarterKey=""
    productCategory=""
    quarterKeys={[]}
    productCategories={[]}
    message=""
    onQueryChange={noop}
    onSearch={noop}
    onSuggestion={noop}
    onFilterChange={noop}
    onQuarterChange={noop}
    onProductCategoryChange={noop}
    onClear={noop}
    {...overrides}
  />);
}

describe('DashboardView minimal overview', () => {
  it('toggles the chatbot from the launcher and closes it on Escape', () => {
    const onOpen = () => {};
    const onClose = () => {};
    const opened = vi.fn(onOpen);
    const closed = vi.fn(onClose);

    toggleDashboardAskAI(false, opened, closed);
    toggleDashboardAskAI(true, opened, closed);
    expect(opened).toHaveBeenCalledOnce();
    expect(closed).toHaveBeenCalledOnce();

    const preventDefault = vi.fn();
    const stopImmediatePropagation = vi.fn();
    expect(closeDashboardAskAIOnEscape({ key: 'Enter' }, closed)).toBe(false);
    expect(closeDashboardAskAIOnEscape({ key: 'Escape', defaultPrevented: true }, closed)).toBe(false);
    expect(closeDashboardAskAIOnEscape({ key: 'Escape', preventDefault, stopImmediatePropagation }, closed)).toBe(true);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(closed).toHaveBeenCalledTimes(2);
  });

  it('initially renders only four essential summary cards and no analytics results', () => {
    const markup = renderToStaticMarkup(<DashboardView dashboard={{}} />);

    expect(markup.match(/class="admin-dashboard-summary-card/g)).toHaveLength(4);
    expect(markup).toContain('Sales Today');
    expect(markup).toContain('Quarterly Revenue');
    expect(markup).toContain('Transactions');
    expect(markup).toContain('Revenue Concentration Risk');
    expect(markup).not.toContain('class="admin-dashboard-results"');
    expect(markup).not.toContain('class="ai-revenue-analysis"');
    expect(markup).not.toContain('class="admin-revenue-trend-chart"');
  });

  it('keeps the dynamic filter blank, disabled, and without category options before search', () => {
    const markup = renderSearchControls();
    const filter = markup.split('id="admin-dashboard-dynamic-filter"')[1].split('</select>')[0];

    expect(filter).toContain('disabled=""');
    expect(filter).toContain('value=""');
    expect(filter).toContain('Search to enable filters');
    expect(filter).not.toContain('Quarterly trends');
    expect(markup).not.toContain('id="admin-dashboard-quarter-filter"');
  });

  it('activates only category-appropriate filter values after a valid search', () => {
    const category = recognizeRevenueSearch('Top-Selling Products');
    const markup = renderSearchControls({
      activeCategory: category,
      filterId: 'units',
      quarterKeys: ['2026-Q2'],
      quarterKey: '2026-Q2',
      productCategories: ['Tires', 'Oil']
    });

    expect(markup).toContain('By confirmed order units');
    expect(markup).toContain('Reporting quarter');
    expect(markup).toContain('2026 Q2');
    expect(markup).toContain('Product category');
    expect(markup).not.toContain('Recorded transactions');
  });

  it('routes only time-based revenue and sales searches to line-chart results', () => {
    expect(dashboardViewSource).toContain("filterId === 'quarterly-trends'");
    expect(dashboardViewSource).toContain("category.id === 'forecast-seasonality' && filterId === 'trends'");
    expect(dashboardViewSource).toContain("category.id === 'sales-performance'");
    expect(dashboardViewSource).toContain('<RevenueTrendChart');
    expect(dashboardViewSource).toContain("if (filterId === 'transactions')");
  });

  it('uses the verified risk explanation and reporting period in summary cards', () => {
    const markup = renderToStaticMarkup(<BusinessAtGlance overview={{
      loading: false,
      reportingQuarter: '2026-Q2',
      dailyRevenue: 1200,
      quarterData: {
        concentration: {
          totalRevenue: 8000,
          coverage: { includedTransactions: 12, completeness: 'unknown' },
          indicators: { concentrationLevel: 'Moderate' }
        }
      }
    }} />);

    expect(markup).toContain('₱1,200');
    expect(markup).toContain('₱8,000');
    expect(markup).toContain('12');
    expect(markup).toContain('Moderate');
    expect(markup).toContain('Not yet verified');
    expect(markup).toContain('2026 Q2');
  });

  it('shows overall risk metrics and contributor breakdown directly without nested disclosures', () => {
    const markup = renderToStaticMarkup(<ConcentrationRiskResult filterId="overall" data={{
      scope: { label: 'Selected quarter · 2026 Q4' },
      concentration: {
        totalRevenue: 1000,
        coverage: { includedTransactions: 4, notice: 'Completeness unknown.' },
        classification: { contributors: { percentOfEligible: 80 } },
        indicators: { concentrationLevel: 'High', hhi: 0.52, topOneShare: 75, topThreeShare: 100 },
        contributors: [
          { name: 'Brake pads', contributorType: 'Parts', revenue: 600 },
          { name: 'Labor', contributorType: 'Labor service', revenue: 200 }
        ],
        salesMix: { serviceNotice: 'Historical services may be incomplete.' }
      }
    }} />);

    expect(markup).toContain('High');
    expect(markup).toContain('0.5200');
    expect(markup).toContain('75%');
    expect(markup).toContain('100%');
    expect(markup).toContain('Brake pads');
    expect(markup).toContain('Labor');
    expect(markup).toContain('Selected quarter · 2026 Q4');
    expect(markup).not.toContain('<details');
  });

  it('shows product mix and product contributors directly for Product Concentration', () => {
    const markup = renderToStaticMarkup(<ConcentrationRiskResult filterId="products" data={{
      scope: { label: 'Selected quarter · 2026 Q4' },
      concentration: {
        totalRevenue: 1000,
        salesMix: { itemSales: 700, knownProductRevenue: 600, manualWithoutProductBreakdown: 100, serviceRevenue: 300, products: [{ name: 'Brake pads', revenue: 600, share: 100 }], hhi: 1, topOneShare: 100, percentOfEligible: 60 },
        contributors: []
      }
    }} />);

    expect(markup).toContain('Recorded revenue mix');
    expect(markup).toContain('Identified product revenue');
    expect(markup).toContain('Brake pads');
    expect(markup).toContain('Product HHI');
    expect(markup).not.toContain('<details');
  });

  it('shows service contributors directly and does not fabricate mechanic attribution', () => {
    const data = {
      scope: { label: 'All records' },
      concentration: {
        totalRevenue: 500,
        salesMix: { serviceRevenue: 200, serviceNotice: 'Historical services may be incomplete.' },
        contributors: [{ name: 'Oil change', contributorType: 'Labor service', revenue: 200 }]
      }
    };
    const servicesMarkup = renderToStaticMarkup(<ConcentrationRiskResult filterId="services" data={data} />);
    const mechanicMarkup = renderToStaticMarkup(<ConcentrationRiskResult filterId="mechanics" data={data} />);

    expect(servicesMarkup).toContain('Oil change');
    expect(servicesMarkup).toContain('Top service type');
    expect(servicesMarkup).toContain('Historical services may be incomplete.');
    expect(mechanicMarkup).toContain('Mechanic-attributed revenue');
    expect(mechanicMarkup).toContain('Not enough data');
    expect(mechanicMarkup).toContain('No mechanic shares are estimated.');
  });

  it('does not truncate the selected overall concentration contributor breakdown', () => {
    const contributors = Array.from({ length: 25 }, (_, index) => ({
      name: `Contributor ${index + 1}`,
      contributorType: 'Parts',
      revenue: 100 - index
    }));
    const markup = renderToStaticMarkup(<ConcentrationRiskResult filterId="overall" data={{
      scope: { label: 'All records' },
      concentration: {
        totalRevenue: 2000,
        classification: { contributors: { percentOfEligible: 80 } },
        indicators: { concentrationLevel: 'Moderate', hhi: 0.12, topOneShare: 30, topThreeShare: 60 },
        contributors
      }
    }} />);

    expect(markup).toContain('Contributor 1');
    expect(markup).toContain('Contributor 25');
  });

  it('keeps the Ask AI launcher visible while the chatbot dialog remains closed by default', () => {
    const markup = renderToStaticMarkup(<DashboardAskAI
      isOpen={false}
      selectedQuarter="2026-Q2"
      onOpen={noop}
      onClose={noop}
    />);

    expect(markup).toContain('class="admin-dashboard-ai-launcher"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('> Ask AI</button>');
    expect(markup).toContain('aria-hidden="true" inert=""');
    expect(markup).toContain('class="ai-revenue-modal-layer admin-dashboard-ai-layer"');
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('class="ai-revenue-modal ai-revenue-ai-panel"');
  });

  it('opens the existing Ask AI panel as a responsive dialog with the selected-quarter context', () => {
    const markup = renderToStaticMarkup(<DashboardAskAI
      isOpen
      selectedQuarter="2026-Q2"
      onOpen={noop}
      onClose={noop}
    />);

    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="false"');
    expect(markup).toContain('aria-controls="admin-dashboard-ask-ai-dialog"');
    expect(markup).toContain('id="admin-dashboard-ask-ai-dialog"');
    expect(markup).toContain('class="ai-revenue-modal-layer admin-dashboard-ai-layer is-open"');
    expect(markup).toContain('aria-label="Close Ask AI"');
    expect(markup).toContain('Concentration scope: 2026 Q2');
    expect(markup).toContain('Completeness is not verified.');
    expect(markup).toContain('AI responses are interpretations');
  });
});