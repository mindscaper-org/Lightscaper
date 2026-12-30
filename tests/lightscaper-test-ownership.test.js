/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { NODE_TEST_SHARD_IDS, classifyNodeTestFile, parseNodeTestSelection } from '../scripts/lib/node-test-shards.mjs';
import { classifyProductionCoveragePath } from '../scripts/lib/coverage-gates.mjs';
import { allocateTestTempDirectorySync } from './helpers/test-temp-directory.ts';

test('Lightscaper owns its product tests while cross-product tests stay common', () => {
	const root = allocateTestTempDirectorySync('lightscaper-shard-');
	mkdirSync(join(root, 'tests'));
	const fixture = (name, source) => {
		const path = join(root, 'tests', name);
		writeFileSync(path, source);
		return path;
	};
	try {
		for (const [input, input2, expected] of [
			['catalog.test.ts', 'import \'../src/lightscaper/catalog.ts\';', 'lightscaper'],
			['lightscaper-menu.test.ts', '', 'lightscaper'],
			['handoff.test.ts', 'import \'../src/lightscaper/catalog.ts\'; import \'../src/framescaper/project.ts\';', 'common'],
			['lightscaper-soundscaper-handoff.test.ts', '', 'common'],
		]) {
			assert.equal(classifyNodeTestFile(root, fixture(input, input2)), expected);
		}
		assert.ok(NODE_TEST_SHARD_IDS.includes('lightscaper'));
		assert.deepEqual(parseNodeTestSelection(['--shard=lightscaper']), { shard: 'lightscaper' });
		assert.equal(classifyProductionCoveragePath('src/lightscaper/catalog/documents.ts'), 'lightscaper');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
