import z from "zod";

import { toast } from "svelte-sonner";

import { errorUrn, errorUrnFromBody } from "$lib/api/error-urn";
import { fetchRest } from "$lib/api/transport";
import { addFavoriteUser, removeFavoriteUser } from "$lib/api/users/favorites";
import { mergeProfileEditIntoCaches } from "$lib/api/users/profiles";
import { demoEnabled, demoSentMessage } from "$lib/demo";
import {
	type ApiResponseMessage,
	apiResponseMessageSchema,
} from "$lib/model/messaging/messages";
import { unixTimestampMsSchema } from "$lib/model/types";
import { ws } from "$lib/ws.svelte";
import type { Conversation } from "$lib/model/messaging/conversations";
import type { MessageDraft } from "$lib/model/messaging/messages";

const conversationMessagesSchema = z.object({
	lastReadTimestamp: unixTimestampMsSchema.nullable(),
	messages: z.array(apiResponseMessageSchema),
	profile: z.object({
		distance: z.number().nullable(),
		mediaHash: z.string().nullable(),
		name: z.string().nullable(),
		onlineUntil: z.number().nullable(),
		profileId: z.int(),
		showDistance: z.boolean(),
	}),
});

export class ConversationUnavailableError extends Error {
	readonly conversationId: string;

	constructor(conversationId: string) {
		super(`Conversation ${conversationId} is no longer available`);
		this.name = "ConversationUnavailableError";
		this.conversationId = conversationId;
	}
}

export async function getConversationMessages({
	conversationId,
	pageKey,
}: {
	conversationId: string;
	pageKey?: string;
}) {
	const params = new URLSearchParams({ profile: "true" });
	if (pageKey !== undefined) params.set("pageKey", pageKey);
	const res = await fetchRest(
		`/v5/chat/conversation/${conversationId}/message?` + params.toString(),
		{ method: "GET" },
	);
	if (
		res.status === 403 &&
		errorUrnFromBody(res.text()) === "urn:gr:err:unauthorized_action"
	) {
		throw new ConversationUnavailableError(conversationId);
	}
	return res.jsonParsed(conversationMessagesSchema);
}

export async function getSingleMessage({
	conversationId,
	messageId,
}: {
	conversationId: string;
	messageId: string;
}) {
	const message = await fetchRest(
		`/v4/chat/conversation/${conversationId}/message/${messageId}`,
		{ method: "GET" },
	).then((res) =>
		res.jsonParsed(z.object({ message: apiResponseMessageSchema })),
	);
	return message;
}

export async function refreshMessagesById({
	conversationId,
	messageIds,
}: {
	conversationId: string;
	messageIds: string[];
}) {
	return await fetchRest(
		`/v4/chat/conversation/${conversationId}/message-by-id`,
		{ method: "POST", body: { messageIds } },
	).then((res) =>
		res.jsonParsed(
			z.object({ messages: z.array(apiResponseMessageSchema) }),
		),
	);
}

/** Profiles starred this session for being spoken to first. */
const starred = new Set<number>();

export async function sendMessage({
	toUserId,
	message: outbound,
	replyToMessageId,
	startsChat = false,
}: {
	toUserId: number;
	message: MessageDraft["outbound"];
	replyToMessageId?: string;
	/** You speak first (they haven't written): they get the star too. */
	startsChat?: boolean;
}) {
	const message =
		typeof outbound === "function" ? await outbound() : outbound;
	if (startsChat && !demoEnabled && !starred.has(toUserId)) {
		starred.add(toUserId);
		await addFavoriteUser({ profileId: toUserId }).then(
			() =>
				mergeProfileEditIntoCaches({
					cacheProfileId: toUserId,
					patch: { isFavorite: true },
				}),
			(error: unknown) => {
				starred.delete(toUserId);
				console.error("[send] couldn't star before the first message", error);
			},
		);
	}
	const body = {
		type: message.type,
		target: { type: "Direct", targetId: toUserId },
		body: message.body,
		...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
	};
	try {
		return await deliver(body, replyToMessageId);
	} catch (error) {
		// Grindr refuses some accounts' messages to anyone who isn't a
		// favorite (seen 2026-12-25: 403 unauthorized_action on a first
		// message, accepted right after the star). Star them and try once
		// more; a profile that really is unreachable gets the star back off.
		if (demoEnabled || errorUrn(error) !== "urn:gr:err:unauthorized_action")
			throw error;
		try {
			await addFavoriteUser({ profileId: toUserId });
		} catch {
			throw error;
		}
		try {
			const sent = await deliver(body, replyToMessageId);
			mergeProfileEditIntoCaches({
				cacheProfileId: toUserId,
				patch: { isFavorite: true },
			});
			toast("Grindr pedía tenerlo en favoritos: le puse la estrella y salió.", {
				id: "sent-after-favorite",
			});
			return sent;
		} catch {
			await removeFavoriteUser({ profileId: toUserId }).catch(() => {});
			throw error;
		}
	}
}

async function deliver(
	body: {
		type: string;
		target: { type: string; targetId: number };
		body: unknown;
		replyToMessageId?: string;
	},
	replyToMessageId: string | undefined,
) {
	// The HTTP endpoint 400s when `replyToMessageId` is set — it's only
	// accepted by the websocket command variant of this same request.
	if (replyToMessageId !== undefined) {
		if (demoEnabled) return demoSentMessage(body);
		return await ws.sendCommand({
			type: "chat.v1.message.send",
			payload: body,
			responseSchema: apiResponseMessageSchema,
		});
	}
	return await fetchRest("/v4/chat/message/send", {
		method: "POST",
		body,
	}).then((res) => res.jsonParsed(apiResponseMessageSchema));
}

export async function reactToMessage({
	conversationId,
	messageId,
	reactionType,
}: {
	conversationId: Conversation["data"]["conversationId"];
	messageId: ApiResponseMessage["messageId"];
	reactionType: number;
}) {
	return await fetchRest("/v4/chat/message/reaction", {
		method: "POST",
		body: { conversationId, messageId, reactionType },
	});
}

export async function deleteMessageForMe({
	conversationId,
	messageId,
}: {
	conversationId: Conversation["data"]["conversationId"];
	messageId: ApiResponseMessage["messageId"];
}) {
	return await fetchRest(`/v4/chat/message/delete`, {
		method: "POST",
		body: { conversationId, messageId },
	}).then((res) => res.assertOk());
}

export async function unsendMessage({
	conversationId,
	messageId,
}: {
	conversationId: Conversation["data"]["conversationId"];
	messageId: ApiResponseMessage["messageId"];
}) {
	return await fetchRest(`/v4/chat/message/unsend`, {
		method: "POST",
		body: { conversationId, messageId },
	}).then((res) => res.assertOk());
}
