import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ArchivedEntry } from "./archive.svelte";

// The counts in Recibidos are now worked out once per change of the saved
// list instead of on every call. These tests check, on a big made-up list,
// that the new way gives exactly what the old full scan gave.

type People = Record<
	string,
	{ name: string | null; mediaHash: string | null; lastActivity?: number }
>;

function makeEntries(total: number, chats: number): Record<string, ArchivedEntry> {
	let seed = 42;
	const rand = () => {
		seed = (seed * 1103515245 + 12345) % 2147483648;
		return seed / 2147483648;
	};
	const out: Record<string, ArchivedEntry> = {};
	for (let i = 0; i < total; i++) {
		const chat = Math.floor(rand() * chats);
		const id = i % 37 === 0 ? `profile:${chat}:${i}` : `media-${i}`;
		out[id] = {
			id,
			conversationId: `conv-${chat}`,
			profileId: chat % 5 === 0 ? null : 1000 + chat,
			kind: rand() < 0.2 ? "video" : "image",
			contentType: "image/jpeg",
			name: null,
			albumId: rand() < 0.3 ? Math.floor(rand() * 50) : null,
			savedAt: Math.floor(rand() * 1_000_000),
			sentAt: rand() < 0.5 ? Math.floor(rand() * 1_000_000) : undefined,
			fileName: `${id}.jpg`,
		};
	}
	return out;
}

function makePeople(chats: number): People {
	const out: People = {};
	for (let chat = 0; chat < chats; chat += 2)
		out[`conv-${chat}`] = {
			name: `Persona ${chat}`,
			mediaHash: chat % 4 === 0 ? `hash-${chat}` : null,
			lastActivity: chat * 10,
		};
	return out;
}

// The code as it was before 2.49.0, copied as is.
function oldEntriesFor(
	entries: Record<string, ArchivedEntry>,
	conversationId: string,
): ArchivedEntry[] {
	return Object.values(entries)
		.filter((entry) => entry.conversationId === conversationId)
		.sort((a, b) => b.savedAt - a.savedAt);
}

function oldSavedPeople(entries: Record<string, ArchivedEntry>, people: People) {
	const byConv: Record<
		string,
		{
			count: number;
			lastSavedAt: number;
			lastSentAt: number;
			profileId: number | null;
			hasAlbum: boolean;
			hasDirect: boolean;
		}
	> = {};
	for (const entry of Object.values(entries)) {
		const prev = byConv[entry.conversationId];
		byConv[entry.conversationId] = {
			count: (prev?.count ?? 0) + 1,
			lastSavedAt: Math.max(prev?.lastSavedAt ?? 0, entry.savedAt),
			lastSentAt: Math.max(prev?.lastSentAt ?? 0, entry.sentAt ?? 0),
			profileId: prev?.profileId ?? entry.profileId,
			hasAlbum: (prev?.hasAlbum ?? false) || entry.albumId !== null,
			hasDirect: (prev?.hasDirect ?? false) || entry.albumId === null,
		};
	}
	return Object.entries(byConv)
		.map(([conversationId, stats]) => ({
			conversationId,
			name: people[conversationId]?.name ?? null,
			mediaHash: people[conversationId]?.mediaHash ?? null,
			lastActivity: people[conversationId]?.lastActivity ?? null,
			...stats,
		}))
		.sort((a, b) => b.lastSavedAt - a.lastSavedAt);
}

const CHATS = 400;
const entries = makeEntries(20_000, CHATS);
const people = makePeople(CHATS);

async function loadArchive() {
	localStorage.clear();
	localStorage.setItem("received-archive-manifest-v1", JSON.stringify(entries));
	localStorage.setItem("received-people-v1", JSON.stringify(people));
	vi.resetModules();
	const { receivedArchive } = await import("./archive.svelte");
	return receivedArchive;
}

// The old full scan, run for every chat, is slow on purpose-sized data.
describe("Recibidos counts", { timeout: 60_000 }, () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it("give the same per-person lists and counts as the old scan", async () => {
		const archive = await loadArchive();
		for (let chat = -3; chat < CHATS + 3; chat++) {
			const id = `conv-${chat}`;
			const expected = oldEntriesFor(entries, id);
			expect(archive.entriesFor(id)).toEqual(expected);
			expect(archive.archivedCount(id)).toBe(expected.length);
		}
		// Asking twice gives the same answer.
		expect(archive.entriesFor("conv-7")).toEqual(oldEntriesFor(entries, "conv-7"));
	});

	it("add up to every saved file, none missing or repeated", async () => {
		const archive = await loadArchive();
		let total = 0;
		const seen = new Set<string>();
		for (let chat = 0; chat < CHATS; chat++)
			for (const entry of archive.entriesFor(`conv-${chat}`)) {
				total++;
				seen.add(entry.id);
			}
		expect(total).toBe(Object.keys(entries).length);
		expect(seen.size).toBe(Object.keys(entries).length);
	});

	it("give the same people list as the old scan", async () => {
		const archive = await loadArchive();
		expect(archive.savedPeople()).toEqual(oldSavedPeople(entries, people));
		expect(archive.savedPeople()).toEqual(oldSavedPeople(entries, people));
	});

	it("can't be broken by a caller changing the list it got", async () => {
		const archive = await loadArchive();
		archive.entriesFor("conv-1").length = 0;
		archive.savedPeople().length = 0;
		expect(archive.entriesFor("conv-1")).toEqual(oldEntriesFor(entries, "conv-1"));
		expect(archive.savedPeople()).toEqual(oldSavedPeople(entries, people));
	});

	it("follow a change in a person's details", async () => {
		const archive = await loadArchive();
		archive.savedPeople();
		archive.notePerson("conv-3", { name: "Nuevo", mediaHash: null });
		const row = archive.savedPeople().find((p) => p.conversationId === "conv-3");
		expect(row?.name).toBe("Nuevo");
	});
});
