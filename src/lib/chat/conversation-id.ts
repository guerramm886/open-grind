/**
 * The other person in a one-to-one conversation. Grindr names those
 * `<id>:<id>` (both profile ids), so this works even when their profile can
 * no longer be loaded (they blocked you, or deleted the account).
 */
export function otherParticipant(
	conversationId: string,
	ourProfileId: number,
): number | null {
	const ids = conversationId.split(":");
	if (ids.length !== 2) return null;
	const other = ids.find((id) => id !== String(ourProfileId));
	if (other === undefined || !/^\d+$/.test(other)) return null;
	const value = Number(other);
	return Number.isSafeInteger(value) && value > 0 ? value : null;
}
