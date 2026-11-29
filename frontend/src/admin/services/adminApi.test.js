import { describe, expect, it } from 'vitest';
import { makeDashboardData, makeSeries, mapRevenueCardInsights, summarizeConfirmedProductUnits } from './adminApi';

describe('admin inventory health', () => {
  it('uses available stock and the shared low-stock threshold', () => {
    const result = makeDashboardData({}, [], [
      { _id: 'low', name: 'Low', quantity: 15, reservedQty: 6 },
      { _id: 'healthy', name: 'Healthy', quantity: 20, reservedQty: 1 },
      { _id: 'out', name: 'Out', quantity: 4, reservedQty: 4 }
    ]);

    expect(result.inventoryHealth).toEqual({
      inStock: 1,
      low: 1,
      out: 1,
      lowItems: [
        { id: 'low', name: 'Low', quantity: 9 },
        { id: 'out', name: 'Out', quantity: 0 }
      ]
    });
    expect(result.badges.lowStock).toBe(2);
  });
});

describe('confirmed product units for revenue search', () => {
  it('groups actual confirmed order units by Manila quarter and ignores pending orders', () => {
    const rows = summarizeConfirmedProductUnits([
      { _id: 'first', status: 'completed', createdAt: '2026-03-31T16:30:00Z', items: [{ productId: 'oil', productName: 'Oil', category: 'Parts', quantity: 2 }] },
      { _id: 'second', status: 'Paid', createdAt: '2026-04-05T00:00:00Z', items: [{ productId: 'oil', productName: 'Oil', category: 'Parts', quantity: 3 }] },
      { _id: 'pending', status: 'pending', createdAt: '2026-04-06T00:00:00Z', items: [{ productId: 'oil', productName: 'Oil', category: 'Parts', quantity: 9 }] }
    ]);

    expect(rows).toEqual([
      { quarterKey: '2026-Q2', productId: 'oil', name: 'Oil', category: 'Parts', quantity: 5 }
    ]);
  });
});

describe('confirmed sales trend periods', () => {
  it('keeps empty periods missing but preserves an actual zero-value confirmed order', () => {
    const now = new Date(2026, 10, 29, 12);
    const series = makeSeries([
      { status: 'completed', createdAt: new Date(2026, 10, 28, 12).toISOString(), totalPrice: 250 },
      { status: 'paid', createdAt: new Date(2026, 10, 29, 12).toISOString(), totalPrice: 0 },
      { status: 'pending', createdAt: new Date(2026, 10, 29, 13).toISOString(), totalPrice: 999 }
    ], 'daily', now);

    expect(series.at(-3).value).toBeNull();
    expect(series.at(-2)).toMatchObject({ value: 250, transactions: 1 });
    expect(series.at(-1)).toMatchObject({ value: 0, transactions: 1 });
  });
});

describe('admin revenue card insight mapping', () => {
  it('maps all four server insight fields for every card key', () => {
    const card = {
      summary: 'Revenue changed.',
      recommendation: 'Review promotions.',
      ifFollowed: 'Stability may improve.',
      ifIgnored: 'Weakness may persist.'
    };
    const response = mapRevenueCardInsights({
      source: 'ai',
      insights: Object.fromEntries(['trend', 'risk', 'concentration', 'service', 'forecast'].map((key) => [key, card]))
    });

    expect(response.insights.trend).toEqual(card);
    expect(response.insights.forecast).toEqual(card);
    expect(response.source).toBe('ai');
  });
});
