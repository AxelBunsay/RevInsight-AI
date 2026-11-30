import { useMemo, useState } from 'react';
import EmptyState from '../common/EmptyState';
import RevenueTrendChart from './RevenueTrendChart';

function SalesChart({ series, loading, period, compact = false }) {
  const [hovered, setHovered] = useState(null);
  const latest = series.at(-1);
  const readout = hovered?.period === period ? hovered.item : latest;
  const chartSeries = useMemo(() => series.map((item) => ({
    ...item,
    key: item.key || item.label,
    value: item.value == null ? null : Number(item.value),
    recorded: item.value != null,
    status: item.value == null ? 'missing' : 'recorded'
  })), [series]);

  if ((!series.length || !series.some((item) => item.value != null)) && !loading) return <EmptyState>No recorded confirmed-order sales are available for this period.</EmptyState>;
  if (!series.length) return <div className="admin-sales-chart__skeleton" role="status" aria-label="Loading sales chart" />;

  return (
    <div className="admin-sales-chart" role="group" aria-label={`Sales by ${period}: ${series.map((item) => `${item.label} ${item.value == null ? 'no recorded value' : new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(item.value)}`).join(', ')}`}>
      <p className="admin-sales-chart__readout" aria-live="polite">
        <span>{readout?.label || ''}</span>
        <strong>{readout?.value == null ? 'No recorded value' : new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 2 }).format(readout.value)}</strong>
        {loading && <span className="admin-sales-chart__updating">Updating</span>}
      </p>
      <RevenueTrendChart
        title={`${period[0].toUpperCase()}${period.slice(1)} confirmed-order sales`}
        series={chartSeries}
        unit={period === 'monthly' ? 'monthly' : period === 'weekly' ? 'weekly' : 'daily'}
        compact={compact}
        onPointHover={(point) => setHovered(point ? { period, item: point } : null)}
      />
    </div>
  );
}

export default SalesChart;
