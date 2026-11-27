import { normalizePath, Notice, Plugin, TFile } from 'obsidian';
import { DuplicatesModal } from './duplicates-modal';
import { DuplicateGroup, DuplicateUndoLog, findDuplicates, mergeDuplicates, undoDuplicateMerge } from './duplicates';
import { ReviewModal } from './review-modal';
import { AttachmentSweeperSettings, AttachmentSweeperSettingTab, DEFAULT_SETTINGS } from './settings';
import { buildReport, findUnusedAttachments, reportNotePath, ScanResult, UnusedAttachment } from './scan';
import { removeUnused } from './trash';

const UNDO_FILE = 'last-duplicate-merge.json';
/** How long a result notice stays up, in milliseconds. */
const RESULT_NOTICE_MS = 10000;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export default class AttachmentSweeperPlugin extends Plugin {
	settings: AttachmentSweeperSettings = DEFAULT_SETTINGS;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.addCommand({
			id: 'find-unused-attachments',
			name: 'Find unused attachments',
			callback: () => void this.review(),
		});

		this.addCommand({
			id: 'write-dry-run-report',
			name: 'Write unused attachments report (dry run)',
			callback: () => void this.writeReport(),
		});

		this.addCommand({
			id: 'find-duplicate-attachments',
			name: 'Find duplicate attachments',
			callback: () => void this.duplicates(),
		});

		this.addCommand({
			id: 'undo-last-duplicate-merge',
			name: 'Undo last duplicate merge',
			callback: () => void this.undoMerge(),
		});

		this.addRibbonIcon('paperclip', 'Find unused attachments', () => void this.review());
		this.addSettingTab(new AttachmentSweeperSettingTab(this.app, this));
	}

	async loadSettings(): Promise<void> {
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<AttachmentSweeperSettings> | null) };
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	private get undoPath(): string {
		return normalizePath(`${this.app.vault.configDir}/plugins/${this.manifest.id}/${UNDO_FILE}`);
	}

	private async working<T>(message: string, run: () => Promise<T>): Promise<T> {
		const notice = new Notice(message, 0);
		try {
			return await run();
		} finally {
			notice.hide();
		}
	}

	private scan(): Promise<ScanResult> {
		return this.working('Scanning attachments…', () => findUnusedAttachments(this.app, this.settings));
	}

	private async review(): Promise<void> {
		const result = await this.scan();
		const { removeMode, archiveFolder } = this.settings;
		new ReviewModal(this.app, result, removeMode, archiveFolder, (items) => this.remove(items)).open();
	}

	private async remove(items: UnusedAttachment[]): Promise<void> {
		const mode = this.settings.removeMode;
		const result = await removeUnused(this.app, items, this.settings, mode);
		const where = mode === 'archive' ? `"${this.settings.archiveFolder}"` : 'trash';
		const parts = [`Moved ${plural(result.removed.length, 'file')} to ${where}.`];
		if (result.nowLinked.length > 0) parts.push(`${plural(result.nowLinked.length, 'file')} got a link since the scan and were kept.`);
		if (result.missing.length > 0) parts.push(`${plural(result.missing.length, 'file')} had already moved or been deleted.`);
		if (result.failed.length > 0) parts.push(`${plural(result.failed.length, 'file')} could not be moved: ${result.failed.join(', ')}.`);
		new Notice(parts.join(' '), RESULT_NOTICE_MS);
	}

	private async writeReport(): Promise<void> {
		const path = reportNotePath(this.settings.reportPath);
		const result = await this.scan();
		const text = buildReport(result, new Date());
		const existing = this.app.vault.getAbstractFileByPath(path);
		try {
			const file = existing instanceof TFile ? existing : await this.app.vault.create(path, text);
			if (existing instanceof TFile) await this.app.vault.modify(existing, text);
			await this.app.workspace.getLeaf(true).openFile(file);
		} catch (error) {
			new Notice(`Could not write the report to ${path}: ${error instanceof Error ? error.message : String(error)}`, RESULT_NOTICE_MS);
		}
	}

	private async duplicates(): Promise<void> {
		const groups = await this.working('Looking for identical files…', () => findDuplicates(this.app, this.settings));
		new DuplicatesModal(this.app, groups, this.settings.archiveFolder, (selected) => this.merge(selected)).open();
	}

	private async merge(selected: Pick<DuplicateGroup, 'files' | 'keep'>[]): Promise<void> {
		const result = await this.working('Merging duplicates…', () => mergeDuplicates(this.app, selected, this.settings));
		const changed = result.log.entries.length > 0 || result.log.moves.length > 0;
		if (changed) await this.app.vault.adapter.write(this.undoPath, JSON.stringify(result.log));
		const parts = [
			`Pointed links in ${plural(result.changedFiles, 'note')} at the kept copies and moved ${plural(result.archived.length, 'file')} to "${this.settings.archiveFolder}".`,
		];
		if (result.stillUsed.length > 0) {
			parts.push(`Kept ${plural(result.stillUsed.length, 'file')} that something still refers to, such as a plugin: ${result.stillUsed.join(', ')}.`);
		}
		if (result.skippedCanvases.length > 0) parts.push(`Could not read ${result.skippedCanvases.join(', ')}, so links there were not changed.`);
		if (changed) parts.push('Run "Undo last duplicate merge" to put everything back.');
		new Notice(parts.join(' '), RESULT_NOTICE_MS);
	}

	private async undoMerge(): Promise<void> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(this.undoPath))) {
			new Notice('There is no duplicate merge to undo.');
			return;
		}
		const log = JSON.parse(await adapter.read(this.undoPath)) as DuplicateUndoLog;
		const result = await undoDuplicateMerge(this.app, log);
		await adapter.remove(this.undoPath);
		const left =
			result.leftAlone.length > 0 ? ` ${plural(result.leftAlone.length, 'file')} changed since the merge and were left as they are: ${result.leftAlone.join(', ')}.` : '';
		new Notice(`Moved ${plural(result.movedBack, 'file')} back and restored ${plural(result.restoredFiles, 'note')}.${left}`, RESULT_NOTICE_MS);
	}
}
