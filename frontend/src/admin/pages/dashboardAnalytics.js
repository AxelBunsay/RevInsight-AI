export const revenueSearchCategories = [
  {
    id: 'revenue-analysis',
    label: 'Revenue Analysis',
    suggestions: ['Revenue Analysis', 'Total Revenue', 'Quarterly Revenue', 'Revenue Growth'],
    terms: ['revenue analysis', 'total revenue', 'quarterly revenue', 'revenue trends', 'revenue growth'],
    filters: [
      { value: 'quarterly-trends', label: 'Quarterly trends' },
      { value: 'overview', label: 'Revenue overview' },
      { value: 'forecast', label: 'Revenue forecast' },
      { value: 'full-analysis', label: 'Full AI revenue analysis' }
    ],
    usesQuarter: true
  },
  {
    id: 'sales-performance',
    label: 'Sales Performance',
    suggestions: ['Sales Performance', 'Daily Sales', 'Weekly Sales', 'Monthly Sales', 'Quarterly Sales', 'Recorded Transactions'],
    terms: ['sales performance', 'daily sales', 'weekly sales', 'monthly sales', 'quarterly sales', 'recorded transactions', 'sales trends'],
    filters: [
      { value: 'daily', label: 'Daily sales' },
      { value: 'weekly', label: 'Weekly sales' },
      { value: 'monthly', label: 'Monthly sales' },
      { value: 'quarterly', label: 'Quarterly sales' },
      { value: 'transactions', label: 'Recorded transactions' }
    ],
    usesQuarter: true
  },
  {
    id: 'concentration-risk',
    label: 'Revenue Concentration Risk',
    suggestions: ['Revenue Concentration Risk', 'Revenue Dependency', 'Major Revenue Contributors', 'Mechanic Concentration'],
    terms: ['revenue concentration risk', 'concentration risk', 'revenue concentration', 'revenue dependency', 'revenue risk', 'major revenue contributors', 'product concentration', 'service concentration', 'labor concentration', 'mechanic concentration', 'mechanic revenue'],
    filters: [
      { value: 'overall', label: 'Overall concentration' },
      { value: 'products', label: 'Product concentration' },
      { value: 'services', label: 'Service and labor concentration' },
      { value: 'mechanics', label: 'Mechanic concentration' }
    ],
    usesQuarter: true
  },
  {
    id: 'top-products',
    label: 'Top-Selling Products',
    suggestions: ['Top-Selling Products', 'Highest Revenue Products', 'Product Revenue Contribution'],
    terms: ['top selling products', 'top products', 'highest revenue products', 'product revenue', 'product revenue contribution'],
    filters: [
      { value: 'revenue', label: 'By revenue contribution' },
      { value: 'units', label: 'By confirmed order units' }
    ],
    usesQuarter: true
  },
  {
    id: 'product-categories',
    label: 'Product Category Revenue',
    suggestions: ['Product Category Revenue', 'Category Sales', 'Category Contribution'],
    terms: ['product category revenue', 'category revenue', 'category sales', 'category contribution'],
    filters: [{ value: 'categories', label: 'Revenue by category' }],
    usesQuarter: true
  },
  {
    id: 'services-labor',
    label: 'Services and Labor Revenue',
    suggestions: ['Services and Labor Revenue', 'Service Revenue', 'Labor Revenue', 'Service Type Concentration'],
    terms: ['services and labor revenue', 'service revenue', 'labor revenue', 'service type concentration'],
    filters: [{ value: 'service-types', label: 'Service type contribution' }],
    usesQuarter: true
  },
  {
    id: 'forecast-seasonality',
    label: 'Revenue Forecast and Trends',
    suggestions: ['Revenue Forecast', 'Historical Revenue Trends', 'Quarterly Forecast'],
    terms: ['revenue forecast', 'quarterly forecast', 'historical revenue trends'],
    filters: [
      { value: 'forecast', label: 'Existing revenue forecast' },
      { value: 'trends', label: 'Historical quarterly trends' }
    ],
    usesQuarter: false
  }
];

export const revenueSearchSuggestions = [...new Set(revenueSearchCategories.flatMap((category) => category.suggestions))];

export function normalizeSearchText(value) {
  return String(value || '').toLocaleLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function recognizeRevenueSearch(query) {
  const normalized = normalizeSearchText(query);
  if (!normalized) return null;
  const matches = revenueSearchCategories.flatMap((category) => category.terms
    .filter((term) => normalized.includes(term))
    .map((term) => ({ category, term })))
    .sort((left, right) => right.term.length - left.term.length);
  return matches[0]?.category || null;
}

export function getRevenueSearchFilters(categoryId) {
  return revenueSearchCategories.find((category) => category.id === categoryId)?.filters || [];
}

export function getRevenueSearchCategory(categoryId) {
  return revenueSearchCategories.find((category) => category.id === categoryId) || null;
}

export function getManilaReportingPeriod(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const part = (type) => Number(parts.find((item) => item.type === type)?.value);
  const year = part('year');
  const month = part('month');
  return {
    dateLabel: `${year}-${String(month).padStart(2, '0')}-${String(part('day')).padStart(2, '0')}`,
    quarterKey: `${year}-Q${Math.ceil(month / 3)}`
  };
}

export function getAvailableQuarterKeys(quarters) {
  return [...new Set((Array.isArray(quarters) ? quarters : [])
    .map((row) => ({ year: Number(row?._id?.year), quarter: Number(row?._id?.quarter) }))
    .filter(({ year, quarter }) => Number.isInteger(year) && year > 0 && Number.isInteger(quarter) && quarter >= 1 && quarter <= 4)
    .map(({ year, quarter }) => `${year}-Q${quarter}`))]
    .sort((left, right) => right.localeCompare(left));
}

export function formatQuarterLabel(key) {
  return String(key || '').replace(/^(\d{4})-Q([1-4])$/, '$1 Q$2');
}

export function getDailyRecordedRevenue(rows, dateLabel) {
  if (!Array.isArray(rows)) return null;
  const today = rows.find((row) => row?._id === dateLabel);
  return today ? Number(today.revenue || 0) : 0;
}

export function getRevenueCategoryRows(data) {
  const rows = data?.risk?.riskByCategory || data?.risk?.byCategory;
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    name: String(row?._id || row?.name || 'Uncategorized'),
    revenue: Number(row?.revenue || 0),
    percentage: Number(row?.percentage || 0)
  })).sort((left, right) => right.revenue - left.revenue);
}

export function getRevenueProductRows(concentration) {
  const totalRevenue = Number(concentration?.totalRevenue || 0);
  return (Array.isArray(concentration?.salesMix?.products) ? concentration.salesMix.products : [])
    .map((row) => ({
      name: String(row.name || 'Unidentified product'),
      revenue: Number(row.revenue || 0),
      recordedShare: totalRevenue > 0 ? Number((Number(row.revenue || 0) / totalRevenue * 100).toFixed(2)) : null
    }))
    .sort((left, right) => right.revenue - left.revenue);
}

export function getRevenueContributorRows(concentration, type = 'all') {
  const contributors = Array.isArray(concentration?.contributors) ? concentration.contributors : [];
  const filtered = contributors.filter((row) => {
    if (type === 'services') return /service|labor/i.test(row.contributorType || '');
    if (type === 'products') return !/service|labor/i.test(row.contributorType || '');
    return true;
  });
  const totalRevenue = Number(concentration?.totalRevenue || 0);
  return filtered.map((row) => ({
    name: String(row.name || 'Uncategorized'),
    type: String(row.contributorType || 'Uncategorized'),
    revenue: Number(row.revenue || 0),
    recordedShare: totalRevenue > 0 ? Number((Number(row.revenue || 0) / totalRevenue * 100).toFixed(2)) : null
  })).sort((left, right) => right.revenue - left.revenue);
}

export function getQuarterlyRevenueRows(data, selectedQuarter = '') {
  const rows = Array.isArray(data?.quarters) ? data.quarters : [];
  return rows.filter((row) => !selectedQuarter
    || `${row?._id?.year}-Q${row?._id?.quarter}` === selectedQuarter)
    .map((row) => ({
      quarterKey: `${row._id.year}-Q${row._id.quarter}`,
      revenue: Number(row.revenue || 0),
      transactions: Number(row.count || 0)
    })).sort((left, right) => left.quarterKey.localeCompare(right.quarterKey));
}

function reportDate(record) {
  const value = record?.completedAt || record?.createdAt;
  if (!value) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date(value));
}

export function getSalesPerformanceRows(data, period) {
  if (period === 'quarterly') return getQuarterlyRevenueRows(data);
  const records = Array.isArray(data?.reportRecords) ? data.reportRecords : [];
  if (period === 'transactions') return records.map((record) => ({
    key: String(record._id || record.sourceId || record.completedAt),
    label: reportDate(record),
    amount: Number(record.amount || 0),
    transactions: 1,
    type: String(record.recordType || 'recorded')
  })).sort((left, right) => right.label.localeCompare(left.label));

  const groups = new Map();
  records.forEach((record) => {
    const date = reportDate(record);
    if (!date) return;
    let key = date;
    let label = date;
    if (period === 'monthly') {
      key = date.slice(0, 7);
      label = key;
    } else if (period === 'weekly') {
      const [year, month, day] = date.split('-').map(Number);
      const start = new Date(Date.UTC(year, month - 1, day));
      start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
      key = start.toISOString().slice(0, 10);
      label = 'Week of ' + key;
    }
    const group = groups.get(key) || { key, label, amount: 0, transactions: 0 };
    group.amount += Number(record.amount || 0);
    group.transactions += 1;
    groups.set(key, group);
  });
  return [...groups.values()].sort((left, right) => left.key.localeCompare(right.key));
}

export function getProductUnitRows(productUnits, quarterKey = '', productCategory = '') {
  const matching = (Array.isArray(productUnits) ? productUnits : []).filter((row) =>
    (!quarterKey || row.quarterKey === quarterKey)
    && (!productCategory || row.category === productCategory));
  const totals = new Map();
  matching.forEach((row) => {
    const key = String(row.productId || row.name);
    const product = totals.get(key) || { name: row.name, category: row.category, quantity: 0 };
    product.quantity += Number(row.quantity || 0);
    totals.set(key, product);
  });
  return [...totals.values()].sort((left, right) => right.quantity - left.quantity || left.name.localeCompare(right.name));
}

export function clearRevenueSearchState() {
  return { query: '', categoryId: '', filterId: '', quarterKey: '', productCategory: '' };
}