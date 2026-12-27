/* SPDX-License-Identifier: AGPL-3.0-only */

import { openAsyncOpfsWriter } from '../../src/common/editor/storage/opfs-async-repository.ts';
import { OpfsRepository } from '../../src/common/editor/storage/opfs-repository.ts';
import { OpfsSyncWorkerClient, type OpfsWorkerLike } from '../../src/common/editor/storage/opfs-sync-worker-client.ts';

const PATH = 'shared.bin';

async function errorName(work: Promise<unknown>): Promise<string | null> {
	try { await work; return null; }
	catch (error) { return error instanceof Error ? error.name : String(error); }
}

/** Hold one native worker request or its completed result. */
function heldTransport(target: 'close-writer' | 'remove' = 'close-writer', beforeDispatch = false): {
	readonly port: OpfsWorkerLike;
	readonly entered: Promise<void>;
	release(): void;
} {
	const worker = new Worker(new URL('../../src/common/editor/storage/opfs-sync-worker.ts', import.meta.url), { type: 'module' });
	let heldId: unknown;
	let entered!: () => void;
	let held = (): void => {};
	const ready = new Promise<void>(resolve => { entered = resolve; });
	return {
		entered: ready,
		release: () => { held(); held = () => {}; },
		port: {
			postMessage(value, transfer) {
				const request = value as { readonly id?: unknown; readonly type?: unknown };
				if ((request.type === target || (target === 'remove' && request.type === 'remove-before')) && heldId === undefined) {
					heldId = request.id;
					if (beforeDispatch) {
						held = () => worker.postMessage(value, transfer ? [...transfer] : []);
						entered();
						return;
					}
				}
				worker.postMessage(value, transfer ? [...transfer] : []);
			},
			addEventListener(type, receive) {
				worker.addEventListener(type, event => {
					if (!beforeDispatch && type === 'message') {
						const message = (event as MessageEvent<{ readonly id?: unknown; readonly type?: unknown }>).data;
						if (heldId !== undefined && message.id === heldId && message.type === 'result') {
							held = () => { receive(event as MessageEvent); };
							entered();
							return;
						}
					}
					receive(event as MessageEvent);
				});
			},
			terminate() { worker.terminate(); },
		},
	};
}

async function readBytes(directory: FileSystemDirectoryHandle, path: string): Promise<number[]> {
	const handle = await directory.getFileHandle(path);
	const file = await handle.getFile();
	return [...new Uint8Array(await file.arrayBuffer())];
}

export async function runLightscaperOpfsCrossWorkerWriteNative() {
	const root = await navigator.storage.getDirectory();
	const name = `lightscaper-write-ownership-${crypto.randomUUID()}`;
	const directory = await root.getDirectoryHandle(name, { create: true });
	const fallback = new OpfsRepository({ preferOpfs: true, opfsRoot: root, opfsDirectoryName: name, syncWorkerClient: null });
	const delivery = heldTransport();
	const first = new OpfsSyncWorkerClient({ workerFactory: () => delivery.port, timeoutMs: 5000 });
	const second = new OpfsSyncWorkerClient({ timeoutMs: 5000 });
	try {
		if (!await first.initialize(directory) || !await second.initialize(directory)) throw new Error('Both native OPFS workers are required.');
		const writer = await first.openWriter('media-asset-chunk-write', PATH);
		await writer.write(Uint8Array.of(1, 2, 3));
		const caller = new AbortController();
		const closing = errorName(writer.close(caller.signal));
		await Promise.race([delivery.entered, closing.then(error => { throw new Error(`Native close settled before delivery gate: ${error}`); })]);
		caller.abort(new DOMException('Cancel old receipt.', 'AbortError'));
		const cancellation = await closing;
		const peerOpen = await errorName(second.openWriter('media-asset-chunk-write', PATH));
		const peerRemove = await errorName(second.remove(PATH));
		const fallbackRemove = await errorName(fallback.deletePathExact(PATH));
		await fallback.deletePath(PATH);
		const retained = await readBytes(directory, PATH);
		const independent = await second.openWriter('media-asset-chunk-write', 'sibling.bin');
		await independent.write(Uint8Array.of(42)); await independent.close();

		delivery.release();
		await writer.abort();
		const removed = await errorName(directory.getFileHandle(PATH));
		const replacement = await second.openWriter('media-asset-chunk-write', PATH);
		await replacement.write(Uint8Array.of(4, 6, 8)); await replacement.close();
		// Close returned only once the other worker could enter the same path.
		const reclaimed = await first.openWriter('media-asset-chunk-write', PATH);
		await reclaimed.write(Uint8Array.of(9, 8, 7)); await reclaimed.close();
		await writer.abort();
		const plan = await fallback.planBinaryWriter('fallback');
		const asyncWriter = await plan?.open();
		if (!asyncWriter) throw new Error('The native writable-stream fallback is required.');
		await asyncWriter.write(Uint8Array.of(11, 12));
		const fallbackBlocksOpen = await errorName(second.openWriter('media-asset-chunk-write', asyncWriter.path));
		const fallbackBlocksRemove = await errorName(second.remove(asyncWriter.path));
		await asyncWriter.close();
		const fallbackBytes = await readBytes(directory, asyncWriter.path);
		const afterFallback = await second.openWriter('media-asset-chunk-write', asyncWriter.path);
		await afterFallback.abort();

		const existing = await fallback.planBinaryWriter('retained');
		if (!existing) throw new Error('The fallback replacement plan is required.');
		const prior = await second.openWriter('media-asset-chunk-write', existing.path);
		await prior.write(Uint8Array.of(17, 19)); await prior.close();
		const abortedReplacement = await existing.open();
		if (!abortedReplacement) throw new Error('The fallback replacement writer is required.');
		await abortedReplacement.write(Uint8Array.of(60));
		await abortedReplacement.abort();
		const priorAfterAbort = await readBytes(directory, existing.path);
		return { cancellation, peerOpen, peerRemove, fallbackRemove, retained, removed,
			bytes: await readBytes(directory, PATH), sibling: await readBytes(directory, 'sibling.bin'),
			fallbackBlocksOpen, fallbackBlocksRemove, fallbackBytes, priorAfterAbort };
	} finally {
		delivery.release(); first.close(); second.close(); fallback.close();
		await root.removeEntry(name, { recursive: true });
	}
}

export async function runLightscaperOpfsDistinctDirectoriesNative() {
	const root = await navigator.storage.getDirectory();
	const name = `lightscaper-directory-ownership-${crypto.randomUUID()}`;
	const parent = await root.getDirectoryHandle(name, { create: true });
	const clients = [new OpfsSyncWorkerClient({ timeoutMs: 5000 }), new OpfsSyncWorkerClient({ timeoutMs: 5000 })];
	try {
		const directories = await Promise.all(['left', 'right'].map(async name => {
			const sibling = await parent.getDirectoryHandle(name, { create: true });
			return sibling.getDirectoryHandle('same-name', { create: true });
		}));
		const distinct = !await directories[0]!.isSameEntry(directories[1]!);
		const initialized = await Promise.all(clients.map((client, index) => client.initialize(directories[index]!)));
		if (!initialized.every(Boolean)) throw new Error('Both native OPFS workers are required.');
		const first = await clients[0]!.openWriter('media-asset-chunk-write', PATH);
		await first.write(Uint8Array.of(3));
		const second = await clients[1]!.openWriter('media-asset-chunk-write', PATH);
		await second.write(Uint8Array.of(5));
		await Promise.all([first.close(), second.close()]);
		return { distinct, bytes: await Promise.all(directories.map(directory => readBytes(directory, PATH))) };
	} finally {
		for (const client of clients) client.close();
		await root.removeEntry(name, { recursive: true });
	}
}

export async function runLightscaperOpfsExactRemovalNative() {
	const root = await navigator.storage.getDirectory();
	const name = `lightscaper-remove-ownership-${crypto.randomUUID()}`;
	const directory = await root.getDirectoryHandle(name, { create: true });
	const delivery = heldTransport('remove');
	const first = new OpfsSyncWorkerClient({ workerFactory: () => delivery.port, timeoutMs: 5000 });
	const second = new OpfsSyncWorkerClient({ timeoutMs: 5000 });
	const repository = new OpfsRepository({
		preferOpfs: true, opfsRoot: root, opfsDirectoryName: name, syncWorkerClient: first,
	});
	try {
		if (!await second.initialize(directory)) throw new Error('Native OPFS writing is required.');
		const previous = await second.openWriter('media-asset-chunk-write', PATH);
		await previous.write(Uint8Array.of(3, 5, 7)); await previous.close();
		const removal = errorName(repository.deletePathExact(PATH));
		await Promise.race([delivery.entered, removal.then(error => { throw new Error(`Native removal settled before delivery gate: ${error}`); })]);
		const absent = await errorName(directory.getFileHandle(PATH));
		const replacement = await second.openWriter('media-asset-chunk-write', PATH);
		await replacement.write(Uint8Array.of(11, 13, 17)); await replacement.close();
		delivery.release();
		return { absent, removal: await removal, bytes: await readBytes(directory, PATH) };
	} finally {
		delivery.release(); repository.close(); second.close();
		await root.removeEntry(name, { recursive: true });
	}
}

export async function runLightscaperOpfsWriterReceiptsNative() {
	const root = await navigator.storage.getDirectory();
	const name = `lightscaper-write-receipts-${crypto.randomUUID()}`;
	const directory = await root.getDirectoryHandle(name, { create: true });
	const client = new OpfsSyncWorkerClient({ timeoutMs: 5000 });
	const peer = new OpfsSyncWorkerClient({ timeoutMs: 5000 });
	const repos = [null, client].map(syncWorkerClient =>
		new OpfsRepository({ preferOpfs: true, opfsRoot: root, opfsDirectoryName: name, syncWorkerClient }));
	const bytes = Uint8Array.of(7, 11);
	try {
		if (!await peer.initialize(directory)) throw new Error('Native OPFS writing is required.');
		const wrongKind = [], receipts = [];
		for (const repo of repos) {
			await directory.getDirectoryHandle(PATH, { create: true });
			const exact = await errorName(repo.deletePathExact(PATH));
			await repo.deletePath(PATH);
			const stillDirectory = await errorName(directory.getDirectoryHandle(PATH)) === null;
			wrongKind.push({ exact, stillDirectory });
			if (stillDirectory) await directory.removeEntry(PATH);

			const currentPlan = await repo.planBinaryWriter('current', { exactCleanup: true });
			const current = await currentPlan?.open();
			if (!current) throw new Error('The active writer is required.');
			await current.write(bytes); await current.close(); await current.abort();
			const currentRemoved = await errorName(directory.getFileHandle(current.path));

			for (const syncSuccessor of [false, true]) {
				const plan = await repo.planBinaryWriter('previous', { exactCleanup: true });
				const writer = await plan?.open();
				if (!writer) throw new Error('The previous writer is required.');
				await writer.write(bytes); await writer.close();
				const successor = syncSuccessor ? await peer.openWriter('media-asset-chunk-write', writer.path)
					: await openAsyncOpfsWriter(directory, writer.path, { exact: true });
				if (!successor) throw new Error('The successor writer is required.');
				await successor.write(bytes); await successor.close();
				const stale = await errorName(writer.abort());
				const retained = await readBytes(directory, writer.path).catch((error: unknown) =>
					error instanceof Error ? error.name : String(error));
				receipts.push({ currentRemoved, stale, retained });
			}
		}
		return { wrongKind, receipts };
	} finally {
		peer.close();
		for (const repo of repos) repo.close();
		await root.removeEntry(name, { recursive: true });
	}
}

export async function runLightscaperOpfsOrphanSweepNative() {
	const root = await navigator.storage.getDirectory();
	const name = `lightscaper-orphan-sweep-${crypto.randomUUID()}`;
	const directory = await root.getDirectoryHandle(name, { create: true });
	const delivery = heldTransport('remove', true);
	const client = new OpfsSyncWorkerClient({ workerFactory: () => delivery.port, timeoutMs: 5000 });
	const locks = navigator.locks;
	const request = locks.request.bind(locks);
	const ownRequest = Object.getOwnPropertyDescriptor(locks, 'request');
	const repos = [client, null].map(syncWorkerClient =>
		new OpfsRepository({ preferOpfs: true, opfsRoot: root, opfsDirectoryName: name, syncWorkerClient }));
	const results = [];
	let sweep: Promise<void> | undefined;
	let releaseStream = () => {};
	async function write(bytes: Uint8Array<ArrayBuffer>) {
		const writer = await openAsyncOpfsWriter(directory, PATH, { exact: true });
		if (!writer) throw new Error('The native stream writer is required.');
		await writer.write(bytes); await writer.close();
		return (await (await directory.getFileHandle(PATH)).getFile()).lastModified;
	}
	try {
		for (const [index, repo] of repos.entries()) {
			const cutoff = await write(Uint8Array.of(3, 5)) + 1;
			let entered = delivery.entered;
			if (index === 1) {
				let admit!: () => void, intercepted = false;
				entered = new Promise<void>(resolve => { admit = resolve; });
				const ready = new Promise<void>(resolve => { releaseStream = resolve; });
				locks.request = (async (key: string, options: LockOptions, run: LockGrantedCallback<unknown>) => {
					if (!intercepted && key === `scape:opfs-write:${JSON.stringify([name, PATH])}`) {
						intercepted = true;
						admit();
						await ready;
					}
					return request(key, options, run);
				}) as LockManager['request'];
			}
			sweep = repo.cleanupOrphans(new Set(), cutoff);
			await Promise.race([entered, sweep.then(() => { throw new Error('The native sweep did not reach its admission gate.'); })]);
			const deadline = performance.now() + 3000;
			let current = await write(Uint8Array.of(17, 19));
			while (current < cutoff && performance.now() < deadline) current = await write(Uint8Array.of(17, 19));
			if (current < cutoff) throw new Error('Native OPFS did not advance the replacement timestamp.');
			delivery.release(); releaseStream();
			await sweep;
			const bytes = await readBytes(directory, PATH).catch(() => null);
			await repo.cleanupOrphans(new Set(), current + 1);
			results.push({ bytes, expired: await errorName(directory.getFileHandle(PATH)) });
		}
		return results;
	} finally {
		delivery.release(); releaseStream();
		if (ownRequest) Object.defineProperty(locks, 'request', ownRequest);
		else Reflect.deleteProperty(locks, 'request');
		await sweep?.catch(() => undefined);
		for (const repo of repos) repo.close();
		await root.removeEntry(name, { recursive: true });
	}
}
