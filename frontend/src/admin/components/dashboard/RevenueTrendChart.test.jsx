import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import RevenueTrendChart from './RevenueTrendChart';

const chartSource = readFileSync(new URL('./RevenueTrendChart.jsx', import.meta.url), 'utf8');

const actualSeries = [
  { key: '2026-Q1', label: '2026 Q1', value: 100, transactions: 2, status: 'recorded' },
  { key: '2026-Q3', label: '2026 Q3 · in progress', value: 175.5, transactions: 3, status: 'in-progress' }
];

describe('RevenueTrendChart', () => {
  it('uses a responsive Chart.js line with exact period tooltips and visible PHP axes', () => {
    expect(chartSource).toContain("type: 'line'");
    expect(chartSource).toContain('spanGaps: false');
    expect(chartSource).toContain('title: (items) => model.labels[items[0]?.dataIndex]');
    expect(chartSource).toContain('exactPeso.format(context.parsed.y)');
    expect(chartSource).toContain("text: 'Recorded revenue (PHP)'");
    expect(chartSource).toContain("text: unit === 'quarterly' ? 'Reporting quarter' : 'Reporting period'");
  });

  it('renders an accessible recorded-revenue line chart with a missing-period legend', () => {
    const html = renderToStaticMarkup(<RevenueTrendChart
      title="Quarterly recorded revenue"
      series={actualSeries}
      unit="quarterly"
      currentKey="2026-Q3"
    />);

    expect(html).toContain('<figcaption>Quarterly recorded revenue</figcaption>');
    expect(html).toContain('role="img"');
    expect(html).toContain('Line chart of revenue over time.');
    expect(html).toContain('2026 Q2: no recorded value');
    expect(html).toContain('2026 Q3 · in progress: ₱175.50 · in progress, completeness not verified');
    expect(html).toContain('Recorded revenue');
    expect(html).toContain('No recorded data · gap');
    expect(html).toContain('Current quarter · in progress');
  });

  it('separates forecast data and range from actual recorded revenue', () => {
    const html = renderToStaticMarkup(<RevenueTrendChart
      title="Recorded revenue and forecast"
      series={actualSeries}
      unit="quarterly"
      forecast={{
        target: '2026 Q3',
        targetQuarter: { year: 2026, quarter: 3 },
        baseRevenue: 100,
        expected: 210,
        low: 190,
        high: 230
      }}
    />);

    expect(html).toContain('Forecast · not recorded');
    expect(html).toContain('Forecast range: ₱190.00 to ₱230.00.');
    expect(html).toContain('Forecast is a planning estimate, not recorded revenue.');
    expect(html).toContain('2026 Q3 forecast: ₱210.00 forecast');
  });
});
