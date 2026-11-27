import { App, TFile } from 'obsidian';
import {
	attachmentsToScan,
	cleanLinkpath,
	collectUsage,
	frontmatterStrings,
	reportNotePath,
	resolveLink,
	ScanOptions,
	useState,
} from './scan';
import { archiveFile, ensureFolder } from './trash';

export interface DuplicateFile {
	path: string;
	/** Notes and canvases that link to this copy. */
	links: number;
}

export interface DuplicateGroup {
	/** Size of each copy, in bytes. */
	size: number;
	files: DuplicateFile[];
	/** The copy to keep by default: the most linked, then the shortest path. */
	keep: string;
}

/** One changed note or canvas, with its text before and after, so the merge can be undone. */
export interface UndoEntry {
	path: string;
	before: string;
	after: string;
}

export interface DuplicateUndoLog {
	createdAt: string;
	entries: UndoEntry[];
	/** Copies moved to the archive folder: where they were and where they went. */
	moves: { from: string; to: string }[];
}

export interface MergeResult {
	changedFiles: number;
	archived: string[];
	/** Copies left in place because something still refers to them, such as a link a plugin builds from the file name. */
	stillUsed: string[];
	/** Canvas files whose JSON could not be read, so their links were not changed. */
	skippedCanvases: string[];
	log: DuplicateUndoLog;
}

export interface UndoResult {
	restoredFiles: number;
	movedBack: number;
	/** Notes edited since the merge, or copies whose old place is now taken, left as they are. */
	leftAlone: string[];
}

const HEX_BASE = 16;
const HEX_PAD = 2;

async function hashOf(app: App, file: TFile): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', await app.vault.readBinary(file));
	return [...new Uint8Array(digest)].map((b) => b.toString(HEX_BASE).padStart(HEX_PAD, '0')).join('');
}

const groupBy = <T>(items: readonly T[], key: (item: T) => string | number) =>
	items.reduce((map, item) => map.set(key(item), [...(map.get(key(item)) ?? []), item]), new Map<string | number, T[]>());

const preferred = (a: DuplicateFile, b: DuplicateFile) => b.links - a.links || a.path.length - b.path.length || a.path.localeCompare(b.path);

/**
 * Attachments with identical content, found by size and then by SHA-256. Empty files are skipped.
 * Groups are sorted by the space the extra copies take, largest first.
 */
export async function findDuplicates(app: App, options: ScanOptions): Promise<DuplicateGroup[]> {
	const usage = await collectUsage(app, new Set([reportNotePath(options.reportPath)]));
	const candidates = [...groupBy(attachmentsToScan(app, options).filter((f) => f.stat.size > 0), (f) => f.stat.size).values()].filter(
		(g) => g.length > 1,
	);
	const hashed = await Promise.all(candidates.flat().map(async (file) => ({ file, hash: await hashOf(app, file) })));
	return [...groupBy(hashed, (h) => h.hash).values()]
		.filter((g) => g.length > 1)
		.map((g) => {
			const files = g.map((h) => ({ path: h.file.path, links: usage.referenced.get(h.file.path) ?? 0 })).sort(preferred);
			return { size: g[0].file.stat.size, files, keep: files[0].path };
		})
		.sort((a, b) => b.size * (b.files.length - 1) - a.size * (a.files.length - 1) || a.keep.localeCompare(b.keep));
}

/** Links to rewrite: each copy being removed, mapped to the copy that is kept. */
export function buildMoves(groups: readonly Pick<DuplicateGroup, 'files' | 'keep'>[]): Map<string, string> {
	return new Map(groups.flatMap((g) => g.files.filter((f) => f.path !== g.keep).map((f) => [f.path, g.keep] as [string, string])));
}

// Wikilinks and embeds, split for rewriting: matches "![[a.png|300]]" as "![[", "a.png", "|300]]"; rejects "[a](b)".
// https://regex101.com/?regex=(!%3F%5C%5B%5C%5B)(%5B%5E%5C%5D%7C%23%5D%2B)(%5B%5E%5C%5D%5D*%5C%5D%5C%5D)&testString=!%5B%5Ba.png%7C300%5D%5D%20%5Ba%5D(b)
const WIKILINK_PARTS = /(!?\[\[)([^\]|#]+)([^\]]*\]\])/g;
// Markdown links, split for rewriting: matches "![x](a%20b.png "t")" as "![x](", "a%20b.png", " "t")"; rejects "[[a]]".
// https://regex101.com/?regex=(!%3F%5C%5B%5B%5E%5C%5D%5D*%5C%5D%5C()(%3C%5B%5E%3E%5D%2B%3E%7C%5B%5E)%5Cs%5D%2B)(%5B%5E)%5D*%5C))&testString=!%5Bx%5D(a%2520b.png%20%22t%22)
const MARKDOWN_PARTS = /(!?\[[^\]]*\]\()(<[^>]+>|[^)\s]+)([^)]*\))/g;
// HTML src and href, split for rewriting: matches ' src="a.png"' as ' src=', '"', 'a.png', '"'; rejects 'data-src="a.png"'.
// https://regex101.com/?regex=((%3F%3A%5E%7C%5B%5E%5Cw-%5D)(%3F%3Asrc%7Chref)%5Cs*%3D%5Cs*)(%5B%22'%5D)(%5B%5E%22'%5D%2B)(%5C2)&testString=%3Cimg%20src%3D%22a.png%22%3E%20data-src%3D%22a.png%22
const HTML_PARTS = /((?:^|[^\w-])(?:src|href)\s*=\s*)(["'])([^"']+)(\2)/gi;
// Spaces in a markdown link target: matches each " " in "a b.png", rejects "a%20b.png".
// https://regex101.com/?regex=%20&testString=a%20b.png
const SPACE = / /g;

/**
 * Point every link in `text` that resolves to a removed copy at the kept copy instead. Aliases, sizes, headings
 * and the link style are kept. Returns the new text and how many links changed.
 */
export function rewriteLinks(app: App, text: string, sourcePath: string, moves: ReadonlyMap<string, string>): { text: string; count: number } {
	let count = 0;
	const keptLinktext = (target: string): string | null => {
		const resolved = resolveLink(app, cleanLinkpath(target), sourcePath);
		const keep = resolved === null ? undefined : moves.get(resolved);
		const file = keep === undefined ? null : app.vault.getAbstractFileByPath(keep);
		if (!(file instanceof TFile)) return null;
		count++;
		return app.metadataCache.fileToLinktext(file, sourcePath, false);
	};
	const subpathOf = (target: string) => (target.includes('#') ? target.slice(target.indexOf('#')) : '');

	const next = text
		.replace(WIKILINK_PARTS, (whole, open: string, target: string, rest: string) => {
			const linktext = keptLinktext(target);
			return linktext === null ? whole : `${open}${linktext}${rest}`;
		})
		.replace(MARKDOWN_PARTS, (whole, open: string, target: string, rest: string) => {
			const angled = target.startsWith('<') && target.endsWith('>');
			const inner = angled ? target.slice(1, -1) : target;
			const linktext = keptLinktext(inner);
			if (linktext === null) return whole;
			const written = angled ? `<${linktext}${subpathOf(inner)}>` : `${linktext.replace(SPACE, '%20')}${subpathOf(inner)}`;
			return `${open}${written}${rest}`;
		})
		.replace(HTML_PARTS, (whole, open: string, quote: string, target: string) => {
			const linktext = keptLinktext(target);
			return linktext === null ? whole : `${open}${quote}${linktext}${subpathOf(target)}${quote}`;
		});
	return { text: next, count };
}

interface CanvasNode {
	file?: string;
	background?: string;
	text?: string;
}

/** Rewrite a canvas's file cards, group backgrounds and links in text cards. Null if its JSON is broken. */
export function rewriteCanvas(app: App, json: string, sourcePath: string, moves: ReadonlyMap<string, string>): string | null {
	let parsed: { nodes?: CanvasNode[] };
	try {
		parsed = JSON.parse(json) as { nodes?: CanvasNode[] };
	} catch {
		return null;
	}
	const movedTo = (path: string | undefined) => {
		if (path === undefined) return undefined;
		const resolved = resolveLink(app, cleanLinkpath(path), sourcePath);
		return resolved === null ? undefined : moves.get(resolved);
	};
	const nodes = (parsed.nodes ?? []).map((node) => {
		const file = movedTo(node.file);
		const background = movedTo(node.background);
		const text = typeof node.text === 'string' ? rewriteLinks(app, node.text, sourcePath, moves) : null;
		return {
			...node,
			...(file !== undefined ? { file } : {}),
			...(background !== undefined ? { background } : {}),
			...(text !== null && text.count > 0 ? { text: text.text } : {}),
		};
	});
	const changed = nodes.some((node, i) => JSON.stringify(node) !== JSON.stringify((parsed.nodes ?? [])[i]));
	return changed ? JSON.stringify({ ...parsed, nodes }, null, '\t') : json;
}

/** Point plain frontmatter paths, like `cover: images/a copy.png`, at the kept copy. */
async function rewriteFrontmatter(app: App, file: TFile, moves: ReadonlyMap<string, string>): Promise<void> {
	const movedTo = (value: string) => {
		const resolved = resolveLink(app, cleanLinkpath(value), file.path);
		return resolved === null ? undefined : moves.get(resolved);
	};
	const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter;
	if (!frontmatterStrings(frontmatter).some((s) => !s.includes('[[') && movedTo(s) !== undefined)) return;
	const rewrite = (value: unknown): unknown => {
		if (typeof value === 'string') return value.includes('[[') ? value : (movedTo(value) ?? value);
		if (Array.isArray(value)) return value.map(rewrite);
		if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewrite(v)]));
		return value;
	};
	// processFrontMatter saves whatever is on the object it hands over, so the update has to be written onto it.
	await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) =>
		Object.assign(fm, Object.fromEntries(Object.entries(fm).map(([key, value]) => [key, rewrite(value)]))),
	);
}

const TEXT_EXTENSIONS = new Set(['md', 'base', 'excalidraw']);

/**
 * Merge the chosen groups: point every link at the kept copy, then move the other copies into the archive folder,
 * so the whole merge can be undone. A copy that something still refers to afterwards stays where it is.
 */
export async function mergeDuplicates(app: App, groups: readonly Pick<DuplicateGroup, 'files' | 'keep'>[], options: ScanOptions): Promise<MergeResult> {
	const moves = buildMoves(groups);
	const entries: UndoEntry[] = [];
	const skippedCanvases: string[] = [];
	const report = reportNotePath(options.reportPath);

	await app.vault.getFiles().reduce(async (previous, file) => {
		await previous;
		const ext = file.extension.toLowerCase();
		if (file.path === report || (!TEXT_EXTENSIONS.has(ext) && ext !== 'canvas')) return;
		const before = await app.vault.read(file);
		if (ext === 'canvas') {
			const next = rewriteCanvas(app, before, file.path, moves);
			if (next === null) skippedCanvases.push(file.path);
			else if (next !== before) await app.vault.modify(file, next);
		} else {
			if (rewriteLinks(app, before, file.path, moves).count > 0) {
				await app.vault.process(file, (data) => rewriteLinks(app, data, file.path, moves).text);
			}
			if (ext === 'md') await rewriteFrontmatter(app, file, moves);
		}
		const after = await app.vault.read(file);
		if (after !== before) entries.push({ path: file.path, before, after });
	}, Promise.resolve());

	// Obsidian re-indexes edited notes a moment later, so the check reads the raw text, and always counts file names.
	const usage = await collectUsage(app, new Set([report]), false);
	const archived: string[] = [];
	const stillUsed: string[] = [];
	const logMoves: DuplicateUndoLog['moves'] = [];
	await [...moves.keys()].reduce(async (previous, path) => {
		await previous;
		const file = app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return;
		if (useState(file, usage, true) !== 'unused') {
			stillUsed.push(path);
			return;
		}
		const to = await archiveFile(app, file, options.archiveFolder);
		archived.push(path);
		logMoves.push({ from: path, to });
	}, Promise.resolve());

	return {
		changedFiles: entries.length,
		archived,
		stillUsed,
		skippedCanvases,
		log: { createdAt: new Date().toISOString(), entries, moves: logMoves },
	};
}

/** Move the archived copies back and restore every note the merge changed, unless it was edited since. */
export async function undoDuplicateMerge(app: App, log: DuplicateUndoLog): Promise<UndoResult> {
	const leftAlone: string[] = [];
	let movedBack = 0;
	let restoredFiles = 0;

	await log.moves.reduce(async (previous, move) => {
		await previous;
		const file = app.vault.getAbstractFileByPath(move.to);
		if (!(file instanceof TFile) || app.vault.getAbstractFileByPath(move.from) !== null) {
			leftAlone.push(move.from);
			return;
		}
		await ensureFolder(app, move.from.split('/').slice(0, -1).join('/'));
		await app.fileManager.renameFile(file, move.from);
		movedBack++;
	}, Promise.resolve());

	await log.entries.reduce(async (previous, entry) => {
		await previous;
		const file = app.vault.getAbstractFileByPath(entry.path);
		if (!(file instanceof TFile) || (await app.vault.read(file)) !== entry.after) {
			leftAlone.push(entry.path);
			return;
		}
		await app.vault.modify(file, entry.before);
		restoredFiles++;
	}, Promise.resolve());

	return { restoredFiles, movedBack, leftAlone };
}
