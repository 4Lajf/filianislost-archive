/**
 * Archiver entrypoint.
 *
 * Long-running by default: schedules itself hourly and stays up, so the
 * container is the only thing the server has to keep alive — no host crontab.
 *
 *   node src/index.js                       # schedule hourly (and capture on boot)
 *   node src/index.js --once                # single capture, then exit
 *   node src/index.js --verify              # check credentials and upstream, write nothing
 *   node src/index.js --once --at <iso>     # file the capture under a given hour
 *   node src/index.js --audit [--limit N]   # re-hash stored snapshots
 *   node src/index.js --backfill            # import history from the Wayback Machine
 *   node src/index.js --signals             # archive the site's Signal Archive
 *   node src/index.js --timelapse           # mirror community timelapse renders
 *
 * `--at` labels a capture with an hour other than "now". It captures the wall
 * as it is right now regardless — it recovers a slot a failed run missed, it
 * does not travel back in time.
 *
 * @module index
 */

import cron from 'node-cron';
import { config, assertConfigured } from './config.js';
import { runArchive } from './archive.js';
import { loadIndex } from './manifest.js';
import { auditArchive } from './audit.js';
import { runBackfill } from './backfill.js';
import { runSignalArchive } from './signals.js';
import { runTimelapseMirror } from './timelapse.js';
import { log } from './log.js';

/** Guards against a slow capture overlapping the next tick. */
let running = false;

/**
 * @param {string} trigger
 * @returns {Promise<void>}
 */
async function tick(trigger) {
	if (running) {
		log.warn('previous run still in progress, skipping tick', { trigger });
		return;
	}

	running = true;
	try {
		await runArchive();
	} catch (err) {
		// A failed hour is a gap, not a reason to take the service down; the next
		// tick retries from scratch.
		log.error('archive run failed', { trigger, error: err instanceof Error ? err.message : err });
	} finally {
		running = false;
	}
}

/** Guards the signal run the same way, on its own slower schedule. */
let signalsRunning = false;

/**
 * @returns {Promise<void>}
 */
async function signalTick() {
	if (signalsRunning) {
		log.warn('previous signal run still in progress, skipping tick');
		return;
	}

	signalsRunning = true;
	try {
		await runSignalArchive();
	} catch (err) {
		log.error('signal archive run failed', {
			error: err instanceof Error ? err.message : err
		});
	} finally {
		signalsRunning = false;
	}
}

/**
 * Read-only preflight: proves credentials, storage and upstream all work.
 * @returns {Promise<void>}
 */
async function verify() {
	assertConfigured();

	const index = await loadIndex();
	log.info('storage reachable', {
		root: config.pixeldrain.root,
		snapshots: index.count,
		latest: index.latest?.ts ?? 'none'
	});

	const probe = `${config.wall.tileBase}/tiles/0/0/0.png`;
	const response = await fetch(probe, { headers: { 'User-Agent': config.capture.userAgent } });
	log.info('upstream reachable', {
		url: probe,
		status: response.status,
		grid: `${config.wall.cols}x${config.wall.rows}`,
		tiles: config.wall.cols * config.wall.rows
	});
	await response.body?.cancel();
}

async function main() {
	const argv = process.argv.slice(2);
	const args = new Set(argv);

	if (args.has('--verify')) {
		await verify();
		return;
	}

	assertConfigured();

	if (args.has('--timelapse')) {
		const at = argv.indexOf('--only');
		const result = await runTimelapseMirror({ only: at >= 0 ? argv[at + 1] : undefined });
		if (result.failed) process.exitCode = 1;
		return;
	}

	if (args.has('--signals')) {
		const result = await runSignalArchive({ dryRun: args.has('--dry-run') });
		if (result.failed) process.exitCode = 1;
		return;
	}

	if (args.has('--backfill')) {
		/** @param {string} flag */
		const value = (flag) => {
			const at = argv.indexOf(flag);
			return at >= 0 ? argv[at + 1] : undefined;
		};

		const limit = value('--limit');
		const result = await runBackfill({
			limit: limit ? Number(limit) : undefined,
			from: value('--from'),
			to: value('--to'),
			dryRun: args.has('--dry-run'),
			force: args.has('--force')
		});
		if (result.failed) process.exitCode = 1;
		return;
	}

	if (args.has('--audit')) {
		const limitIndex = argv.indexOf('--limit');
		const limit = limitIndex >= 0 ? Number(argv[limitIndex + 1]) : undefined;
		const result = await auditArchive({ limit });
		if (result.problems.length) process.exitCode = 1;
		return;
	}

	if (args.has('--once')) {
		const atIndex = argv.indexOf('--at');
		let at;
		if (atIndex >= 0) {
			at = new Date(argv[atIndex + 1]);
			if (Number.isNaN(at.getTime())) {
				throw new Error(`--at needs a parseable date, got: ${argv[atIndex + 1]}`);
			}
		}
		await runArchive({ at });
		return;
	}

	if (!cron.validate(config.schedule.cron)) {
		throw new Error(`ARCHIVE_CRON is not a valid cron expression: ${config.schedule.cron}`);
	}

	cron.schedule(config.schedule.cron, () => tick('cron'), { timezone: config.schedule.tz });
	log.info('scheduler started', {
		cron: config.schedule.cron,
		tz: config.schedule.tz,
		root: config.pixeldrain.root
	});

	if (config.schedule.signalsEnabled) {
		if (!cron.validate(config.schedule.signalsCron)) {
			throw new Error(`SIGNALS_CRON is not a valid cron expression: ${config.schedule.signalsCron}`);
		}
		cron.schedule(config.schedule.signalsCron, () => signalTick(), {
			timezone: config.schedule.tz
		});
		log.info('signal scheduler started', { cron: config.schedule.signalsCron });
	}

	if (config.schedule.onBoot) await tick('boot');
}

main().catch((err) => {
	log.error('fatal', { error: err instanceof Error ? err.stack : err });
	process.exit(1);
});
