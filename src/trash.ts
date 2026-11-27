import { App, normalizePath, TFile } from 'obsidian';
import { attachmentsToScan, collectUsage, reportNotePath, ScanOptions, UnusedAttachment, useState } from './scan';

export type RemoveMode = 'trash' | 'archive';

export interface RemoveResult {
	/** Files moved to trash or to the archive folder. */
	removed: string[];
	/** Files that a note or canvas linked to, or named, by the time the user confirmed. */
	nowLinked: string[];
	/** Files that were moved, renamed or deleted since the scan. */
	missing: string[];
	failed: string[];
}

/** How many numbered names to try before giving up on finding a free one. */
const MAX_SUFFIX = 1000;

/** The first free path for `path`, adding " 1", " 2" and so on before the extension when it is taken. */
export function freePath(app: App, path: string): string {
	const slash = path.lastIndexOf('/');
	const dot = path.lastIndexOf('.');
	const hasExt = dot > slash + 1;
	const stem = hasExt ? path.slice(0, dot) : path;
	const ext = hasExt ? path.slice(dot) : '';
	const candidate = (i: number) => (i === 0 ? path : `${stem} ${i}${ext}`);
	const free = (i: number): string => {
		if (app.vault.getAbstractFileByPath(candidate(i)) === null) return candidate(i);
		if (i >= MAX_SUFFIX) throw new Error(`No free name for ${path}`);
		return free(i + 1);
	};
	return free(0);
}

/** Create each missing folder on the way to `folder`. */
export async function ensureFolder(app: App, folder: string): Promise<void> {
	const parts = folder.split('/').filter((p) => p !== '');
	await parts.reduce(async (previous, part) => {
		const parent = await previous;
		const path = parent === '' ? part : `${parent}/${part}`;
		if (app.vault.getAbstractFileByPath(path) === null) await app.vault.createFolder(path);
		return path;
	}, Promise.resolve(''));
}

/** Move a file into the archive folder, keeping its folder structure. Returns its new path. */
export async function archiveFile(app: App, file: TFile, archiveFolder: string): Promise<string> {
	const target = freePath(app, normalizePath(`${archiveFolder}/${file.path}`));
	await ensureFolder(app, target.split('/').slice(0, -1).join('/'));
	await app.fileManager.renameFile(file, target);
	return target;
}

/**
 * Move the chosen attachments to trash, through Obsidian's file manager so the user's "Deleted files" option decides
 * where they go, or into the archive folder. Links are checked again first, and anything that changed since the scan is left alone.
 */
export async function removeUnused(app: App, items: readonly UnusedAttachment[], options: ScanOptions, mode: RemoveMode): Promise<RemoveResult> {
	const usage = await collectUsage(app, new Set([reportNotePath(options.reportPath)]));
	const scannable = new Set(attachmentsToScan(app, options).map((f) => f.path));
	const result: RemoveResult = { removed: [], nowLinked: [], missing: [], failed: [] };

	await items.reduce(async (previous, item) => {
		await previous;
		const file = app.vault.getAbstractFileByPath(item.path);
		if (!(file instanceof TFile) || !scannable.has(file.path)) {
			result.missing.push(item.path);
		} else if (useState(file, usage, options.countNameMentions) !== 'unused') {
			result.nowLinked.push(item.path);
		} else {
			try {
				if (mode === 'archive') await archiveFile(app, file, options.archiveFolder);
				else await app.fileManager.trashFile(file);
				result.removed.push(item.path);
			} catch {
				result.failed.push(item.path);
			}
		}
	}, Promise.resolve());

	return result;
}
