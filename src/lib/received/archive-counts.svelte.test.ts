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

	it("show a person everything they sent, whichever account got it", async () => {
		const entry = (
			id: string,
			conversationId: string,
			profileId: number | null,
			savedAt: number,
		): ArchivedEntry => ({
			id,
			conversationId,
			profileId,
			kind: "image",
			contentType: "image/jpeg",
			name: null,
			albumId: null,
			savedAt,
			fileName: id,
		});
		localStorage.clear();
		localStorage.setItem(
			"received-archive-manifest-v1",
			JSON.stringify({
				old1: entry("old1", "816:111", 816, 10),
				old2: entry("old2", "816:111", 816, 20),
				"profile:816:x": entry("profile:816:x", "816:111", 816, 5),
				new1: entry("new1", "816:222", 816, 30),
				other: entry("other", "500:222", 500, 40),
				another: entry("another", "600:111", 600, 41),
				// Your own album, shared in a chat: filed under your number.
				myAlbum: entry("myAlbum", "700:222", 222, 50),
			}),
		);
		vi.resetModules();
		const { receivedArchive: archive } = await import("./archive.svelte");
		const ids = (list: ArchivedEntry[]) => list.map((item) => item.id);
		expect(ids(archive.entriesForPerson("816:222"))).toEqual([
			"new1",
			"old2",
			"old1",
			"profile:816:x",
		]);
		expect(archive.sentCountForPerson("816:222")).toBe(3);
		expect(archive.sentCountForPerson("816:111")).toBe(3);
		// A new chat of theirs with one of your accounts finds them too.
		expect(ids(archive.entriesForPerson("900:222"))).toEqual([]);
		// What you shared yourself never shows as someone else's: not in a
		// chat with nothing saved, not in the chat you shared it in.
		expect(ids(archive.entriesForPerson("800:222"))).toEqual([]);
		expect(ids(archive.entriesForPerson("700:222"))).toEqual(["myAlbum"]);
		expect(ids(archive.entriesForPerson("600:111"))).toEqual(["another"]);
		// An unknown account of yours joins nothing.
		expect(archive.sentCountForPerson("816:333")).toBe(0);
		expect(ids(archive.entriesForPerson("500:222"))).toEqual(["other"]);
		// The per-chat list is untouched.
		expect(ids(archive.entriesFor("816:222"))).toEqual(["new1"]);
		expect(archive.entriesForPerson("999:888")).toEqual([]);
	});

	it("follow a change in a person's details", async () => {
		const archive = await loadArchive();
		archive.savedPeople();
		archive.notePerson("conv-3", { name: "Nuevo", mediaHash: null });
		const row = archive.savedPeople().find((p) => p.conversationId === "conv-3");
		expect(row?.name).toBe("Nuevo");
	});
});
