/**
 * Tests for the camera maths behind the wall canvas.
 * Run with: npm test
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
	MAX_SCALE,
	clampView,
	fitScale,
	screenFromWall,
	viewFromHash,
	viewToHash,
	wallFromScreen,
	zoomAt
} from '../src/lib/viewport.js';

const wall = { width: 6000, height: 4200 };
const VIEW_W = 1000;
const VIEW_H = 700;

test('fitScale shows the whole wall', () => {
	const scale = fitScale(wall, VIEW_W, VIEW_H);
	assert.ok(wall.width * scale <= VIEW_W + 1e-9);
	assert.ok(wall.height * scale <= VIEW_H + 1e-9);
});

test('screen and wall coordinates round-trip', () => {
	const view = { x: 3000, y: 2100, scale: 4 };
	const wallPoint = wallFromScreen(view, 250, 125, VIEW_W, VIEW_H);
	const back = screenFromWall(view, wallPoint.x, wallPoint.y, VIEW_W, VIEW_H);
	assert.ok(Math.abs(back.x - 250) < 1e-9);
	assert.ok(Math.abs(back.y - 125) < 1e-9);
});

test('the wall centre sits at the viewport centre', () => {
	const view = { x: 3000, y: 2100, scale: 1 };
	const point = screenFromWall(view, 3000, 2100, VIEW_W, VIEW_H);
	assert.deepEqual(point, { x: VIEW_W / 2, y: VIEW_H / 2 });
});

test('zoomAt keeps the pixel under the cursor in place', () => {
	// The whole point of zoom-to-cursor: whatever you are pointing at must not
	// slide out from under the pointer as you zoom.
	const view = { x: 3000, y: 2100, scale: 2 };
	const cursor = { x: 800, y: 600 };
	const before = wallFromScreen(view, cursor.x, cursor.y, VIEW_W, VIEW_H);

	const zoomed = zoomAt(view, 2.5, cursor.x, cursor.y, wall, VIEW_W, VIEW_H);
	const after = wallFromScreen(zoomed, cursor.x, cursor.y, VIEW_W, VIEW_H);

	assert.ok(Math.abs(after.x - before.x) < 1e-6, `x drifted: ${before.x} -> ${after.x}`);
	assert.ok(Math.abs(after.y - before.y) < 1e-6, `y drifted: ${before.y} -> ${after.y}`);
});

test('zoom stops at the live wall’s maximum', () => {
	let view = { x: 3000, y: 2100, scale: 100 };
	for (let i = 0; i < 20; i++) {
		view = zoomAt(view, 2, VIEW_W / 2, VIEW_H / 2, wall, VIEW_W, VIEW_H);
	}
	assert.equal(view.scale, MAX_SCALE);
});

test('zooming out stops where the whole wall is visible', () => {
	let view = { x: 3000, y: 2100, scale: 4 };
	for (let i = 0; i < 30; i++) {
		view = zoomAt(view, 0.5, VIEW_W / 2, VIEW_H / 2, wall, VIEW_W, VIEW_H);
	}
	assert.ok(Math.abs(view.scale - fitScale(wall, VIEW_W, VIEW_H)) < 1e-9);
});

test('clampView keeps the viewport over the wall when zoomed in', () => {
	const view = clampView({ x: -5000, y: 99999, scale: 10 }, wall, VIEW_W, VIEW_H);
	const halfW = VIEW_W / 2 / 10;
	const halfH = VIEW_H / 2 / 10;
	assert.equal(view.x, halfW);
	assert.equal(view.y, wall.height - halfH);
});

test('clampView centres an axis the wall does not fill', () => {
	// Zoomed far enough out that the wall is smaller than the viewport.
	const view = clampView({ x: 10, y: 10, scale: 0.05 }, wall, VIEW_W, VIEW_H);
	assert.equal(view.x, wall.width / 2);
	assert.equal(view.y, wall.height / 2);
});

test('hash round-trips a view', () => {
	const view = { x: 3000, y: 1526, scale: 12.5 };
	const parsed = viewFromHash('#' + viewToHash(view), wall);
	assert.ok(parsed);
	assert.equal(parsed.x, 3000);
	assert.equal(parsed.y, 1526);
	assert.equal(parsed.scale, 12.5);
});

test('a bare x,y hash from the live site is accepted', () => {
	// https://filianislost.com/#3000,1526 should land in the right place here.
	const parsed = viewFromHash('#3000,1526', wall);
	assert.ok(parsed);
	assert.equal(parsed.x, 3000);
	assert.equal(parsed.y, 1526);
	assert.equal(parsed.scale, null, 'no zoom given means keep the current one');
});

test('nonsense hashes are ignored rather than throwing', () => {
	assert.equal(viewFromHash('', wall), null);
	assert.equal(viewFromHash('#', wall), null);
	assert.equal(viewFromHash('#nope', wall), null);
	assert.equal(viewFromHash('#12', wall), null);
	assert.equal(viewFromHash('#a,b', wall), null);
});

test('out-of-range hash coordinates are pulled back onto the wall', () => {
	const parsed = viewFromHash('#-40,999999,9999', wall);
	assert.ok(parsed);
	assert.equal(parsed.x, 0);
	assert.equal(parsed.y, wall.height);
	assert.equal(parsed.scale, MAX_SCALE);
});
