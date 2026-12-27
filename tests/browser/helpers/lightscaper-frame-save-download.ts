/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, type Locator, type Page } from '@playwright/test';
import { chooseCommandAction } from '../audio-editor-test-helpers.js';

export async function saveFramescaperProjectDownload(page: Page, editor: Locator,
	copy: Readonly<{ fileMenu: string; saveProject: string }>): Promise<void> {
	// The native recovery write precedes the browser's file download.
	const [download] = await Promise.all([
		page.waitForEvent('download'),
		chooseCommandAction(page, editor, copy.fileMenu, copy.saveProject),
	]);
	expect(download.suggestedFilename()).toMatch(/\.fscape$/u);
	expect(await download.failure()).toBeNull();
}
