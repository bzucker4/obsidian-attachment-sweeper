/** The few runtime exports of the obsidian package that the plugin's logic uses, for tests in Node. */

export class TFile {
	extension: string;
	basename: string;
	constructor(
		public path: string,
		public stat: { size: number } = { size: 0 },
	) {
		const name = path.split('/').pop() ?? path;
		const dot = name.lastIndexOf('.');
		this.extension = dot === -1 ? '' : name.slice(dot + 1);
		this.basename = dot === -1 ? name : name.slice(0, dot);
	}
}

export function normalizePath(path: string): string {
	// Repeated or trailing slashes: matches "//" in "a//b" and "/" at the end of "a/", rejects "a/b".
	// https://regex101.com/?regex=%2F%2B&testString=a%2F%2Fb%20a%2F
	return path.replace(/\/+/g, '/').replace(/\/$/, '');
}
