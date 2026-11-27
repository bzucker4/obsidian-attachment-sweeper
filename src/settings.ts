import { App, PluginSettingTab, Setting } from 'obsidian';
import { DEFAULT_REPORT_PATH, ScanOptions } from './scan';
import { RemoveMode } from './trash';
import type AttachmentSweeperPlugin from './main';

export interface AttachmentSweeperSettings extends ScanOptions {
	/** What happens to the unused files the user picks. */
	removeMode: RemoveMode;
}

export const DEFAULT_SETTINGS: AttachmentSweeperSettings = {
	excludeFolders: '',
	archiveFolder: 'Archive/Unused attachments',
	countNameMentions: true,
	reportPath: DEFAULT_REPORT_PATH,
	removeMode: 'trash',
};

export class AttachmentSweeperSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: AttachmentSweeperPlugin,
	) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const settings = this.plugin.settings;

		new Setting(containerEl)
			.setName('Excluded folders')
			.setDesc('Comma-separated. Attachments in these folders are never listed or moved. Links from notes in them still count.')
			.addText((text) =>
				text
					.setPlaceholder('Templates, Assets/Logos')
					.setValue(settings.excludeFolders)
					.onChange(async (value) => {
						settings.excludeFolders = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Keep files named in a note')
			.setDesc(
				'Count a file as used when its name appears anywhere in a note, for example inside a Dataview or Templater block that builds the link. Safer, but it may keep a few unused files.',
			)
			.addToggle((toggle) =>
				toggle.setValue(settings.countNameMentions).onChange(async (value) => {
					settings.countNameMentions = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName('Unused files go to')
			.setDesc('Trash follows your "Deleted files" option in Files and links. The archive folder keeps them in the vault.')
			.addDropdown((dropdown) =>
				dropdown
					.addOption('trash', 'Trash')
					.addOption('archive', 'Archive folder')
					.setValue(settings.removeMode)
					.onChange(async (value) => {
						settings.removeMode = value === 'archive' ? 'archive' : 'trash';
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Archive folder')
			.setDesc('Archived files keep their folder structure here. Merged duplicates always go here, so a merge can be undone. This folder is never scanned.')
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SETTINGS.archiveFolder)
					.setValue(settings.archiveFolder)
					.onChange(async (value) => {
						settings.archiveFolder = value.trim() || DEFAULT_SETTINGS.archiveFolder;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Report note')
			.setDesc('Where the dry-run report is written. The note is replaced each time you run the report.')
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SETTINGS.reportPath)
					.setValue(settings.reportPath)
					.onChange(async (value) => {
						settings.reportPath = value.trim();
						await this.plugin.saveSettings();
					}),
			);
	}
}
