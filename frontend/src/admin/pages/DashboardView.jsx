import { useEffect, useRef, useState } from 'react';
import AIRevenueAnalysis, { AskRevenueAIPanel } from '../components/dashboard/AIRevenueAnalysis';
import EmptyState from '../components/common/EmptyState';
import { AdminModalPortal } from './ManagementPageComponents';
import RevenueTrendChart from '../components/dashboard/RevenueTrendChart';
import { adminApi } from '../services/adminApi';
import { closeDashboardAskAIOnEscape, toggleDashboardAskAI } from './dashboardAskAI';
import {
  clearRevenueSearchState,
  formatQuarterLabel,
  getAvailableQuarterKeys,
  getDailyRecordedRevenue,
  getProductUnitRows,
  getQuarterlyRevenueRows,
  getRevenueCategoryRows,
  getRevenueContributorRows,
  getRevenueProductRows,
  getRevenueSearchFilters,
  getSalesPerformanceRows,
  getManilaReportingPeriod,
  recognizeRevenueSearch,
  revenueSearchCategories
} from './dashboardAnalytics';

const peso = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 0 });
const knownRiskLevels = new Set(['Normal', 'Moderate', 'High']);

export function DashboardAskAI({ isOpen, selectedQuarter, onOpen, onClose }) {
  const launcherRef = useRef(null);
  const wasOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (isOpen) {
      wasOpenRef.current = true;
      document.querySelector('.admin-dashboard-ai-layer [aria-label="Close Ask AI"]')?.focus();
      const closeOnEscape = (event) => {
        closeDashboardAskAIOnEscape(event, onCloseRef.current);
      };
      document.addEventListener('keydown', closeOnEscape);
      return () => document.removeEventListener('keydown', closeOnEscape);
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      launcherRef.current?.focus();
    }
    return undefined;
  }, [isOpen]);

  const content = <>
    <button
      ref={launcherRef}
      className="admin-dashboard-ai-launcher"
      type="button"
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      aria-controls="admin-dashboard-ask-ai-dialog"
      onClick={() => toggleDashboardAskAI(isOpen, onOpen, onClose)}
    ><span aria-hidden="true">✦</span> Ask AI</button>
    <div
      className={`ai-revenue-modal-layer admin-dashboard-ai-layer${isOpen ? ' is-open' : ''}`}
      role="presentation"
      aria-hidden={!isOpen}
      inert={!isOpen}
    >
      <AskRevenueAIPanel
        isDialog
        isModal={false}
        selectedQuarter={selectedQuarter}
        revenueScope="selectedQuarter"
        onClose={onClose}
      />
    </div>
  </>;

  return <AdminModalPortal>{content}</AdminModalPortal>;
}

function OverviewCard({ title, value, detail, loading, tone = '' }) {
  return <article className={`admin-dashboard-summary-card${tone ? ` is-${tone}` : ''}`}>
    <h3>{title}</h3>
    <strong>{loading ? '—' : value}</strong>
    <p>{loading ? 'Loading recorded data' : detail}</p>
  </article>;
}

export function BusinessAtGlance({ overview }) {
  const concentration = overview.quarterData?.concentration;
  const coverage = concentration?.coverage || overview.quarterData?.coverage;
  const level = concentration?.indicators?.concentrationLevel;
  const riskValue = knownRiskLevels.has(level) ? level : 'Not enough data';
  const topContributorShare = concentration?.indicators?.topOneShare;
  const riskDetail = !overview.quarterData
    ? overview.error || 'Not yet verified'
    : knownRiskLevels.has(level)
      ? topContributorShare == null
        ? 'Not yet verified · recorded-period completeness is unknown'
        : `Top contributor ${topContributorShare}% of classified revenue · completeness not verified`
      : concentration?.unavailableReason || 'Not enough classified revenue to assess concentration.';
  const quarterValue = overview.quarterData ? peso.format(Number(concentration?.totalRevenue || 0)) : 'Not yet verified';
  const transactions = coverage?.includedTransactions;
  const quarterDetail = overview.quarterData
    ? `${formatQuarterLabel(overview.reportingQuarter)} · recorded revenue · not yet verified`
    : overview.error || 'Not yet verified';
  const transactionDetail = overview.quarterData
    ? `${formatQuarterLabel(overview.reportingQuarter)} · recorded transactions · not yet verified`
    : overview.error || 'Quarter transaction data is unavailable.';

  return <section className="admin-dashboard-overview" aria-labelledby="admin-dashboard-overview-title">
    <div className="admin-dashboard-overview__heading">
      <h2 id="admin-dashboard-overview-title">Business at a Glance</h2>
      <span>{formatQuarterLabel(overview.reportingQuarter)} reporting period</span>
    </div>
    <div className="admin-dashboard-summary-grid">
      <OverviewCard
        title="Sales Today"
        value={overview.dailyRevenue === null ? 'Not yet verified' : peso.format(overview.dailyRevenue)}
        detail={overview.dailyRevenue === null ? overview.dailyError || 'Daily sales data is unavailable.' : overview.dailyRevenue === 0 ? 'No sales recorded today · Asia/Manila' : 'Actual recorded sales · Asia/Manila'}
        loading={overview.loading}
      />
      <OverviewCard
        title="Quarterly Revenue"
        value={quarterValue}
        detail={quarterDetail}
        loading={overview.loading}
      />
      <OverviewCard
        title="Transactions"
        value={transactions == null ? 'Not yet verified' : Number(transactions).toLocaleString('en-PH')}
        detail={transactionDetail}
        loading={overview.loading}
      />
      <OverviewCard
        title="Revenue Concentration Risk"
        value={overview.quarterData ? riskValue : 'Not yet verified'}
        detail={riskDetail}
        loading={overview.loading}
        tone={riskValue.toLowerCase().replaceAll(' ', '-')}
      />
    </div>
  </section>;
}

export function DashboardSearchControls({
  query,
  activeCategory,
  filterId,
  quarterKey,
  productCategory,
  quarterKeys,
  productCategories,
  message,
  onQueryChange,
  onSearch,
  onSuggestion,
  onFilterChange,
  onQuarterChange,
  onProductCategoryChange,
  onClear
}) {
  const filters = activeCategory ? getRevenueSearchFilters(activeCategory.id) : [];
  const quarterFilterAvailable = activeCategory?.usesQuarter && filterId !== 'full-analysis' && filterId !== 'forecast';
  const showProductCategory = activeCategory?.id === 'top-products' && filterId === 'units';

  return <section className="admin-dashboard-search" aria-label="Revenue and sales analytics search">
    <div className="admin-dashboard-search__main">
      <form className="admin-dashboard-search__form" onSubmit={onSearch}>
        <label className="admin-dashboard-search__query-label" htmlFor="admin-dashboard-search-input">Search revenue and sales analytics
          <input
            id="admin-dashboard-search-input"
            type="search"
            value={query}
            placeholder="e.g. quarterly revenue or product concentration"
            onChange={(event) => onQueryChange(event.target.value)}
          />
        </label>
        <button className="admin-dashboard-search__submit" type="submit" aria-label="Search revenue analytics">Search</button>
      </form>
      {(query || activeCategory) && <button className="admin-dashboard-search__clear" type="button" onClick={onClear}>Clear Search</button>}
    </div>
    <div className="admin-dashboard-search__suggestions" aria-label="Search suggestions">
      <span>Suggestions</span>
      {revenueSearchCategories.map((category) => <button
        type="button"
        key={category.id}
        onClick={() => onSuggestion(category.suggestions[0])}
      >{category.suggestions[0]}</button>)}
    </div>
    <div className="admin-dashboard-search__filters">
      <label htmlFor="admin-dashboard-dynamic-filter">Filter
        <select id="admin-dashboard-dynamic-filter" value={filterId} disabled={!activeCategory} onChange={(event) => onFilterChange(event.target.value)}>
          <option value="">{activeCategory ? 'Choose an analytics view' : 'Search to enable filters'}</option>
          {filters.map((filter) => <option key={filter.value} value={filter.value}>{filter.label}</option>)}
        </select>
      </label>
      {quarterFilterAvailable && <label htmlFor="admin-dashboard-quarter-filter">Reporting quarter
        <select id="admin-dashboard-quarter-filter" value={quarterKey} disabled={!quarterKeys.length} onChange={(event) => onQuarterChange(event.target.value)}>
          <option value="">All recorded quarters</option>
          {quarterKeys.map((key) => <option key={key} value={key}>{formatQuarterLabel(key)}</option>)}
        </select>
      </label>}
      {showProductCategory && <label htmlFor="admin-dashboard-product-category-filter">Product category
        <select id="admin-dashboard-product-category-filter" value={productCategory} onChange={(event) => onProductCategoryChange(event.target.value)}>
          <option value="">All product categories</option>
          {productCategories.map((category) => <option key={category} value={category}>{category}</option>)}
        </select>
      </label>}
    </div>
    {message && <p className="admin-dashboard-search__message" role="status">{message}</p>}
  </section>;
}

function ResultTable({ caption, headers, rows, emptyMessage }) {
  if (!rows.length) return <p className="admin-dashboard-result__empty" role="status">{emptyMessage}</p>;
  return <div className="admin-dashboard-result__table-wrap">
    <table className="admin-dashboard-result__table">
      <caption>{caption}</caption>
      <thead><tr>{headers.map((header) => <th key={header}>{header}</th>)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={row.key || `${row.name || row.label}-${index}`}>
        {(row.cells || []).map((cell, cellIndex) => <td key={`${index}-${cellIndex}`}>{cell}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

function DataScopeNote({ data, allHistory = false }) {
  const label = allHistory ? 'All-records history' : data?.scope?.label || 'All recorded quarters';
  return <p className="admin-dashboard-result__scope">
    {label} · Percentages use recorded revenue. Completeness is not verified; missing records may affect comparisons.
  </p>;
}

export function ConcentrationRiskResult({ filterId, data }) {
  const concentration = data.concentration;
  const serviceRows = getRevenueContributorRows(concentration, 'services');
  const allContributors = getRevenueContributorRows(concentration).filter((row) => row.type !== 'Uncategorized');
  const salesMix = concentration?.salesMix;
  const totalRevenue = Number(concentration?.totalRevenue || 0);
  const mixRows = [
    ['Product sales', salesMix?.itemSales],
    ['Identified product revenue', salesMix?.knownProductRevenue],
    ['Manual sales without product breakdown', salesMix?.manualWithoutProductBreakdown],
    ['Service and labor revenue', salesMix?.serviceRevenue],
    ['Mixed revenue', salesMix?.mixedRevenue],
    ['Unclassified revenue', salesMix?.unclassifiedRevenue]
  ].filter(([, value]) => Number(value) > 0).map(([name, value]) => ({
    name,
    cells: [name, peso.format(Number(value)), totalRevenue > 0 ? `${(Number(value) / totalRevenue * 100).toFixed(2)}%` : 'Not enough data']
  }));

  if (filterId === 'mechanics') return <>
    <DataScopeNote data={data} />
    <div className="admin-dashboard-result__metrics">
      <div><span>Mechanic-attributed revenue</span><strong>Not enough data</strong></div>
    </div>
    <p className="admin-dashboard-result__note">The selected revenue scope does not contain reliable mechanic-level revenue attribution. No mechanic shares are estimated.</p>
  </>;

  if (filterId === 'products') {
      const products = getRevenueProductRows(concentration).map((row) => ({
      name: row.name,
      cells: [row.name, peso.format(row.revenue), row.recordedShare == null ? 'Not enough data' : `${row.recordedShare.toFixed(2)}%`]
    }));
    return <>
      <DataScopeNote data={data} />
      <div className="admin-dashboard-result__metrics">
        <div><span>Product HHI · identified product sales</span><strong>{salesMix?.hhi ?? 'Not enough data'}</strong></div>
        <div><span>Top product · identified product sales</span><strong>{salesMix?.topOneShare == null ? 'Not enough data' : `${salesMix.topOneShare}%`}</strong></div>
        <div><span>Known product revenue · percent of recorded</span><strong>{salesMix?.percentOfEligible == null ? 'Not enough data' : `${salesMix.percentOfEligible}%`}</strong></div>
      </div>
      <ResultTable caption="Recorded revenue mix · selected scope" headers={['Revenue type', 'Recorded revenue', 'Percent of recorded revenue']} rows={mixRows} emptyMessage={salesMix?.productNotice || 'No classified product mix is available in this scope.'} />
      {(salesMix?.productNotice || salesMix?.serviceNotice) && <p className="admin-dashboard-result__note">{[salesMix.productNotice, salesMix.serviceNotice].filter(Boolean).join(' ')}</p>}
      <ResultTable caption={`Product revenue contributors · ${data.scope?.label || 'All records'}`} headers={['Product', 'Revenue', 'Percent of recorded revenue']} rows={products} emptyMessage="No classified product revenue is available for this scope." />
    </>;
  }

  if (filterId === 'services') {
    const serviceRevenue = Number(salesMix?.serviceRevenue || 0);
    const topServiceShare = serviceRevenue > 0 && serviceRows[0]
      ? Number((serviceRows[0].revenue / serviceRevenue * 100).toFixed(2))
      : null;
    const rows = serviceRows.slice(0, 20).map((row) => ({
      name: row.name,
      cells: [row.name, peso.format(row.revenue), row.recordedShare == null ? 'Not enough data' : `${row.recordedShare.toFixed(2)}%`]
    }));
    return <>
      <DataScopeNote data={data} />
      <div className="admin-dashboard-result__metrics">
        <div><span>Recorded service and labor revenue</span><strong>{peso.format(serviceRevenue)}</strong></div>
        <div><span>Service revenue · percent of recorded revenue</span><strong>{totalRevenue > 0 ? `${(serviceRevenue / totalRevenue * 100).toFixed(2)}%` : 'Not enough data'}</strong></div>
        <div><span>Top service type · percent of service revenue</span><strong>{topServiceShare == null ? 'Not enough data' : `${topServiceShare}%`}</strong></div>
      </div>
      {salesMix?.serviceNotice && <p className="admin-dashboard-result__note">{salesMix.serviceNotice}</p>}
      <ResultTable caption={`Service and labor contributors · ${data.scope?.label || 'All records'}`} headers={['Service type', 'Revenue', 'Percent of recorded revenue']} rows={rows} emptyMessage={salesMix?.serviceNotice || 'No service or labor revenue is available in this scope.'} />
    </>;
  }

  const indicators = concentration?.indicators || {};
    const summaryRows = allContributors.map((row) => ({
    name: row.name,
    cells: [row.name, row.type, peso.format(row.revenue), row.recordedShare == null ? 'Not enough data' : `${row.recordedShare.toFixed(2)}%`]
  }));
  return <>
    <DataScopeNote data={data} />
    <div className="admin-dashboard-result__metrics">
      <div><span>Concentration risk</span><strong>{indicators.concentrationLevel || 'Not enough data'}</strong></div>
      <div><span>HHI · classified contributor mix</span><strong>{indicators.hhi == null ? 'Not enough data' : Number(indicators.hhi).toFixed(4)}</strong></div>
      <div><span>Top contributor · classified mix</span><strong>{indicators.topOneShare == null ? 'Not enough data' : `${indicators.topOneShare}%`}</strong></div>
      <div><span>Top three · classified mix</span><strong>{indicators.topThreeShare == null ? 'Not enough data' : `${indicators.topThreeShare}%`}</strong></div>
      <div><span>Classified coverage</span><strong>{concentration?.classification?.contributors?.percentOfEligible == null ? 'Not yet verified' : `${concentration.classification.contributors.percentOfEligible}%`}</strong></div>
    </div>
    {(concentration?.unavailableReason || salesMix?.serviceNotice) && <p className="admin-dashboard-result__note">{concentration.unavailableReason || salesMix.serviceNotice}</p>}
    <ResultTable caption={`Revenue contributors · ${data.scope?.label || 'All records'}`} headers={['Contributor', 'Type', 'Revenue', 'Percent of recorded revenue']} rows={summaryRows} emptyMessage="No classified revenue contributors are available in this scope." />
  </>;
}

function ScopedOverview({ data }) {
  const concentration = data.concentration;
  const coverage = concentration?.coverage || data.coverage;
  const riskLevel = concentration?.indicators?.concentrationLevel || 'Not enough data';
  const qoqChange = data.risk?.indicators?.qoqChange?.value;
  return <>
    <DataScopeNote data={data} />
    <div className="admin-dashboard-result__metrics">
      <div><span>Revenue</span><strong>{peso.format(Number(concentration?.totalRevenue || 0))}</strong></div>
      <div><span>Transactions</span><strong>{Number(coverage?.includedTransactions || 0).toLocaleString('en-PH')}</strong></div>
      <div><span>Concentration risk</span><strong>{riskLevel}</strong></div>
      <div><span>Quarter-over-quarter · all-records history</span><strong>{qoqChange == null ? 'Not enough data' : `${qoqChange > 0 ? '+' : ''}${Number(qoqChange).toFixed(1)}%`}</strong></div>
    </div>
    <p className="admin-dashboard-result__note">{concentration?.unavailableReason || data.risk?.overallRisk?.reason || coverage?.notice || 'Not enough data to assess this scope.'}</p>
  </>;
}

function RevenueRows({ data, selectedQuarter, mode }) {
  const rows = getQuarterlyRevenueRows(data, selectedQuarter).map((row) => ({
    key: row.quarterKey,
    label: formatQuarterLabel(row.quarterKey),
    value: row.revenue,
    transactions: row.transactions,
    status: row.quarterKey === getManilaReportingPeriod().quarterKey ? 'in-progress' : 'recorded'
  }));
  const currentKey = getManilaReportingPeriod().quarterKey;
  if (!selectedQuarter && !rows.some((row) => row.key === currentKey)) {
    rows.push({ key: currentKey, label: formatQuarterLabel(currentKey) + ' · in progress', value: null, recorded: false, status: 'in-progress' });
  }
  if (!rows.length) return <p className="admin-dashboard-result__empty" role="status">No quarterly revenue records are available for this period.</p>;
  return <>
    <DataScopeNote data={data} />
    <RevenueTrendChart title={`${mode === 'quarterly-trends' ? 'Quarterly revenue trend' : 'Recorded quarterly revenue'} · ${data.scope?.label || 'All records'}`} series={rows} unit="quarterly" currentKey={currentKey} />
  </>;
}

function ForecastResult({ data }) {
  const forecast = data.risk?.officialForecast;
  if (!forecast) return <p className="admin-dashboard-result__empty" role="status">Not enough completed-quarter history for a revenue forecast.</p>;
  const currentKey = getManilaReportingPeriod().quarterKey;
  const series = getQuarterlyRevenueRows(data).map((row) => ({
    key: row.quarterKey,
    label: formatQuarterLabel(row.quarterKey) + (row.quarterKey === currentKey ? ' · in progress' : ''),
    value: row.revenue,
    transactions: row.transactions,
    status: row.quarterKey === currentKey ? 'in-progress' : 'recorded'
  }));
  if (!series.some((row) => row.key === currentKey)) {
    series.push({ key: currentKey, label: formatQuarterLabel(currentKey) + ' · in progress', value: null, recorded: false, status: 'in-progress' });
  }
  return <>
    <DataScopeNote data={data} allHistory />
    <RevenueTrendChart title="Recorded quarterly revenue and forecast · all-records history" series={series} unit="quarterly" forecast={forecast} currentKey={currentKey} />
    <div className="admin-dashboard-result__forecast">
      <h3>{forecast.targetLabel}</h3>
      <strong>{peso.format(Number(forecast.expected || 0))}</strong>
      <p>Likely range {peso.format(Number(forecast.low || 0))} to {peso.format(Number(forecast.high || 0))}.</p>
      <small>Planning estimate from completed-quarter history; it is not a target and does not imply verified data completeness.</small>
    </div>
  </>;
}

function DashboardSearchResults({ category, filterId, quarterKey, productCategory, productUnits }) {
  const [state, setState] = useState({ requestKey: '', data: null, loading: true, error: '' });
  const isHistoricalAnalysis = category.id === 'forecast-seasonality' || filterId === 'forecast';
  const scopedQuarter = category.usesQuarter && !isHistoricalAnalysis ? quarterKey : '';
  const scope = scopedQuarter ? 'selectedQuarter' : 'allRecords';
  const requestKey = `${scope}:${scopedQuarter}`;

  useEffect(() => {
    let active = true;
    adminApi.getScopedRevenue(scopedQuarter || undefined, scope)
      .then((response) => {
        if (active) setState({ requestKey, data: response.data || null, loading: false, error: '' });
      })
      .catch((error) => {
        if (active) setState({ requestKey, data: null, loading: false, error: error.message || 'Revenue data could not be loaded.' });
      });
    return () => { active = false; };
  }, [requestKey, scope, scopedQuarter]);

  if (state.loading || state.requestKey !== requestKey) return <p className="admin-dashboard-result__empty" role="status">Loading recorded revenue data…</p>;
  if (state.error) return <p className="admin-dashboard-result__empty" role="alert">{state.error}</p>;
  if (!state.data) return <p className="admin-dashboard-result__empty" role="status">No revenue data is available for this search.</p>;

  const data = state.data;
  const concentration = data.concentration;
  const categories = getRevenueCategoryRows(data).filter((row) => !/service|labor/i.test(row.name));
  const productRows = getRevenueProductRows(concentration);
  const serviceRows = getRevenueContributorRows(concentration, 'services');
  const unitRows = getProductUnitRows(productUnits, scopedQuarter, productCategory);

  if (category.id === 'revenue-analysis' && filterId === 'overview') return <ScopedOverview data={data} />;
  if (category.id === 'revenue-analysis' && filterId === 'quarterly-trends') return <RevenueRows data={data} selectedQuarter={quarterKey} mode={filterId} />;
  if (filterId === 'forecast') return <ForecastResult data={data} />;
  if (category.id === 'forecast-seasonality' && filterId === 'trends') return <RevenueRows data={data} selectedQuarter="" mode={filterId} />;
  if (category.id === 'revenue-analysis' && filterId === 'full-analysis') return null;

  if (category.id === 'sales-performance') {
    if (filterId === 'transactions') {
      const transactions = getSalesPerformanceRows(data, filterId).slice(0, 20);
      const rows = transactions.map((row) => ({
        key: row.key,
        cells: [row.label, row.type, peso.format(row.amount)]
      }));
      return <>
        <DataScopeNote data={data} />
        <ResultTable caption={`Recorded transactions · ${data.scope?.label || 'All records'}`} headers={['Date', 'Record type', 'Recorded revenue']} rows={rows} emptyMessage="No recorded sales or transactions are available for this scope." />
      </>;
    }
    const salesRows = filterId === 'quarterly'
      ? getQuarterlyRevenueRows(data, quarterKey).map((row) => ({
        key: row.quarterKey,
        label: formatQuarterLabel(row.quarterKey),
        amount: row.revenue,
        transactions: row.transactions
      }))
      : getSalesPerformanceRows(data, filterId);
    const limit = filterId === 'daily' ? 30 : filterId === 'weekly' ? 26 : filterId === 'monthly' ? 24 : 12;
    const visibleRows = salesRows.slice(-limit);
    const lineRows = filterId === 'quarterly'
      ? visibleRows.map((row) => ({ ...row, value: row.amount, status: row.key === getManilaReportingPeriod().quarterKey ? 'in-progress' : 'recorded' }))
      : visibleRows.map((row) => ({ ...row, value: row.amount, status: 'recorded' }));
    const unit = filterId === 'quarterly' ? 'quarterly' : filterId;
    const currentKey = unit === 'quarterly' ? getManilaReportingPeriod().quarterKey : '';
    if (unit === 'quarterly' && !quarterKey && !lineRows.some((row) => row.key === currentKey)) {
      lineRows.push({ key: currentKey, label: formatQuarterLabel(currentKey) + ' · in progress', value: null, recorded: false, status: 'in-progress' });
    }
    const title = `${filterId[0].toUpperCase()}${filterId.slice(1)} recorded sales · ${data.scope?.label || 'All records'}`;
    return <>
      <DataScopeNote data={data} />
      {!lineRows.length
        ? <p className="admin-dashboard-result__empty" role="status">No recorded sales periods are available for this scope.</p>
        : <RevenueTrendChart title={title} series={lineRows} unit={unit} currentKey={currentKey} />}
    </>;
  }

  if (category.id === 'top-products' && filterId === 'units') {
    const rows = unitRows.slice(0, 20).map((row) => ({
      name: row.name,
      cells: [row.name, row.category, row.quantity.toLocaleString('en-PH')]
    }));
    return <>
      <DataScopeNote data={data} />
      <p className="admin-dashboard-result__note">Quantity means units in confirmed order lines only; it is not revenue contribution and excludes reservation and service records.</p>
      <ResultTable caption={`Top products by confirmed order units · ${scopedQuarter ? formatQuarterLabel(scopedQuarter) : 'All available periods'}`} headers={['Product', 'Category', 'Units sold']} rows={rows} emptyMessage="No confirmed product units were recorded for this scope." />
    </>;
  }

  if (category.id === 'top-products') {
    const rows = productRows
      .slice(0, 20).map((row) => ({
        name: row.name,
        cells: [row.name, peso.format(row.revenue), row.recordedShare == null ? 'Not enough data' : `${row.recordedShare.toFixed(2)}%`]
      }));
    return <>
      <DataScopeNote data={data} />
      <ResultTable caption={`${category.id === 'top-products' ? 'Top products' : filterId === 'products' ? 'Product concentration' : 'Major revenue contributors'} by recorded revenue · ${data.scope?.label || 'All records'}`} headers={[category.id === 'top-products' ? 'Product' : 'Product or contributor', 'Revenue', 'Percent of recorded revenue']} rows={rows} emptyMessage="No classified product or contributor revenue is available for this scope." />
    </>;
  }

  if (category.id === 'concentration-risk') return <ConcentrationRiskResult filterId={filterId} data={data} />;

  if (category.id === 'product-categories') {
    const rows = categories.map((row) => ({
      name: row.name,
      cells: [row.name, peso.format(row.revenue), Number(concentration?.totalRevenue) > 0 ? `${(row.revenue / concentration.totalRevenue * 100).toFixed(2)}%` : 'Not enough data']
    }));
    return <>
      <DataScopeNote data={data} />
      <ResultTable caption={`Product category revenue · ${data.scope?.label || 'All records'}`} headers={['Category', 'Revenue', 'Percent of recorded revenue']} rows={rows} emptyMessage="No classified product-category revenue is available in this scope." />
    </>;
  }

  if (category.id === 'services-labor') {
    const rows = serviceRows.map((row) => ({
      name: row.name,
      cells: [row.name, peso.format(row.revenue), row.recordedShare == null ? 'Not enough data' : `${row.recordedShare.toFixed(2)}%`]
    }));
    return <>
      <DataScopeNote data={data} />
      {concentration?.salesMix?.serviceNotice && <p className="admin-dashboard-result__note">{concentration.salesMix.serviceNotice}</p>}
      <ResultTable caption={`Service and labor contribution · ${data.scope?.label || 'All records'}`} headers={['Service type', 'Revenue', 'Percent of recorded revenue']} rows={rows} emptyMessage="No classified service or labor revenue is available in this scope." />
    </>;
  }

  return <EmptyState>No analytics are available for this search.</EmptyState>;
}

function DashboardView({ dashboard = {} }) {
  const [overview, setOverview] = useState({
    loading: true,
    requestAttempt: -1,
    reportingQuarter: getManilaReportingPeriod().quarterKey,
    dailyRevenue: null,
    dailyError: '',
    quarterData: null,
    quarterKeys: [],
    error: ''
  });
  const [summaryAttempt, setSummaryAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState(null);
  const [filterId, setFilterId] = useState('');
  const [quarterKey, setQuarterKey] = useState('');
  const [productCategory, setProductCategory] = useState('');
  const [searchMessage, setSearchMessage] = useState('');
  const [askAIOpen, setAskAIOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const reportingPeriod = getManilaReportingPeriod();
    Promise.allSettled([
      adminApi.getDailySales(),
      adminApi.getScopedRevenue(reportingPeriod.quarterKey, 'selectedQuarter')
    ]).then(([dailyResult, quarterResult]) => {
      if (!active) return;
      const dailyRows = dailyResult.status === 'fulfilled' && dailyResult.value?.success !== false
        ? dailyResult.value?.data
        : null;
      const quarterData = quarterResult.status === 'fulfilled' && quarterResult.value?.success !== false
        ? quarterResult.value?.data || null
        : null;
      const dailyError = dailyResult.status === 'rejected'
        ? dailyResult.reason?.message || 'Daily sales data could not be loaded.'
        : dailyRows ? '' : 'Daily sales data is not yet verified.';
      const error = quarterResult.status === 'rejected'
        ? quarterResult.reason?.message || 'Quarter revenue data could not be loaded.'
        : quarterData ? '' : 'Quarter revenue data is not yet verified.';
      setOverview({
        loading: false,
        requestAttempt: summaryAttempt,
        reportingQuarter: reportingPeriod.quarterKey,
        dailyRevenue: getDailyRecordedRevenue(dailyRows, reportingPeriod.dateLabel),
        dailyError,
        quarterData,
        quarterKeys: getAvailableQuarterKeys(quarterData?.quarters),
        error
      });
    });
    return () => { active = false; };
  }, [summaryAttempt]);

  const activateSearch = (searchText) => {
    const category = recognizeRevenueSearch(searchText);
    setQuery(searchText);
    setActiveCategory(category);
    setFilterId(category?.id === 'revenue-analysis' ? 'quarterly-trends' : category?.filters[0]?.value || '');
    setQuarterKey(category?.id === 'revenue-analysis' ? '' : category?.usesQuarter ? overview.quarterKeys[0] || '' : '');
    setProductCategory('');
    setSearchMessage(category ? '' : 'No matching revenue analytics. Try one of the revenue-focused suggestions.');
  };

  const submitSearch = (event) => {
    event.preventDefault();
    activateSearch(query.trim());
  };

  const clearSearch = () => {
    const cleared = clearRevenueSearchState();
    setQuery(cleared.query);
    setActiveCategory(null);
    setFilterId(cleared.filterId);
    setQuarterKey(cleared.quarterKey);
    setProductCategory(cleared.productCategory);
    setSearchMessage('');
  };

  const overviewLoading = overview.loading || overview.requestAttempt !== summaryAttempt;
  const currentOverview = { ...overview, loading: overviewLoading };
  const productCategories = [...new Set((dashboard.data?.productUnits || [])
    .map((row) => String(row.category || 'Uncategorized')))].sort();
  const useFullAnalysis = activeCategory?.id === 'revenue-analysis' && filterId === 'full-analysis';
  const askAIQuarter = activeCategory?.usesQuarter && quarterKey ? quarterKey : overview.reportingQuarter;

  return <div className="admin-page admin-dashboard">
    <p className="admin-dashboard__eyebrow">Business overview</p>
    <DashboardSearchControls
      query={query}
      activeCategory={activeCategory}
      filterId={filterId}
      quarterKey={quarterKey}
      productCategory={productCategory}
      quarterKeys={overview.quarterKeys}
      productCategories={productCategories}
      message={searchMessage}
      onQueryChange={(value) => {
        setQuery(value);
        setActiveCategory(null);
        setFilterId('');
        setQuarterKey('');
        setProductCategory('');
        setSearchMessage('');
      }}
      onSearch={submitSearch}
      onSuggestion={activateSearch}
      onFilterChange={(value) => { setFilterId(value); setProductCategory(''); }}
      onQuarterChange={setQuarterKey}
      onProductCategoryChange={setProductCategory}
      onClear={clearSearch}
    />
    <BusinessAtGlance overview={currentOverview} />
    {overview.error && !overviewLoading && <div className="admin-dashboard-overview__error" role="status">
      <span>{overview.error}</span>
      <button type="button" onClick={() => setSummaryAttempt((attempt) => attempt + 1)}>Retry summary</button>
    </div>}
    {activeCategory && filterId && <section
      className="admin-dashboard-results"
      aria-label={useFullAnalysis ? 'Revenue analysis results' : undefined}
      aria-labelledby={useFullAnalysis ? undefined : 'admin-dashboard-results-title'}
    >
      {!useFullAnalysis && <header className="admin-dashboard-results__heading">
        <div><p>{activeCategory.label}</p><h2 id="admin-dashboard-results-title">{getRevenueSearchFilters(activeCategory.id).find((filter) => filter.value === filterId)?.label}</h2></div>
        <span>{filterId === 'forecast' || !activeCategory.usesQuarter ? 'All-records history' : quarterKey ? formatQuarterLabel(quarterKey) : 'All recorded quarters'}</span>
      </header>}
      {useFullAnalysis
        ? <AIRevenueAnalysis dashboardData={dashboard.data || {}} />
        : <DashboardSearchResults
          category={activeCategory}
          filterId={filterId}
          quarterKey={quarterKey}
          productCategory={productCategory}
          productUnits={dashboard.data?.productUnits || []}
        />}
    </section>}
    <DashboardAskAI
      isOpen={askAIOpen}
      selectedQuarter={askAIQuarter}
      onOpen={() => setAskAIOpen(true)}
      onClose={() => setAskAIOpen(false)}
    />
  </div>;
}

export default DashboardView;