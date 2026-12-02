import z from "zod";

import { fetchRest } from "$lib/api/transport";
import { tapProfileSchema } from "$lib/model/interest/tap-profile";
import { type TapType } from "$lib/model/interest/taps";
import type { Profile } from "$lib/model/users/profiles";
import { InvisibleModeError, isInvisible } from "$lib/presence/presence-gate";

const getReceivedTapsResponseSchema = z.object({
	profiles: z.array(tapProfileSchema),
});

export async function getReceivedTaps() {
	// Grindr marks you online for 10 minutes on every check of your taps.
	if (await isInvisible()) throw new InvisibleModeError();
	return await fetchRest("/v2/taps/received").then((res) =>
		res.jsonParsed(getReceivedTapsResponseSchema),
	);
}

const sendTapResponseSchema = z.object({ isMutual: z.boolean() });

export async function sendTap({
	recipientId,
	tapType,
}: {
	recipientId: Profile["profileId"];
	tapType: TapType;
}) {
	return await fetchRest("/v2/taps/add", {
		method: "POST",
		body: { recipientId, tapType },
	}).then((res) => res.jsonParsed(sendTapResponseSchema));
}
