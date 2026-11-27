import { App, CachedMetadata, normalizePath, TFile } from 'obsidian';

/** Files that are notes rather than attachments. They are never listed, but their links are read. "excalidraw" is a legacy drawing file. */
const NOTE_EXTENSIONS = new Set(['md', 'canvas', 'base', 'excalidraw']);

/** Notes whose raw text is searched for links, alongside Obsidian's link index. */
const TEXT_EXTENSIONS = new Set(['md', 'base', 'excalidraw']);

export interface ScanOptions {
	/** Comma-separated folders whose attachments are never listed or moved. */
	excludeFolders: string;
	/** Where archived files go. Always left out of the scan, so archived files are not listed again. */
	archiveFolder: string;
	/** Treat an attachment as used when its file name appears anywhere in a note, to cover links built by plugins. */
	countNameMentions: boolean;
	/** The dry-run report note. It lists file names, so it is left out of the scan. */
	reportPath: string;
}

export interface UnusedAttachment {
	path: string;
	size: number;
}

export interface ScanResult {
	unused: UnusedAttachment[];
	/** Attachments that are outside the excluded folders, linked or not. */
	attachmentCount: number;
	/** Canvas files that could not be parsed. Their raw text was searched for paths instead. */
	unreadableCanvases: string[];
	/** Attachments with no link that were kept because their file name appears in a note. */
	keptByName: string[];
}

export function isAttachment(file: TFile): boolean {
	return !NOTE_EXTENSIONS.has(file.extension.toLowerCase());
}

/** Parse the excluded-folders setting into folder prefixes. */
export function excludedPrefixes(setting: string): string[] {
	return setting
		.split(',')
		.map((f) => f.trim())
		.filter((f) => f !== '')
		.map((f) => normalizePath(f) + '/');
}

export function isExcluded(path: string, prefixes: readonly string[]): boolean {
	return prefixes.some((p) => path.startsWith(p));
}

/** The excluded folders plus the archive folder. */
export function scanPrefixes(options: Pick<ScanOptions, 'excludeFolders' | 'archiveFolder'>): string[] {
	return excludedPrefixes([options.excludeFolders, options.archiveFolder].join(','));
}

// URL scheme: matches "https:", "mailto:", "obsidian:", rejects "images/a.png" and "C" without a colon.
// https://regex101.com/?regex=%5E%5Ba-z%5D%5Ba-z0-9%2B.-%5D*%3A&testString=https%3A%2F%2Fx%20images%2Fa.png
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
// Markdown link title: matches ` "Title"` or ` 'Title'` at the end of "a.png "Title"", rejects "a.png".
// https://regex101.com/?regex=%5Cs%2B(%22%5B%5E%22%5D*%22%7C'%5B%5E'%5D*')%24&testString=a.png%20%22Title%22
const LINK_TITLE = /\s+("[^"]*"|'[^']*')$/;

/**
 * Turn the target of a link as written into a path to resolve: drops angle brackets, a markdown link title,
 * an alias after "|" and a heading or block after "#". Returns "" for web links and links to a heading in the same note.
 */
export function cleanLinkpath(raw: string): string {
	let path = raw.trim();
	if (path.startsWith('<') && path.endsWith('>')) path = path.slice(1, -1).trim();
	path = path.replace(LINK_TITLE, '');
	if (URL_SCHEME.test(path)) return '';
	path = path.split('|')[0].split('#')[0].trim();
	return path;
}

// Wikilinks and embeds: matches "[[a.png]]", "![[b.pdf|300]]", rejects "[a](b)".
// https://regex101.com/?regex=!%3F%5C%5B%5C%5B(%5B%5E%5C%5D%5D%2B%3F)%5C%5D%5C%5D&testString=%5B%5Ba.png%5D%5D%20!%5B%5Bb.pdf%7C300%5D%5D%20%5Ba%5D(b)
const WIKILINK = /!?\[\[([^\]]+?)\]\]/g;
// Markdown links and images: matches "[a](b.png)" and "![](<my file.png>)", rejects "[[a]]".
// https://regex101.com/?regex=!%3F%5C%5B%5B%5E%5C%5D%5D*%5C%5D%5C((%3C%5B%5E%3E%5D%2B%3E%7C%5B%5E)%5D%2B)%5C)&testString=%5Ba%5D(b.png)%20!%5B%5D(%3Cmy%20file.png%3E)
const MARKDOWN_LINK = /!?\[[^\]]*\]\((<[^>]+>|[^)]+)\)/g;
// HTML attributes: matches src="a.png" and href='b.pdf', rejects data-src="c". A start-or-separator group stands in for a lookbehind, which older iOS lacks.
// https://regex101.com/?regex=(%3F%3A%5E%7C%5B%5E%5Cw-%5D)(%3F%3Asrc%7Chref)%5Cs*%3D%5Cs*(%3F%3A%22(%5B%5E%22%5D%2B)%22%7C'(%5B%5E'%5D%2B)')&testString=src%3D%22a.png%22%20href%3D'b.pdf'%20data-src%3D%22c%22
const HTML_ATTRIBUTE = /(?:^|[^\w-])(?:src|href)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;

/** Link targets written as wikilinks, markdown links or HTML src and href attributes, before resolving. */
export function linkTargetsInText(text: string): string[] {
	const wiki = [...text.matchAll(WIKILINK)].map((m) => m[1]);
	const markdown = [...text.matchAll(MARKDOWN_LINK)].map((m) => m[1]);
	return [...wiki, ...markdown, ...htmlTargets(text)].map(cleanLinkpath).filter((p) => p !== '');
}

/** Only the HTML src and href targets, which Obsidian's link index does not record. */
export function htmlTargets(text: string): string[] {
	return [...text.matchAll(HTML_ATTRIBUTE)].map((m) => cleanLinkpath(m[1] ?? m[2])).filter((p) => p !== '');
}

function safeDecode(path: string): string {
	try {
		return decodeURIComponent(path);
	} catch {
		return path;
	}
}

/** Join a relative path like "../img/a.png" onto the folder of the note that links it. */
export function joinRelative(sourcePath: string, target: string): string {
	const parts = sourcePath.split('/').slice(0, -1);
	target.split('/').forEach((part) => {
		if (part === '..') parts.pop();
		else if (part !== '.' && part !== '') parts.push(part);
	});
	return parts.join('/');
}

/** Find the file a link points to, the way Obsidian does, then by exact or relative path, plain and URL-decoded. */
export function resolveLink(app: App, linkpath: string, sourcePath: string): string | null {
	const candidates = [...new Set([linkpath, safeDecode(linkpath)])];
	const byObsidian = candidates.map((c) => app.metadataCache.getFirstLinkpathDest(c, sourcePath)).find((f) => f !== null);
	if (byObsidian) return byObsidian.path;
	const byPath = candidates
		.flatMap((c) => [c, joinRelative(sourcePath, c)])
		.map((path) => app.vault.getAbstractFileByPath(normalizePath(path)))
		.find((f): f is TFile => f instanceof TFile);
	return byPath?.path ?? null;
}

/** Every string in a frontmatter value, including inside lists and nested objects. */
export function frontmatterStrings(value: unknown): string[] {
	if (typeof value === 'string') return [value];
	if (Array.isArray(value)) return value.flatMap(frontmatterStrings);
	if (value !== null && typeof value === 'object') return Object.values(value).flatMap(frontmatterStrings);
	return [];
}

// A whole wikilink as a frontmatter value: matches "[[a.png]]" and "![[a.png|cover]]", rejects "a [[b]] c".
// https://regex101.com/?regex=%5E!%3F%5C%5B%5C%5B(.%2B)%5C%5D%5C%5D%24&testString=!%5B%5Ba.png%7Ccover%5D%5D
const WHOLE_WIKILINK = /^!?\[\[(.+)\]\]$/;

/** Link targets a note's metadata records: links, embeds, frontmatter links and plain paths in frontmatter. */
export function cachedTargets(cache: CachedMetadata | null): string[] {
	if (!cache) return [];
	const recorded = [...(cache.links ?? []), ...(cache.embeds ?? []), ...(cache.frontmatterLinks ?? [])].map((l) => l.link);
	// Plugins like banners and covers store a plain path such as "images/cover.png" in frontmatter.
	const plain = frontmatterStrings(cache.frontmatter).map((s) => WHOLE_WIKILINK.exec(s.trim())?.[1] ?? s);
	return [...recorded, ...plain].map(cleanLinkpath).filter((p) => p !== '');
}

interface CanvasNode {
	type?: string;
	file?: string;
	text?: string;
	background?: string;
}

// Canvas paths in raw JSON: matches "file":"a.png" and "background": "b.jpg", rejects "text":"c".
// https://regex101.com/?regex=%22(%3F%3Afile%7Cbackground)%22%5Cs*%3A%5Cs*%22((%3F%3A%5B%5E%22%5C%5C%5D%7C%5C%5C.)*)%22&testString=%22file%22%3A%22a.png%22%20%22background%22%3A%20%22b.jpg%22%20%22text%22%3A%22c%22
const CANVAS_PATH_FIELD = /"(?:file|background)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;

/** Paths a canvas links to: file cards, group backgrounds and links inside text cards. Null if the JSON is broken. */
export function canvasTargets(json: string): string[] | null {
	let nodes: CanvasNode[];
	try {
		const parsed = JSON.parse(json) as { nodes?: CanvasNode[] };
		nodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
	} catch {
		return null;
	}
	return nodes.flatMap((node) => {
		const direct = [node.file, node.background].filter((p): p is string => typeof p === 'string');
		const inText = typeof node.text === 'string' ? linkTargetsInText(node.text) : [];
		return [...direct.map(cleanLinkpath), ...inText];
	});
}

// JSON string escapes: matches the backslash-quote in `a\"b` so it becomes a plain quote, rejects "ab".
// https://regex101.com/?regex=%5C%5C(.)&testString=a%5C%22b
const JSON_ESCAPE = /\\(.)/g;

/** For a canvas whose JSON is broken: every path-looking field and link in its raw text. */
export function canvasTargetsFallback(raw: string): string[] {
	const fields = [...raw.matchAll(CANVAS_PATH_FIELD)].map((m) => cleanLinkpath(m[1].replace(JSON_ESCAPE, '$1')));
	return [...fields, ...linkTargetsInText(raw)].filter((p) => p !== '');
}

export interface Usage {
	/** For each file that a note or canvas links to or embeds, how many notes and canvases do. */
	referenced: Map<string, number>;
	unreadableCanvases: string[];
	/** The lowercased raw text of every note and canvas, for finding file names that plugins turn into links. */
	mentions: string;
}

/**
 * Read every note and canvas: Obsidian's link index, plus the raw text, which also covers HTML tags,
 * links inside code blocks and Excalidraw drawings' embedded-files lists. With `useCache` off, only the raw text is read,
 * for checks right after the plugin has edited notes and before Obsidian has re-indexed them.
 */
export async function collectUsage(app: App, ignorePaths: ReadonlySet<string> = new Set(), useCache = true): Promise<Usage> {
	const referenced = new Map<string, number>();
	const unreadableCanvases: string[] = [];
	const add = (targets: string[], source: string) =>
		new Set(targets.map((t) => resolveLink(app, t, source)).filter((p): p is string => p !== null)).forEach((path) =>
			referenced.set(path, (referenced.get(path) ?? 0) + 1),
		);

	const texts = await Promise.all(
		app.vault.getFiles().map(async (file) => {
			const ext = file.extension.toLowerCase();
			if (ignorePaths.has(file.path)) return '';
			if (TEXT_EXTENSIONS.has(ext)) {
				const raw = await app.vault.cachedRead(file);
				const cached = ext === 'md' && useCache ? cachedTargets(app.metadataCache.getFileCache(file)) : [];
				add([...cached, ...linkTargetsInText(raw)], file.path);
				return raw;
			}
			if (ext === 'canvas') {
				const raw = await app.vault.cachedRead(file);
				const targets = canvasTargets(raw);
				if (targets === null) unreadableCanvases.push(file.path);
				add(targets ?? canvasTargetsFallback(raw), file.path);
				return raw;
			}
			return '';
		}),
	);
	unreadableCanvases.sort();
	return { referenced, unreadableCanvases, mentions: texts.join('\n').toLowerCase() };
}

// Regex special characters, for building a pattern from a file name: matches "." and "(" in "a (1).png", rejects "a".
// https://regex101.com/?regex=%5B.*%2B%3F%5E%24%7B%7D()%7C%5B%5C%5D%5C%5C%5D&testString=a%20(1).png
const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

/**
 * Whether a file's name, as written or URL-encoded, appears anywhere in the vault's notes, not as the end of a longer
 * name: "a.png" counts in "show a.png" but not in "data.png".
 */
export function isMentioned(file: TFile, mentions: string): boolean {
	const name = (file.path.split('/').pop() ?? file.path).toLowerCase();
	return [name, encodeURI(name).toLowerCase()].some((n) =>
		// The name after the start of the text or a character that is not a letter or digit. For "a.png": matches "see a.png", rejects "data.png".
		// https://regex101.com/?regex=(%3F%3A%5E%7C%5B%5E%5Cp%7BL%7D%5Cp%7BN%7D%5D)a%5C.png&flags=u&testString=see%20a.png%20data.png
		new RegExp(`(?:^|[^\\p{L}\\p{N}])${n.replace(REGEX_SPECIAL, '\\$&')}`, 'u').test(mentions),
	);
}

export type UseState = 'linked' | 'named' | 'unused';

export function useState(file: TFile, usage: Usage, countNameMentions: boolean): UseState {
	if (usage.referenced.has(file.path)) return 'linked';
	if (countNameMentions && isMentioned(file, usage.mentions)) return 'named';
	return 'unused';
}

/** Attachments outside the excluded and archive folders, linked or not. */
export function attachmentsToScan(app: App, options: Pick<ScanOptions, 'excludeFolders' | 'archiveFolder'>): TFile[] {
	const prefixes = scanPrefixes(options);
	return app.vault.getFiles().filter((f) => isAttachment(f) && !isExcluded(f.path, prefixes));
}

export const DEFAULT_REPORT_PATH = 'Unused attachments report.md';

/** The report setting as a note path, with ".md" added when it is missing. */
export function reportNotePath(setting: string): string {
	const path = normalizePath(setting.trim() || DEFAULT_REPORT_PATH);
	return path.toLowerCase().endsWith('.md') ? path : `${path}.md`;
}

const bySizeThenPath = (a: UnusedAttachment, b: UnusedAttachment) => b.size - a.size || a.path.localeCompare(b.path);

/** Attachments that no note or canvas links to, largest first. */
export async function findUnusedAttachments(app: App, options: ScanOptions): Promise<ScanResult> {
	const attachments = attachmentsToScan(app, options);
	const usage = await collectUsage(app, new Set([reportNotePath(options.reportPath)]));
	const states = attachments.map((f) => ({ file: f, state: useState(f, usage, options.countNameMentions) }));
	const unused = states
		.filter((s) => s.state === 'unused')
		.map((s) => ({ path: s.file.path, size: s.file.stat.size }))
		.sort(bySizeThenPath);
	const keptByName = states.filter((s) => s.state === 'named').map((s) => s.file.path).sort();
	return { unused, attachmentCount: attachments.length, unreadableCanvases: usage.unreadableCanvases, keptByName };
}

const UNITS = ['B', 'KB', 'MB', 'GB'];
const BYTES_PER_UNIT = 1024;

export function formatSize(bytes: number): string {
	const unit = bytes < BYTES_PER_UNIT ? 0 : Math.min(UNITS.length - 1, Math.floor(Math.log(bytes) / Math.log(BYTES_PER_UNIT)));
	return unit === 0 ? `${bytes} B` : `${(bytes / BYTES_PER_UNIT ** unit).toFixed(1)} ${UNITS[unit]}`;
}

export const totalSize = (items: readonly UnusedAttachment[]) => items.reduce((sum, i) => sum + i.size, 0);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Table cell pipes: matches the "|" in "a|b.png", which would split the table cell; rejects "ab.png".
// https://regex101.com/?regex=%5C%7C&testString=a%7Cb.png
const PIPE = /\|/g;

/**
 * The dry-run report, as a note. Paths are written as code, never as links,
 * so the report itself does not make the attachments count as used.
 */
export function buildReport(result: ScanResult, date: Date): string {
	const { unused } = result;
	const lines = [
		'# Unused attachments',
		'',
		`Scanned ${date.toLocaleString()}. Nothing was moved or deleted.`,
		'',
		`${plural(unused.length, 'unused attachment')} out of ${result.attachmentCount}, taking up ${formatSize(totalSize(unused))}.`,
	];
	if (result.keptByName.length > 0) {
		lines.push('', 'These have no link, but their file name appears in a note, so they were kept. A plugin such as Dataview may build links to them:');
		lines.push(...result.keptByName.map((p) => `- \`${p}\``));
	}
	if (result.unreadableCanvases.length > 0) {
		lines.push('', `These canvas files could not be read cleanly, so paths in their raw text were counted as used:`);
		lines.push(...result.unreadableCanvases.map((p) => `- \`${p}\``));
	}
	if (unused.length > 0) {
		lines.push('', '| File | Size |', '| --- | --- |');
		lines.push(...unused.map((u) => `| \`${u.path.replace(PIPE, '\\|')}\` | ${formatSize(u.size)} |`));
	}
	return lines.join('\n') + '\n';
}
