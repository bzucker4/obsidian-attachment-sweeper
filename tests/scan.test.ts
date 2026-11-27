import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { App } from 'obsidian';
import { TFile } from './setup/obsidian-stub';
import { fakeVault, OPTIONS } from './setup/fake-vault';
import {
	buildReport,
	canvasTargets,
	canvasTargetsFallback,
	cleanLinkpath,
	findUnusedAttachments,
	formatSize,
	joinRelative,
	linkTargetsInText,
	ScanOptions,
} from '../src/scan';
import { removeUnused } from '../src/trash';

const opts = (change: Partial<ScanOptions> = {}) => ({ ...OPTIONS, ...change });

const unusedPaths = async (app: App, change: Partial<ScanOptions> = {}) => (await findUnusedAttachments(app, opts(change))).unused.map((u) => u.path).sort();

test('cleanLinkpath drops aliases, headings, titles, angle brackets and web links', () => {
	assert.equal(cleanLinkpath('a.png|300'), 'a.png');
	assert.equal(cleanLinkpath('doc.pdf#page=3'), 'doc.pdf');
	assert.equal(cleanLinkpath('<my file.png>'), 'my file.png');
	assert.equal(cleanLinkpath('a.png "A title"'), 'a.png');
	assert.equal(cleanLinkpath('https://example.com/a.png'), '');
	assert.equal(cleanLinkpath('#heading'), '');
});

test('linkTargetsInText finds wikilinks, markdown links and HTML src and href', () => {
	const text = '![[a.png]] [[b.pdf|B]] ![x](c.jpg) [y](<d e.mp3>) <img src="f.gif"> <a href=\'g.pdf\'>g</a> data-src="no.png" ![w](https://x.io/h.png)';
	assert.deepEqual(linkTargetsInText(text).sort(), ['a.png', 'b.pdf', 'c.jpg', 'd e.mp3', 'f.gif', 'g.pdf']);
});

test('joinRelative resolves ./ and ../ against the linking note', () => {
	assert.equal(joinRelative('Notes/Sub/n.md', '../img/a.png'), 'Notes/img/a.png');
	assert.equal(joinRelative('Notes/n.md', './a.png'), 'Notes/a.png');
	assert.equal(joinRelative('n.md', 'img/a.png'), 'img/a.png');
});

test('formatSize uses binary units', () => {
	assert.equal(formatSize(512), '512 B');
	assert.equal(formatSize(2048), '2.0 KB');
	assert.equal(formatSize(5 * 1024 * 1024), '5.0 MB');
});

test('canvasTargets reads file cards, group backgrounds and links in text cards', () => {
	const json = JSON.stringify({
		nodes: [
			{ type: 'file', file: 'img/a.png' },
			{ type: 'group', background: 'img/bg.jpg' },
			{ type: 'text', text: 'See ![[c.pdf]]' },
			{ type: 'link', url: 'https://example.com' },
		],
	});
	assert.deepEqual(canvasTargets(json), ['img/a.png', 'img/bg.jpg', 'c.pdf']);
	assert.equal(canvasTargets('{ broken'), null);
	assert.deepEqual(canvasTargetsFallback('{"nodes":[{"type":"file","file":"img/a.png"}, broken'), ['img/a.png']);
});

test('finds only attachments nothing links to, counting every kind of link', async () => {
	const { app } = fakeVault({
		'Wiki.md': 'An embed ![[used-embed.png]] and a link [[used-link.pdf|the PDF]] and a heading link [[used-heading.pdf#Intro]].',
		'Markdown.md': '![photo](images/used%20encoded.jpg) [x](<images/used spaced.png>) [rel](../used-rel.png)',
		'Sub/Relative.md': '![r](../images/used-relative.png)',
		'Html.md': '<img src="images/used-html.png"> <audio src="used.mp3"></audio>',
		'Front.md': '---\n{"cover":"images/used-cover.png","banner":"[[used-banner.jpg]]","gallery":["images/used-list.png"]}\n---\nbody',
		'Board.canvas': JSON.stringify({ nodes: [{ type: 'file', file: 'images/used-canvas.png' }, { type: 'text', text: '![[used-canvas-text.png]]' }] }),
		'used-embed.png': '',
		'used-link.pdf': '',
		'used-heading.pdf': '',
		'images/used encoded.jpg': '',
		'images/used spaced.png': '',
		'images/used-relative.png': '',
		'images/used-html.png': '',
		'used.mp3': '',
		'images/used-cover.png': '',
		'used-banner.jpg': '',
		'images/used-list.png': '',
		'images/used-canvas.png': '',
		'used-canvas-text.png': '',
		'images/orphan.png': '',
		'old/scan.pdf': '',
		'clip.mp4': '',
	});
	assert.deepEqual(await unusedPaths(app), ['clip.mp4', 'images/orphan.png', 'old/scan.pdf']);
});

test('notes, canvases and bases are never listed as attachments', async () => {
	const { app } = fakeVault({ 'Lonely.md': 'no links', 'Empty.canvas': '{"nodes":[]}', 'Books.base': 'views: []' });
	assert.deepEqual(await unusedPaths(app), []);
});

test('excluded folders hide their attachments, but links from notes inside them still count', async () => {
	const { app } = fakeVault({
		'Templates/T.md': '![[kept-by-template.png]]',
		'Templates/logo.png': '',
		'kept-by-template.png': '',
		'stray.png': '',
	});
	assert.deepEqual(await unusedPaths(app, { excludeFolders: 'Templates' }), ['stray.png']);
	assert.deepEqual(await unusedPaths(app), ['Templates/logo.png', 'stray.png']);
});

test('a broken canvas falls back to the paths in its raw text and is reported', async () => {
	const { app } = fakeVault({ 'Bad.canvas': '{"nodes":[{"type":"file","file":"keep.png"}', 'keep.png': '', 'drop.png': '' });
	const result = await findUnusedAttachments(app, opts());
	assert.deepEqual(result.unused.map((u) => u.path), ['drop.png']);
	assert.deepEqual(result.unreadableCanvases, ['Bad.canvas']);
});

test('results are sorted largest first and the report lists them as code, not links', async () => {
	const { app } = fakeVault({ 'small.png': '', 'big.pdf': '', 'odd|name.png': '' }, { 'small.png': 10, 'big.pdf': 4096, 'odd|name.png': 20 });
	const result = await findUnusedAttachments(app, opts());
	assert.deepEqual(result.unused.map((u) => u.path), ['big.pdf', 'odd|name.png', 'small.png']);
	const report = buildReport(result, new Date('2026-11-27T12:00:00Z'));
	assert.match(report, /3 unused attachments out of 3, taking up 4\.0 KB/);
	assert.match(report, /Nothing was moved or deleted/);
	assert.match(report, /\| `big\.pdf` \| 4\.0 KB \|/);
	assert.match(report, /\| `odd\\\|name\.png` \|/);
	assert.deepEqual(linkTargetsInText(report), [], 'the report must not link to the files it lists');
});

test('the report note does not make listed files count as used', async () => {
	const { app, contents, files } = fakeVault({ 'a.png': '' });
	const report = buildReport(await findUnusedAttachments(app, opts()), new Date());
	contents['Unused attachments report.md'] = report;
	files.set('Unused attachments report.md', new TFile('Unused attachments report.md'));
	assert.deepEqual(await unusedPaths(app), ['a.png']);
});

test('removeUnused trashes only what is still unlinked, and reports the rest', async () => {
	const { app, contents, trashed } = fakeVault({ 'Note.md': 'nothing yet', 'a.png': '', 'b.png': '', 'gone.png': '', 'locked.png': '' });
	const { unused } = await findUnusedAttachments(app, opts());
	contents['Note.md'] = 'Now it links ![[b.png]]';
	const chosen = unused.filter((u) => u.path !== 'gone.png').concat({ path: 'deleted-meanwhile.png', size: 1 });
	const result = await removeUnused(app, chosen, opts(), 'trash');
	assert.deepEqual(result.removed, ['a.png']);
	assert.deepEqual(trashed, ['a.png']);
	assert.deepEqual(result.nowLinked, ['b.png']);
	assert.deepEqual(result.missing, ['deleted-meanwhile.png']);
	assert.deepEqual(result.failed, ['locked.png']);
});

test('removeUnused never touches files that were not selected', async () => {
	const { app, trashed } = fakeVault({ 'a.png': '', 'b.png': '' });
	await removeUnused(app, [{ path: 'a.png', size: 1 }], opts(), 'trash');
	assert.deepEqual(trashed, ['a.png']);
});

test('links in code blocks, Excalidraw drawings and legacy .excalidraw files count, and drawings are never listed', async () => {
	const { app } = fakeVault({
		'Code.md': '```html\n<img src="from-code.png">\n```',
		'Drawing.excalidraw.md': '---\n{"excalidraw-plugin":"parsed"}\n---\n## Embedded Files\n3f2a: [[sketch-image.png]]\n',
		'Old.excalidraw': '{"type":"excalidraw","note":"![[legacy-image.png]]"}',
		'from-code.png': 'a',
		'sketch-image.png': 'b',
		'legacy-image.png': 'c',
		'stray.png': 'd',
	});
	// Name matching off, so only real links can keep these files.
	assert.deepEqual(await unusedPaths(app, { countNameMentions: false }), ['stray.png']);
});

test('a file named in a note, as a plugin like Dataview would build a link, is kept and reported', async () => {
	const notes = {
		'Charts.md': '```dataviewjs\nconst img = "chart.png";\ndv.el("img", "", { attr: { src: app.vault.adapter.getResourcePath("images/" + img) } });\n```\nAlso see my%20photo.jpg and data.png',
		'images/chart.png': 'a',
		'my photo.jpg': 'b',
		'a.png': 'c',
		'data.png': 'd',
	};
	const { app } = fakeVault(notes);
	const result = await findUnusedAttachments(app, opts());
	assert.deepEqual(result.unused.map((u) => u.path), ['a.png'], '"a.png" is not mentioned just because "data.png" is');
	assert.deepEqual(result.keptByName, ['data.png', 'images/chart.png', 'my photo.jpg']);
	assert.match(buildReport(result, new Date()), /their file name appears in a note/);
	assert.deepEqual(await unusedPaths(fakeVault(notes).app, { countNameMentions: false }), ['a.png', 'data.png', 'images/chart.png', 'my photo.jpg']);
});

test('the archive folder is never scanned, so archived files are not listed again', async () => {
	const { app } = fakeVault({ 'Archive/Unused attachments/old.png': 'a', 'new.png': 'b' });
	assert.deepEqual(await unusedPaths(app), ['new.png']);
});
