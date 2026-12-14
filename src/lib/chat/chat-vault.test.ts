// @vitest-environment node

import { describe, expect, it } from "vitest";

import { lockChats, unlockChats, WrongKeyError } from "./chat-vault.svelte";
import {
	type ChatDoc,
	mergeChatDocs,
	parseChatLines,
} from "./message-search.svelte";

const chat = (id: string, lines: ChatDoc["lines"], newest = 0): ChatDoc => ({
	id,
	name: "Alguien",
	newest,
	lines,
});

describe("the chats' locked copy", () => {
	it("opens with its key and only with its key", async () => {
		const docs = [
			chat("816:111", [
				[10, 0, "hola"],
				[20, 1, "¿todo bien? ñandú 🍑"],
			]),
		];
		const locked = await lockChats(docs, "clave de chats");

		expect(locked).not.toContain("hola");
		expect(locked).not.toContain("Alguien");
		expect(await unlockChats(locked, "clave de chats")).toEqual(docs);
		await expect(unlockChats(locked, "otra clave")).rejects.toBeInstanceOf(
			WrongKeyError,
		);
	});

	it("is locked differently every time", async () => {
		const docs = [chat("1:2", [[1, 0, "x"]])];
		expect(await lockChats(docs, "k")).not.toBe(await lockChats(docs, "k"));
	});
});

describe("joining two copies of a chat", () => {
	it("keeps every message of either, none twice, in order", () => {
		const mine = chat("1:2", [[10, 0, "a"], [30, 1, "c"]], 30);
		const theirs = chat("1:2", [[20, 0, "b"], [30, 1, "c"], [40, 0, "d"]], 40);

		const joined = mergeChatDocs(mine, theirs);

		expect(joined.lines.map((line) => line[2])).toEqual(["a", "b", "c", "d"]);
		// What this device read itself stays its own mark.
		expect(joined.newest).toBe(30);
	});

	it("takes a chat this device never had as it comes", () => {
		const theirs = chat("5:6", [[1, 0, "x"]], 1);
		expect(mergeChatDocs(undefined, theirs)).toEqual(theirs);
	});
});

describe("the chats' file", () => {
	it("keeps the last line of a chat written twice and skips a cut line", () => {
		const first = JSON.stringify(chat("1:2", [[1, 0, "viejo"]]));
		const second = JSON.stringify(chat("1:2", [[1, 0, "viejo"], [2, 1, "nuevo"]]));
		const other = JSON.stringify(chat("3:4", [[5, 0, "otro"]]));
		const found = parseChatLines(`${first}\n${other}\n${second}\n{"id":"9:9","li`);

		expect([...found.keys()]).toEqual(["1:2", "3:4"]);
		expect(found.get("1:2")?.lines).toHaveLength(2);
	});
});
