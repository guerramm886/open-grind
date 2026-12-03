// Saves a received item to the phone's gallery (native, into a visible folder).
// On Android the native command fetches the bytes itself (the webview can't
// fetch the proxied media: http scheme vs the https app). On the web it falls
// back to a normal browser download through the proxy.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { receivedArchive } from "$lib/received/archive.svelte";
import {
	archivableFromItem,
	type ReceivedItem,
} from "$lib/received/received-media";
import { proxyMediaUrl } from "$lib/util/media";

/** The album folder the native command writes into (Pictures/ and Movies/). */
// What you save on purpose has its own folder: hiding the automatic copies
// (which live in "Martins Grindr") never moves it out of the gallery.
export const GALLERY_FOLDER = "Martins Grindr Guardadas";

/** Saves a raw media URL to the gallery under `baseName` (extension chosen by
 *  the real content type on the native side). */
export async function saveUrlToDevice({
	rawUrl,
	baseName,
	isVideo,
}: {
	rawUrl: string;
	baseName: string;
	isVideo: boolean;
}): Promise<void> {
	if (isTauri()) {
		await invoke("save_media_to_gallery", {
			url: rawUrl,
			baseName,
			isVideo,
		});
		return;
	}

	const proxied =
		proxyMediaUrl(rawUrl, { as: isVideo ? "video" : "image" }) ?? rawUrl;
	const res = await fetch(proxied);
	if (!res.ok) throw new Error(`descarga ${res.status}`);
	const blob = await res.blob();
	const ext = isVideo ? "mp4" : "jpg";
	const blobUrl = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = blobUrl;
	a.download = `${baseName}.${ext}`;
	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
}

function downloadUrl(url: string, item: ReceivedItem): void {
	const a = document.createElement("a");
	a.href = url;
	a.download = `${item.id.replace(/[^a-z0-9]/gi, "_")}.${item.kind === "video" ? "mp4" : "jpg"}`;
	document.body.appendChild(a);
	a.click();
	a.remove();
}

export async function saveItemToDevice(item: ReceivedItem): Promise<void> {
	// Keep it in the app first, then copy that copy to the gallery, always
	// into this person's visible folder (Martins Grindr › persona), photos and
	// videos alike. Grindr often stops serving what was sent (viewed once,
	// album locked): the app's copy works anyway.
	if (!receivedArchive.isArchived(item.id) && item.rawUrl !== "")
		await receivedArchive.save(archivableFromItem(item));
	if (receivedArchive.isArchived(item.id)) {
		if (await receivedArchive.copyToGallery(item.id)) return;
		if (!isTauri()) {
			const local = await receivedArchive.objectUrl(item.id);
			if (local) {
				downloadUrl(local, item);
				return;
			}
		}
	}
	if (item.rawUrl === "") throw new Error("Sin copia ni enlace para guardar");
	// The app couldn't keep it: download straight to the same person folder.
	await saveUrlToDevice({
		rawUrl: item.rawUrl,
		baseName: receivedArchive.galleryBaseFor(archivableFromItem(item)),
		isVideo: item.kind === "video",
	});
}
