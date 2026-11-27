import type { App } from 'obsidian';
import type { ScanOptions } from '../../src/scan';
import { TFile } from './obsidian-stub';

// Frontmatter block written as one JSON line: matches "---\n{...}\n---\n" at the start of a note, rejects a note without one.
// https://regex101.com/?regex=%5E---%5Cn(.*)%5Cn---%5Cn&testString=---%0A%7B%22a%22%3A1%7D%0A---%0Abody
const FRONTMATTER = /^---\n(.*)\n---\n/;
// Wikilinks and embeds for the fake link index: matches "[[a.png|x]]" and "![[b]]", rejects "[a](b)".
// https://regex101.com/?regex=(!%3F)%5C%5B%5C%5B(%5B%5E%5C%5D%7C%23%5D%2B)&testString=%5B%5Ba.png%7Cx%5D%5D%20!%5B%5Bb%5D%5D
const WIKI = /(!?)\[\[([^\]|#]+)/g;
// Markdown links for the fake link index: matches "](a.png)" and "](<b c.png>)", rejects "[[a]]".
// https://regex101.com/?regex=(!%3F)%5C%5B%5B%5E%5C%5D%5D*%5C%5D%5C(%3C%3F(%5B%5E)%3E%5D%2B)&testString=!%5Bx%5D(a.png)%20%5By%5D(%3Cb%20c.png%3E)
const MD = /(!?)\[[^\]]*\]\(<?([^)>]+)/g;
// Frontmatter wikilink values: matches "[[cover.png]]", rejects "cover.png".
// https://regex101.com/?regex=%5E%5C%5B%5C%5B(.%2B)%5C%5D%5C%5D%24&testString=%5B%5Bcover.png%5D%5D
const FM_WIKI = /^\[\[(.+)\]\]$/;

/**
 * A tiny in-memory vault. The fake link index records wikilinks and markdown links the way Obsidian does,
 * and leaves HTML attributes and plain frontmatter paths out, as Obsidian does.
 */
export function fakeVault(contents: Record<string, string>, sizes: Record<string, number> = {}) {
	const files = new Map(Object.keys(contents).map((path) => [path, new TFile(path, { size: sizes[path] ?? contents[path].length })]));
	const folders = new Set<string>();
	const trashed: string[] = [];
	const setText = (file: TFile, text: string) => {
		contents[file.path] = text;
		file.stat.size = text.length;
	};

	const firstDest = (linkpath: string): TFile | null => {
		const exact = files.get(linkpath) ?? files.get(`${linkpath}.md`);
		if (exact) return exact;
		// Like Obsidian: a bare name matches anywhere, a path matches by its end, and ".." is not understood.
		if (linkpath.includes('/')) return [...files.values()].find((f) => f.path.endsWith(`/${linkpath}`)) ?? null;
		return [...files.values()].find((f) => f.path.split('/').pop() === linkpath || f.basename === linkpath) ?? null;
	};

	const cacheOf = (file: TFile) => {
		const text = contents[file.path] ?? '';
		const fm = FRONTMATTER.exec(text);
		const frontmatter = fm ? (JSON.parse(fm[1]) as Record<string, unknown>) : undefined;
		const body = fm ? text.slice(fm[0].length) : text;
		const found = [...body.matchAll(WIKI), ...body.matchAll(MD)];
		const frontmatterLinks = Object.entries(frontmatter ?? {}).flatMap(([key, v]) => {
			const m = typeof v === 'string' ? FM_WIKI.exec(v) : null;
			return m ? [{ key, link: m[1] }] : [];
		});
		return {
			links: found.filter((m) => m[1] === '').map((m) => ({ link: m[2] })),
			embeds: found.filter((m) => m[1] === '!').map((m) => ({ link: m[2] })),
			frontmatterLinks,
			frontmatter,
		};
	};

	const app = {
		vault: {
			getFiles: () => [...files.values()],
			getAbstractFileByPath: (path: string) => files.get(path) ?? (folders.has(path) ? { path } : null),
			cachedRead: async (file: TFile) => contents[file.path] ?? '',
			read: async (file: TFile) => contents[file.path] ?? '',
			readBinary: async (file: TFile) => new TextEncoder().encode(contents[file.path] ?? '').buffer,
			modify: async (file: TFile, text: string) => setText(file, text),
			process: async (file: TFile, fn: (data: string) => string) => {
				setText(file, fn(contents[file.path] ?? ''));
				return contents[file.path];
			},
			createFolder: async (path: string) => {
				folders.add(path);
			},
		},
		metadataCache: {
			getFileCache: (file: TFile) => cacheOf(file),
			getFirstLinkpathDest: (linkpath: string) => firstDest(linkpath),
			fileToLinktext: (file: TFile) => {
				const name = file.path.split('/').pop() ?? file.path;
				return [...files.values()].filter((f) => f.path.split('/').pop() === name).length === 1 ? name : file.path;
			},
		},
		fileManager: {
			trashFile: async (file: TFile) => {
				if (file.path.includes('locked')) throw new Error('locked');
				files.delete(file.path);
				trashed.push(file.path);
			},
			renameFile: async (file: TFile, to: string) => {
				if (file.path.includes('locked')) throw new Error('locked');
				const parent = to.split('/').slice(0, -1).join('/');
				if (parent !== '' && !folders.has(parent)) throw new Error(`no folder ${parent}`);
				const text = contents[file.path];
				delete contents[file.path];
				files.delete(file.path);
				contents[to] = text;
				files.set(to, new TFile(to, file.stat));
			},
			processFrontMatter: async (file: TFile, fn: (fm: Record<string, unknown>) => void) => {
				const text = contents[file.path] ?? '';
				const match = FRONTMATTER.exec(text);
				const fm = match ? (JSON.parse(match[1]) as Record<string, unknown>) : {};
				fn(fm);
				setText(file, `---\n${JSON.stringify(fm)}\n---\n${match ? text.slice(match[0].length) : text}`);
			},
		},
	};
	return { app: app as unknown as App, contents, files, folders, trashed };
}


export const OPTIONS: ScanOptions = {
	excludeFolders: '',
	archiveFolder: 'Archive/Unused attachments',
	countNameMentions: true,
	reportPath: 'Unused attachments report.md',
};
