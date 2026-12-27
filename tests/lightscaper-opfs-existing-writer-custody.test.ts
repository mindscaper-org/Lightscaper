/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { observed, controlledLocks, WriterAcquisitionFixture } from './helpers/lightscaper-opfs-writer-acquisition-fixture.ts';

const PATH = 'retained.scpcm', BYTES = Uint8Array.of(7, 13, 19);
const OPTIONS = { timeout: 5000 };

for (const change of ['refused access', 'cancelled access', 'failed truncate'] as const) {
	test(`worker replacement preserves acknowledged bytes after ${change}`, OPTIONS, async t => {
		const fixture = new WriterAcquisitionFixture(controlledLocks());
		const { client } = fixture.client(), peer = fixture.client();
		t.after(async () => { fixture.releaseAll(); client.close(); peer.client.close(); await fixture.dispose(); });
		for (const owner of [client, peer.client]) assert.equal(await owner.initialize(fixture.directory as unknown as FileSystemDirectoryHandle), true);
		const previous = await peer.client.openWriter('canonical-pcm-chunk-write', PATH);
		await previous.write(BYTES); await previous.close();
		const abort = new AbortController(), failure = new DOMException('Native access lost.', 'QuotaExceededError');
		fixture.path = PATH; fixture.arm('access'); fixture.removalRelease.resolve();
		if (change === 'refused access') fixture.acquisitionFailure = failure;
		if (change === 'failed truncate') {
			const lookup = fixture.directory.getFileHandle;
			t.mock.method(fixture.directory, 'getFileHandle', async (...args: Parameters<typeof lookup>) => {
				const file = await lookup(...args);
				return { ...file, async createSyncAccessHandle() {
					const access = await file.createSyncAccessHandle();
					return { ...access, truncate() { throw failure; } };
				} };
			});
		}
		const open = observed(client.openWriter('canonical-pcm-chunk-write', PATH, abort.signal));
		try {
			await fixture.entered.promise;
			if (change === 'cancelled access') abort.abort(failure);
			fixture.release.resolve();
			const result = await open;
			assert.equal(result.ok, false);
			if (!result.ok) {
				if (change === 'cancelled access') assert.equal(result.error, failure);
				else assert.match(String(result.error), /Native access lost/u);
			}
			assert.deepEqual(fixture.files.get(PATH)?.bytes, BYTES);
			assert.equal(fixture.events.some(event => event === `remove-enter:${PATH}`), false);
		} finally { fixture.releaseAll(); await open; }
	});
}
