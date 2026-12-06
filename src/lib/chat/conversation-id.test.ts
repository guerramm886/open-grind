import { describe, expect, it } from "vitest";

import { otherParticipant } from "./conversation-id";

describe("otherParticipant", () => {
	it("finds the other profile whichever side we are on", () => {
		expect(otherParticipant("773567652:837215377", 837215377)).toBe(773567652);
		expect(otherParticipant("773567652:837215377", 773567652)).toBe(837215377);
	});

	it("gives up on anything that is not two profile ids", () => {
		expect(otherParticipant("group-abc", 1)).toBeNull();
		expect(otherParticipant("1:2:3", 1)).toBeNull();
		expect(otherParticipant("abc:1", 1)).toBeNull();
		expect(otherParticipant("5:5", 5)).toBeNull();
	});
});
