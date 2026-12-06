// The "Baúl" page's data: the server's saved photos/videos grouped by person.

export type BaulEntry = {
	id: string;
	fileName: string;
	profileId: number | string | null;
	kind: "photo" | "video" | string;
	name: string | null;
	savedAt: number;
	sentAt?: number;
};

export type BaulPerson = {
	profileId: string;
	name: string;
	/** Newest first. */
	items: BaulEntry[];
	latest: number;
};

const when = (entry: BaulEntry) => entry.sentAt ?? entry.savedAt ?? 0;

/** One group per profile (as text: ids may come as numbers or strings),
 *  people with the newest saves first; entries without a profile go last. */
export function groupByPerson(entries: BaulEntry[]): BaulPerson[] {
	const byId = new Map<string, BaulPerson>();
	for (const entry of entries) {
		const id =
			entry.profileId === null || entry.profileId === undefined
				? "sin-perfil"
				: String(entry.profileId);
		let person = byId.get(id);
		if (!person) {
			person = { profileId: id, name: "", items: [], latest: 0 };
			byId.set(id, person);
		}
		person.items.push(entry);
	}
	for (const person of byId.values()) {
		person.items.sort((a, b) => when(b) - when(a));
		person.latest = person.items.length > 0 ? when(person.items[0]!) : 0;
		// The most recent name a save carried.
		person.name =
			person.items.find((e) => (e.name ?? "").trim() !== "")?.name?.trim() ??
			(person.profileId === "sin-perfil"
				? "Sin perfil"
				: `Perfil ${person.profileId}`);
	}
	return [...byId.values()].sort((a, b) => {
		if (a.profileId === "sin-perfil") return 1;
		if (b.profileId === "sin-perfil") return -1;
		return b.latest - a.latest;
	});
}
