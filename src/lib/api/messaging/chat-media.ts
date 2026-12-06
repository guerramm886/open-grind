import { invoke } from "@tauri-apps/api/core";
import { toast } from "svelte-sonner";
import z from "zod";

import { signedInProfileId } from "$lib/api/current-session";
import { uploadRefusalMessage } from "$lib/api/methods";
import { invokeRest, uploadFileRest } from "$lib/api/transport";
import { demoEnabled, demoUploadChatMedia } from "$lib/demo";
import { mediaUrlSchema } from "$lib/model/media";
import {
	CHAT_MEDIA_MAX_BYTES,
	CHAT_MEDIA_MAX_LABEL,
} from "$lib/model/messaging/chat-media-limits";
import {
	inspectMediaFile,
	mediaFileDescriptor,
	type MediaFileInspection,
} from "$lib/platform/media-file";
import type { PickedMedia } from "$lib/platform/media-picker";
import { type DrawerMedia, saveMediaToDrawer } from "./drawer";

const VIDEO_CONTENT_TYPE = "video/mp4";
const PHOTO_CONTENT_TYPE = "image/jpeg";

const mediaUploadResponseSchema = z.object({
	mediaId: z.int(),
	url: mediaUrlSchema,
	mediaHash: z.string(),
});

export type MediaUploadResponse = z.infer<typeof mediaUploadResponseSchema>;

export class UnsupportedChatMediaError extends Error {
	constructor() {
		super("That file isn't a photo or video");
		this.name = "UnsupportedChatMediaError";
	}
}

export function chatMediaFailureMessage(error: unknown): string {
	if (error instanceof UnsupportedChatMediaError) return error.message;
	return (
		uploadRefusalMessage({ error, limitLabel: CHAT_MEDIA_MAX_LABEL }) ??
		"No se pudo subir la foto o el video"
	);
}

function chatMediaUploadPath({
	takenOnGrindr,
	inspection,
}: {
	takenOnGrindr: boolean;
	inspection: MediaFileInspection;
}): string {
	if (takenOnGrindr) return "/v6/chat/media/upload?takenOnGrindr=true";
	const query = new URLSearchParams({ takenOnGrindr: "false" });
	if (inspection.kind === "video") {
		if (inspection.durationMs !== undefined) {
			query.set("length", String(inspection.durationMs));
		}
		query.set("looping", "false");
	}
	return `/v5/chat/media/upload?${query}`;
}

async function uploadChatMedia({
	media,
	inspection,
	contentType,
	takenOnGrindr,
}: {
	media: PickedMedia;
	inspection: MediaFileInspection;
	contentType: string;
	takenOnGrindr: boolean;
}): Promise<MediaUploadResponse> {
	if (demoEnabled) {
		if (media.source !== "web") {
			throw new Error("The demo only reads files picked in the browser");
		}
		return demoUploadChatMedia({
			bytes: new Uint8Array(await media.file.arrayBuffer()),
			contentType,
		});
	}
	const file = mediaFileDescriptor(media);
	const path = chatMediaUploadPath({ takenOnGrindr, inspection });
	if (takenOnGrindr) {
		const response = await invokeRest("upload_media", {
			args: { path, signed: true, file },
			requestInfo: { method: "POST", path },
		});
		return response.jsonParsed(mediaUploadResponseSchema);
	}
	const profileId = await signedInProfileId();
	if (profileId === null) throw new Error("Not signed in");
	const { response } = await uploadFileRest(path, {
		file,
		part: null,
		maxBodySize: CHAT_MEDIA_MAX_BYTES,
		profileId,
	});
	return response.jsonParsed(mediaUploadResponseSchema);
}

function uploadedContentType({
	media,
	inspection,
}: {
	media: PickedMedia;
	inspection: MediaFileInspection;
}): string {
	const fallback =
		inspection.kind === "video" ? VIDEO_CONTENT_TYPE : PHOTO_CONTENT_TYPE;
	return media.source === "web" ? (media.mimeType ?? fallback) : fallback;
}

export type UploadedChatMedia = MediaUploadResponse & {
	contentType: string;
	inspection: MediaFileInspection;
};

/** Short side above which a video is brought down to 1080p (a phone screen
 *  shows no more), and the size from which it is made lighter anyway. */
const MAX_SHORT_SIDE = 1080;
const SHRINK_FROM_BYTES = 60 * 1024 * 1024;

function needsShrinking(inspection: MediaFileInspection): boolean {
	if (inspection.kind !== "video") return false;
	const { width, height } = inspection;
	const shortSide =
		width !== undefined && height !== undefined ? Math.min(width, height) : 0;
	return shortSide > MAX_SHORT_SIDE || inspection.size > SHRINK_FROM_BYTES;
}

/** A 4K or very heavy video, made 1080p (whole, never cut) on the phone. */
async function shrunk(
	media: PickedMedia,
	inspection: MediaFileInspection,
): Promise<{ media: PickedMedia; inspection: MediaFileInspection }> {
	if (media.source !== "android" || !needsShrinking(inspection))
		return { media, inspection };
	const toastId = toast.loading("Achicando el video a 1080p…");
	try {
		const id = await invoke<string>("shrink_video", {
			uri: media.uri.uri,
			maxBytes: Math.floor(CHAT_MEDIA_MAX_BYTES * 0.9),
		});
		const small: PickedMedia = {
			source: "staged",
			id,
			key: `${media.key}:1080`,
			mimeType: VIDEO_CONTENT_TYPE,
		};
		const smallInspection = await inspectMediaFile(small);
		toast.dismiss(toastId);
		return { media: small, inspection: smallInspection };
	} catch (error) {
		toast.dismiss(toastId);
		console.error("[chat-media] could not shrink the video", error);
		// Still try the original if it fits.
		if (inspection.size <= CHAT_MEDIA_MAX_BYTES) return { media, inspection };
		throw error;
	}
}

export async function uploadChatMediaFile(
	picked: PickedMedia,
	{ inspection: known }: { inspection?: MediaFileInspection } = {},
): Promise<UploadedChatMedia> {
	const first = known ?? (await inspectMediaFile(picked));
	if (first.kind === "unsupported") {
		throw new UnsupportedChatMediaError();
	}
	const { media, inspection } = await shrunk(picked, first);
	const contentType = uploadedContentType({ media, inspection });
	const uploaded = await uploadChatMedia({
		media,
		inspection,
		contentType,
		takenOnGrindr: false,
	});
	return { ...uploaded, contentType, inspection };
}

function blobToBase64(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const url = String(reader.result);
			resolve(url.slice(url.indexOf(",") + 1));
		};
		reader.onerror = () => reject(reader.error ?? new Error("read failed"));
		reader.readAsDataURL(blob);
	});
}

/** A voice note recorded in the page, uploaded as is. */
export async function uploadChatAudio({
	blob,
	contentType,
	lengthMs,
}: {
	blob: Blob;
	contentType: string;
	lengthMs: number;
}): Promise<MediaUploadResponse> {
	const path = "/v5/chat/media/upload";
	const response = await invokeRest("upload_audio", {
		args: {
			data: await blobToBase64(blob),
			contentType,
			lengthMs: Math.max(1, Math.round(lengthMs)),
		},
		requestInfo: { method: "POST", path },
	});
	return response.jsonParsed(mediaUploadResponseSchema);
}

export async function addMediaToDrawer(
	media: PickedMedia,
): Promise<DrawerMedia> {
	const uploaded = await uploadChatMediaFile(media);
	try {
		await saveMediaToDrawer(uploaded.mediaId);
	} catch (error) {
		if (uploaded.inspection.kind !== "video") throw error;
		console.error(error);
	}

	return {
		id: uploaded.mediaId,
		url: uploaded.url,
		contentType: uploaded.contentType,
		createdTs: Date.now(),
		used: false,
		takenOnGrindr: false,
	};
}
