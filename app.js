(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const preferenceKey = 'wage-power-trend.dashboard.v1';
  const legendKey = 'wage-power-trend.dataset-visibility.v1';
  const inputIds = ['salary-start', 'salary-end', 'price-milk', 'price-electricity', 'price-housing'];
  const order = ['wages', 'housing', 'milk', 'electricity', 'produce', 'cpi'];
  const colors = {wages:'#2563eb', housing:'#dc4c4c', milk:'#e59328', electricity:'#8a5fc3', produce:'#168979', cpi:'#526577'};
  const basketItems = [
    {id:'milk', label:'Milk', input:'price-milk', unit:'litres'},
    {id:'electricity', label:'Electricity', input:'price-electricity', unit:'kWh'},
    {id:'housing', label:'Dwelling purchase', input:'price-housing', unit:'dwellings'}
  ];
  let data = {};
  let chart = null;
  let years = [];
  let saved = {};

  function readStorage(key) {
    try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; }
    catch { return {}; }
  }

  function writeStorage(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch (error) { console.warn('Preferences could not be saved:', error); }
  }

  function savePreferences() {
    const values = Object.fromEntries(inputIds.map(id => [id, $(id).value]));
    writeStorage(preferenceKey, {start:$('start-year').value, end:$('end-year').value, values});
  }

  function positive(id) {
    const input = $(id);
    const value = Number(input.value);
    return input.value.trim() && Number.isFinite(value) && value > 0 ? value : null;
  }

  function yearValue(series, year) {
    if (year === 'latest') return series?.latest?.value ?? null;
    return series?.annual.find(item => item.year === Number(year))?.value ?? null;
  }

  function fmt(value, maximumFractionDigits = 1) {
    return new Intl.NumberFormat('en-IL', {maximumFractionDigits}).format(value);
  }

  function formatPeriod(value) {
    if (!/^\d{4}-\d{2}$/.test(value || '')) return 'date unavailable';
    const [year, month] = value.split('-').map(Number);
    return new Intl.DateTimeFormat('en', {month:'short', year:'numeric', timeZone:'UTC'}).format(new Date(Date.UTC(year, month - 1, 1)));
  }

  function renderDetails(errors) {
    const target = $('data-details');
    target.replaceChildren();
    for (const id of order) {
      const item = document.createElement('div');
      item.className = 'data-item';
      const title = document.createElement('strong');
      const series = data[id];
      title.textContent = series?.label || ({wages:'Wages',housing:'Housing',milk:'Milk',electricity:'Electricity',produce:'Fruit & Veg',cpi:'Consumer prices'}[id]);
      item.append(title, document.createTextNode(series ? ` · latest ${formatPeriod(series.latest?.date)} · ` : ' · unavailable'));
      if (series?.sourceUrl) {
        const link = document.createElement('a');
        link.href = series.sourceUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'CBS source';
        item.append(link);
      }
      target.append(item);
    }
    const missing = Object.keys(errors || {});
    $('data-status').classList.toggle('error', missing.length > 0);
    $('data-status').textContent = missing.length ? `Some sources unavailable (${missing.length}); missing series are omitted.` : 'Official CBS data · latest observations below';
  }

  function populateYears() {
    years = [...new Set(Object.values(data).flatMap(series => series.annual.map(item => item.year)))].sort((a,b) => a-b);
    if (years.length < 2) {
      $('data-status').textContent = 'Not enough complete annual data to compare years. Please try again later.';
      $('data-status').classList.add('error');
      return false;
    }
    for (const id of ['start-year','end-year']) {
      const select = $(id);
      select.replaceChildren(...years.map(year => new Option(String(year), String(year))));
      select.disabled = false;
    }
    $('end-year').add(new Option('Latest available', 'latest'));
    const defaultStart = years.includes(2020) ? 2020 : years[0];
    const storedStart = Number(saved.start);
    const storedEnd = saved.end === 'latest' ? 'latest' : Number(saved.end);
    const last = years[years.length - 1];
    const preferredEnd = storedEnd === 'latest' || years.includes(storedEnd) ? storedEnd : 'latest';
    const preferredStart = years.includes(storedStart) ? storedStart : defaultStart;
    $('start-year').value = String(preferredEnd === 'latest' || preferredStart < preferredEnd ? preferredStart : years[0]);
    $('end-year').value = String(preferredEnd === 'latest' || preferredEnd > Number($('start-year').value) ? preferredEnd : last);
    return true;
  }

  function visibleMap() {
    const old = readStorage(legendKey);
    const formerLabels = {wages:'Wages', housing:'Housing', produce:'Fruit & Veg'};
    return Object.fromEntries(order.map(id => {
      const label = data[id]?.label;
      const previous = typeof old[label] === 'boolean' ? old[label] : old[formerLabels[id]];
      return [id, typeof previous === 'boolean' ? previous : (id === 'wages' || id === 'milk')];
    }));
  }

  function createChart() {
    if (typeof Chart === 'undefined') {
      $('data-status').textContent = 'Chart could not load; your salary comparison is still available.';
      $('data-status').classList.add('error');
      return;
    }
    const visible = visibleMap();
    const legendHandler = Chart.defaults.plugins.legend.onClick;
    const checkedBadge = {id:'checkedBadge', afterDraw(instance) {
      const {ctx, chartArea} = instance;
      const text = window.chartUpdateLabel || 'Checking data…';
      ctx.save();
      ctx.font = '12px Arial';
      const width = ctx.measureText(text).width + 20;
      const x = chartArea.left, y = chartArea.top + 8;
      ctx.fillStyle = 'rgba(255,255,255,.92)';
      ctx.fillRect(x, y, width, 24);
      ctx.strokeStyle = '#b7ccec';
      ctx.strokeRect(x, y, width, 24);
      ctx.fillStyle = '#245fae';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x + 10, y + 12);
      ctx.restore();
    }};
    chart = new Chart($('chart'), {
      type:'line',
      data:{labels:[], datasets:[]},
      plugins:[checkedBadge],
      options:{
        responsive:true,
        maintainAspectRatio:false,
        interaction:{mode:'index', intersect:false},
        plugins:{legend:{position:'top', onClick(event, item, legend) {
          legendHandler.call(this, event, item, legend);
          const settings = readStorage(legendKey);
          legend.chart.data.datasets.forEach((dataset, i) => { settings[dataset.label] = legend.chart.isDatasetVisible(i); });
          writeStorage(legendKey, settings);
        }}},
        scales:{y:{title:{display:true, text:'Index · starting year = 100'}, beginAtZero:false}, x:{title:{display:true,text:'Year'}}}
      }
    });
    chart.preferenceVisibility = visible;
  }

  function renderChart() {
    if (!chart) return;
    const start = Number($('start-year').value);
    const latest = $('end-year').value === 'latest';
    const end = latest ? years[years.length - 1] : Number($('end-year').value);
    const selected = years.filter(year => year >= start && year <= end);
    if (latest) selected.push('latest');
    const previous = {...chart.preferenceVisibility};
    chart.data.datasets.forEach((dataset, i) => { previous[dataset.id] = chart.isDatasetVisible(i); });
    chart.data.labels = selected.map(year => year === 'latest' ? 'Latest' : String(year));
    chart.data.datasets = order.filter(id => data[id] && yearValue(data[id], start) > 0).map(id => {
      const series = data[id];
      const base = yearValue(series, start);
      return {id, label:series.label, data:selected.map(year => {
        const value = yearValue(series, year);
        return value === null ? null : value / base * 100;
      }), borderColor:colors[id], backgroundColor:colors[id], borderWidth:2.5, pointRadius:2, tension:0, spanGaps:false};
    });
    chart.data.datasets.forEach((dataset, i) => chart.setDatasetVisibility(i, previous[dataset.id] ?? false));
    chart.preferenceVisibility = previous;
    chart.update();
    $('chart-summary').textContent = `Wage and price indices from ${start} to ${latest ? 'the latest available observations' : end}, with ${start} set to 100. Available data: ${chart.data.datasets.map(item => item.label).join(', ')}.`;
  }

  function resultCard(label, headline, description) {
    const result = document.createElement('article');
    result.className = 'result';
    const title = document.createElement('h3');
    title.textContent = label;
    const value = document.createElement('strong');
    value.textContent = headline;
    const detail = document.createElement('p');
    detail.textContent = description;
    result.append(title, value, detail);
    return result;
  }

  function renderBasket() {
    const target = $('basket-results');
    target.replaceChildren();
    const startSalary = positive('salary-start');
    const endSalary = positive('salary-end');
    if (!startSalary || !endSalary) {
      const message = document.createElement('p');
      message.textContent = 'Enter a positive monthly salary for both years to see the comparison.';
      target.append(message);
      return;
    }
    const start = Number($('start-year').value);
    const end = $('end-year').value === 'latest' ? 'latest' : Number($('end-year').value);
    const endLabel = end === 'latest' ? 'latest available' : String(end);
    const grid = document.createElement('div');
    grid.className = 'result-grid';
    for (const item of basketItems) {
      const a = yearValue(data[item.id], start);
      const b = yearValue(data[item.id], end);
      if (!(a > 0 && b > 0)) {
        grid.append(resultCard(item.label, 'Unavailable', 'A complete CBS price index is not available for both selected years.'));
        continue;
      }
      const change = ((endSalary / startSalary) / (b / a) - 1) * 100;
      const headline = `${change > 0.05 ? '+' : ''}${fmt(change)}% purchasing power`;
      const price = positive(item.input);
      let detail = `To match your ${start} purchasing power: ₪${fmt(startSalary * b / a, 0)} per month at ${endLabel}.`;
      if (price) {
        const estimatedStartPrice = price * a / b;
        const precision = item.id === 'housing' ? 3 : 1;
        detail += ` Estimated ${fmt(startSalary / estimatedStartPrice, precision)} ${item.unit} in ${start} → ${fmt(endSalary / price, precision)} ${item.unit} at ${endLabel} per monthly salary.`;
      } else if ($(item.input).value.trim()) {
        detail += ' Enter a positive end-year price to see quantities.';
      } else {
        detail += ' Add your end-year price to estimate quantities.';
      }
      grid.append(resultCard(item.label, headline, detail));
    }
    target.append(grid);
  }

  function onYearChange(event) {
    const start = Number($('start-year').value);
    const end = $('end-year').value === 'latest' ? 'latest' : Number($('end-year').value);
    if (end !== 'latest' && start >= end) {
      if (event.target.id === 'start-year') {
        $('end-year').value = String(years.find(year => year > start) ?? years[years.length - 1]);
        if (Number($('start-year').value) >= Number($('end-year').value)) $('start-year').value = String(years[years.length - 2]);
      } else {
        $('start-year').value = String([...years].reverse().find(year => year < end) ?? years[0]);
        if (Number($('start-year').value) >= Number($('end-year').value)) $('end-year').value = String(years[1]);
      }
    }
    document.querySelectorAll('.start-year-label').forEach(el => { el.textContent = $('start-year').value; });
    document.querySelectorAll('.end-year-label').forEach(el => { el.textContent = $('end-year').value === 'latest' ? 'latest available' : $('end-year').value; });
    renderChart();
    renderBasket();
    savePreferences();
  }

  async function loadMarket() {
    const target = $('market-data');
    try {
      const response = await fetch(`latest-market-data.json?_=${Date.now()}`, {cache:'no-store'});
      if (!response.ok) throw new Error('Market snapshot unavailable');
      const snapshot = await response.json();
      target.replaceChildren();
      const specs = [
        ['Gold futures','gold','USD per troy oz','https://finance.yahoo.com/quote/GC%3DF/'],
        ['NASDAQ Composite','nasdaq','points','https://finance.yahoo.com/quote/%5EIXIC/'],
        ['USD/ILS','usdIls','₪ per US dollar','https://www.boi.org.il/roles/markets/exchangerates/']
      ];
      for (const [label, key, unit, source] of specs) {
        const entry = snapshot[key];
        const item = document.createElement('div');
        item.className = 'data-item';
        const name = document.createElement('strong');
        name.textContent = label;
        item.append(name, document.createTextNode(Number.isFinite(entry?.value) && entry.value > 0 && entry?.date ? ` · ${fmt(entry.value, 3)} ${unit} · ${entry.date} · ` : ' · unavailable'));
        if (Number.isFinite(entry?.value) && entry.value > 0 && entry?.date) {
          const link = document.createElement('a');
          link.href = source; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Source'; item.append(link);
        }
        target.append(item);
      }
    } catch (error) {
      target.textContent = 'Market snapshot unavailable.';
      console.warn(error);
    }
  }

  async function init() {
    saved = readStorage(preferenceKey);
    for (const id of inputIds) {
      if (typeof saved.values?.[id] === 'string') $(id).value = saved.values[id];
      $(id).addEventListener('input', () => { renderBasket(); savePreferences(); });
    }
    $('start-year').addEventListener('change', onYearChange);
    $('end-year').addEventListener('change', onYearChange);
    loadMarket();
    try {
      const result = await WageData.load();
      data = result.series;
      const checked = new Intl.DateTimeFormat('en-GB', {day:'numeric', month:'short', year:'numeric'}).format(new Date());
      window.chartUpdateLabel = `${Object.keys(result.errors).length ? 'Partially checked' : 'Checked'} ${checked}`;
      renderDetails(result.errors);
      if (!populateYears()) return;
      createChart();
      onYearChange({target:{id:'start-year'}});
    } catch (error) {
      $('data-status').textContent = 'Official data could not be loaded. Please check your connection and try again.';
      $('data-status').classList.add('error');
      console.error(error);
    }
  }

  init();
})();
