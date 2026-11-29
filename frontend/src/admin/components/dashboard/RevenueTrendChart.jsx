import { useEffect, useRef } from 'react';
import Chart from 'chart.js/auto';
import { createRevenueTrendModel } from './revenueTrendData';

const axisPeso = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 0 });
const exactPeso = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 2 });

function forecastRangePlugin(range) {
  return {
    id: 'revenue-forecast-range',
    beforeDatasetsDraw(chart) {
      if (!range) return;
      const x = chart.scales.x.getPixelForValue(range.index);
      const high = chart.scales.y.getPixelForValue(range.high);
      const low = chart.scales.y.getPixelForValue(range.low);
      const { ctx, chartArea } = chart;
      if (x < chartArea.left || x > chartArea.right) return;
      ctx.save();
      ctx.strokeStyle = 'rgba(154, 67, 8, .72)';
      ctx.fillStyle = 'rgba(232, 99, 15, .12)';
      ctx.lineWidth = 1.5;
      ctx.fillRect(x - 5, high, 10, low - high);
      ctx.beginPath();
      ctx.moveTo(x, high);
      ctx.lineTo(x, low);
      ctx.moveTo(x - 5, high);
      ctx.lineTo(x + 5, high);
      ctx.moveTo(x - 5, low);
      ctx.lineTo(x + 5, low);
      ctx.stroke();
      ctx.restore();
    }
  };
}

function RevenueTrendChart({
  title,
  description = 'Line chart of revenue over time.',
  series,
  unit = 'quarterly',
  forecast = null,
  currentKey = '',
  selectedKey = '',
  compact = false,
  onPointHover
}) {
  const canvasRef = useRef(null);
  const hoverCallbackRef = useRef(onPointHover);
  useEffect(() => { hoverCallbackRef.current = onPointHover; }, [onPointHover]);

  useEffect(() => {
    if (!canvasRef.current) return undefined;
    const model = createRevenueTrendModel(series, unit, forecast);
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const maxTicks = compact || window.innerWidth <= 540 ? 6 : 12;
    const actualDataset = {
      label: 'Recorded revenue',
      data: model.actualValues,
      borderColor: '#e8630f',
      backgroundColor: '#e8630f',
      borderWidth: 2.5,
      pointRadius: (context) => {
        const point = model.points[context.dataIndex];
        return point.key === selectedKey ? 5 : 3.5;
      },
      pointHoverRadius: 6,
      pointBackgroundColor: (context) => model.points[context.dataIndex]?.status === 'in-progress' ? '#fff1e1' : '#e8630f',
      pointBorderColor: '#e8630f',
      pointBorderWidth: 2,
      tension: 0,
      spanGaps: false
    };
    const datasets = [actualDataset];
    if (forecast && model.forecastPointIndex >= 0) {
      datasets.push({
        label: 'Forecast · not recorded',
        data: model.forecastValues,
        borderColor: '#9a4308',
        backgroundColor: '#fff1e1',
        borderWidth: 2.5,
        borderDash: [7, 5],
        pointRadius: (context) => context.dataIndex === model.forecastPointIndex ? 4.5 : 0,
        pointHoverRadius: 6,
        pointStyle: 'triangle',
        pointBackgroundColor: '#fff1e1',
        pointBorderColor: '#9a4308',
        pointBorderWidth: 2,
        tension: 0,
        spanGaps: true
      });
    }
    const chart = new Chart(canvasRef.current, {
      type: 'line',
      data: { labels: model.labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: reduceMotion ? 0 : 220 },
        interaction: { mode: 'nearest', intersect: false },
        layout: { padding: { top: 8, right: 12, bottom: 0, left: 0 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (items) => model.labels[items[0]?.dataIndex] || '',
              label: (context) => context.parsed.y == null
                ? `${context.dataset.label}: no recorded value`
                : `${context.dataset.label}: ${exactPeso.format(context.parsed.y)}`,
              afterLabel: (context) => {
                const point = model.points[context.dataIndex];
                if (context.datasetIndex === 0 && point?.status === 'in-progress') return ['In-progress quarter; completeness is not verified.'];
                if (context.datasetIndex === 1 && model.forecastRange) return [`Likely range: ${exactPeso.format(model.forecastRange.low)} to ${exactPeso.format(model.forecastRange.high)}.`];
                if (context.datasetIndex === 0 && Number.isFinite(Number(point?.transactions))) return [`${point.transactions} recorded transactions.`];
                return [];
              }
            }
          }
        },
        scales: {
          x: {
            title: { display: true, text: unit === 'quarterly' ? 'Reporting quarter' : 'Reporting period', color: '#6b5440', font: { family: 'Plus Jakarta Sans, system-ui, sans-serif', size: 11, weight: '600' } },
            grid: { display: false },
            border: { display: false },
            ticks: { color: '#6b5440', font: { family: 'Plus Jakarta Sans, system-ui, sans-serif', size: 10 }, maxRotation: 0, autoSkip: true, maxTicksLimit: maxTicks }
          },
          y: {
            beginAtZero: true,
            suggestedMax: model.suggestedMax,
            title: { display: true, text: 'Recorded revenue (PHP)', color: '#6b5440', font: { family: 'Plus Jakarta Sans, system-ui, sans-serif', size: 11, weight: '600' } },
            border: { display: false },
            grid: { color: 'rgba(107, 84, 64, .12)', drawTicks: false },
            ticks: { color: '#6b5440', padding: 8, maxTicksLimit: 5, font: { family: 'Plus Jakarta Sans, system-ui, sans-serif', size: 10 }, callback: (value) => axisPeso.format(Number(value)) }
          }
        },
        onHover: (_event, activeElements) => {
          const index = activeElements[0]?.index;
          hoverCallbackRef.current?.(index == null ? null : model.points[index]);
        }
      },
      plugins: [forecastRangePlugin(model.forecastRange)]
    });
    return () => chart.destroy();
  }, [compact, currentKey, forecast, selectedKey, series, unit]);

  const model = createRevenueTrendModel(series, unit, forecast);
  const describedData = model.points.map((point) => `${point.label}: ${point.recorded ? exactPeso.format(point.value) + (point.status === 'in-progress' ? ' · in progress, completeness not verified' : '') : point.pointType === 'forecast' ? exactPeso.format(point.value) + ' forecast' : 'no recorded value'}`).join('; ');
  const hasForecast = model.forecastPointIndex >= 0;

  return <figure className="admin-revenue-trend-chart">
    <figcaption>{title}</figcaption>
    <div className="admin-revenue-trend-chart__plot" role="img" aria-label={`${description} ${title}. Orange solid line is recorded revenue; ${hasForecast ? 'dashed brown line is forecast, not recorded; ' : ''}${describedData}`}>
      <canvas ref={canvasRef} aria-hidden="true" />
    </div>
    <ul className="admin-revenue-trend-chart__legend" aria-label="Chart legend">
      <li><span className="is-recorded" />Recorded revenue</li>
      {hasForecast && <li><span className="is-forecast" />Forecast · not recorded</li>}
      {model.points.some((point) => point.status === 'missing') && <li><span className="is-gap" />No recorded data · gap</li>}
      {model.points.some((point) => point.status === 'in-progress') && <li><span className="is-in-progress" />Current quarter · in progress</li>}
    </ul>
    {forecast && model.forecastRange && <p className="admin-revenue-trend-chart__range">Forecast range: {exactPeso.format(model.forecastRange.low)} to {exactPeso.format(model.forecastRange.high)}. Forecast is a planning estimate, not recorded revenue.</p>}
  </figure>;
}

export default RevenueTrendChart;
