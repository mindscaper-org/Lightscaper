/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { chunkGroupForModulePath, chunkGroupsForBuild } from '../scripts/lib/build-chunk-groups.mjs';
import { resolveRelativeModule, staticRelativeDependencies } from './helpers/eager-chunk-group-crossings.ts';

const modulePath = (name: string) => fileURLToPath(new URL(name, new URL('../src/common/editor/', import.meta.url)));
const groups = chunkGroupsForBuild({ compositionLinkEntry: false, productId: 'lightscaper' });
const ownerFor = (path: string) => chunkGroupForModulePath(path, groups);
const LEAVES = [
	['unicode-scalar-text.ts', 'editor-neutral-foundations', []],
	['../foundation/closed-domain-value.ts', 'editor-neutral-foundations', []],
	['ui/modal-native-range-keys.ts', 'editor-dialog-foundations', []],
	['controller/shared/photo-library-cull-advance-v1.ts', 'editor-photo-library-scalars',
		['../../../foundation/closed-domain-value.ts', './photo-library-selection-v1.ts']],
	['storage/opfs-blob-write-plan.ts', 'editor-opfs-mutations',
		['../../foundation/abort-error.ts', './opfs-file-mutation.ts', './media-asset-cleanup-error.ts',
			'./opfs-sync-writer-adapters.ts', './opfs-sync-worker-protocol.ts']],
] as const;
const FORBIDDEN_OWNERS = new Set(['editor-domain', 'editor-shell', 'editor-controller-core', 'editor-storage-model',
	'editor-codec-foundations', 'editor-effect-contracts']);
const NEUTRAL_RUNTIME_LEAVES = new Set([
	'../foundation/data-view.ts', '../foundation/object-value.ts', '../foundation/scalar-admission.ts',
].map(modulePath));

for (const [name, owner, expectedDependencies] of LEAVES) {
	test(`Lightscaper foundation has exact ownership and imports: ${name}`, () => {
		const module = modulePath(name);
		for (const path of [module, module.replaceAll('/', '\\')]) {
			assert.equal(ownerFor(path), owner, path);
			assert.notEqual(ownerFor(path + '.foreign'), owner);
			assert.notEqual(ownerFor(path.replace(/\.ts$/u, '-future.ts')), owner);
		}
		const group = groups.find(candidate => candidate.name === owner); assert.ok(group);
		assert.equal(group.priority, owner === 'editor-opfs-mutations' ? 100 : 99); assert.equal(group.minSize, 0); assert.equal(group.maxSize, 400_000);
		assert.equal(group.includeDependenciesRecursively, false);
		assert.deepEqual(dependencies(module), expectedDependencies);
		const visited = new Set<string>(), pending = [module];
		while (pending.length) {
			const path = pending.pop()!; if (visited.has(path)) continue; visited.add(path);
			const pathOwner = ownerFor(path);
			assert.ok(!FORBIDDEN_OWNERS.has(pathOwner ?? ''), path);
			const imports = dependencies(path);
			if (NEUTRAL_RUNTIME_LEAVES.has(path)) {
				assert.equal(pathOwner, 'editor-neutral-foundations', path);
				assert.deepEqual(imports, [], path);
			}
			for (const specifier of imports) {
				const target = resolveRelativeModule(path, specifier); assert.ok(target, specifier); pending.push(target);
			}
		}
		const expected = name === 'controller/shared/photo-library-cull-advance-v1.ts'
			? [name, '../foundation/closed-domain-value.ts', '../foundation/scalar-admission.ts',
				'controller/shared/photo-library-selection-v1.ts']
			: name === 'storage/opfs-blob-write-plan.ts'
				? [name, '../foundation/abort-error.ts', '../foundation/data-view.ts', '../foundation/object-value.ts',
					'../foundation/scalar-admission.ts', 'storage/opfs-sync-worker-protocol.ts',
					'storage/opfs-file-mutation.ts', 'storage/media-asset-cleanup-error.ts',
					'storage/opfs-sync-writer-adapters.ts', 'storage/opfs-pcm-writer-lifecycle.ts',
					'storage/source-write-common.ts', 'wavpack/container.js', 'wavpack/container-format.ts', 'wavpack/pcm.js'] : [name];
		assert.deepEqual([...visited].sort(), expected.map(modulePath).sort());
	});
}

function dependencies(path: string) {
	return staticRelativeDependencies(transformSync(readFileSync(path, 'utf8'), { loader: 'ts', format: 'esm' }).code);
}
