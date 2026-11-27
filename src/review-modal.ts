import { App, Modal, Setting } from 'obsidian';
import { formatSize, ScanResult, totalSize, UnusedAttachment } from './scan';
import { RemoveMode } from './trash';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Lists every unused attachment with its size. Nothing is selected and nothing moves until the user confirms. */
export class ReviewModal extends Modal {
	private selected = new Set<string>();

	constructor(
		app: App,
		private readonly result: ScanResult,
		private readonly mode: RemoveMode,
		private readonly archiveFolder: string,
		private readonly onRemove: (items: UnusedAttachment[]) => Promise<void>,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText('Unused attachments');
		this.modalEl.addClass('attachment-sweeper-modal');
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private get chosen(): UnusedAttachment[] {
		return this.result.unused.filter((u) => this.selected.has(u.path));
	}

	private render(): void {
		const { contentEl } = this;
		const { unused, attachmentCount, unreadableCanvases, keptByName } = this.result;
		contentEl.empty();

		const namedNote =
			keptByName.length > 0
				? `${plural(keptByName.length, 'file')} with no link ${keptByName.length === 1 ? 'was' : 'were'} kept because the name appears in a note. The dry-run report lists them.`
				: '';

		if (unused.length === 0) {
			contentEl.createEl('p', { text: `All ${plural(attachmentCount, 'attachment')} are used by a note or canvas.` });
			if (namedNote !== '') contentEl.createEl('p', { text: namedNote, cls: 'setting-item-description' });
			return;
		}

		const chosen = this.chosen;
		new Setting(contentEl)
			.setName(`${plural(unused.length, 'unused attachment')}, ${formatSize(totalSize(unused))} in all`)
			.setDesc(
				chosen.length === 0
					? 'Select the files you want to remove.'
					: `${plural(chosen.length, 'file')} selected, ${formatSize(totalSize(chosen))}.`,
			)
			.addButton((btn) => btn.setButtonText('Select all').onClick(() => this.setAll(true)))
			.addButton((btn) => btn.setButtonText('Select none').onClick(() => this.setAll(false)))
			.addButton((btn) =>
				btn
					.setButtonText(`Move ${plural(chosen.length, 'file')} to ${this.mode === 'archive' ? 'archive' : 'trash'}`)
					.setWarning()
					.setDisabled(chosen.length === 0)
					.onClick(() => new ConfirmRemoveModal(this.app, chosen, this.mode, this.archiveFolder, () => this.confirmed(chosen)).open()),
			);

		if (namedNote !== '') contentEl.createEl('p', { text: namedNote, cls: 'setting-item-description' });

		if (unreadableCanvases.length > 0) {
			contentEl.createEl('p', {
				text: `${plural(unreadableCanvases.length, 'canvas file')} could not be read cleanly, so every path found in their text was counted as used.`,
				cls: 'setting-item-description',
			});
		}

		const list = contentEl.createDiv({ cls: 'attachment-sweeper-list' });
		unused.forEach((item) =>
			new Setting(list)
				.setName(item.path)
				.setDesc(formatSize(item.size))
				.addToggle((toggle) =>
					toggle
						.setTooltip('Select this file')
						.setValue(this.selected.has(item.path))
						.onChange((value) => {
							if (value) this.selected.add(item.path);
							else this.selected.delete(item.path);
							this.render();
						}),
				),
		);
	}

	private setAll(value: boolean): void {
		this.selected = new Set(value ? this.result.unused.map((u) => u.path) : []);
		this.render();
	}

	private async confirmed(chosen: UnusedAttachment[]): Promise<void> {
		this.close();
		await this.onRemove(chosen);
	}
}

/** The last check before anything moves. */
export class ConfirmRemoveModal extends Modal {
	constructor(
		app: App,
		private readonly items: readonly UnusedAttachment[],
		private readonly mode: RemoveMode,
		private readonly archiveFolder: string,
		private readonly onConfirm: () => Promise<void>,
	) {
		super(app);
	}

	onOpen(): void {
		const archive = this.mode === 'archive';
		this.titleEl.setText(`Move ${plural(this.items.length, 'file')} to ${archive ? 'the archive folder' : 'trash'}?`);
		this.contentEl.createEl('p', {
			text: archive
				? `${formatSize(totalSize(this.items))} in all. They move into "${this.archiveFolder}", keeping their folders, so you can move them back.`
				: `${formatSize(totalSize(this.items))} in all. Files go where your "Deleted files" option in Files and links sends them, so you can restore them from there.`,
		});
		new Setting(this.contentEl)
			.addButton((btn) => btn.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((btn) =>
				btn
					.setButtonText(archive ? 'Move to archive' : 'Move to trash')
					.setWarning()
					.onClick(async () => {
						btn.setDisabled(true);
						this.close();
						await this.onConfirm();
					}),
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
