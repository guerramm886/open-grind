<script lang="ts">
	import { onMount } from "svelte";

	import CommandCenter from "$lib/components/command-center/CommandCenter.svelte";
	import GeminiBubble from "$lib/components/gemini/GeminiBubble.svelte";
	import MediaDropOverlay from "$lib/components/shared/MediaDropOverlay.svelte";
	import { restoreStrandedLocation } from "$lib/entitlements/honduras-hold";
	import { listenForKeyboardMedia } from "$lib/platform/keyboard-media.svelte";
	import { listenForMedia } from "$lib/platform/media-intake.svelte";
	import { startOnlineHeartbeat } from "$lib/presence/online-heartbeat";
	import { guardDeletedPages } from "$lib/util/deleted-pages";
	import { retryBrokenMediaWhenOnline } from "$lib/util/media-retry-signals";
	import { getReceivedPeople } from "./(navbar)/received/received-people.svelte";
	import { gridState } from "$lib/grid/grid-state.svelte";
	import { replyStatus } from "$lib/grid/reply-status.svelte";

	let {
		children,
		data,
	}: { children: import("svelte").Snippet; data?: { ourProfileId: number } } =
		$props();

	guardDeletedPages();

	// Save everything people sent in the background (phone and web alike),
	// without having to open each person's Recibidos.
	$effect(() => {
		const ourProfileId = data?.ourProfileId;
		if (typeof ourProfileId === "number")
			getReceivedPeople(ourProfileId).startBackgroundArchive();
	});

	// "Nunca me contestaron": read the chats only once that filter is on.
	$effect(() => {
		const ourProfileId = data?.ourProfileId;
		if (
			typeof ourProfileId === "number" &&
			(gridState.hideUnanswered ||
				gridState.hideUnansweredAlbum ||
				gridState.onlyUnansweredNoAlbum ||
				gridState.onlyPhotosAlbum)
		)
			replyStatus.start(ourProfileId);
	});

	$effect(() => startOnlineHeartbeat());
	$effect(() => retryBrokenMediaWhenOnline());
	$effect(() => listenForMedia());
	$effect(() => listenForKeyboardMedia());

	onMount(() => {
		restoreStrandedLocation().catch((error: unknown) => {
			console.error("Could not move back from Honduras", error);
		});
	});
</script>

{@render children()}
<CommandCenter />
<MediaDropOverlay />
<GeminiBubble />
