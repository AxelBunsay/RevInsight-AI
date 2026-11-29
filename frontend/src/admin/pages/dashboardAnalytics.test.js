import { describe, expect, it } from 'vitest';
import {
  clearRevenueSearchState,
  formatQuarterLabel,
  getAvailableQuarterKeys,
  getDailyRecordedRevenue,
  getManilaReportingPeriod,
  getQuarterlyRevenueRows,
  getRevenueContributorRows,
  getSalesPerformanceRows,
  getRevenueSearchFilters,
  getRevenueProductRows,
  recognizeRevenueSearch,
  revenueSearchSuggestions
} from './dashboardAnalytics';

describe('revenue analytics search', () => {
  it('recognizes supported categories without an AI request', () => {
    expect(recognizeRevenueSearch('Quarterly Revenue')?.id).toBe('revenue-analysis');
    expect(recognizeRevenueSearch('service type concentration')?.id).toBe('services-labor');
    expect(recognizeRevenueSearch('highest revenue products')?.id).toBe('top-products');
    expect(recognizeRevenueSearch('mechanic revenue')?.id).toBe('concentration-risk');
    expect(recognizeRevenueSearch('seasonality')).toBeNull();
    expect(recognizeRevenueSearch('')).toBeNull();
  });

  it('offers useful, revenue-only search suggestions', () => {
    expect(revenueSearchSuggestions).toContain('Revenue Concentration Risk');
    expect(revenueSearchSuggestions).toContain('Top-Selling Products');
    expect(revenueSearchSuggestions).not.toContain('Mechanic Revenue');
  });

  it('provides filter choices specific to the recognized category', () => {
    expect(getRevenueSearchFilters('revenue-analysis')[0].value).toBe('quarterly-trends');
    expect(getRevenueSearchFilters('revenue-analysis').map((filter) => filter.value)).toContain('forecast');
    expect(getRevenueSearchFilters('sales-performance').map((filter) => filter.value)).toEqual([
      'daily', 'weekly', 'monthly', 'quarterly', 'transactions'
    ]);
    expect(getRevenueSearchFilters('top-products').map((filter) => filter.value)).toEqual(['revenue', 'units']);
    expect(getRevenueSearchFilters('concentration-risk').map((filter) => filter.value)).toContain('services');
    expect(getRevenueSearchFilters('concentration-risk').map((filter) => filter.value)).toContain('mechanics');
    expect(getRevenueSearchFilters('concentration-risk').map((filter) => filter.value)).not.toContain('contributors');
    expect(getRevenueSearchFilters('unsupported')).toEqual([]);
  });

  it('uses Manila time and actual available quarter rows', () => {
    expect(getManilaReportingPeriod(new Date('2026-09-30T16:30:00Z'))).toEqual({
      dateLabel: '2026-10-01', quarterKey: '2026-Q4'
    });
    expect(getAvailableQuarterKeys([
      { _id: { year: 2025, quarter: 4 } },
      { _id: { year: 2026, quarter: 2 } },
      { _id: { year: 2026, quarter: 2 } },
      { _id: { year: 2026, quarter: 5 } }
    ])).toEqual(['2026-Q2', '2025-Q4']);
    expect(formatQuarterLabel('2025-Q4')).toBe('2025 Q4');
  });

  it('resets every search and dynamic filter selection on clear', () => {
    expect(clearRevenueSearchState()).toEqual({
      query: '', categoryId: '', filterId: '', quarterKey: '', productCategory: ''
    });
  });

  it('returns only selected-quarter results and keeps the daily metric independent', () => {
    const data = { quarters: [
      { _id: { year: 2026, quarter: 1 }, revenue: 100, count: 2 },
      { _id: { year: 2026, quarter: 2 }, revenue: 250, count: 3 }
    ] };
    expect(getQuarterlyRevenueRows(data, '2026-Q2')).toEqual([
      { quarterKey: '2026-Q2', revenue: 250, transactions: 3 }
    ]);
    const dailyRows = [{ _id: '2026-04-04', revenue: 175 }];
    expect(getDailyRecordedRevenue(dailyRows, '2026-04-04')).toBe(175);
    expect(getDailyRecordedRevenue(dailyRows, '2026-01-02')).toBe(0);
  });

  it('groups actual report rows into chronological weekly revenue periods', () => {
    const rows = getSalesPerformanceRows({ reportRecords: [
      { completedAt: '2026-04-12T10:00:00+08:00', amount: 25 },
      { completedAt: '2026-04-07T10:00:00+08:00', amount: 75 },
      { completedAt: '2026-04-13T10:00:00+08:00', amount: 40 }
    ] }, 'weekly');

    expect(rows.map((row) => [row.key, row.amount, row.transactions])).toEqual([
      ['2026-04-06', 100, 2],
      ['2026-04-13', 40, 1]
    ]);
  });

  it('returns empty results rather than fabricated product or contributor data', () => {
    expect(getRevenueProductRows({ salesMix: { products: [] }, totalRevenue: 100 })).toEqual([]);
    expect(getRevenueContributorRows(null)).toEqual([]);
  });
});