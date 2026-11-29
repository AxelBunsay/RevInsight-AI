function periodOrdinal(key, unit) {
  if (unit === 'quarterly') {
    const match = /^(\d{4})-Q([1-4])$/.exec(key);
    return match ? Number(match[1]) * 4 + Number(match[2]) - 1 : null;
  }
  if (unit === 'monthly') {
    const match = /^(\d{4})-(\d{2})$/.exec(key);
    return match ? Number(match[1]) * 12 + Number(match[2]) - 1 : null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86400000 : null;
}

function periodKey(ordinal, unit) {
  if (unit === 'quarterly') {
    const year = Math.floor(ordinal / 4);
    const quarter = ordinal % 4 + 1;
    return `${year}-Q${quarter}`;
  }
  if (unit === 'monthly') {
    const year = Math.floor(ordinal / 12);
    const month = ordinal % 12 + 1;
    return `${year}-${String(month).padStart(2, '0')}`;
  }
  return new Date(ordinal * 86400000).toISOString().slice(0, 10);
}

function periodLabel(key, unit) {
  if (unit === 'quarterly') return key.replace(/^(\d{4})-Q([1-4])$/, '$1 Q$2');
  if (unit === 'monthly') {
    const [year, month] = key.split('-').map(Number);
    return new Intl.DateTimeFormat('en-PH', { timeZone: 'UTC', month: 'short', year: 'numeric' })
      .format(new Date(Date.UTC(year, month - 1, 1)));
  }
  const [year, month, day] = key.split('-').map(Number);
  return new Intl.DateTimeFormat('en-PH', { timeZone: 'UTC', month: 'short', day: 'numeric' })
    .format(new Date(Date.UTC(year, month - 1, day)));
}

function normalizePoint(row, unit) {
  const key = String(row?.key || row?.periodKey || row?.quarterKey || '');
  const numeric = row?.value ?? row?.revenue ?? row?.amount;
  const value = numeric == null || !Number.isFinite(Number(numeric)) ? null : Number(numeric);
  return {
    ...row,
    key,
    label: String(row?.label || (key ? periodLabel(key, unit) : '')),
    value: row?.recorded === false ? null : value,
    recorded: row?.recorded !== false && value !== null,
    status: row?.status || (value === null ? 'missing' : 'recorded')
  };
}

export function fillMissingTrendPeriods(rows, unit, throughKey = '') {
  const step = unit === 'weekly' ? 7 : 1;
  const normalized = (Array.isArray(rows) ? rows : []).map((row) => normalizePoint(row, unit));
  const keyedRows = normalized.filter((row) => row.key && periodOrdinal(row.key, unit) != null);
  if (normalized.length && keyedRows.length !== normalized.length) return normalized;
  const ordered = keyedRows
    .sort((left, right) => periodOrdinal(left.key, unit) - periodOrdinal(right.key, unit));
  const byKey = new Map(ordered.map((row) => [row.key, row]));
  const throughOrdinal = throughKey ? periodOrdinal(throughKey, unit) : null;
  if (!ordered.length) {
    return throughOrdinal == null ? [] : [{ key: throughKey, label: periodLabel(throughKey, unit), value: null, recorded: false, status: 'missing' }];
  }

  const firstOrdinal = periodOrdinal(ordered[0].key, unit);
  const lastOrdinal = Math.max(periodOrdinal(ordered.at(-1).key, unit), throughOrdinal ?? -Infinity);
  const points = [];
  for (let ordinal = firstOrdinal; ordinal <= lastOrdinal; ordinal += step) {
    const key = periodKey(ordinal, unit);
    points.push(byKey.get(key) || {
      key,
      label: periodLabel(key, unit),
      value: null,
      recorded: false,
      status: 'missing'
    });
  }
  return points;
}

export function getPreviousQuarterKey(key) {
  const match = /^(\d{4})-Q([1-4])$/.exec(String(key || ''));
  if (!match) return '';
  const year = Number(match[1]);
  const quarter = Number(match[2]);
  return quarter === 1 ? `${year - 1}-Q4` : `${year}-Q${quarter - 1}`;
}

export function createRevenueTrendModel(series, unit = 'quarterly', forecast = null) {
  const targetKey = forecast?.targetQuarter
    ? `${forecast.targetQuarter.year}-Q${forecast.targetQuarter.quarter}`
    : /^\d{4} Q[1-4]$/.test(String(forecast?.target || ''))
      ? String(forecast.target).replace(' ', '-')
      : '';
  const actualRows = fillMissingTrendPeriods(series, unit, unit === 'quarterly' ? targetKey : '');
  const points = actualRows.map((row) => ({ ...row, pointType: 'actual' }));
  let forecastPointIndex = -1;
  let basePointIndex = -1;

  const hasForecastValue = forecast?.expected != null && Number.isFinite(Number(forecast.expected));
  if (forecast && targetKey && unit === 'quarterly' && hasForecastValue) {
    const targetIndex = points.findIndex((point) => point.key === targetKey);
    const forecastPoint = {
      key: `${targetKey}:forecast`,
      label: `${targetKey.replace(/^(\d{4})-Q([1-4])$/, '$1 Q$2')} forecast`,
      value: Number(forecast.expected),
      recorded: false,
      status: 'forecast',
      pointType: 'forecast'
    };
    if (targetIndex === -1) points.push(forecastPoint);
    else points.splice(targetIndex + 1, 0, forecastPoint);
    forecastPointIndex = points.indexOf(forecastPoint);
    const baseKey = getPreviousQuarterKey(targetKey);
    basePointIndex = points.findIndex((point) => point.key === baseKey && point.recorded);
  }

  const actualValues = points.map((point) => point.pointType === 'actual' && point.recorded ? point.value : null);
  const forecastValues = points.map(() => null);
  if (forecastPointIndex >= 0) {
    if (basePointIndex >= 0 && Number.isFinite(Number(forecast.baseRevenue))) {
      forecastValues[basePointIndex] = Number(forecast.baseRevenue);
    }
    forecastValues[forecastPointIndex] = Number.isFinite(Number(forecast.expected)) ? Number(forecast.expected) : null;
  }
  const rangeValues = [forecast?.low, forecast?.high]
    .filter((value) => value != null && Number.isFinite(Number(value)))
    .map(Number);
  const plottedValues = [...actualValues, ...forecastValues, ...rangeValues].filter(Number.isFinite);

  return {
    points,
    labels: points.map((point) => point.label),
    actualValues,
    forecastValues,
    forecastPointIndex,
    forecastRange: forecastPointIndex >= 0 && forecast?.low != null && forecast?.high != null
      && Number.isFinite(Number(forecast.low)) && Number.isFinite(Number(forecast.high))
      ? { low: Number(forecast.low), high: Number(forecast.high), index: forecastPointIndex }
      : null,
    suggestedMax: plottedValues.length ? Math.max(...plottedValues) * 1.12 : undefined
  };
}
