/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, type Page } from '@playwright/test';
import { browserProductSiteForBuild } from '../../../scripts/lib/browser-product-site-plan.mjs';
import { resolveBrowserProductTestUrl } from './browser-product-test-url.js';

/** Use the preview's real HTTP policy without starting the app's library session. */
export async function openFreshLightscaperQualificationDocument(page: Page): Promise<void> {
	const url = process.env.SCAPE_PLAYWRIGHT_PRODUCT_ORIGINS
		? resolveBrowserProductTestUrl('/lightscaper/404.html')
		: `${browserProductSiteForBuild('lightscaper').origin}/404.html`;
	const response = await page.goto(url);
	expect(response?.status()).toBe(200);
	expect(await page.evaluate(() => isSecureContext)).toBe(true);
}
