<script lang="ts">
	import "photoswipe/style.css";
	import VideoCameraIcon from "phosphor-svelte/lib/VideoCameraIcon";
	import { untrack } from "svelte";

	import { showErrorToast } from "$lib/api/error-toast";
	import { getSingleMessage } from "$lib/api/messaging/messages";
	import { keepExpiringMedia } from "$lib/received/keep-expiring";
	import { proxyMediaUrl } from "$lib/util/media";
	import { openLightbox } from "$lib/util/photoswipe";
	import type { VideoMessage } from "$lib/model/messaging/messages";
	import { MessageMediaState } from "./message-media.svelte";

	type VideoBody = VideoMessage["body"];

	type LightboxVideo = { src: string; loop: boolean };

	let {
		conversationId,
		messageId,
		message,
		delivered,
		isOut = false,
		senderId = null,
		sentAt = null,
	}: {
		conversationId: string;
		messageId: string;
		message: VideoBody;
		delivered: boolean;
		isOut?: boolean;
		senderId?: number | null;
		sentAt?: number | null;
	} = $props();

	const media = new MessageMediaState();

	// Grindr only sends a view count for videos with a limit. With none, the
	// video can still be opened: only an explicit 0 means it is used up.
	const UNKNOWN_VIEWS = 1;
	let viewsRemaining = $derived(message.viewsRemaining ?? UNKNOWN_VIEWS);

	const playable = $derived(delivered && viewsRemaining > 0);

	// On a video we sent: how many times the other person played it, when the
	// server reports a count, or at least whether any view was used up.
	const seenLabel = $derived.by(() => {
		if (!isOut || !delivered) return null;
		const count = (message as { viewCount?: number | null }).viewCount;
		if (typeof count === "number") {
			if (count === 0) return "Sin ver";
			return count === 1 ? "Visto 1 vez" : `Visto ${count} veces`;
		}
		const max = message.maxViews;
		const left = message.viewsRemaining;
		if (typeof max === "number" && typeof left === "number" && max > 0) {
			const used = max - left;
			if (used <= 0) return "Sin ver";
			return used === 1 ? "Visto 1 vez" : `Visto ${used} veces`;
		}
		return null;
	});

	type PlayerState =
		| { status: "idle" }
		| { status: "loading" }
		| { status: "open"; video: LightboxVideo; viewsLeft: number };

	let player = $state<PlayerState>({ status: "idle" });

	type RefetchedVideo = { video: LightboxVideo; viewsLeft: number };

	function play() {
		player = { status: "loading" };
	}

	function finishPlayback(viewsLeft: number) {
		viewsRemaining = viewsLeft;
		player = { status: "idle" };
	}

	async function refetchVideo(): Promise<RefetchedVideo | null> {
		const { message: refetched } = await getSingleMessage({
			conversationId,
			messageId,
		});
		if (refetched.type !== "Video" && refetched.type !== "PrivateVideo") {
			throw new Error(`Expected a video message, got ${refetched.type}`);
		}
		const src = proxyMediaUrl(refetched.body.url, { as: "video" });
		console.info("[video] refetched", {
			type: refetched.type,
			hasUrl: refetched.body.url !== null,
			contentType: refetched.body.contentType,
			length: refetched.body.length,
			maxViews: refetched.body.maxViews,
			viewsRemaining: refetched.body.viewsRemaining,
		});
		if (src === null) return null;
		// Received expiring video: keep it with the rest of what they sent.
		if (!isOut && refetched.body.url) {
			keepExpiringMedia({
				conversationId,
				senderId,
				sentAt,
				kind: "video",
				mediaKey: refetched.body.mediaId ?? messageId,
				rawUrl: refetched.body.url,
				contentType: refetched.body.contentType,
			});
		}
		return {
			video: { src, loop: refetched.body.looping === true },
			viewsLeft: refetched.body.viewsRemaining ?? UNKNOWN_VIEWS,
		};
	}

	$effect(() => {
		if (player.status !== "loading") return;
		const controller = new AbortController();
		untrack(refetchVideo)
			.then((refetched) => {
				if (controller.signal.aborted) return;
				if (refetched === null) {
					finishPlayback(0);
					return;
				}
				player = { status: "open", ...refetched };
			})
			.catch((error: unknown) => {
				if (controller.signal.aborted) return;
				console.error(error);
				showErrorToast({
					label: "Failed to load expiring video",
					error,
				});
				player = { status: "idle" };
			});
		return () => controller.abort();
	});

	$effect(() => {
		if (player.status !== "open") return;
		const { video, viewsLeft } = player;
		const controller = new AbortController();
		openLightbox({
			items: [video],
			videoAt: () => ({ src: video.src, poster: null, loop: video.loop }),
			signal: controller.signal,
			onClosed: () => finishPlayback(viewsLeft),
		}).catch((error: unknown) => {
			if (controller.signal.aborted) return;
			console.error(error);
			showErrorToast({ label: "Failed to open expiring video", error });
			finishPlayback(viewsLeft);
		});
		return () => controller.abort();
	});

	const bubbleClass: import("svelte/elements").ClassValue = $derived([
		"relative flex w-fit items-center gap-2 rounded-xl border border-border bg-input px-4 py-3 text-start font-medium",
		media.cornerClass,
		{ "size-full": media.clone },
	]);
</script>

{#snippet bubbleContent()}
	<VideoCameraIcon size={24} weight="fill" class="shrink-0" />
	<span>Expiring video</span>
	{#if seenLabel}
		<span
			data-slot="video-seen"
			class={[
				"text-xs font-semibold",
				seenLabel === "Sin ver" ? "text-muted-foreground" : "text-primary",
			]}
		>
			· {seenLabel}
		</span>
	{/if}
	{@render media.adornments?.()}
{/snippet}

{#if playable}
	<button
		type="button"
		data-slot="video-message"
		class={[
			bubbleClass,
			{
				"cursor-pointer": player.status === "idle",
				"opacity-50": player.status === "loading",
			},
		]}
		aria-label="Play expiring video"
		disabled={player.status !== "idle"}
		onclick={play}
		{@attach media.attach}
	>
		{@render bubbleContent()}
	</button>
{:else}
	<div
		data-slot={delivered ? "video-message-spent" : "video-message-sending"}
		class={[bubbleClass, { "text-muted-foreground": delivered }]}
		{@attach media.attach}
	>
		{@render bubbleContent()}
	</div>
{/if}
