/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { OpfsSyncWorkerClient } from '../src/common/editor/storage/opfs-sync-worker-client.ts';
import { PhotoLibrarySessionLifetime } from '../src/lightscaper/controller/photo-library-session-lifetime.ts';
import { remainsPending, settle } from './helpers/async-test-control.ts';
import { observed, WriterAcquisitionFixture } from './helpers/lightscaper-opfs-writer-acquisition-fixture.ts';

const OPTIONS = { concurrency: false, timeout: 5_000 };
const PATH = 'admitted.blob', PRIOR_PATH = 'prior.blob';
const BYTES = Uint8Array.of(9, 41, 103, 227), PRIOR = Uint8Array.of(2, 7, 1, 8);

// Explicit Node Worker/FileSystem ports forward the real client/runtime requests
// and results. These controls prove owner joining, not native browser OPFS.
async function open(fixture: WriterAcquisitionFixture, client: OpfsSyncWorkerClient) {
	fixture.seed(PRIOR_PATH, PRIOR); fixture.path = PATH;
	assert.equal(await client.initialize(fixture.directory as unknown as FileSystemDirectoryHandle), true);
	const writer = await client.openWriter('media-asset-chunk-write', PATH);
	assert.ok(Object.isFrozen(writer)); await writer.write(BYTES);
	assert.deepEqual(fixture.file().bytes, BYTES);
	return writer;
}

async function entered<Value>(gate: Promise<void>, work: ReturnType<typeof observed<Value>>, description: string) {
	await Promise.race([gate, work.then(result => {
		if (!result.ok) throw result.error;
		throw new Error(`Actual operation settled without ${description}.`);
	})]);
}

function retained(fixture: WriterAcquisitionFixture) {
	assert.equal(fixture.files.has(PATH), true, 'A held or failed removal cannot prove physical absence.');
	assert.deepEqual(fixture.file().bytes, BYTES); assert.deepEqual(fixture.files.get(PRIOR_PATH)?.bytes, PRIOR);
	for (const input of ['close', 'write'] as const) {
		assert.equal(fixture.file().calls.filter(call => call === input).length, 1);
	}
}

async function pastDeadline(work: Promise<unknown>, closing: Promise<unknown>, resources: () => number) {
	for (let turn = 0; turn < 3; turn++) {
		await settle(1, { delayMs: 20 });
		assert.equal(await remainsPending(work), true, 'Admitted cleanup settled at the broker deadline before actual removal.');
		assert.equal(await remainsPending(closing), true, 'Session Close bypassed admitted writer cleanup.');
		assert.equal(resources(), 0, 'Session resources closed before cleanup terminal.');
	}
}

async function abortControl(failure?: Error): Promise<void> {
	const fixture = new WriterAcquisitionFixture(), { client, worker } = fixture.client(10);
	const lifetime = new PhotoLibrarySessionLifetime(), caller = new AbortController(), reason = Symbol('first local cancellation');
	let work: ReturnType<typeof observed<void>> | undefined, closing: Promise<void> | undefined;
	let aborting: Promise<void> | undefined, joined: AbortSignal | undefined, resources = 0;
	fixture.removeFailure = failure;
	try {
		const writer = await open(fixture, client);
		work = observed(lifetime.mutation(async signal => { joined = signal; aborting = writer.abort(); await aborting; }, caller.signal));
		await entered(fixture.removalEntered.promise, work, 'actual admitted abort removal');
		assert.ok(aborting); const duplicate = writer.abort(), duplicateOutcome = observed(duplicate);
		await assert.rejects(writer.write(Uint8Array.of(0)), /closed/u);
		caller.abort(reason); closing = lifetime.close(async () => { resources++; client.close(); });
		assert.equal(lifetime.close(async () => assert.fail('Second resource cleanup.')), closing);
		caller.abort(Symbol('later cancellation')); assert.ok(joined); assert.ok(Object.is(joined.reason, reason));
		await assert.rejects(lifetime.operation(async () => assert.fail('New work entered.')), /closed/u);
		await pastDeadline(work, closing, () => resources); retained(fixture); assert.equal(worker.terminated, 0);
		assert.equal(duplicate, aborting, 'Every duplicate abort must join the cached physical cleanup.');
		assert.deepEqual(worker.requests.filter(request => request.type === 'abort-writer').map(request => request.type), ['abort-writer']);
		assert.equal(fixture.events.some(event => event.startsWith('remove-ack:')), false);
		fixture.removalRelease.resolve(); const result = await work, repeated = await duplicateOutcome; await closing; await worker.drain();
		assert.equal(result.ok, failure === undefined); assert.equal(repeated.ok, result.ok);
		if (!result.ok) {
			assert.ok(failure); assert.ok(result.error instanceof Error);
			assert.equal(result.error.name, failure.name); assert.equal(result.error.message, failure.message);
			assert.equal(repeated.ok, false); if (!repeated.ok) assert.ok(Object.is(repeated.error, result.error));
			retained(fixture);
		} else {
			assert.equal(writer.abort(), aborting);
			assert.equal(fixture.files.has(PATH), false); assert.deepEqual(fixture.file().bytes, BYTES);
			assert.deepEqual(fixture.files.get(PRIOR_PATH)?.bytes, PRIOR);
		}
		assert.equal(resources, 1); assert.equal(worker.terminated, 1);
	} finally {
		fixture.releaseAll(); if (work) await work; if (aborting) await observed(aborting);
		await observed(closing ?? lifetime.close(async () => client.close())); await fixture.dispose();
	}
}

test('Light Session Close and duplicate admitted aborts join physical cleanup beyond the real broker deadline', OPTIONS, async () => abortControl());

test('late abort cleanup failure survives the deadline and reaches every joined caller', OPTIONS, async () => {
	const error = new Error('Actual delayed abort removal was refused.'); error.name = 'NotAllowedError';
	await abortControl(error);
});

async function completedCloseCleanup(failure?: Error) {
	const fixture = new WriterAcquisitionFixture(), { client, worker } = fixture.client(10);
	const lifetime = new PhotoLibrarySessionLifetime(), caller = new AbortController(), reason = new Error('First completed-close cancellation.');
	let work: ReturnType<typeof observed<void>> | undefined, closing: Promise<void> | undefined;
	let aborting: Promise<void> | undefined, resources = 0;
	fixture.removeFailure = failure;
	try {
		const writer = await open(fixture, client); fixture.arm('close-result');
		work = observed(lifetime.mutation(async signal => {
			try { await writer.close(signal); } catch (primary) { aborting = writer.abort(); await aborting; throw primary; }
		}, caller.signal));
		await entered(fixture.entered.promise, work, 'already completed native close delivery');
		assert.equal(fixture.file().calls.filter(call => call === 'flush').length, 1); retained(fixture);
		caller.abort(reason); closing = lifetime.close(async () => { resources++; client.close(); });
		assert.equal(lifetime.close(async () => assert.fail('Repeated cleanup.')), closing);
		fixture.release.resolve(); await entered(fixture.removalEntered.promise, work, 'real writer-scoped cleanup');
		assert.ok(aborting); const duplicate = writer.abort(), duplicateOutcome = observed(duplicate);
		assert.equal(worker.requests.at(-1)?.type, 'abort-writer');
		assert.equal(worker.requests.some(({ type }) => type === 'remove'), false);
		await pastDeadline(work, closing, () => resources); retained(fixture); assert.equal(worker.terminated, 0);
		assert.equal(duplicate, aborting);
		fixture.removalRelease.resolve(); const result = await work, repeated = await duplicateOutcome; await closing; await worker.drain();
		assert.equal(result.ok, false);
		if (!result.ok) {
			if (failure) {
				assert.ok(result.error instanceof Error); assert.equal(result.error.name, failure.name); assert.equal(result.error.message, failure.message);
				assert.equal(repeated.ok, false); if (!repeated.ok) assert.ok(Object.is(repeated.error, result.error));
				retained(fixture);
			} else {
				assert.ok(Object.is(result.error, reason)); assert.equal(repeated.ok, true); assert.equal(fixture.files.has(PATH), false);
				assert.equal(writer.abort(), aborting);
			}
		}
		assert.equal(resources, 1); assert.equal(worker.terminated, 1);
		assert.deepEqual(fixture.files.get(PRIOR_PATH)?.bytes, PRIOR);
	} finally {
		fixture.releaseAll(); if (work) await work; if (aborting) await observed(aborting);
		await observed(closing ?? lifetime.close(async () => client.close())); await fixture.dispose();
	}
}

test('a genuinely completed cancelled close joins writer-scoped cleanup and Session Close beyond its cleanup deadline', OPTIONS, async () => completedCloseCleanup());

test('completed-close cleanup retains its real late removal error', OPTIONS, async () => {
	const error = new Error('Actual delayed fallback removal was refused.'); error.name = 'SecurityError';
	await completedCloseCleanup(error);
});

test('an admitted abort rejects a late close result and owns the writer cleanup', OPTIONS, async () => {
	const fixture = new WriterAcquisitionFixture(), { client, worker } = fixture.client(10), lifetime = new PhotoLibrarySessionLifetime();
	let work: ReturnType<typeof observed<void>> | undefined, closeResult: ReturnType<typeof observed<void>> | undefined;
	let aborting: Promise<void> | undefined, closing: Promise<void> | undefined, resources = 0;
	try {
		const writer = await open(fixture, client); fixture.arm('close-result');
		work = observed(lifetime.mutation(async () => {
			closeResult = observed(writer.close()); await entered(fixture.entered.promise, closeResult, 'real close-result hold');
			aborting = writer.abort(); await aborting;
		}));
		await entered(fixture.removalEntered.promise, work, 'admitted cleanup while close delivery remains held');
		fixture.release.resolve(); assert.ok(closeResult); assert.ok(aborting);
		const rejectedClose = await closeResult;
		assert.ok(!rejectedClose.ok); assert.ok(rejectedClose.error instanceof Error);
		assert.match(rejectedClose.error.message, /closed/u);
		assert.equal(worker.requests.some(({ type }) => type === 'release-writer'), false);
		const duplicate = writer.abort(), duplicateOutcome = observed(duplicate); assert.equal(duplicate, aborting);
		closing = lifetime.close(async () => { resources++; client.close(); });
		await pastDeadline(work, closing, () => resources); retained(fixture);
		fixture.removalRelease.resolve(); assert.equal((await work).ok, true); assert.equal((await duplicateOutcome).ok, true);
		await closing; await worker.drain(); assert.equal(fixture.files.has(PATH), false); assert.equal(resources, 1);
		assert.equal(writer.abort(), aborting); assert.equal(worker.requests.filter(request => request.type === 'abort-writer').length, 1);
	} finally {
		fixture.releaseAll(); if (closeResult) await closeResult; if (work) await work; if (aborting) await observed(aborting);
		await observed(closing ?? lifetime.close(async () => client.close())); await fixture.dispose();
	}
});

for (const terminal of ['worker-fault', 'client-close'] as const) test(`admitted abort waiting survives its deadline then refuses explicit ${terminal} without claiming absence`, OPTIONS, async () => {
	const fixture = new WriterAcquisitionFixture(), { client, worker } = fixture.client(10), lifetime = new PhotoLibrarySessionLifetime();
	const caller = new AbortController(), reason = Symbol('first cancellation'), fault = new Error('Actual controlled worker transport failure.');
	let work: ReturnType<typeof observed<void>> | undefined, closing: Promise<void> | undefined, aborting: Promise<void> | undefined, resources = 0;
	try {
		const writer = await open(fixture, client);
		work = observed(lifetime.mutation(async () => { aborting = writer.abort(); await aborting; }, caller.signal));
		await entered(fixture.removalEntered.promise, work, 'real abort removal hold');
		const duplicate = writer.abort(), duplicateOutcome = observed(duplicate);
		assert.equal(duplicate, aborting);
		caller.abort(reason); closing = lifetime.close(async () => { resources++; client.close(); });
		await settle(3, { delayMs: 20 });
		const beforeFault = { work: await remainsPending(work), close: await remainsPending(closing), resources, terminated: worker.terminated };
		retained(fixture);
		if (terminal === 'worker-fault') worker.fail(fault); else client.close();
		const result = await work, repeated = await duplicateOutcome; await closing; assert.equal(result.ok, false);
		if (!result.ok) {
			if (terminal === 'worker-fault') assert.ok(Object.is(result.error, fault));
			else { assert.ok(result.error instanceof Error); assert.match(result.error.message, /worker is closed/iu); }
			assert.equal(repeated.ok, false);
			if (!repeated.ok) assert.ok(Object.is(repeated.error, result.error));
		}
		await assert.rejects(writer.abort(), /worker is unavailable/u);
		assert.deepEqual(beforeFault, { work: true, close: true, resources: 0, terminated: 0 });
		assert.equal(resources, 1); assert.equal(worker.terminated, 1); assert.equal(client.isAvailable(), false); retained(fixture);
		assert.equal(fixture.events.some(event => event.startsWith('remove-ack:')), false, 'Transport retirement is not a removal ACK.');
		await assert.rejects(client.openWriter('media-asset-chunk-write', 'after-termination.blob'), /unavailable/u);
	} finally {
		fixture.releaseAll(); if (work) await work; if (aborting) await observed(aborting);
		await observed(closing ?? lifetime.close(async () => client.close())); await fixture.dispose();
	}
});

test('a successfully closed writer with no abort in flight keeps its exact body and abort remains a no-op', OPTIONS, async () => {
	const fixture = new WriterAcquisitionFixture(), { client, worker } = fixture.client(10), lifetime = new PhotoLibrarySessionLifetime();
	let closing: Promise<void> | undefined, resources = 0;
	try {
		const writer = await open(fixture, client); await lifetime.mutation(() => writer.close()); await worker.drain();
		retained(fixture); const requests = worker.requests.length;
		await writer.abort(); await writer.abort(); assert.equal(worker.requests.length, requests);
		assert.equal(fixture.events.some(event => event.startsWith('remove-enter:')), false);
		closing = lifetime.close(async () => { resources++; client.close(); }); await closing;
		assert.equal(resources, 1); assert.equal(worker.terminated, 1); retained(fixture);
	} finally {
		fixture.releaseAll(); await observed(closing ?? lifetime.close(async () => client.close())); await fixture.dispose();
	}
});
