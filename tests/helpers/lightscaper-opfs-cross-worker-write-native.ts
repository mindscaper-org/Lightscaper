/* SPDX-License-Identifier: AGPL-3.0-only */

import { OpfsRepository } from '../../src/common/editor/storage/opfs-repository.ts';
import { OpfsSyncWorkerClient, type OpfsWorkerLike } from '../../src/common/editor/storage/opfs-sync-worker-client.ts';

const PATH = 'shared.bin';

async function errorName(work: Promise<unknown>): Promise<string | null> {
	try { await work; return null; }
	catch (error) { return error instanceof Error ? error.name : String(error); }
}

/** Hold only delivery of a real, already completed native worker close. */
function heldTransport(): {
	readonly port: OpfsWorkerLike;
	readonly entered: Promise<void>;
	release(): void;
} {
	const worker = new Worker(new URL('../../src/common/editor/storage/opfs-sync-worker.ts', import.meta.url), { type: 'module' });
	let closeId: unknown;
	let entered!: () => void;
	let held = (): void => {};
	const ready = new Promise<void>(resolve => { entered = resolve; });
	return {
		entered: ready,
		release: () => { held(); held = () => {}; },
		port: {
			postMessage(value, transfer) {
				const request = value as { readonly id?: unknown; readonly type?: unknown };
				if (request.type === 'close-writer' && closeId === undefined) closeId = request.id;
				worker.postMessage(value, transfer ? [...transfer] : []);
			},
			addEventListener(type, receive) {
				worker.addEventListener(type, event => {
					if (type === 'message') {
						const message = (event as MessageEvent<{ readonly id?: unknown; readonly type?: unknown }>).data;
						if (closeId !== undefined && message.id === closeId && message.type === 'result') {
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
		return { cancellation, peerOpen, peerRemove, fallbackRemove, retained, removed,
			bytes: await readBytes(directory, PATH), sibling: await readBytes(directory, 'sibling.bin'),
			fallbackBlocksOpen, fallbackBlocksRemove, fallbackBytes };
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
