/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { chunkGroupForModulePath, chunkGroups } from '../scripts/lib/build-chunk-groups.mjs';
import { resolveRelativeModule, staticRelativeDependencies } from './helpers/eager-chunk-group-crossings.ts';

const owner = 'editor-dialog-foundations';
const ui = fileURLToPath(new URL('../src/common/editor/ui/', import.meta.url));
const dialogModules = ['AudioEditorDialogShell.tsx', 'AudioEditorResizableSurface.jsx', 'dialog-escape-ownership.ts',
	'dialog-focus-ownership.ts', 'focus-restoration.ts', 'dialog-drag-bounds.ts', 'dialog-move-lifecycle.ts',
	'resizable-surface-mouse-lifecycle.ts', 'modal-native-range-keys.ts'];

test('the shared dialog frame has a neutral complete ownership closure without the timeline shell', () => {
	const clamp = fileURLToPath(new URL('../src/common/foundation/number-clamp.ts', import.meta.url));
	const expectedOwners = new Map(dialogModules.map((module) => [ui + module, owner]));
	expectedOwners.set(clamp, 'editor-neutral-foundations');
	const visited = new Set<string>();
	const pending = [ui + 'AudioEditorDialogShell.tsx'];
	while (pending.length) {
		const module = pending.pop()!;
		if (visited.has(module)) continue;
		visited.add(module);
		const expectedOwner = expectedOwners.get(module);
		assert.ok(expectedOwner, `Unexpected dialog dependency: ${module}`);
		assert.equal(chunkGroupForModulePath(module), expectedOwner, module);
		const dependencies = staticRelativeDependencies(readFileSync(module, 'utf8'));
		if (module === clamp) assert.deepEqual(dependencies, [], module);
		for (const dependency of dependencies) {
			const target = resolveRelativeModule(module, dependency);
			assert.ok(target, `${module}: ${dependency}`);
			pending.push(target);
		}
	}
	assert.deepEqual([...visited].sort(), [...expectedOwners.keys()].sort());
	for (const [module, expectedOwner] of expectedOwners) {
		assert.equal(chunkGroupForModulePath(module.replaceAll('/', '\\')), expectedOwner, module);
		assert.notEqual(chunkGroupForModulePath(module + '.foreign'), expectedOwner, module);
	}
});

test('the shared dialog header stays with its consumer and its ownership cannot absorb editor themes or privacy routes', () => {
	for (const path of ['DialogHeader.tsx', 'DialogHeader.css', 'index.ts']) {
		assert.equal(chunkGroupForModulePath(`vendor/audacity-design-system/components/src/DialogHeader/${path}`), owner);
	}
	assert.equal(chunkGroupForModulePath(ui + 'DesignSystemRuntime.jsx'), 'editor-shell');
	assert.equal(chunkGroupForModulePath(ui + 'EditorMusicalTimeCodeProvider.tsx'), 'editor-shell');
	assert.notEqual(chunkGroupForModulePath(ui + 'PrivacyPolicyRoute.tsx'), owner);
	assert.notEqual(chunkGroupForModulePath(ui + 'dialogs/PrivacyPolicyDialog.tsx'), owner);
	assert.equal(chunkGroupForModulePath(ui + 'lightscaper/PhotoImportDialog.tsx'), null);
	const group = chunkGroups.find((candidate) => candidate.name === owner);
	assert.ok(group);
	assert.equal(group.priority, 99);
	assert.equal(group.minSize, 0);
	assert.equal(group.maxSize, 400_000);
	assert.equal(group.includeDependenciesRecursively, false);
});

test('the photo recovery file picker shares the neutral dialog owner without acquiring the timeline shell', () => {
	const helper = ui + 'file-input-selection.ts';
	assert.equal(chunkGroupForModulePath(helper), owner);
	assert.equal(chunkGroupForModulePath(helper.replaceAll('/', '\\')), owner);
	assert.notEqual(chunkGroupForModulePath(helper + '.foreign'), owner);
	assert.deepEqual(staticRelativeDependencies(readFileSync(helper, 'utf8')), []);
	const dialog = ui + 'lightscaper/PhotoOriginalRecoveryDialog.tsx';
	const source = transformSync(readFileSync(dialog, 'utf8'), { loader: 'tsx', format: 'esm' }).code;
	assert.deepEqual(staticRelativeDependencies(source).map(specifier => {
		const path = resolveRelativeModule(dialog, specifier); assert.ok(path, specifier);
		return chunkGroupForModulePath(path);
	}), [owner, owner, owner]);
});
