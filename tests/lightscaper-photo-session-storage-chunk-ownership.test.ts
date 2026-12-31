/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { transformSync } from 'esbuild';

import { chunkGroupForModulePath, chunkGroups } from '../scripts/lib/build-chunk-groups.mjs';
import { chunkGroupsForProduct } from '../scripts/lib/build-chunk-editor-ui.mjs';
import { dynamicRelativeImports, EAGER_CHUNK_GROUPS, resolveRelativeModule, staticRelativeDependencies } from './helpers/eager-chunk-group-crossings.ts';

const directory = fileURLToPath(new URL('../src/common/editor/', import.meta.url));
const modulePath = (name: string) => fileURLToPath(new URL(name, new URL('../src/common/editor/', import.meta.url)));

test('the actual photo session borrows shared media repositories without linked readers or timeline storage passengers', () => {
	const root = fileURLToPath(new URL('../src/lightscaper/photo-library-session-runtime.ts', import.meta.url));
	const groups = chunkGroupsForProduct(chunkGroups, 'lightscaper');
	const ownerFor = (path: string) => chunkGroupForModulePath(path, groups);
	const pending = [root], seen = new Set<string>(), storage = new Set<string>();
	const fileAdmission = new Set(['timeline-image-browser-native-port.ts', 'timeline-image-native-decode-v1.ts',
		'browser-image-metadata-admission.ts', 'browser-image-resource-admission.ts', 'browser-image-precision-admission.ts',
		'browser-native-image-operation.ts', '../imaging/image-animation-topology.ts'].map(leaf => modulePath(leaf)));
	const unexpectedOwners: string[] = [];
	while (pending.length) {
		const path = pending.pop()!;
		if (seen.has(path)) continue;
		seen.add(path);
		if (path.startsWith(modulePath('storage/'))) {
			storage.add(path);
			assert.equal(ownerFor(path), 'editor-media-custody-storage', path);
			assert.equal(ownerFor(path.replaceAll('/', '\\')), 'editor-media-custody-storage', path);
			assert.notEqual(ownerFor(path + '.foreign'), 'editor-media-custody-storage', path);
		}
		if (path.startsWith(directory) && !path.slice(directory.length).includes('/')) {
			const owner = ownerFor(path);
			if (fileAdmission.has(path)) assert.equal(owner, 'editor-image-file-admission', path);
			else if (!['editor-neutral-foundations', 'editor-imaging',
				'editor-media-storage-contracts', 'project-interchange-foundations'].some(expected => expected === owner)) {
				unexpectedOwners.push(path.slice(directory.length) + ': ' + owner);
			}
		}
		const source = transformSync(readFileSync(path, 'utf8'), { loader: path.endsWith('.json') ? 'json' : path.endsWith('.ts') ? 'ts' : 'js', format: 'esm' }).code;
		for (const dependency of staticRelativeDependencies(source)) {
			const target = resolveRelativeModule(path, dependency); assert.ok(target, dependency); pending.push(target);
		}
	}
	assert.deepEqual(unexpectedOwners.sort(), [], 'complete shared Session closure has no foreign flat owners');
	assert.deepEqual([...seen].filter(path => fileAdmission.has(path)).sort(), [...fileAdmission].sort());
	assert.ok(seen.has(fileURLToPath(new URL('../config/lightscaper-libraw-runtime-manifest.json', import.meta.url))));
	// The shared source-write helpers are static. The Blob write plan is reached by mutation.
	assert.equal(storage.size, 69);
	assert.ok(storage.has(modulePath('storage/source-write-common.ts')));
	assert.ok(storage.has(modulePath('storage/preference-snapshot-write.ts')));
	for (const leaf of ['content-digest.ts', 'indexeddb.ts']) {
		const path = modulePath('../media/' + leaf); assert.ok(seen.has(path));
		assert.equal(ownerFor(path), 'editor-media-custody-storage');
	}
	assert.ok(storage.has(modulePath('storage/indexeddb-schema.ts')));
	const payload = modulePath('storage/video-derivative-payload.ts');
	assert.ok(storage.has(payload));
	assert.deepEqual(staticRelativeDependencies(transformSync(readFileSync(payload, 'utf8'), { loader: 'ts', format: 'esm' }).code),
		['../video-preview-capture-admission.ts']);
	const projection = modulePath('storage/storage-record-projection.ts');
	assert.ok(storage.has(projection));
	assert.deepEqual(staticRelativeDependencies(transformSync(readFileSync(projection, 'utf8'), { loader: 'ts', format: 'esm' }).code),
		['./storage-clone.ts']);
	for (const leaf of ['media-asset-blob-stream.ts', 'media-asset-path-staging.ts', 'media-asset-opfs-directory-binding.ts', 'media-asset-opfs-startup-reconciliation.ts']) {
		assert.ok(storage.has(modulePath('storage/') + leaf));
	}
	assert.ok(!storage.has(modulePath('storage/media-asset-opfs-startup-namespace.ts')));
	for (const module of ['media-repository.ts', 'media-catalog-original-repository.ts', 'opfs-repository.ts', 'media-catalog-original-inspection-repository.ts',
		'media-catalog-original-repair-contract.ts', 'media-catalog-original-repair-publication.ts', 'media-catalog-original-repair-repository.ts']) {
		assert.ok(storage.has(modulePath('storage/' + module)), module);
	}
	for (const [repository, inspection] of [['opfs-repository.ts', 'opfs-binary-inspection.ts'],
		['media-catalog-original-inspection-repository.ts', 'media-asset-binary-inspection.ts']]) {
		const source = readFileSync(modulePath('storage/' + repository), 'utf8');
		const path = modulePath('storage/' + inspection);
		assert.ok(dynamicRelativeImports(source).includes('./' + inspection), inspection);
		assert.equal(storage.has(path), false, inspection);
		assert.equal(ownerFor(path), 'editor-media-chunk-read', inspection);
	}
	assert.equal(EAGER_CHUNK_GROUPS.has('editor-media-chunk-read'), false);
	const opfs = readFileSync(modulePath('storage/opfs-repository.ts'), 'utf8');
	assert.ok(dynamicRelativeImports(opfs).includes('./opfs-blob-write-plan.ts'));
	const blobWrite = modulePath('storage/opfs-blob-write-plan.ts');
	assert.ok(!storage.has(blobWrite));
	assert.equal(ownerFor(blobWrite), 'editor-opfs-mutations');
	for (const module of ['linked-audio-original-source-reader.ts', 'linked-video-original-source-reader.ts', 'project-repository.ts']) {
		assert.ok(!storage.has(modulePath('storage/') + module));
		assert.equal(ownerFor(modulePath('storage/') + module), 'editor-storage-model');
	}
	const group = chunkGroups.find(candidate => candidate.name === 'editor-media-custody-storage'); assert.ok(group);
	assert.equal(group.minSize, 0); assert.equal(group.maxSize, 400_000); assert.equal(group.includeDependenciesRecursively, false);
	assert.equal(EAGER_CHUNK_GROUPS.has('editor-media-custody-storage'), true);
});
