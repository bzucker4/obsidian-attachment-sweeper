import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeVault, OPTIONS } from './setup/fake-vault';
import { findDuplicates, mergeDuplicates, rewriteLinks, undoDuplicateMerge } from '../src/duplicates';

const SAME = 'identical bytes';

test('findDuplicates groups identical files and keeps the most linked copy by default', async () => {
	const { app } = fakeVault({
		'Note.md': '![[photo copy.png]] ![[photo copy.png]] ![[img/photo.png]]',
		'Other.md': '[[photo copy.png]]',
		'img/photo.png': SAME,
		'photo copy.png': SAME,
		'other/photo (1).png': SAME,
		'same-size.png': 'identical bytez',
		'empty1.txt': '',
		'empty2.txt': '',
	});
	const groups = await findDuplicates(app, OPTIONS);
	assert.equal(groups.length, 1);
	assert.equal(groups[0].keep, 'photo copy.png');
	assert.deepEqual(groups[0].files.map((f) => [f.path, f.links]), [
		['photo copy.png', 2],
		['img/photo.png', 1],
		['other/photo (1).png', 0],
	]);
});

test('rewriteLinks keeps aliases, sizes, headings and the link style', () => {
	const { app } = fakeVault({ 'keep/report.pdf': SAME, 'old/report copy.pdf': SAME, 'n.md': '' });
	const moves = new Map([['old/report copy.pdf', 'keep/report.pdf']]);
	const text = '[[report copy.pdf#page=2|the report]] ![[old/report copy.pdf|300]] [r](old/report%20copy.pdf#page=3) [s](<old/report copy.pdf>) <embed src="old/report copy.pdf"> [[unrelated.pdf]]';
	const result = rewriteLinks(app, text, 'n.md', moves);
	assert.equal(result.count, 5);
	assert.equal(
		result.text,
		'[[report.pdf#page=2|the report]] ![[report.pdf|300]] [r](report.pdf#page=3) [s](<report.pdf>) <embed src="report.pdf"> [[unrelated.pdf]]',
	);
});

test('mergeDuplicates points every link at the kept copy, archives the others, and undo puts it all back', async () => {
	const notes: Record<string, string> = {
		'A.md': 'Embed ![[b.png|200]] and [link](<c copy.png>)',
		'B.md': '---\n{"cover":"c copy.png","banner":"[[b.png]]"}\n---\n<img src="b.png">',
		'Board.canvas': JSON.stringify({ nodes: [{ id: '1', type: 'file', file: 'b.png' }, { id: '2', type: 'text', text: '![[c copy.png]]' }] }),
		'a.png': SAME,
		'b.png': SAME,
		'c copy.png': SAME,
	};
	const { app, contents } = fakeVault({ ...notes });
	const result = await mergeDuplicates(app, [{ keep: 'a.png', files: [{ path: 'a.png', links: 0 }, { path: 'b.png', links: 3 }, { path: 'c copy.png', links: 2 }] }], OPTIONS);

	assert.equal(contents['A.md'], 'Embed ![[a.png|200]] and [link](<a.png>)');
	assert.equal(contents['B.md'], '---\n{"cover":"a.png","banner":"[[a.png]]"}\n---\n<img src="a.png">');
	const canvas = JSON.parse(contents['Board.canvas']) as { nodes: { file?: string; text?: string }[] };
	assert.equal(canvas.nodes[0].file, 'a.png');
	assert.equal(canvas.nodes[1].text, '![[a.png]]');
	assert.deepEqual(result.archived.sort(), ['b.png', 'c copy.png']);
	assert.ok('Archive/Unused attachments/b.png' in contents);
	assert.ok(!('b.png' in contents));
	assert.equal(result.changedFiles, 3);

	const undo = await undoDuplicateMerge(app, JSON.parse(JSON.stringify(result.log)) as typeof result.log);
	assert.deepEqual(undo, { restoredFiles: 3, movedBack: 2, leftAlone: [] });
	assert.deepEqual(
		Object.fromEntries(Object.entries(contents).sort()),
		Object.fromEntries(Object.entries(notes).sort()),
		'the vault is exactly as it was',
	);
});

test('a copy that only a plugin refers to by name is kept, and links Obsidian sees still move', async () => {
	const { app, contents } = fakeVault({
		'Dv.md': '```dataviewjs\ndv.el("img", "", { attr: { src: "b.png" } })\n```',
		'Plain.md': '![[b.png]]',
		'a.png': SAME,
		'b.png': SAME,
	});
	const result = await mergeDuplicates(app, [{ keep: 'a.png', files: [{ path: 'a.png', links: 0 }, { path: 'b.png', links: 2 }] }], OPTIONS);
	assert.equal(contents['Plain.md'], '![[a.png]]');
	assert.deepEqual(result.stillUsed, ['b.png']);
	assert.ok('b.png' in contents, 'the copy the plugin still names stays in place');
});

test('undo leaves alone a note edited after the merge, and a copy whose old place is taken', async () => {
	const { app, contents } = fakeVault({ 'A.md': '![[b.png]]', 'a.png': SAME, 'b.png': SAME });
	const result = await mergeDuplicates(app, [{ keep: 'a.png', files: [{ path: 'a.png', links: 0 }, { path: 'b.png', links: 1 }] }], OPTIONS);
	contents['A.md'] = '![[a.png]] and a new line';
	const undo = await undoDuplicateMerge(app, result.log);
	assert.deepEqual(undo.leftAlone, ['A.md']);
	assert.equal(undo.movedBack, 1);
	assert.equal(contents['A.md'], '![[a.png]] and a new line');
});

test('a broken canvas is reported and left unchanged', async () => {
	const { app, contents } = fakeVault({ 'Bad.canvas': '{"nodes":[{"file":"b.png"}', 'a.png': SAME, 'b.png': SAME });
	const result = await mergeDuplicates(app, [{ keep: 'a.png', files: [{ path: 'a.png', links: 0 }, { path: 'b.png', links: 0 }] }], OPTIONS);
	assert.deepEqual(result.skippedCanvases, ['Bad.canvas']);
	assert.equal(contents['Bad.canvas'], '{"nodes":[{"file":"b.png"}');
	assert.deepEqual(result.stillUsed, ['b.png'], 'the broken canvas still names the copy, so it stays');
});
