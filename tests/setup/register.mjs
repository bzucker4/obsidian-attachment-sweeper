// Point `import ... from 'obsidian'` at a small stub, since the obsidian package has types but no code.
import { register } from 'node:module';

register(
	'data:text/javascript,' +
		encodeURIComponent(`
			export async function resolve(specifier, context, next) {
				if (specifier === 'obsidian') return next(new URL('./obsidian-stub.ts', ${JSON.stringify(import.meta.url)}).href, context);
				return next(specifier, context);
			}
		`),
);
