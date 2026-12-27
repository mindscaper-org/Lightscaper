/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { OpfsRepository } from '../src/common/editor/storage/opfs-repository.ts';
import type { OpfsSyncWorkerClient } from '../src/common/editor/storage/opfs-sync-worker-client.ts';
import { syncBinaryWriter } from '../src/common/editor/storage/opfs-sync-writer-adapters.ts';
import { deferred, remainsPending, settle, waitForEvent } from './helpers/async-test-control.ts';
import { controlledLocks, observed, WriterAcquisitionFixture } from './helpers/lightscaper-opfs-writer-acquisition-fixture.ts';

const OPTIONS = { timeout: 5000 };
const PATH = 'shared.blob';
const BUSY = { name: 'NoModificationAllowedError' };
const open = (client: OpfsSyncWorkerClient, path = PATH, signal?: AbortSignal) =>
	client.openWriter('media-asset-chunk-write', path, signal);

async function ready(t: TestContext, fixture: WriterAcquisitionFixture) {
	const left = fixture.client(30), right = fixture.client(30);
	t.after(async () => {
		fixture.releaseAll(); left.client.close(); right.client.close(); await fixture.dispose();
	});
	for (const { client } of [left, right]) {
		assert.equal(await client.initialize(fixture.directory as unknown as FileSystemDirectoryHandle), true);
	}
	return { left, right };
}

// A real close has run before delivery pauses. The fake lock manager controls
// cross-runtime ownership, while the two clients and worker runtimes are real.
test('a cancelled close keeps other workers from replacing or unlinking its file until abort settles', OPTIONS, async t => {
	const fixture = new WriterAcquisitionFixture(controlledLocks());
	const { left, right } = await ready(t, fixture);
	const first = await open(left.client);
	await first.write(Uint8Array.of(1, 2, 3));
	fixture.path = PATH; fixture.arm('close-result');
	const caller = new AbortController();
	const closing = observed(first.close(caller.signal));
	await fixture.entered.promise;
	caller.abort(new DOMException('Cancel old receipt.', 'AbortError'));
	const result = await closing;
	assert.equal(result.ok, false);
	assert.deepEqual(fixture.files.get(PATH)?.bytes, Uint8Array.of(1, 2, 3));
	await assert.rejects(open(right.client), BUSY);
	await assert.rejects(right.client.remove(PATH), BUSY);
	assert.deepEqual(fixture.files.get(PATH)?.bytes, Uint8Array.of(1, 2, 3));
	const independent = await open(right.client, 'sibling.blob');
	await independent.write(Uint8Array.of(5)); await independent.close();

	fixture.release.resolve(); await left.worker.drain();
	const aborting = observed(first.abort());
	await fixture.removalEntered.promise;
	assert.equal(await remainsPending(aborting), true);
	await assert.rejects(open(right.client), BUSY);
	await assert.rejects(right.client.remove(PATH), BUSY);
	fixture.removalRelease.resolve();
	assert.equal((await aborting).ok, true);
	const successor = await open(right.client);
	await successor.write(Uint8Array.of(4, 6, 8)); await successor.close();
	await first.abort();
	assert.deepEqual(fixture.files.get(PATH)?.bytes, Uint8Array.of(4, 6, 8));
	assert.deepEqual(fixture.files.get('sibling.blob')?.bytes, Uint8Array.of(5));
});

test('another worker cannot enter a pending acquisition or its failed-open reclamation', OPTIONS, async t => {
	const fixture = new WriterAcquisitionFixture(controlledLocks());
	const { left, right } = await ready(t, fixture);
	fixture.path = PATH; fixture.arm('file');
	fixture.acquisitionFailure = new DOMException('Native file acquisition failed.', 'QuotaExceededError');
	const opening = observed(open(left.client));
	try {
		await fixture.entered.promise;
		assert.equal(fixture.files.has(PATH), true);
		await assert.rejects(open(right.client), BUSY);
		await assert.rejects(right.client.remove(PATH), BUSY);
		assert.deepEqual(fixture.events.filter(event => event.startsWith('file:')), [`file:${PATH}`]);
		fixture.release.resolve(); await fixture.removalEntered.promise;
		await assert.rejects(open(right.client), BUSY);
		assert.equal(await remainsPending(opening), true);
		fixture.removalRelease.resolve();
		const failure = await opening;
		assert.equal(failure.ok, false);
		if (!failure.ok) assert.match(String(failure.error), /Native file acquisition failed/u);
		assert.equal(fixture.files.has(PATH), false);
		fixture.acquisitionFailure = undefined;
		const successor = await open(right.client); await successor.abort();
	} finally { fixture.releaseAll(); await opening; }
});

function holdUnlock() {
	const locks = controlledLocks();
	const held = deferred<void>(), entered = deferred<void>();
	const request = locks.request.bind(locks);
	let first = true;
	locks.request = ((name: string, options: LockOptions, run: LockGrantedCallback<unknown>) => request(name, options, async lock => {
		const hold = first && Boolean(lock);
		if (hold) first = false;
		const result: unknown = await run(lock);
		if (hold) { entered.resolve(); await held.promise; }
		return result;
	})) as LockManager['request'];
	return { locks, held, entered };
}

test('close waits for the physical origin lock to release before acknowledging handoff', OPTIONS, async t => {
	const gate = holdUnlock();
	const fixture = new WriterAcquisitionFixture(gate.locks);
	const { left, right } = await ready(t, fixture);
	t.after(() => gate.held.resolve());
	const writer = await open(left.client);
	await writer.write(Uint8Array.of(8));
	const closing = observed(writer.close());
	try {
		await Promise.race([gate.entered.promise, closing.then(() => assert.fail('Close bypassed origin lock release.'))]);
		const duplicate = observed(writer.close());
		await settle(2, { delayMs: 20 });
		assert.equal(await remainsPending(closing), true);
		assert.equal(await remainsPending(duplicate), true);
		await assert.rejects(open(right.client), BUSY);
		gate.held.resolve();
		assert.equal((await closing).ok, true);
		assert.equal((await duplicate).ok, true);
		const successor = await open(right.client); await successor.abort();
	} finally { gate.held.resolve(); await closing; }
});

test('binary rollback joins an accepted close and removes the staged body after handoff', OPTIONS, async t => {
	const gate = holdUnlock();
	const fixture = new WriterAcquisitionFixture(gate.locks);
	const { left } = await ready(t, fixture);
	const raw = await open(left.client);
	const binary = syncBinaryWriter(PATH, raw, () => left.client.remove(PATH));
	await binary.write(Uint8Array.of(9));
	const closing = observed(binary.close());
	let aborting: ReturnType<typeof observed<void>> | undefined;
	try {
		await Promise.race([gate.entered.promise, closing.then(() => assert.fail('Close bypassed origin lock release.'))]);
		aborting = observed(binary.abort());
		assert.equal(await remainsPending(aborting), true);
		assert.deepEqual(fixture.files.get(PATH)?.bytes, Uint8Array.of(9));
		gate.held.resolve();
		assert.equal((await closing).ok, true);
		assert.equal((await aborting).ok, true);
		assert.equal(fixture.files.has(PATH), false);
	} finally { gate.held.resolve(); await closing; if (aborting) await aborting; }
});

test('lock rejection during admission cannot touch an existing path and can be retried', OPTIONS, async t => {
	const locks = controlledLocks(), request = locks.request.bind(locks);
	const fixture = new WriterAcquisitionFixture(locks);
	const { left, right } = await ready(t, fixture);
	fixture.seed(PATH, Uint8Array.of(2, 5));
	const denial = new DOMException('Origin lock refused.', 'SecurityError');
	locks.request = () => Promise.reject(denial);
	const before = fixture.events.length;
	await assert.rejects(open(left.client), { name: 'SecurityError', message: denial.message });
	await assert.rejects(left.client.remove(PATH), { name: 'SecurityError', message: denial.message });
	assert.deepEqual(fixture.events.slice(before).filter(event => /^(file:|remove-enter:)/u.test(event)), []);
	assert.deepEqual(fixture.files.get(PATH)?.bytes, Uint8Array.of(2, 5));
	locks.request = request;
	const admitted = await open(right.client); await admitted.abort();
});

test('cancellation while waiting for the lock callback leaves the prior file intact', OPTIONS, async t => {
	const locks = controlledLocks(), request = locks.request.bind(locks);
	const fixture = new WriterAcquisitionFixture(locks);
	const { left, right } = await ready(t, fixture);
	const entered = deferred<void>(), release = deferred<void>();
	fixture.seed(PATH, Uint8Array.of(2, 3));
	locks.request = ((name: string, options: LockOptions, run: LockGrantedCallback<unknown>) => request(name, options, async lock => {
		entered.resolve(); await release.promise; return run(lock);
	})) as LockManager['request'];
	const caller = new AbortController(), reason = Symbol('cancel before native admission');
	const opening = observed(open(left.client, PATH, caller.signal));
	try {
		await Promise.race([entered.promise, opening.then(() => assert.fail('Writer bypassed the origin lock.'))]);
		caller.abort(reason);
		assert.equal(await remainsPending(opening), true);
		release.resolve();
		const cancelled = await opening;
		assert.equal(cancelled.ok, false);
		if (!cancelled.ok) assert.equal(cancelled.error, reason);
		assert.deepEqual(fixture.files.get(PATH)?.bytes, Uint8Array.of(2, 3));
		assert.equal(fixture.events.some(event => /^(file:|remove-enter:)/u.test(event)), false);
		locks.request = request;
		const successor = await open(right.client); await successor.abort();
	} finally { release.resolve(); await opening; }
});

test('an explicit unlink retains its origin lock through failed physical removal', OPTIONS, async t => {
	const fixture = new WriterAcquisitionFixture(controlledLocks());
	const { left, right } = await ready(t, fixture);
	fixture.seed(PATH, Uint8Array.of(7)); fixture.path = PATH;
	fixture.removeFailure = new DOMException('Native removal failed.', 'NotAllowedError');
	const removing = observed(left.client.remove(PATH));
	await waitForEvent(fixture.events, `remove-enter:${PATH}`);
	await assert.rejects(open(right.client), BUSY);
	await assert.rejects(right.client.remove(PATH), BUSY);
	fixture.removalRelease.resolve();
	const failure = await removing;
	assert.equal(failure.ok, false);
	if (!failure.ok) assert.match(String(failure.error), /Native removal failed/u);
	assert.deepEqual(fixture.files.get(PATH)?.bytes, Uint8Array.of(7));
	fixture.removeFailure = undefined;
	const successor = await open(right.client); await successor.abort();
	assert.equal(fixture.files.has(PATH), false);
});

function asyncStorage(t: TestContext, fixture: WriterAcquisitionFixture) {
	const root = { ...fixture.root, resolve: async (directory: unknown) =>
		directory === fixture.directory ? [fixture.directory.name] : null };
	const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!;
	Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
		locks: fixture.mutationLocks, storage: { getDirectory: async () => root },
	} });
	const repository = new OpfsRepository({
		preferOpfs: true, syncWorkerClient: null,
		opfsDirectoryName: fixture.directory.name,
		opfsRoot: root as unknown as FileSystemDirectoryHandle,
	});
	t.after(() => { repository.close(); Object.defineProperty(globalThis, 'navigator', saved); });
	return repository;
}

for (const route of ['exact deletion', 'permissive deletion', 'binary stream', 'PCM stream', 'Blob write'] as const) {
	test(`async OPFS ${route} respects a worker close that has not been acknowledged`, OPTIONS, async t => {
		const fixture = new WriterAcquisitionFixture(controlledLocks());
		const { left } = await ready(t, fixture);
		const repository = asyncStorage(t, fixture);
		const binary = route === 'binary stream' ? await repository.planBinaryWriter('same') : null;
		const blob = route === 'Blob write' ? await repository.planBlobWrite('same') : null;
		const path = binary?.path ?? blob?.path ?? (route === 'PCM stream' ? 'same.scpcm' : PATH);
		const writer = await open(left.client, path);
		await writer.write(Uint8Array.of(6, 8, 10));
		fixture.path = path; fixture.arm('close-result'); fixture.removalRelease.resolve();
		const caller = new AbortController();
		const closing = observed(writer.close(caller.signal));
		try {
			await fixture.entered.promise;
			caller.abort();
			assert.equal((await closing).ok, false);
			const before = fixture.events.length;
			switch (route) {
				case 'exact deletion': await assert.rejects(repository.deletePathExact(path), BUSY); break;
				case 'permissive deletion': await repository.deletePath(path); break;
				case 'binary stream': assert.ok(binary); await assert.rejects(binary.open(), BUSY); break;
				case 'PCM stream': assert.equal(await repository.createPcmWriter('same'), null); break;
				case 'Blob write': assert.ok(blob); await assert.rejects(blob.write(new Blob(['other'])), BUSY); break;
			}
			assert.deepEqual(fixture.events.slice(before).filter(event => /^(file:|remove-enter:)/u.test(event)), []);
			assert.deepEqual(fixture.files.get(path)?.bytes, Uint8Array.of(6, 8, 10));
		} finally {
			fixture.releaseAll(); await closing; await writer.abort();
		}
	});
}
