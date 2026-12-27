/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { MediaRepository } from '../src/common/editor/storage/media-repository.ts';
import { createRepairFixture, REPAIR_BYTES } from './helpers/media-catalog-original-repair-fixture.ts';
import { MediaAssetCleanupError } from '../src/common/editor/storage/media-asset-cleanup-error.ts';
import { OpfsRepository } from '../src/common/editor/storage/opfs-repository.ts';
import { PhotoMediaStoreV1, PHOTO_MEDIA_NAMESPACES_V1 as MEDIA } from '../src/lightscaper/storage/photo-media-store.ts';
import { remainsPending, waitForEvent } from './helpers/async-test-control.ts';
import { mediaRestoreFixture } from './helpers/lightscaper-media-restore-fixture.ts';
import { installDirectoryModel, pathLeases } from './helpers/lightscaper-opfs-original-staging-fixture.ts';
import { controlledLocks, installAcquisitionPlatform, observed, WriterAcquisitionFixture } from './helpers/lightscaper-opfs-writer-acquisition-fixture.ts';

const OPTIONS = { timeout: 5000 };
const EXPECTED = Uint8Array.of(17, 23);
const FAILED = 'Native acquisition refused.';

async function setup(t: TestContext, timeoutMs = 1000) {
	const locks = controlledLocks(), filesystem = new WriterAcquisitionFixture(locks);
	const { client, worker } = filesystem.client(timeoutMs), peer = filesystem.client(1000);
	const storage = new OpfsRepository({
		preferOpfs: true, opfsRoot: filesystem.root as unknown as FileSystemDirectoryHandle,
		opfsDirectoryName: filesystem.directory.name, syncWorkerClient: client,
	});
	t.after(async () => { filesystem.releaseAll(); storage.close(); peer.client.close(); await filesystem.dispose(); });
	assert.equal(await peer.client.initialize(filesystem.directory as unknown as FileSystemDirectoryHandle), true);
	return { filesystem, storage, worker, client, peer: peer.client };
}

for (const kind of ['binary writer', 'Blob writer'] as const) test(`late failed ${kind} admission preserves a committed successor`, OPTIONS, async t => {
	const { filesystem, storage, worker, peer } = await setup(t);
	const binary = kind === 'binary writer' ? await storage.planBinaryWriter('original') : null;
	const blob = kind === 'Blob writer' ? await storage.planBlobWrite('original') : null;
	const path = (binary ?? blob)?.path;
	assert.ok(path);
	filesystem.arm('open-error'); filesystem.path = path;
	filesystem.acquisitionFailure = new DOMException(FAILED, 'QuotaExceededError');
	filesystem.removalRelease.resolve();
	const work = binary ? observed(binary.open()) : observed(blob!.write(new Blob(['candidate'])));
	try {
		await filesystem.entered.promise;
		assert.equal(filesystem.files.has(path), false);
		filesystem.acquisitionFailure = undefined;
		const replacement = await peer.openWriter('media-asset-chunk-write', path);
		await replacement.write(EXPECTED); await replacement.close();
		filesystem.release.resolve();
		const result = await work;
		if (binary) assert.deepEqual(result, { ok: true, value: null });
		else {
			assert.equal(result.ok, false);
			if (!result.ok) assert.match(String(result.error), /Native acquisition refused/u);
			await blob!.discard();
		}
		assert.deepEqual(filesystem.files.get(path)?.bytes, EXPECTED);
		assert.equal(worker.requests.some(({ type }) => type === 'remove'), false);
	} finally { filesystem.releaseAll(); await work; }
});

for (const removed of [true, false]) test(`strict repair ${removed ? 'falls back after verified cleanup' : 'retains a failed cleanup lease'}`, OPTIONS, async t => {
	const fixture = await createRepairFixture(t);
	const { filesystem, storage, worker, peer } = await setup(t);
	const media = new MediaRepository(fixture.port, storage);
	t.after(async () => { await media.beginAssetMaintenance({ permanent: true }).abortActive(); });
	filesystem.arm('open-error');
	filesystem.acquisitionFailure = new DOMException(FAILED, 'QuotaExceededError');
	if (!removed) filesystem.removeFailure = new DOMException('Native removal refused.', 'NotAllowedError');
	filesystem.removalRelease.resolve();
	const work = observed(media.restoreCatalogOriginalBody(fixture.binding, new Blob([REPAIR_BYTES])));
	try {
		await filesystem.entered.promise;
		const path = filesystem.path;
		assert.ok(path);
		assert.equal(filesystem.files.has(path), !removed);
		if (removed) {
			filesystem.acquisitionFailure = undefined;
			const successor = await peer.openWriter('media-asset-chunk-write', path);
			await successor.write(EXPECTED); await successor.close();
		}
		filesystem.release.resolve();
		const result = await work;
		assert.equal(result.ok, removed);
		const leases = fixture.indexedDB.records(fixture.databaseName, 'mediaAssetStaging') as Array<{ kind: string; path?: string }>;
		assert.deepEqual(leases.filter(record => record.kind === 'lease').map(record => record.path), removed ? [] : [path]);
		assert.equal(fixture.row()?.storage, removed ? 'indexeddb-media-chunks-v1' : 'indexeddb-blob');
		assert.deepEqual(filesystem.files.get(path)?.bytes, removed ? EXPECTED : new Uint8Array());
		assert.equal(worker.requests.some(({ type }) => type === 'remove'), false);
	} finally { filesystem.releaseAll(); await work; }
});

for (const route of ['Blob', 'streamed'] as const) for (const kind of ['failed removal', 'worker loss'] as const) test(`durable ${route} admission retains its lease after ${kind}`, OPTIONS, async () => {
	const locks = controlledLocks(), filesystem = new WriterAcquisitionFixture(locks), native = mediaRestoreFixture();
	const reset = installAcquisitionPlatform(filesystem, locks), directory = installDirectoryModel(filesystem);
	const media = new PhotoMediaStoreV1({ indexedDB: native.factory, locks });
	filesystem.arm(kind === 'failed removal' ? 'file' : 'access');
	const work = route === 'Blob'
		? observed(media.mediaRepository.writeAsset('unconfirmed-original', new Blob(['candidate'])))
		: observed(media.mediaRepository.beginAssetWrite('unconfirmed-original', {}, { expectedBytes: 1, expectedSha256: 'a'.repeat(64) }));
	try {
		if (kind === 'failed removal') {
			filesystem.acquisitionFailure = new DOMException(FAILED, 'QuotaExceededError');
			await filesystem.entered.promise;
			filesystem.removeFailure = new DOMException('Native removal refused.', 'NotAllowedError');
			filesystem.releaseAll();
		} else {
			await filesystem.entered.promise; filesystem.removalRelease.resolve();
			filesystem.workers[0]!.fail(new Error('Native worker transport lost.'));
		}
		const result = await work;
		assert.equal(result.ok, false);
		assert.equal(pathLeases(native).length, 1);
		assert.equal(native.raw(MEDIA.databaseName).recordCount(MEDIA.databaseName, 'mediaAssets'), 0);
		assert.ok(filesystem.path);
		assert.equal(filesystem.files.has(filesystem.path), true);
		assert.equal(filesystem.workers[0]!.requests.some(({ type }) => type === 'remove'), false);
		assert.equal(filesystem.events.filter(event => event.startsWith('remove-enter:')).length, kind === 'failed removal' ? 1 : 0);
	} finally {
		filesystem.releaseAll(); await work;
		try { await media.close().catch(() => undefined); }
		finally { try { await filesystem.dispose(); } finally { directory.reset(); reset(); } }
	}
});

test('binary admission joins a late writer reclamation after its deadline', OPTIONS, async t => {
	const { filesystem, storage, worker, peer } = await setup(t, 30);
	const plan = await storage.planBinaryWriter('deadline');
	assert.ok(plan);
	filesystem.path = plan.path; filesystem.arm('open-result');
	const work = observed(plan.open());
	try {
		await filesystem.entered.promise;
		await waitForEvent(filesystem.events, 'post:cancel');
		assert.equal(await remainsPending(work), true);
		filesystem.release.resolve(); await filesystem.removalEntered.promise;
		assert.equal(await remainsPending(work), true);
		await assert.rejects(peer.openWriter('media-asset-chunk-write', plan.path), { name: 'NoModificationAllowedError' });
		filesystem.removalRelease.resolve();
		assert.deepEqual(await work, { ok: true, value: null });
		assert.equal(filesystem.files.has(plan.path), false);
		assert.equal(worker.requests.some(({ type }) => type === 'remove'), false);
	} finally { filesystem.releaseAll(); await work; }
});

test('binary admission reports loss of the native cleanup receipt', OPTIONS, async t => {
	const { filesystem, storage, worker } = await setup(t);
	const plan = await storage.planBinaryWriter('interrupted', { exactCleanup: true });
	assert.ok(plan);
	filesystem.path = plan.path; filesystem.arm('access');
	const work = observed(plan.open());
	try {
		await filesystem.entered.promise;
		worker.fail(new Error('Native worker transport lost.'));
		const result = await work;
		assert.equal(result.ok, false);
		if (!result.ok) assert.ok(MediaAssetCleanupError.is(result.error));
		assert.equal(filesystem.files.has(plan.path), true);
		assert.equal(filesystem.events.some(event => event.startsWith('remove-enter:')), false);
	} finally { filesystem.releaseAll(); await work; }
});

test('cancelled durable binary admission settles without inspecting the caller reason', OPTIONS, async () => {
	const locks = controlledLocks(), filesystem = new WriterAcquisitionFixture(locks), native = mediaRestoreFixture();
	const reset = installAcquisitionPlatform(filesystem, locks), directory = installDirectoryModel(filesystem);
	const media = new PhotoMediaStoreV1({ indexedDB: native.factory, locks });
	const caller = new AbortController();
	let reflected = 0;
	const reason = new Proxy({}, {
		get() { reflected++; throw new Error('Cancellation reason was read.'); },
		getPrototypeOf() { reflected++; throw new Error('Cancellation reason was classified.'); },
	});
	filesystem.arm('file');
	const work = observed(media.mediaRepository.beginAssetWrite('opaque-cancellation', {},
		{ expectedBytes: 1, expectedSha256: 'a'.repeat(64), signal: caller.signal }));
	try {
		await filesystem.entered.promise;
		caller.abort(reason); filesystem.releaseAll();
		const result = await work;
		assert.equal(result.ok, false);
		if (!result.ok) assert.equal(Object.is(result.error, reason), true);
		assert.equal(reflected, 0);
		assert.equal(pathLeases(native).length, 0);
		assert.equal(filesystem.files.size, 0);
	} finally {
		filesystem.releaseAll(); await work;
		try { await media.close(); }
		finally { try { await filesystem.dispose(); } finally { directory.reset(); reset(); } }
	}
});

test('PCM admission refuses async fallback after losing the admitted worker', OPTIONS, async t => {
	const { filesystem, storage, worker } = await setup(t);
	const path = 'canonical.scpcm';
	filesystem.path = path; filesystem.arm('access');
	const work = observed(storage.createPcmWriter('canonical'));
	try {
		await filesystem.entered.promise;
		worker.fail(new Error('Native PCM worker transport lost.'));
		const result = await work;
		assert.equal(result.ok, false);
		if (!result.ok) assert.ok(MediaAssetCleanupError.is(result.error));
		assert.deepEqual(filesystem.events.filter(event => event.startsWith('file:')), [`file:${path}`]);
		assert.equal(filesystem.files.has(path), true);
	} finally { filesystem.releaseAll(); await work; }
});
