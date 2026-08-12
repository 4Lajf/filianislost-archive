/**
 * Tests for how snapshot provenance is reported to the reader.
 * Run with: npm test
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { describeChange, isReduced, pixelScale } from '../src/lib/archive.js';

const wall = { width: 6000, height: 4200 };

/**
 * @param {Partial<import('../src/lib/archive.js').SnapshotEntry>} overrides
 * @returns {import('../src/lib/archive.js').SnapshotEntry}
 */
function entry(overrides = {}) {
	return {
		ts: '2026-06-02T09:26:51Z',
		file: 'snapshots/2026-06/x.png',
		bytes: 1000,
		hash: 'abc',
		indexed: true,
		colors: 35,
		changed: null,
		prev: null,
		bbox: null,
		dedup: false,
		captureMs: 0,
		...overrides
	};
}

test('a live capture is one stored pixel per wall pixel', () => {
	const live = entry({ source: 'live', detail: 'full', sourceWidth: 6000, sourceHeight: 4200 });
	assert.equal(pixelScale(live, wall), 1);
	assert.equal(isReduced(live), false);
});

test('a recovered capture is one stored pixel per 4x4 block', () => {
	const recovered = entry({
		source: 'wayback',
		detail: 'reduced',
		sourceWidth: 1500,
		sourceHeight: 1050
	});
	assert.equal(pixelScale(recovered, wall), 4);
	assert.equal(isReduced(recovered), true);
});

test('an entry with no provenance is treated as full detail', () => {
	// Snapshots written before provenance was recorded must not be mislabelled.
	const legacy = entry();
	assert.equal(pixelScale(legacy, wall), 1);
	assert.equal(isReduced(legacy), false);
});

test('live change counts are reported in pixels', () => {
	const live = entry({ source: 'live', detail: 'full', sourceWidth: 6000, changed: 22400 });
	assert.equal(describeChange(live, wall), '22,400 px changed');
});

test('recovered change counts are divided down to archived samples', () => {
	// The upscale replicates each sample over 16 pixels. Quoting the raw count
	// would claim sixteen times the activity that was actually recorded.
	const recovered = entry({
		source: 'wayback',
		detail: 'reduced',
		sourceWidth: 1500,
		changed: 16000
	});
	assert.equal(describeChange(recovered, wall), '1,000 samples changed');
});

test('no change and first snapshot read plainly', () => {
	assert.equal(describeChange(entry({ changed: 0 }), wall), 'no change');
	assert.equal(describeChange(entry({ changed: null }), wall), 'first snapshot');
});
