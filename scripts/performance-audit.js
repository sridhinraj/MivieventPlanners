/**
 * Automated Playwright + Lighthouse Audit for Mivi Event Planners
 * Tests viewports (320px-1920px), horizontal overflow, console/network errors,
 * Web Vitals, Skip button, fullscreen menu, 3D/mobile oak shelf, and Lookbook.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json'
};

const MOBILE_VIEWPORTS = [
  { name: 'mobile-320', width: 320, height: 568 },
  { name: 'mobile-375', width: 375, height: 812 },
  { name: 'mobile-390', width: 390, height: 844 },
  { name: 'mobile-480', width: 480, height: 854 },
  { name: 'mobile-640', width: 640, height: 900 },
  { name: 'mobile-767', width: 767, height: 900 }
];

const DESKTOP_VIEWPORTS = [
  { name: 'tablet-768', width: 768, height: 1024 },
  { name: 'desktop-1024', width: 1024, height: 768 },
  { name: 'desktop-1280', width: 1280, height: 800 },
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'desktop-1920', width: 1920, height: 1080 }
];

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      let filePath = path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath);
      if (!filePath.startsWith(ROOT)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      fs.stat(filePath, (err, stat) => {
        if (err || !stat.isFile()) {
          res.writeHead(404);
          return res.end('Not Found');
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function runPlaywrightAudit(baseUrl, mode) {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch (e) {
    console.error('Playwright not installed. Run `npm install` first.');
    process.exit(1);
  }

  const viewports =
    mode === 'mobile' ? MOBILE_VIEWPORTS :
    mode === 'desktop' ? DESKTOP_VIEWPORTS :
    [...MOBILE_VIEWPORTS, ...DESKTOP_VIEWPORTS];

  const browser = await chromium.launch({ headless: true });
  const failures = [];

  for (const vp of viewports) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.width < 768 ? 2 : 1
    });
    const page = await context.newPage();

    const consoleErrors = [];
    const localNetworkErrors = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      consoleErrors.push(String(err));
    });
    page.on('response', (res) => {
      if (res.url().startsWith(baseUrl) && res.status() >= 400) {
        localNetworkErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(1200);

    // 1. Check horizontal overflow
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    }));
    if (overflow.scrollWidth > overflow.innerWidth) {
      failures.push(`[${vp.name}] Horizontal overflow: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`);
    }

    // 2. Web Vitals snapshot
    const vitals = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const fcp = performance.getEntriesByName('first-contentful-paint')[0];
      return {
        domContentLoaded: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
        fcp: fcp ? Math.round(fcp.startTime) : null
      };
    });

    // 3. Skip button check (if present and visible)
    const skipBtn = page.locator('#skipIntro, .skip-btn, [data-skip]').first();
    if (await skipBtn.count() > 0 && await skipBtn.isVisible()) {
      await skipBtn.click();
      await page.waitForTimeout(200);
    }

    // 4. Menu open & close check
    const menuBtn = page.locator('#menuBtn');
    const menu = page.locator('#menu');
    if (await menuBtn.count() > 0 && await menu.count() > 0) {
      await menuBtn.click();
      await page.waitForTimeout(250);
      const isOpen = await page.evaluate(() => document.body.classList.contains('menu-open'));
      if (!isOpen) failures.push(`[${vp.name}] Menu did not open on #menuBtn click`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
    }

    // 5. Lookbook interactions
    const sbRight = page.locator('#sbRight');
    if (await sbRight.count() > 0) {
      await sbRight.scrollIntoViewIfNeeded();
      await sbRight.click();
      await page.waitForTimeout(250);
    }

    // 6. 3D Shelf / Mobile Oak Shelf check inside #shelfIframe
    const shelfFrame = page.frameLocator('#shelfIframe');
    const iframeWidth = await page.locator('#shelfIframe').evaluate((el) => el.clientWidth);
    if (iframeWidth <= 767) {
      const mobileShelf = shelfFrame.locator('#mobileShelf');
      await mobileShelf.waitFor({ state: 'visible', timeout: 10000 });
      const bookCount = await shelfFrame.locator('#mobileShelf .ms-book').count();
      if (bookCount < 1) {
        failures.push(`[${vp.name}] Mobile oak shelf rendered 0 books`);
      } else {
        await shelfFrame.locator('#mobileShelf .ms-book').first().click();
        await shelfFrame.locator('#msPreview.on').waitFor({ state: 'visible', timeout: 5000 });
        await shelfFrame.locator('#msRotateBtn').click();
        await page.waitForTimeout(200);
        await shelfFrame.locator('#msLookBtn').click();
        await shelfFrame.locator('#lookbook-modal.on').waitFor({ state: 'visible', timeout: 5000 });
        await shelfFrame.locator('#lbCloseBtn').click();
        await page.waitForTimeout(200);
      }
    } else {
      const glCanvas = shelfFrame.locator('canvas#gl');
      await glCanvas.waitFor({ state: 'visible', timeout: 10000 });
    }

    if (localNetworkErrors.length) {
      failures.push(`[${vp.name}] Local network errors: ${localNetworkErrors.join('; ')}`);
    }
    if (consoleErrors.length) {
      failures.push(`[${vp.name}] Console errors: ${consoleErrors.join('; ')}`);
    }

    console.log(
      `[PASS CHECK] ${vp.name} (${vp.width}x${vp.height}) | overflow=${overflow.scrollWidth}/${overflow.innerWidth} | FCP=${vitals.fcp ?? 'n/a'}ms`
    );
    await context.close();
  }

  await browser.close();
  return failures;
}

async function runLighthouseAudit(baseUrl, mode) {
  let lighthouse, chromeLauncher;
  try {
    lighthouse = require('lighthouse');
    chromeLauncher = require('chrome-launcher');
  } catch (e) {
    console.log('[Lighthouse] Skipping Lighthouse (lighthouse/chrome-launcher not installed).');
    return;
  }

  const formFactors = mode === 'all' ? ['mobile', 'desktop'] : [mode];
  for (const ff of formFactors) {
    let chrome;
    try {
      chrome = await chromeLauncher.launch({ chromeFlags: ['--headless', '--no-sandbox'] });
      const runner = lighthouse.default || lighthouse;
      const result = await runner(`${baseUrl}/index.html`, {
        port: chrome.port,
        output: 'json',
        onlyCategories: ['performance', 'accessibility', 'best-practices'],
        formFactor: ff,
        screenEmulation: ff === 'desktop'
          ? { mobile: false, width: 1350, height: 940, deviceScaleFactor: 1, disabled: false }
          : { mobile: true, width: 390, height: 844, deviceScaleFactor: 2, disabled: false }
      });
      const cats = result.lhr.categories;
      console.log(
        `[Lighthouse ${ff}] Perf=${Math.round(cats.performance.score * 100)} | A11y=${Math.round(cats.accessibility.score * 100)} | BP=${Math.round(cats['best-practices'].score * 100)}`
      );
    } catch (err) {
      console.warn(`[Lighthouse ${ff}] Skipped due to environment error:`, err.message);
    } finally {
      if (chrome) await chrome.kill();
    }
  }
}

(async () => {
  const modeArg = process.argv.find((a) => a.startsWith('--mode='));
  const mode = modeArg ? modeArg.split('=')[1] : 'all';
  const skipLh = process.argv.includes('--no-lighthouse');

  const { server, url } = await startStaticServer();
  console.log(`Audit server listening at ${url} (mode=${mode})`);
  try {
    const failures = await runPlaywrightAudit(url, mode);
    if (!skipLh) {
      await runLighthouseAudit(url, mode);
    }
    if (failures.length) {
      console.error('\nAudit failures:');
      failures.forEach((f) => console.error(' - ' + f));
      process.exitCode = 1;
    } else {
      console.log('\nAll Playwright audit checks passed with 0 failures.');
    }
  } finally {
    server.close();
  }
})();
