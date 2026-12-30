/* Integration tests for the dashboard. No live statistical service is called. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const root = path.resolve(__dirname, '..');
const contentTypes = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.png': 'image/png'
};

// Annual averages are exact and simple enough to check by hand. A partial
// 2025 is included to ensure the UI does not mistake it for a full year.
function observations(valueForYear) {
  const rows = [];
  for (let year = 2020; year <= 2025; year++) {
    for (let month = 1; month <= (year === 2025 ? 4 : 12); month++) {
      rows.push({year, month, value: valueForYear(year)});
    }
  }
  return rows.reverse();
}

function wagePayload() {
  return {DataSet:{Series:[{id:613346, obs:observations(year => 5000 + (year - 2020) * 500)
    .map(row => ({TimePeriod:`${row.year}-${String(row.month).padStart(2, '0')}`, Value:row.value}))}]}};
}

function pricePayload(id) {
  const increment = id === 120240 ? 10 : 5;
  return {month:[{code:id, date:observations(year => 100 + (year - 2020) * increment)
    .map(row => ({year:row.year, month:row.month,
      currBase:{baseDesc:'Average 2020', value:row.value}, prevBase:[]}))}]};
}

// Chart.js is an external CDN dependency; this minimal stand-in records its
// inputs and visibility state while leaving the dashboard's DOM real.
const chartStub = `
class Chart {
  static defaults = {plugins:{legend:{onClick(event,item,legend){
    const chart = legend.chart;
    chart.setDatasetVisibility(item.datasetIndex, !chart.isDatasetVisible(item.datasetIndex));
    chart.update();
  }}}};
  constructor(canvas, config) {
    this.canvas = canvas; this.config = config; this.data = config.data;
    this.options = config.options; this.visibility = {};
    window.__testChart = this;
  }
  isDatasetVisible(index) { return this.visibility[index] !== false; }
  setDatasetVisibility(index, visible) { this.visibility[index] = visible; }
  hide(index) { this.setDatasetVisibility(index, false); }
  show(index) { this.setDatasetVisibility(index, true); }
  update() {}
  destroy() {}
}
window.Chart = Chart;`;

let server, browser, baseUrl;
before(async () => {
  server = http.createServer(async (req, res) => {
    const relative = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html';
    const filename = path.resolve(root, relative);
    if (!filename.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
    try {
      const body = await fs.readFile(filename);
      res.writeHead(200, {'Content-Type':contentTypes[path.extname(filename)] || 'application/octet-stream'});
      res.end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch({headless:true});
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

async function openDashboard(options = {}) {
  const context = await browser.newContext({...devices['iPhone 13']});
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('https://cdn.jsdelivr.net/**', route => route.fulfill({
    status:200, contentType:'text/javascript', body:chartStub
  }));
  await page.route('https://api*.cbs.gov.il/**', route => {
    const url = new URL(route.request().url());
    const id = Number(url.searchParams.get('id'));
    const headers = {'Access-Control-Allow-Origin':'*'};
    if (options.failIds?.includes(id)) return route.fulfill({status:503, headers, body:'Unavailable'});
    const payload = id === 613346 ? wagePayload() : pricePayload(id);
    return route.fulfill({status:200, headers, contentType:'application/json', body:JSON.stringify(payload)});
  });
  await page.goto(baseUrl, {waitUntil:'domcontentloaded'});
  return {context, page, pageErrors};
}

test('official monthly observations are normalized, dated and averaged only for complete years', async () => {
  const {context, page} = await openDashboard();
  try {
    await page.waitForFunction(() => window.WageData);
    const result = await page.evaluate(async () => {
      const {series, errors} = await WageData.load();
      return {
        errors, latest:series.milk.latest, years:WageData.commonYears([series.wages, series.milk]),
        milk:WageData.rebase(series.milk, 2020), wages:WageData.rebase(series.wages, 2020),
        source:series.milk.sourceUrl
      };
    });
    assert.deepEqual(result.errors, {});
    assert.deepEqual(result.latest, {date:'2025-04', value:150});
    assert.deepEqual(result.years, [2020,2021,2022,2023,2024]);
    assert.equal(result.milk.find(row => row.year === 2020).value, 100);
    assert.equal(result.milk.find(row => row.year === 2024).value, 140);
    assert.equal(result.wages.find(row => row.year === 2024).value, 140);
    assert.match(result.source, /^https:\/\/api\.cbs\.gov\.il\//);
  } finally { await context.close(); }
});

test('a failed source is reported independently and never replaced with fabricated data', async () => {
  const {context, page} = await openDashboard({failIds:[120240]});
  try {
    await page.waitForFunction(() => window.WageData);
    const result = await page.evaluate(async () => {
      const {series, errors} = await WageData.load();
      return {ids:Object.keys(series), errors};
    });
    assert.ok(!result.ids.includes('milk'));
    assert.ok(result.ids.includes('wages'));
    assert.match(result.errors.milk, /503/);
  } finally { await context.close(); }
});

test('mobile comparison and salary basket use the selected years and retain inputs after reopening', async () => {
  const {context, page, pageErrors} = await openDashboard();
  try {
    await page.waitForFunction(() => !document.querySelector('#end-year').disabled);
    assert.equal(await page.locator('#end-year').inputValue(), 'latest');
    assert.match(await page.locator('#data-details').innerText(), /Milk · latest Apr 2025/);
    assert.equal(await page.locator('#end-year option[value="2025"]').count(), 0);
    assert.ok(await page.locator('#data-details a[href^="https://api.cbs.gov.il/"]').count() >= 1);
    const latestChart = await page.evaluate(() => ({
      label:window.__testChart.data.labels.at(-1),
      milk:window.__testChart.data.datasets.find(series => series.id === 'milk').data.at(-1)
    }));
    assert.equal(latestChart.label, 'Latest');
    assert.equal(latestChart.milk, 150);
    await page.evaluate(() => {
      const chart = window.__testChart;
      const datasetIndex = chart.data.datasets.findIndex(dataset => dataset.id === 'housing');
      chart.options.plugins.legend.onClick(null, {datasetIndex}, {chart});
    });

    await page.selectOption('#start-year', '2020');
    await page.selectOption('#end-year', '2024');
    await page.fill('#salary-start', '5000');
    await page.fill('#salary-end', '10000');
    await page.fill('#price-milk', '12');

    const milk = page.locator('#basket-results .result').filter({hasText:'Milk'});
    assert.match(await milk.innerText(), /\+42\.9% purchasing power/);
    assert.match(await milk.innerText(), /583\.3 litres in 2020/);
    assert.match(await milk.innerText(), /833\.3 litres at 2024/);
    const chart = await page.evaluate(() => ({
      labels:window.__testChart.data.labels,
      milk:window.__testChart.data.datasets.find(series => series.id === 'milk').data
    }));
    assert.deepEqual(chart.labels, ['2020','2021','2022','2023','2024']);
    chart.milk.forEach((value, index) => {
      assert.ok(Math.abs(value - [100,110,120,130,140][index]) < 1e-9);
    });

    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForFunction(() => !document.querySelector('#end-year').disabled);
    assert.equal(await page.locator('#start-year').inputValue(), '2020');
    assert.equal(await page.locator('#end-year').inputValue(), '2024');
    assert.equal(await page.locator('#salary-start').inputValue(), '5000');
    assert.equal(await page.locator('#salary-end').inputValue(), '10000');
    assert.equal(await page.locator('#price-milk').inputValue(), '12');
    assert.match(await page.locator('#basket-results').innerText(), /\+42\.9% purchasing power/);
    assert.equal(await page.evaluate(() => {
      const chart = window.__testChart;
      return chart.isDatasetVisible(chart.data.datasets.findIndex(dataset => dataset.id === 'housing'));
    }), true);

    await page.fill('#salary-start', '0');
    assert.match(await page.locator('#basket-results').innerText(), /positive monthly salary/i);
    assert.deepEqual(pageErrors, []);
  } finally { await context.close(); }
});

test('a missing price source remains visibly unavailable while other basket results work', async () => {
  const {context, page, pageErrors} = await openDashboard({failIds:[120240]});
  try {
    await page.waitForFunction(() => !document.querySelector('#end-year').disabled);
    assert.match(await page.locator('#data-status').innerText(), /some sources unavailable/i);
    assert.match(await page.locator('#data-details').innerText(), /Milk · unavailable/);
    await page.selectOption('#start-year', '2020');
    await page.selectOption('#end-year', '2024');
    await page.fill('#salary-start', '5000');
    await page.fill('#salary-end', '10000');
    const milk = page.locator('#basket-results .result').filter({hasText:'Milk'});
    const electricity = page.locator('#basket-results .result').filter({hasText:'Electricity'});
    assert.match(await milk.innerText(), /Unavailable/);
    assert.match(await electricity.innerText(), /purchasing power/);
    assert.equal(await page.evaluate(() => window.__testChart.data.datasets.some(series => series.id === 'milk')), false);
    assert.deepEqual(pageErrors, []);
  } finally { await context.close(); }
});
