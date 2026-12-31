/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { MediaAssetCleanupError } from '../src/common/editor/storage/media-asset-cleanup-error.ts';
import { BrowserFileStorageError } from '../src/common/editor/web-file-limit-failure.ts';
import { assertNoRepairLease, createRepairFixture, REPAIR_BYTES } from './helpers/media-catalog-original-repair-fixture.ts';

for (const failCleanup of [false, true]) {
	test(`cancelled held original staging preserves opaque reason without inspection; cleanup failure=${failCleanup}`, async context => {
		const f = await createRepairFixture(context, 'opfs'), write = f.opfs.hold('write'), stop = new AbortController();
		const row = f.row(), roots = f.roots(), originals = new Map(f.opfs.files);
		const refusal = new DOMException('Native removal refused.', 'NotAllowedError');
		let inspections = 0, removalPath: string | undefined;
		const reason = new Proxy({}, {
			getPrototypeOf() { inspections++; throw new Error('Opaque native reason prototype was inspected.'); },
			get() { inspections++; throw new Error('Opaque native reason property was inspected.'); },
		});
		const pending = f.media.restoreCatalogOriginalBody(f.binding, new Blob([REPAIR_BYTES]), { signal: stop.signal });
		let settled = false; void pending.then(() => { settled = true; }, () => { settled = true; });
		try {
			await write.entered; const abort = f.opfs.hold('abort');
			if (failCleanup) context.mock.method(f.opfs.directory, 'removeEntry', async (path: string) => {
				removalPath = path;
				throw refusal;
			});
			stop.abort(reason); write.release(); await abort.entered;
			await Promise.resolve(); assert.equal(settled, false);
			abort.release();
			let rejected = false, failure: unknown;
			try { await pending; } catch (error) { rejected = true; failure = error; }
			assert.equal(rejected, true);
			if (failCleanup) {
				assert.ok(failure instanceof MediaAssetCleanupError);
				assert.equal(failure.errors[0], reason); assert.equal(failure.errors.length, 2);
				assert.equal(failure.errors[1], refusal);
				assert.ok(removalPath);
				assert.equal(originals.has(removalPath), false);
				assert.equal(f.opfs.files.has(removalPath), true);
				for (const [path, body] of originals) assert.equal(f.opfs.files.get(path), body);
			} else {
				assert.equal(failure, reason); assertNoRepairLease(f);
				assert.deepEqual(f.opfs.files, originals);
			}
			assert.deepEqual(f.row(), row); assert.deepEqual(f.roots(), roots);
			assert.equal(f.indexedDB.stats.activeTransactions, 0);
			assert.equal(inspections, 0);
		} finally { f.opfs.releaseAll(); await pending.catch(() => undefined); }
	});
}

for (const abortError of [false, true]) {
	test(`an OPFS stream write refusal preserves browser classification; AbortError=${abortError}`, async context => {
		const f = await createRepairFixture(context, 'opfs'), stop = new AbortController();
		const row = f.row(), roots = f.roots(), originals = new Map(f.opfs.files);
		const reason = abortError ? new DOMException('OPFS writer refused.', 'AbortError') : new Error('OPFS write fault.');
		const getFileHandle = f.opfs.directory.getFileHandle.bind(f.opfs.directory);
		let refusedPath: string | undefined;
		context.mock.method(f.opfs.directory, 'getFileHandle', async (...args: Parameters<typeof getFileHandle>) => {
			const [path, options] = args;
			const handle = await getFileHandle(...args);
			if (!options?.create) return handle;
			return {
				...handle,
				async createWritable() {
					const writer = await handle.createWritable();
					return {
						...writer,
						async write() {
							refusedPath = path;
							throw reason;
						},
					};
				},
			};
		});
		await assert.rejects(f.media.restoreCatalogOriginalBody(f.binding, new Blob([REPAIR_BYTES]), { signal: stop.signal }),
			(failure: unknown) => {
				if (abortError) assert.equal(failure, reason);
				else {
					assert.ok(failure instanceof BrowserFileStorageError);
					assert.equal(failure.cause, reason);
				}
				return true;
			});
		assert.equal(stop.signal.aborted, false);
		assert.ok(refusedPath);
		assert.equal(originals.has(refusedPath), false);
		assert.deepEqual(f.opfs.files, originals);
		assert.deepEqual(f.row(), row); assert.deepEqual(f.roots(), roots);
		assertNoRepairLease(f);
		assert.equal(f.indexedDB.stats.activeTransactions, 0);
	});
}
