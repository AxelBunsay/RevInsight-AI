import { describe, expect, it } from 'vitest';
import { createRevenueTrendModel, fillMissingTrendPeriods } from './revenueTrendData';

describe('revenue trend data preparation', () => {
  it('sorts quarter records chronologically and preserves exact recorded values and missing gaps', () => {
    const points = fillMissingTrendPeriods([
      { key: '2026-Q3', label: '2026 Q3', revenue: 275.5, count: 2 },
      { key: '2026-Q1', label: '2026 Q1', revenue: 0, count: 1 }
    ], 'quarterly');

    expect(points.map((point) => point.key)).toEqual(['2026-Q1', '2026-Q2', '2026-Q3']);
    expect(points.map((point) => point.value)).toEqual([0, null, 275.5]);
    expect(points.map((point) => point.recorded)).toEqual([true, false, true]);
  });

  it('sorts dated periods and uses null for days with no recorded rows', () => {
    const points = fillMissingTrendPeriods([
      { key: '2026-04-03', label: 'Fri', amount: 90 },
      { key: '2026-04-01', label: 'Wed', amount: 50 }
    ], 'daily');

    expect(points.map((point) => point.key)).toEqual(['2026-04-01', '2026-04-02', '2026-04-03']);
    expect(points.map((point) => point.value)).toEqual([50, null, 90]);
  });

  it('keeps missing weekly periods as gaps instead of connecting across them', () => {
    const points = fillMissingTrendPeriods([
      { key: '2026-04-20', value: 30 },
      { key: '2026-04-06', value: 10 }
    ], 'weekly');

    expect(points.map((point) => point.key)).toEqual(['2026-04-06', '2026-04-13', '2026-04-20']);
    expect(points.map((point) => point.value)).toEqual([10, null, 30]);
  });

  it('keeps actual values separate from the existing forecast and preserves its range', () => {
    const model = createRevenueTrendModel([
      { key: '2026-Q1', label: '2026 Q1', value: 100 },
      { key: '2026-Q2', label: '2026 Q2', value: 140 },
      { key: '2026-Q3', label: '2026 Q3', value: 180, status: 'in-progress' }
    ], 'quarterly', {
      target: '2026 Q3',
      targetQuarter: { year: 2026, quarter: 3 },
      expected: 210,
      low: 190,
      high: 230,
      baseRevenue: 140
    });

    expect(model.labels).toEqual(['2026 Q1', '2026 Q2', '2026 Q3', '2026 Q3 forecast']);
    expect(model.actualValues).toEqual([100, 140, 180, null]);
    expect(model.forecastValues).toEqual([null, 140, null, 210]);
    expect(model.forecastRange).toEqual({ low: 190, high: 230, index: 3 });
  });

  it('keeps partial 2026 Q4 revenue distinct from the existing Q4 forecast', () => {
    const model = createRevenueTrendModel([
      { key: '2026-Q3', label: '2026 Q3', value: 300, transactions: 4 },
      { key: '2026-Q4', label: '2026 Q4 · in progress', value: 125, transactions: 2, status: 'in-progress' }
    ], 'quarterly', {
      target: '2026 Q4',
      targetQuarter: { year: 2026, quarter: 4 },
      baseRevenue: 300,
      expected: 360,
      low: 325,
      high: 395
    });

    expect(model.labels.slice(-2)).toEqual(['2026 Q4 · in progress', '2026 Q4 forecast']);
    expect(model.actualValues.slice(-2)).toEqual([125, null]);
    expect(model.forecastValues.slice(-2)).toEqual([null, 360]);
    expect(model.forecastRange).toMatchObject({ low: 325, high: 395 });
  });
});
