/**
 * The first item for each key, in order. Lists built from several pages (or a
 * page plus live updates) can hold the same thing twice when it moved while
 * they loaded; a keyed {#each} then throws "each_key_duplicate" and the whole
 * screen fails. Returns the same array when nothing repeats.
 */
export function uniqueBy<T>(
	items: readonly T[],
	key: (item: T) => unknown,
): T[] {
	const seen = new Set<unknown>();
	let repeated = false;
	const out: T[] = [];
	for (const item of items) {
		const k = key(item);
		if (seen.has(k)) {
			repeated = true;
			continue;
		}
		seen.add(k);
		out.push(item);
	}
	return repeated ? out : (items as T[]);
}
