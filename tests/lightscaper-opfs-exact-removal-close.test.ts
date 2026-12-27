/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { OpfsRepository } from '../src/common/editor/storage/opfs-repository.ts';
import { PhotoLibrarySessionLifetime } from '../src/lightscaper/controller/photo-library-session-lifetime.ts';
import { PHOTO_MEDIA_NAMESPACES_V1 } from '../src/lightscaper/storage/photo-media-store.ts';
import { deferred, remainsPending, settle } from './helpers/async-test-control.ts';
import { controlledLocks, observed, WriterAcquisitionFixture } from './helpers/lightscaper-opfs-writer-acquisition-fixture.ts';

const OPTIONS = { concurrency: false, timeout: 5_000 };
const PATH = 'recoverable-original.blob', PRIOR = 'retained-original.blob';
const BYTES = Uint8Array.of(3, 11, 59, 227);

// Controlled filesystem/Worker ports execute the real exact-deletion owner and
// runtime. These assertions do not establish native browser crash recovery.
for (const failure of [false, true]) test(`Light exact OPFS removal joins its actual ${failure ? 'failure' : 'success'} past the broker deadline before Close`, OPTIONS, async () => {
	const fixture = new WriterAcquisitionFixture(), { client, worker } = fixture.client(10);
	fixture.path = PATH; fixture.seed(PATH, BYTES); fixture.seed(PRIOR, BYTES);
	const error = new Error('Actual delayed exact removal was refused.'); error.name = 'NotAllowedError';
	if (failure) fixture.removeFailure = error;
	const repository = new OpfsRepository({ preferOpfs: true, opfsRoot: fixture.root as unknown as FileSystemDirectoryHandle,
		syncWorkerClient: client, opfsDirectoryName: PHOTO_MEDIA_NAMESPACES_V1.opfsDirectoryName });
	const lifetime = new PhotoLibrarySessionLifetime(); let resources = 0;
	const work = observed(lifetime.operation(() => repository.deletePathExact(PATH)));
	let closing: Promise<void> | undefined;
	try {
		await Promise.race([fixture.removalEntered.promise, work.then(result => {
			if (!result.ok) throw result.error;
			throw new Error('Exact removal settled without its physical removal hold.');
		})]);
		closing = lifetime.close(async () => { resources++; repository.close(); });
		assert.equal(lifetime.close(async () => assert.fail('Duplicate resource cleanup.')), closing);
		for (let turn = 0; turn < 3; turn++) {
			await settle(1, { delayMs: 20 });
			assert.equal(await remainsPending(work), true, 'A broker deadline settled exact removal before its physical terminal.');
			assert.equal(await remainsPending(closing), true); assert.equal(resources, 0); assert.equal(worker.terminated, 0);
		}
		assert.deepEqual(fixture.files.get(PATH)?.bytes, BYTES); assert.deepEqual(fixture.files.get(PRIOR)?.bytes, BYTES);
		assert.equal(fixture.events.includes(`remove-ack:${PATH}`), false);
		fixture.removalRelease.resolve(); const result = await work; await closing; await worker.drain();
		assert.equal(result.ok, !failure);
		if (!result.ok) {
			assert.ok(result.error instanceof Error); assert.equal(result.error.name, error.name); assert.equal(result.error.message, error.message);
			assert.deepEqual(fixture.files.get(PATH)?.bytes, BYTES);
		} else assert.equal(fixture.files.has(PATH), false);
		assert.deepEqual(fixture.files.get(PRIOR)?.bytes, BYTES); assert.equal(resources, 1); assert.equal(worker.terminated, 1);
		assert.equal(worker.requests.filter(request => request.type === 'remove').length, 1);
	} finally {
		fixture.releaseAll(); await work; await observed(closing ?? lifetime.close(async () => repository.close())); await fixture.dispose();
	}
});

for (const terminal of ['worker-fault', 'client-close'] as const) test(`Light exact removal retires ${terminal} visibly while its physical path remains`, OPTIONS, async () => {
	const fixture = new WriterAcquisitionFixture(), { client, worker } = fixture.client(10);
	fixture.path = PATH; fixture.seed(PATH, BYTES);
	assert.equal(await client.initialize(fixture.directory as unknown as FileSystemDirectoryHandle), true);
	const fault = new Error('Actual exact-removal transport fault.'), work = observed(client.remove(PATH));
	try {
		await fixture.removalEntered.promise; await settle(3, { delayMs: 20 });
		const held = await remainsPending(work);
		if (terminal === 'worker-fault') worker.fail(fault); else client.close();
		const result = await work; assert.equal(held, true, 'Timeout must not retire physical removal ownership.');
		assert.equal(result.ok, false);
		if (!result.ok) {
			if (terminal === 'worker-fault') assert.equal(Object.is(result.error, fault), true);
			else { assert.ok(result.error instanceof Error); assert.match(result.error.message, /worker is closed/iu); }
		}
		assert.equal(client.isAvailable(), false); assert.equal(worker.terminated, 1);
		assert.deepEqual(fixture.files.get(PATH)?.bytes, BYTES); assert.equal(fixture.events.includes(`remove-ack:${PATH}`), false);
	} finally { fixture.releaseAll(); await work; client.close(); await fixture.dispose(); }
});

for (const { exact, delivered, description } of [
	{ exact: true, delivered: true, description: 'exact removal acknowledges its own deleted generation' },
	{ exact: true, delivered: false, description: 'exact removal retains a successor after losing its receipt' },
	{ exact: false, delivered: false, description: 'best-effort removal retains a successor after losing its receipt' },
]) test(description, OPTIONS, async t => {
	const fixture = new WriterAcquisitionFixture(controlledLocks());
	const first = fixture.client(30), peer = fixture.client();
	const repository = new OpfsRepository({
		preferOpfs: true, opfsRoot: fixture.root as unknown as FileSystemDirectoryHandle,
		syncWorkerClient: first.client, opfsDirectoryName: PHOTO_MEDIA_NAMESPACES_V1.opfsDirectoryName,
	});
	t.after(async () => { fixture.releaseAll(); repository.close(); peer.client.close(); await fixture.dispose(); });
	assert.equal(await peer.client.initialize(fixture.directory as unknown as FileSystemDirectoryHandle), true);
	fixture.path = PATH; fixture.arm('remove-result'); fixture.seed(PATH, BYTES); fixture.removalRelease.resolve();
	const removing = observed(exact ? repository.deletePathExact(PATH) : repository.deletePath(PATH));
	try {
		await Promise.race([fixture.entered.promise, removing.then(() => assert.fail('Deletion bypassed its native result gate.'))]);
		assert.equal(fixture.files.has(PATH), false);
		const successor = await peer.client.openWriter('media-asset-chunk-write', PATH);
		const next = Uint8Array.of(4, 5, 6);
		await successor.write(next); await successor.close();
		if (delivered) fixture.release.resolve();
		else first.worker.fail(new Error('Exact removal receipt was lost.'));
		const result = await removing;
		assert.deepEqual(fixture.files.get(PATH)?.bytes, next);
		assert.equal(result.ok, delivered || !exact);
		if (!result.ok) assert.match(String(result.error), /receipt was lost/u);
		assert.equal(fixture.events.filter(event => event === `remove-enter:${PATH}`).length, 1);
	} finally { fixture.releaseAll(); await removing; }
});

for (const refused of [true, false]) test(`exact native removal checks that a body is gone after ${refused ? 'a named failure' : 'a silent no-op'}`, OPTIONS, async t => {
	const fixture = new WriterAcquisitionFixture(controlledLocks()), { client } = fixture.client();
	const repository = new OpfsRepository({
		preferOpfs: true, opfsRoot: fixture.root as unknown as FileSystemDirectoryHandle,
		syncWorkerClient: client, opfsDirectoryName: PHOTO_MEDIA_NAMESPACES_V1.opfsDirectoryName,
	});
	t.after(async () => { repository.close(); await fixture.dispose(); });
	fixture.seed(PATH, BYTES);
	t.mock.method(fixture.directory, 'removeEntry', async () => {
		if (refused) throw Object.assign(new Error('Modeled removal refusal.'), { name: 'NotFoundError' });
	});
	await assert.rejects(repository.deletePathExact(PATH), refused ? /Modeled removal refusal/u : /path present/u);
	assert.deepEqual(fixture.files.get(PATH)?.bytes, BYTES);
});

test('worker exact removal keeps its path lock until native absence is verified', OPTIONS, async t => {
	const fixture = new WriterAcquisitionFixture(controlledLocks());
	const { client } = fixture.client(30), peer = fixture.client();
	const repository = new OpfsRepository({
		preferOpfs: true, opfsRoot: fixture.root as unknown as FileSystemDirectoryHandle,
		syncWorkerClient: client, opfsDirectoryName: PHOTO_MEDIA_NAMESPACES_V1.opfsDirectoryName,
	});
	t.after(async () => { repository.close(); peer.client.close(); await fixture.dispose(); });
	assert.equal(await peer.client.initialize(fixture.directory as unknown as FileSystemDirectoryHandle), true);
	fixture.seed(PATH, BYTES);
	const entered = deferred<void>(), verified = deferred<void>();
	const lookup = fixture.directory.getFileHandle;
	let held = false;
	t.mock.method(fixture.directory, 'getFileHandle', async (...args: Parameters<typeof lookup>) => {
		if (!held && args[0] === PATH && !args[1]?.create && !fixture.files.has(PATH)) {
			held = true; entered.resolve(); await verified.promise;
		}
		return lookup(...args);
	});
	const removal = observed(repository.deletePathExact(PATH));
	try {
		await Promise.race([entered.promise, removal.then(() => assert.fail('Deletion skipped physical verification.'))]);
		await assert.rejects(peer.client.openWriter('media-asset-chunk-write', PATH), { name: 'NoModificationAllowedError' });
		assert.equal(await remainsPending(removal), true);
		verified.resolve();
		assert.equal((await removal).ok, true);
	} finally { verified.resolve(); await removal; }
});

test('missing exact receipt can be reconciled by observing native absence without a second removal', OPTIONS, async t => {
	const fixture = new WriterAcquisitionFixture(controlledLocks()), { client, worker } = fixture.client(30);
	const repository = new OpfsRepository({
		preferOpfs: true, opfsRoot: fixture.root as unknown as FileSystemDirectoryHandle,
		syncWorkerClient: client, opfsDirectoryName: PHOTO_MEDIA_NAMESPACES_V1.opfsDirectoryName,
	});
	t.after(async () => { fixture.releaseAll(); repository.close(); await fixture.dispose(); });
	fixture.path = PATH; fixture.arm('remove-result'); fixture.seed(PATH, BYTES); fixture.removalRelease.resolve();
	const removal = observed(repository.deletePathExact(PATH));
	try {
		await Promise.race([fixture.entered.promise, removal.then(() => assert.fail('Deletion bypassed its native result gate.'))]);
		worker.fail(new Error('Receipt lost.'));
		assert.equal((await removal).ok, true);
		assert.equal(fixture.files.has(PATH), false);
		assert.equal(fixture.events.filter(event => event === `remove-enter:${PATH}`).length, 1);
	} finally { fixture.releaseAll(); await removal; }
});

for (const sync of [false, true]) for (const exact of [false, true]) {
	test(`${sync ? 'worker' : 'stream'} ${exact ? 'exact' : 'best-effort'} file removal preserves a directory at the same path`, OPTIONS, async t => {
		const fixture = new WriterAcquisitionFixture(controlledLocks());
		const client = sync ? fixture.client().client : null;
		const repository = new OpfsRepository({
			preferOpfs: true, opfsRoot: fixture.root as unknown as FileSystemDirectoryHandle,
			syncWorkerClient: client, opfsDirectoryName: PHOTO_MEDIA_NAMESPACES_V1.opfsDirectoryName,
		});
		t.after(async () => { repository.close(); await fixture.dispose(); });
		let directoryPresent = true;
		t.mock.method(fixture.directory, 'getFileHandle', async () => {
			throw directoryPresent
				? new DOMException('The retained pathname is a directory.', 'TypeMismatchError')
				: new DOMException('Missing directory entry.', 'NotFoundError');
		});
		const remove = t.mock.method(fixture.directory, 'removeEntry', async () => {
			directoryPresent = false;
		});
		if (exact) await assert.rejects(repository.deletePathExact(PATH), { name: 'TypeMismatchError' });
		else await repository.deletePath(PATH);
		assert.equal(directoryPresent, true);
		assert.equal(remove.mock.callCount(), 0);
	});
}
