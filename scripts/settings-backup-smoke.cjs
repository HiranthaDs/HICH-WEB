const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
(async () => {
  const browser = await puppeteer.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const downloads = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', request => {
      const url = new URL(request.url());
      if (!url.pathname.startsWith('/api/')) return request.continue();
      if (url.pathname.includes('/backups/financial/')) {
        downloads.push(url.pathname.split('/').at(-1));
        return request.respond({ status: 200, contentType: 'application/octet-stream', body: 'test export' });
      }
      request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(url.pathname === '/api/auth/me' ? { user: { id: 'admin', role: 'admin', email: 'admin@example.test' } } : []) });
    });
    await page.setViewport({ width: 390, height: 844 });
    await page.goto('http://127.0.0.1:5174/admin/settings', { waitUntil: 'networkidle0' });
    await page.waitForSelector('[aria-label="Financial backups"]');
    for (const format of ['JSON', 'CSV', 'Excel']) {
      const button = await page.evaluateHandle(format => [...document.querySelectorAll('[aria-label="Financial backups"] button')].find(button => button.textContent.includes(format)), format);
      await button.asElement().click();
      await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="Financial backups"] button')].every(button => !button.disabled));
    }
    assert.deepEqual(downloads, ['json', 'csv', 'xlsx']);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.deepEqual(errors, []);
    console.log('PASS: Settings JSON, CSV and Excel download actions at mobile width');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
