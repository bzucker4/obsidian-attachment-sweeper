import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeVault, OPTIONS } from './setup/fake-vault';
import { findUnusedAttachments } from '../src/scan';
import { freePath, removeUnused } from '../src/trash';

test('archive mode moves files into the archive folder, keeping their folders', async () => {
	const { app, contents, trashed } = fakeVault({ 'images/a.png': 'a', 'b.pdf': 'b', 'Note.md': 'no links' });
	const { unused } = await findUnusedAttachments(app, OPTIONS);
	const result = await removeUnused(app, unused, OPTIONS, 'archive');
	assert.deepEqual(result.removed.sort(), ['b.pdf', 'images/a.png']);
	assert.deepEqual(trashed, [], 'nothing goes to trash in archive mode');
	assert.ok('Archive/Unused attachments/images/a.png' in contents);
	assert.ok('Archive/Unused attachments/b.pdf' in contents);
	assert.ok(!('images/a.png' in contents));
});

test('archiving never overwrites a file already in the archive', async () => {
	const { app, contents } = fakeVault({ 'a.png': 'new', 'Archive/Unused attachments/a.png': 'old' });
	await removeUnused(app, [{ path: 'a.png', size: 3 }], OPTIONS, 'archive');
	assert.equal(contents['Archive/Unused attachments/a.png'], 'old');
	assert.equal(contents['Archive/Unused attachments/a 1.png'], 'new');
});

test('freePath numbers a taken name before its extension', () => {
	const { app } = fakeVault({ 'x/a.png': '', 'x/a 1.png': '', 'x/README': '' });
	assert.equal(freePath(app, 'x/a.png'), 'x/a 2.png');
	assert.equal(freePath(app, 'x/README'), 'x/README 1');
	assert.equal(freePath(app, 'x/b.png'), 'x/b.png');
});

test('a file named in a note since the scan is kept at removal time', async () => {
	const { app, contents } = fakeVault({ 'Note.md': 'nothing', 'a.png': 'a' });
	const { unused } = await findUnusedAttachments(app, OPTIONS);
	contents['Note.md'] = 'dv.el("img", "a.png")';
	const result = await removeUnused(app, unused, OPTIONS, 'trash');
	assert.deepEqual(result.nowLinked, ['a.png']);
	assert.deepEqual(result.removed, []);
});
