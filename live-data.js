/*
 * Source: Israel Central Bureau of Statistics (CBS).
 * All comparisons use complete calendar-year averages of monthly observations.
 * Wages are nominal, not inflation-adjusted; price series are nominal indices.
 * CBS publishes a different base for some periods. Its supplied chaining
 * coefficients let us express every observation on one common base.
 */
(function (global) {
    'use strict';

    const START_PERIOD = '01-2012';
    const COMMON_QUERY = 'format=json&download=false&lang=en&pagesize=1000&startPeriod=' + START_PERIOD;
    const definitions = {
        wages: {
            id: 'wages', label: 'Average wages', unit: 'NIS per month',
            code: 613346, kind: 'wage',
            description: 'Average monthly wages per Israeli employee job, total economy, current prices, original data'
        },
        housing: {
            id: 'housing', label: 'Dwelling purchase prices', unit: 'price index',
            code: 40010, kind: 'price',
            description: 'Prices of dwellings; purchase prices, not rent. Recent observations may be revised.'
        },
        milk: {
            id: 'milk', label: 'Milk', unit: 'price index',
            code: 120240, kind: 'price', description: 'Consumer price index for milk'
        },
        electricity: {
            id: 'electricity', label: 'Electricity', unit: 'price index',
            code: 120590, kind: 'price', description: 'Consumer price index for electricity'
        },
        produce: {
            id: 'produce', label: 'Fruit and vegetables', unit: 'price index',
            code: 120040, kind: 'price', description: 'Consumer price index for vegetables and fruit'
        },
        cpi: {
            id: 'cpi', label: 'Consumer prices', unit: 'price index',
            code: 120010, kind: 'price', description: 'General consumer price index'
        }
    };

    function urlFor(definition) {
        if (definition.kind === 'wage') {
            return 'https://apis.cbs.gov.il/series/data/list?id=' + definition.code + '&' +
                COMMON_QUERY + '&addNull=false';
        }
        return 'https://api.cbs.gov.il/index/data/price?id=' + definition.code + '&' +
            COMMON_QUERY + '&coef=true';
    }

    async function fetchJson(url) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 45000);
        try {
            const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
            if (!response.ok) throw new Error('CBS request failed (HTTP ' + response.status + ')');
            return await response.json();
        } finally {
            clearTimeout(timeout);
        }
    }

    function validNumber(value) {
        return typeof value === 'number' && Number.isFinite(value) && value > 0;
    }

    function priceBases(row) {
        const values = new Map();
        const bases = [row.currBase, ...(Array.isArray(row.prevBase) ? row.prevBase : [])];
        for (const base of bases) {
            if (base && typeof base.baseDesc === 'string' && validNumber(base.value)) {
                values.set(base.baseDesc, base.value);
            }
        }
        return values;
    }

    function normalizedRows(rows) {
        const valid = rows.filter(row => Number.isInteger(row.year) && Number.isInteger(row.month) &&
            row.year >= 2012 && row.month >= 1 && row.month <= 12);
        if (!valid.length) throw new Error('CBS returned no monthly price observations');

        // The newest observation lists its bases from newest to oldest. Pick the
        // newest one present in every observation; never mix different bases.
        const maps = valid.map(priceBases);
        const commonBase = [...maps[0].keys()].find(base => maps.every(values => values.has(base)));
        if (!commonBase) throw new Error('CBS observations have no common chained index base');

        return valid.map((row, i) => ({
            date: String(row.year) + '-' + String(row.month).padStart(2, '0'),
            value: maps[i].get(commonBase)
        }));
    }

    function annualAverages(observations) {
        const byYear = new Map();
        for (const row of observations) {
            const year = Number(row.date.slice(0, 4));
            if (!byYear.has(year)) byYear.set(year, []);
            byYear.get(year).push(row);
        }
        return [...byYear.entries()].filter(([, rows]) =>
            rows.length === 12 && new Set(rows.map(row => row.date.slice(5, 7))).size === 12
        ).map(([year, rows]) => ({
            year,
            value: rows.reduce((sum, row) => sum + row.value, 0) / 12,
            from: year + '-01',
            to: year + '-12'
        })).sort((a, b) => a.year - b.year);
    }

    function buildSeries(definition, payload) {
        let rows;
        if (definition.kind === 'wage') {
            const item = payload.DataSet && Array.isArray(payload.DataSet.Series) &&
                payload.DataSet.Series.find(series => Number(series.id) === definition.code);
            if (!item || !Array.isArray(item.obs)) throw new Error('CBS returned no wage series');
            rows = item.obs.filter(row => /^\d{4}-(0[1-9]|1[0-2])$/.test(row.TimePeriod) &&
                Number(row.TimePeriod.slice(0, 4)) >= 2012 && validNumber(row.Value))
                .map(row => ({ date: row.TimePeriod, value: row.Value }));
        } else {
            const item = Array.isArray(payload.month) &&
                payload.month.find(series => Number(series.code) === definition.code);
            if (!item || !Array.isArray(item.date)) throw new Error('CBS returned no price series');
            rows = normalizedRows(item.date);
        }

        rows.sort((a, b) => a.date.localeCompare(b.date));
        if (!rows.length) throw new Error('CBS returned no usable observations');
        if (new Set(rows.map(row => row.date)).size !== rows.length) {
            throw new Error('CBS returned duplicate observation months');
        }

        return {
            id: definition.id, label: definition.label, unit: definition.unit,
            description: definition.description, sourceUrl: urlFor(definition),
            frequency: 'monthly', observations: rows,
            annual: annualAverages(rows), latest: rows[rows.length - 1]
        };
    }

    async function load() {
        const entries = Object.entries(definitions);
        const results = await Promise.allSettled(entries.map(async ([, definition]) =>
            buildSeries(definition, await fetchJson(urlFor(definition)))
        ));
        const series = {};
        const errors = {};
        results.forEach((result, index) => {
            const [id] = entries[index];
            if (result.status === 'fulfilled') series[id] = result.value;
            else errors[id] = result.reason && result.reason.name === 'AbortError'
                ? 'CBS request timed out' : (result.reason && result.reason.message) || 'Data unavailable';
        });
        return { series, errors };
    }

    function rebase(series, baseYear) {
        const base = series && series.annual.find(row => row.year === Number(baseYear));
        if (!base || !validNumber(base.value)) return [];
        return series.annual.map(row => ({ ...row, value: row.value / base.value * 100 }));
    }

    function commonYears(seriesArray) {
        if (!Array.isArray(seriesArray) || !seriesArray.length || seriesArray.some(item => !item)) return [];
        const otherYearSets = seriesArray.slice(1).map(item => new Set(item.annual.map(row => row.year)));
        return seriesArray[0].annual.map(row => row.year)
            .filter(year => otherYearSets.every(set => set.has(year)))
            .sort((a, b) => a - b);
    }

    global.WageData = Object.freeze({ definitions, load, rebase, commonYears });
})(window);
