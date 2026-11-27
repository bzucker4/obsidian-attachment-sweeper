import { App, Modal, Setting } from 'obsidian';
import { DuplicateGroup } from './duplicates';
import { formatSize } from './scan';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const copies = (n: number, prefix = '') => `${n} ${prefix}${n === 1 ? 'copy' : 'copies'}`;

interface GroupChoice {
	group: DuplicateGroup;
	include: boolean;
	keep: string;
}

/** Lists each set of identical files. Nothing changes until the user picks groups, confirms and presses Merge. */
export class DuplicatesModal extends Modal {
	private choices: GroupChoice[];

	constructor(
		app: App,
		groups: readonly DuplicateGroup[],
		private readonly archiveFolder: string,
		private readonly onMerge: (selected: Pick<DuplicateGroup, 'files' | 'keep'>[]) => Promise<void>,
	) {
		super(app);
		this.choices = groups.map((group) => ({ group, include: false, keep: group.keep }));
	}

	onOpen(): void {
		this.titleEl.setText('Duplicate attachments');
		this.modalEl.addClass('attachment-sweeper-modal');
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();

		if (this.choices.length === 0) {
			contentEl.createEl('p', { text: 'No duplicate attachments found.' });
			return;
		}

		const selected = this.choices.filter((c) => c.include);
		const extra = (c: GroupChoice) => c.group.files.length - 1;
		const saved = selected.reduce((sum, c) => sum + c.group.size * extra(c), 0);
		const total = this.choices.reduce((sum, c) => sum + c.group.size * extra(c), 0);

		new Setting(contentEl)
			.setName(`${plural(this.choices.length, 'set')} of identical files, ${formatSize(total)} in extra copies`)
			.setDesc(
				selected.length === 0
					? 'Turn on the sets you want to merge, and pick the copy to keep.'
					: `Merging ${plural(selected.length, 'set')} frees ${formatSize(saved)}. Links move to the kept copy and the others go to the archive folder. You can undo it.`,
			)
			.addButton((btn) =>
				btn
					.setButtonText(`Merge ${plural(selected.length, 'set')}`)
					.setWarning()
					.setDisabled(selected.length === 0)
					.onClick(() =>
						new ConfirmMergeModal(this.app, selected.length, selected.reduce((n, c) => n + extra(c), 0), this.archiveFolder, async () => {
							this.close();
							await this.onMerge(selected.map((c) => ({ files: c.group.files, keep: c.keep })));
						}).open(),
					),
			);

		const list = contentEl.createDiv({ cls: 'attachment-sweeper-list' });
		this.choices.forEach((choice, index) => this.renderGroup(list, choice, index));
	}

	private update(index: number, change: Partial<GroupChoice>): void {
		this.choices = this.choices.map((c, i) => (i === index ? { ...c, ...change } : c));
		this.render();
	}

	private renderGroup(parent: HTMLElement, choice: GroupChoice, index: number): void {
		const { group } = choice;
		const row = new Setting(parent).setName(`${copies(group.files.length)} of ${formatSize(group.size)}`);
		row.descEl.empty();
		group.files.forEach((f) =>
			row.descEl.createDiv({ text: `${f.path === choice.keep ? 'Keep: ' : 'Merge: '}${f.path} (linked from ${plural(f.links, 'note')})` }),
		);
		row.addDropdown((dropdown) => {
			group.files.forEach((f) => dropdown.addOption(f.path, f.path));
			dropdown.setValue(choice.keep).onChange((value) => this.update(index, { keep: value }));
		});
		row.addToggle((toggle) =>
			toggle
				.setTooltip('Merge this set')
				.setValue(choice.include)
				.onChange((value) => this.update(index, { include: value })),
		);
	}
}

class ConfirmMergeModal extends Modal {
	constructor(
		app: App,
		private readonly sets: number,
		private readonly copies: number,
		private readonly archiveFolder: string,
		private readonly onConfirm: () => Promise<void>,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(`Merge ${plural(this.sets, 'set')} of duplicates?`);
		this.contentEl.createEl('p', {
			text: `Every link to the other copies will point at the kept copy, and ${copies(this.copies, 'extra ')} will move into "${this.archiveFolder}". Run "Undo last duplicate merge" to put everything back.`,
		});
		new Setting(this.contentEl)
			.addButton((btn) => btn.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((btn) =>
				btn
					.setButtonText('Merge')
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
