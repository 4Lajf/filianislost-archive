/**
 * Tests for mapping between wall time and playback position.
 * Run with: npm test
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
	covers,
	frameSpacingMinutes,
	renderCovering,
	secondsForTime,
	timeAtSeconds
} from '../src/lib/timelapse.js';

/** The real phase 1 render's shape. */
const phase1 = {
	id: 'phase1',
	coversFrom: '2026-06-03T18:34:00Z',
	coversTo: '2026-06-19T17:24:00Z',
	durationSeconds: 688.375,
	frames: 5507
};

test('coverage is inclusive of both ends', () => {
	assert.equal(covers(phase1, '2026-06-03T18:34:00Z'), true);
	assert.equal(covers(phase1, '2026-06-19T17:24:00Z'), true);
	assert.equal(covers(phase1, '2026-06-11T00:00:00Z'), true);
	assert.equal(covers(phase1, '2026-06-03T18:33:59Z'), false);
	assert.equal(covers(phase1, '2026-08-11T00:00:00Z'), false);
});

test('renderCovering picks the render holding a moment, or nothing', () => {
	assert.equal(renderCovering([phase1], '2026-06-10T12:00:00Z')?.id, 'phase1');
	assert.equal(renderCovering([phase1], '2026-07-01T00:00:00Z'), null);
	assert.equal(renderCovering([phase1], null), null, 'no snapshot selected yet');
	assert.equal(renderCovering([], '2026-06-10T12:00:00Z'), null);
});

test('the ends of the period map to the ends of the video', () => {
	assert.equal(secondsForTime(phase1, phase1.coversFrom), 0);
	assert.equal(secondsForTime(phase1, phase1.coversTo), phase1.durationSeconds);
});

test('the midpoint of the period is the midpoint of the video', () => {
	const from = new Date(phase1.coversFrom).getTime();
	const to = new Date(phase1.coversTo).getTime();
	const middle = new Date((from + to) / 2).toISOString();

	assert.ok(Math.abs(secondsForTime(phase1, middle) - phase1.durationSeconds / 2) < 1e-6);
});

test('time and position round-trip', () => {
	const ts = '2026-06-11T09:17:00Z';
	const seconds = secondsForTime(phase1, ts);
	const back = timeAtSeconds(phase1, seconds);

	// Within a second: the mapping is continuous, the timestamps are not.
	assert.ok(Math.abs(new Date(back).getTime() - new Date(ts).getTime()) < 1000, back);
});

test('moments outside the period clamp rather than extrapolate', () => {
	// Seeking confidently to the wrong place is worse than seeking to the edge.
	assert.equal(secondsForTime(phase1, '2020-01-01T00:00:00Z'), 0);
	assert.equal(secondsForTime(phase1, '2030-01-01T00:00:00Z'), phase1.durationSeconds);
	assert.equal(timeAtSeconds(phase1, -50), phase1.coversFrom);
	assert.equal(timeAtSeconds(phase1, 99999), phase1.coversTo);
});

test('a degenerate render does not divide by zero', () => {
	const broken = {
		coversFrom: '2026-06-03T18:34:00Z',
		coversTo: '2026-06-03T18:34:00Z',
		durationSeconds: 0
	};
	assert.equal(secondsForTime(broken, '2026-06-03T18:34:00Z'), 0);
	assert.equal(timeAtSeconds(broken, 10), '2026-06-03T18:34:00Z');
});

test('frame spacing reports the real cadence of the render', () => {
	// 5,507 frames across just under 16 days is roughly one every four minutes.
	const spacing = frameSpacingMinutes(phase1);
	assert.ok(spacing > 3.9 && spacing < 4.2, `expected ~4 minutes, got ${spacing}`);
});
