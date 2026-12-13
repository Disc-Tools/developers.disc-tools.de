{
    const form = document.getElementById('activity-filters');
    const status = document.getElementById('activity-status');
    const rows = document.getElementById('activity-rows');
    const more = document.getElementById('activity-more');
    const submit = form.querySelector('button');
    const isUsage = form.closest('main').dataset.activity === 'usage';
    const date = new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: 'medium', timeStyle: 'medium' });
    const selected = new URLSearchParams(location.search);
    let current;
    const observer = more && 'IntersectionObserver' in window
        ? new IntersectionObserver(entries => {
            if (current?.cursor && !current.retry && entries.some(entry => entry.isIntersecting)) loadPage(current);
        }, { rootMargin: '0px 0px 120px 0px' })
        : null;

    for (const select of form.querySelectorAll('select')) {
        const value = selected.get(select.name);
        if (value && [...select.options].some(option => option.value === value)) select.value = value;
    }
    const day = form.elements.namedItem('day');
    if (day) day.value = selected.get('day') || '';

    function renderItems(items, filters, totalCount) {
        for (const item of items) {
            const row = rows.insertRow();
            const values = isUsage
                ? [item.day, item.total, ((item.total - item.failed) / item.total * 100).toFixed(1) + '%']
                : [totalCount - row.sectionRowIndex, date.format(new Date(item.created_at)), item.token_name, item.endpoint || 'POST /api/v1/link-cleaner', item.status, item.duration_ms + ' ms', item.id];
            for (const value of values) row.insertCell().textContent = value;
            if (isUsage) {
                const link = document.createElement('a');
                const params = new URLSearchParams(filters);
                params.set('status', 'failed');
                params.set('day', item.day);
                link.href = '/portal/request-logs/?' + params;
                link.textContent = item.failed;
                row.insertCell().append(link);
            }
        }
    }

    function totals(daily) {
        const total = daily.reduce((sum, item) => sum + item.total, 0);
        const failed = daily.reduce((sum, item) => sum + item.failed, 0);
        return { total, failed, rate: total ? ((total - failed) / total * 100).toFixed(1) + '%' : '—' };
    }

    async function renderUsageExtras(page, daily, keys) {
        const summary = document.getElementById('usage-summary');
        const byKeyStatus = document.getElementById('usage-by-key-status');
        const byKeyRows = document.getElementById('usage-by-key-rows');
        if (!summary || !byKeyRows) return;
        const all = totals(daily);
        document.getElementById('usage-total').textContent = all.total.toLocaleString();
        document.getElementById('usage-success').textContent = all.rate;
        document.getElementById('usage-errors').textContent = all.failed.toLocaleString();
        summary.hidden = false;
        const selectedKey = page.filters.get('key');
        const shownKeys = selectedKey ? keys.filter(key => String(key.id) === selectedKey) : keys;
        byKeyRows.replaceChildren();
        if (!shownKeys.length) {
            byKeyStatus.textContent = 'No API keys yet.';
            return;
        }
        byKeyStatus.textContent = 'Loading per-key usage…';
        try {
            const [tokenData, perKey] = await Promise.all([
                fetch('/api/auth/developer-tokens', { cache: 'no-store', signal: page.controller.signal })
                    .then(response => response.ok ? response.json() : { tokens: [] })
                    .catch(() => ({ tokens: [] })),
                Promise.all(shownKeys.map(async key => {
                    const params = new URLSearchParams({ period: page.filters.get('period') || '7d', key: key.id });
                    const response = await fetch('/api/auth/developer-usage?' + params, {
                        cache: 'no-store', signal: page.controller.signal
                    });
                    if (!response.ok) throw new Error();
                    const data = await response.json();
                    return { key, ...totals(data.daily || []) };
                }))
            ]);
            if (page !== current) return;
            const lastUsed = new Map((tokenData.tokens || []).map(token => [String(token.id), token.last_used_at]));
            for (const item of perKey.sort((a, b) => b.total - a.total)) {
                const row = byKeyRows.insertRow();
                const name = document.createElement('th');
                name.scope = 'row';
                const link = document.createElement('a');
                const params = new URLSearchParams(page.filters);
                params.set('key', item.key.id);
                link.href = '/portal/usage/?' + params;
                link.textContent = item.key.name;
                const isFiltered = selectedKey === String(item.key.id);
                link.title = isFiltered
                    ? 'Showing only this key — click to show all keys'
                    : 'Show usage for this key only';
                if (isFiltered) link.setAttribute('aria-current', 'true');
                // Apply the filter in place instead of reloading the
                // page: a reload with identical-looking data (e.g. 0
                // requests) reads as a dead click. Clicking the
                // filtered key again clears the filter.
                link.addEventListener('click', event => {
                    event.preventDefault();
                    const filters = new URLSearchParams(page.filters);
                    if (isFiltered) filters.delete('key');
                    else filters.set('key', item.key.id);
                    const keySelect = form.elements.namedItem('key');
                    if (keySelect) keySelect.value = filters.get('key') || '';
                    history.replaceState(null, '', '?' + filters);
                    start(filters);
                });
                name.append(link);
                row.append(name);
                const used = lastUsed.get(String(item.key.id));
                for (const value of [item.total.toLocaleString(), item.failed.toLocaleString(), item.rate,
                    used ? date.format(new Date(used)) : 'Not tracked yet']) {
                    row.insertCell().textContent = value;
                }
            }
            byKeyStatus.textContent = selectedKey
                ? 'Filtered by this key. Click the key name again to show all keys.'
                : '';
        } catch {
            if (page === current) byKeyStatus.textContent = 'Couldn’t load per-key usage. Daily totals above are still current.';
        }
    }

    async function loadPage(page) {
        if (page.loading) return;
        const first = !page.cursor;
        page.loading = true;
        page.retry = false;
        if (first) submit.disabled = true;
        if (more) {
            observer?.unobserve(more);
            more.disabled = true;
        }
        status.textContent = first ? 'Loading activity…' : 'Loading more requests…';

        try {
            const params = new URLSearchParams(page.filters);
            if (!isUsage) {
                params.set('view', 'logs');
                if (page.cursor) params.set('cursor', page.cursor);
                else params.delete('cursor');
            }
            const response = await fetch('/api/auth/developer-usage?' + params, {
                cache: 'no-store', signal: page.controller.signal
            });
            if (!response.ok) throw new Error();
            const { daily, logs, keys, nextCursor, totalCount } = await response.json();
            if (page !== current) return;
            if (first) {
                page.totalCount = totalCount;
                const key = form.elements.namedItem('key');
                key.replaceChildren(new Option('All keys', ''), ...keys.map(item => new Option(item.name, item.id)));
                key.value = page.filters.get('key') || '';
                if (!key.value) key.selectedIndex = 0;
            }
            renderItems(isUsage ? daily : logs, page.filters, page.totalCount);
            if (isUsage) document.getElementById('usage-daily').hidden = !daily.length;
            if (isUsage && first) renderUsageExtras(page, daily, keys);
            page.cursor = nextCursor || null;
            status.textContent = rows.rows.length
                ? (isUsage ? '' : 'Showing ' + rows.rows.length + ' matching requests' + (page.cursor ? '.' : ' · End of results.'))
                : 'No requests match these filters.';
        } catch {
            if (page !== current) return;
            page.retry = !first;
            status.textContent = first
                ? 'Couldn’t load API activity. Try applying the filters again.'
                : 'Couldn’t load more requests. Try again.';
        } finally {
            page.loading = false;
            if (page === current) {
                submit.disabled = false;
                if (more) {
                    more.hidden = !page.cursor;
                    more.disabled = false;
                    more.textContent = page.retry ? 'Retry' : 'Load more';
                    if (page.cursor && !page.retry) observer?.observe(more);
                }
            }
        }
    }

    function start(filters) {
        current?.controller.abort();
        if (more) more.hidden = true;
        rows.replaceChildren();
        current = { filters, cursor: null, controller: new AbortController() };
        loadPage(current);
    }

    more?.addEventListener('click', () => {
        if (current?.cursor) loadPage(current);
    });
    form.addEventListener('submit', event => {
        event.preventDefault();
        const filters = new URLSearchParams(new FormData(form));
        history.replaceState(null, '', '?' + filters);
        start(filters);
    });
    start(new URLSearchParams({ period: form.elements.namedItem('period').value, ...Object.fromEntries(selected) }));
}
