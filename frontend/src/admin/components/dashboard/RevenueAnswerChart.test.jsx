import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import RevenueAnswerChart from './RevenueAnswerChart';

describe('RevenueAnswerChart', () => {
  it('renders an accessible chart alternative and recorded-data caption', () => {
    const html = renderToStaticMarkup(<RevenueAnswerChart chart={{
      type: 'quarterly_trend',
      title: 'Revenue across the last completed quarters',
      labels: ['2026 Q1'],
      datasets: [{ label: 'Revenue', data: [1250] }]
    }} />);

    expect(html).toContain('role="img"');
    expect(html).toContain('Line chart showing revenue across completed quarters.');
    expect(html).toContain('Chart built from recorded revenue data');
    expect(html).toContain('2026 Q1: ₱1,250.00');
    expect(html).toContain('<canvas');
  });

  it('sorts quarter comparison points chronologically and leaves unavailable periods as gaps', () => {
    const html = renderToStaticMarkup(<RevenueAnswerChart chart={{
      type: 'quarter_comparison',
      title: 'Completed quarter revenue comparison',
      labels: ['2026 Q3', 'Unavailable', '2025 Q3'],
      datasets: [{ label: 'Revenue', data: [120, null, 80] }]
    }} />);

    expect(html).toContain('Line chart comparing completed quarter revenue.');
    expect(html.indexOf('2025 Q3: ₱80.00')).toBeLessThan(html.indexOf('2026 Q3: ₱120.00'));
    expect(html).toContain('No recorded data · gap');
    expect(html).not.toContain('Bar chart comparing completed quarter revenue.');
  });

  it('keeps categorical revenue answer charts as bars', () => {
    const html = renderToStaticMarkup(<RevenueAnswerChart chart={{
      type: 'category_share',
      title: 'Revenue share by category',
      labels: ['Parts'],
      datasets: [{ label: 'Revenue share', data: [100] }]
    }} />);

    expect(html).toContain('Bar chart showing revenue share by category.');
  });
});
