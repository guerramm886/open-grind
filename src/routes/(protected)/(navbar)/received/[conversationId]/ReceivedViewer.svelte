<script lang="ts">
	import { isTauri } from "@tauri-apps/api/core";
	import CaretLeftIcon from "phosphor-svelte/lib/CaretLeftIcon";
	import CaretRightIcon from "phosphor-svelte/lib/CaretRightIcon";
	import DownloadSimpleIcon from "phosphor-svelte/lib/DownloadSimpleIcon";
	import XIcon from "phosphor-svelte/lib/XIcon";

	import { dismissOnBackGesture } from "$lib/platform/back-gesture-event.svelte";
	import { isWebServer } from "$lib/platform/os";
	import { receivedArchive } from "$lib/received/archive.svelte";
	import { saveItemToDevice } from "$lib/received/save-to-device";
	import type { ReceivedItem } from "$lib/received/received-media";

	let {
		items,
		start,
		onClose,
	}: { items: ReceivedItem[]; start: number; onClose: () => void } = $props();

	let index = $state(start);
	const current = $derived(items[index]);
	let src = $state<string | null>(null);
	let downloading = $state(false);
	let saveNote = $state<string | null>(null);
	// The saved video the player couldn't open from the app's store: it is
	// shown from a copy instead.
	let directFailedFor = $state<string | null>(null);

	$effect(() => {
		const item = current;
		if (!item) {
			src = null;
			return;
		}
		let alive = true;
		const direct =
			receivedArchive.isArchived(item.id) && directFailedFor !== item.id
				? receivedArchive.displayUrl(item.id)
				: null;
		if (direct) {
			// Straight from the app's store: a saved video starts playing
			// without being copied whole first.
			src = direct;
		} else if (receivedArchive.isArchived(item.id)) {
			void receivedArchive.objectUrl(item.id).then((url) => {
				if (alive) src = url ?? item.url;
			});
		} else {
			src = item.url;
		}
		return () => {
			alive = false;
		};
	});

	function go(delta: number) {
		const next = index + delta;
		if (next >= 0 && next < items.length) {
			index = next;
			resetZoom();
		}
	}

	// Home Assistant (web on a PC): zoom like a pinch with the mouse wheel,
	// double click or + / - / 0, and drag to move around a zoomed photo. On
	// the phone: pinch and double tap (below).
	const onPc = isWebServer();
	let zoom = $state(1);
	let panX = $state(0);
	let panY = $state(0);
	let panFrom: { x: number; y: number; panX: number; panY: number } | null =
		null;
	let panned = false;
	const zoomed = $derived(zoom > 1.01);

	function resetZoom() {
		zoom = 1;
		panX = 0;
		panY = 0;
	}
	function setZoom(next: number) {
		zoom = Math.min(6, Math.max(1, next));
		if (zoom <= 1.01) resetZoom();
	}
	function onWheel(event: WheelEvent) {
		if (!onPc || current?.kind !== "image") return;
		event.preventDefault();
		setZoom(zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15));
	}
	function onPointerDown(event: PointerEvent) {
		if (!onPc || event.pointerType !== "mouse" || event.button !== 0)
			return;
		panFrom = { x: event.clientX, y: event.clientY, panX, panY };
		panned = false;
	}
	function onPointerMove(event: PointerEvent) {
		if (!panFrom) return;
		const dx = event.clientX - panFrom.x;
		const dy = event.clientY - panFrom.y;
		if (Math.abs(dx) + Math.abs(dy) > 4) panned = true;
		if (zoomed) {
			panX = panFrom.panX + dx;
			panY = panFrom.panY + dy;
		}
	}
	function onPointerUp(event: PointerEvent) {
		if (!panFrom) return;
		const dx = event.clientX - panFrom.x;
		const dy = event.clientY - panFrom.y;
		panFrom = null;
		// Not zoomed: a sideways drag is a swipe to the next/previous photo.
		if (
			!zoomed &&
			Math.abs(dx) >= 80 &&
			Math.abs(dx) >= Math.abs(dy) * 1.3
		) {
			swipedAway = true;
			go(dx < 0 ? 1 : -1);
		}
	}

	// Close only the viewer on the Android back gesture, staying in the gallery.
	dismissOnBackGesture({
		active: () => true,
		dismiss: () => onClose(),
		layer: "screen",
	});

	let touchX: number | null = null;
	let touchY: number | null = null;
	// Set true when a touch ends as a horizontal swipe, so the edge-tap click
	// that follows (which would change photo) is swallowed instead.
	let swipedAway = false;

	// On the phone: pinch with two fingers to zoom (the spot between the
	// fingers stays put), drag with one to move around, double tap to zoom in
	// or back out. Swiping to the next photo only works when not zoomed.
	let viewerEl = $state<HTMLElement | null>(null);
	let imgEl = $state<HTMLImageElement | null>(null);
	let pinchFrom: {
		distance: number;
		zoom: number;
		midX: number;
		midY: number;
		panX: number;
		panY: number;
	} | null = null;
	let dragFrom: { x: number; y: number; panX: number; panY: number } | null =
		null;
	// This touch zoomed or moved a zoomed photo: it is not a swipe or a tap.
	let gestureUsed = false;
	let lastTapAt = 0;

	const fingers = (event: TouchEvent) => [...event.touches];
	function center(): { x: number; y: number } {
		const box = viewerEl?.getBoundingClientRect();
		return box
			? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
			: { x: window.innerWidth / 2, y: window.innerHeight / 2 };
	}

	/** Keep the zoomed photo covering the screen: no dragging it off. */
	function clampPan() {
		if (!imgEl || !viewerEl) return;
		const limitX = Math.max(
			0,
			(imgEl.clientWidth * zoom - viewerEl.clientWidth) / 2,
		);
		const limitY = Math.max(
			0,
			(imgEl.clientHeight * zoom - viewerEl.clientHeight) / 2,
		);
		panX = Math.min(limitX, Math.max(-limitX, panX));
		panY = Math.min(limitY, Math.max(-limitY, panY));
	}

	/** Zoom to `next`, keeping the screen point (x, y) on the same spot of
	 *  the photo. */
	function zoomAt(
		next: number,
		x: number,
		y: number,
		from = { zoom, panX, panY },
	) {
		const c = center();
		const target = Math.min(6, Math.max(1, next));
		// The photo point under (x, y), in unzoomed pixels from its center.
		const qx = (x - c.x - from.panX) / from.zoom;
		const qy = (y - c.y - from.panY) / from.zoom;
		zoom = target;
		panX = x - c.x - target * qx;
		panY = y - c.y - target * qy;
		if (zoom <= 1.01) resetZoom();
		else clampPan();
	}

	function onTouchStart(event: TouchEvent) {
		const touch = event.changedTouches[0];
		if (event.touches.length === 1) {
			touchX = touch?.clientX ?? null;
			touchY = touch?.clientY ?? null;
			swipedAway = false;
			gestureUsed = false;
		}
		if (current?.kind !== "image") return;
		const [a, b] = fingers(event);
		if (a && b) {
			pinchFrom = {
				distance: Math.hypot(
					a.clientX - b.clientX,
					a.clientY - b.clientY,
				),
				zoom,
				midX: (a.clientX + b.clientX) / 2,
				midY: (a.clientY + b.clientY) / 2,
				panX,
				panY,
			};
			dragFrom = null;
			gestureUsed = true;
		} else if (a && zoomed) {
			dragFrom = { x: a.clientX, y: a.clientY, panX, panY };
		}
	}

	function onTouchMove(event: TouchEvent) {
		if (current?.kind !== "image") return;
		const [a, b] = fingers(event);
		if (a && b && pinchFrom && pinchFrom.distance > 0) {
			const distance = Math.hypot(
				a.clientX - b.clientX,
				a.clientY - b.clientY,
			);
			const midX = (a.clientX + b.clientX) / 2;
			const midY = (a.clientY + b.clientY) / 2;
			// Zoom around where the pinch started, then follow the fingers.
			zoomAt(
				(pinchFrom.zoom * distance) / pinchFrom.distance,
				pinchFrom.midX,
				pinchFrom.midY,
				pinchFrom,
			);
			if (zoomed) {
				panX += midX - pinchFrom.midX;
				panY += midY - pinchFrom.midY;
				clampPan();
			}
		} else if (a && dragFrom && zoomed) {
			const dx = a.clientX - dragFrom.x;
			const dy = a.clientY - dragFrom.y;
			if (Math.abs(dx) + Math.abs(dy) > 6) gestureUsed = true;
			panX = dragFrom.panX + dx;
			panY = dragFrom.panY + dy;
			clampPan();
		}
	}

	function onTouchEnd(event: TouchEvent) {
		// One finger lifted from a pinch: keep moving with the other.
		const [left] = fingers(event);
		if (left && pinchFrom) {
			pinchFrom = null;
			dragFrom = zoomed
				? { x: left.clientX, y: left.clientY, panX, panY }
				: null;
			return;
		}
		if (event.touches.length > 0) return;
		pinchFrom = null;
		dragFrom = null;
		if (touchX === null || touchY === null) return;
		const touch = event.changedTouches[0];
		const endX = touch?.clientX ?? touchX;
		const endY = touch?.clientY ?? touchY;
		const dx = endX - touchX;
		const dy = endY - touchY;
		touchX = null;
		touchY = null;
		if (gestureUsed) {
			// Not a tap on an edge either.
			swipedAway = true;
			return;
		}
		// Double tap: zoom in where tapped, or back out.
		if (
			current?.kind === "image" &&
			Math.abs(dx) < 10 &&
			Math.abs(dy) < 10
		) {
			const now = Date.now();
			if (now - lastTapAt < 300) {
				lastTapAt = 0;
				swipedAway = true;
				// The first tap's photo change is cancelled.
				if (edgeTimer !== null) clearTimeout(edgeTimer);
				edgeTimer = null;
				if (zoomed) resetZoom();
				else zoomAt(2.5, endX, endY);
				return;
			}
			lastTapAt = now;
		}
		if (zoomed) return;
		// A clearly horizontal swipe changes photo (same as tapping an edge);
		// the gesture must be sideways enough not to be a tap or a scroll.
		if (Math.abs(dx) < 55) return;
		if (Math.abs(dx) < Math.abs(dy) * 1.3) return;
		swipedAway = true;
		go(dx < 0 ? 1 : -1);
	}

	// Edge taps change photo too, but after a swipe the browser fires a trailing
	// click on the edge we must ignore once, or the photo would advance twice.
	// Waits a moment, in case this tap is the first of a double tap (zoom).
	let edgeTimer: ReturnType<typeof setTimeout> | null = null;
	function onEdgeTap(delta: number) {
		if (swipedAway || panned) {
			swipedAway = false;
			panned = false;
			if (edgeTimer !== null) clearTimeout(edgeTimer);
			edgeTimer = null;
			return;
		}
		if (edgeTimer !== null) clearTimeout(edgeTimer);
		edgeTimer = setTimeout(
			() => {
				edgeTimer = null;
				if (!zoomed) go(delta);
			},
			onPc ? 0 : 300,
		);
	}

	async function download() {
		const item = current;
		if (!item || downloading) return;
		downloading = true;
		saveNote = null;
		try {
			await saveItemToDevice(item);
			saveNote = isTauri() ? "Guardado en la galería ✓" : "Descargado ✓";
		} catch (error) {
			console.error("[received] download failed", error);
			saveNote = "No se pudo guardar";
		} finally {
			downloading = false;
			window.setTimeout(() => (saveNote = null), 3000);
		}
	}
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === "Escape") {
			if (zoomed) resetZoom();
			else onClose();
		} else if (e.key === "ArrowRight") go(1);
		else if (e.key === "ArrowLeft") go(-1);
		else if (onPc && (e.key === "+" || e.key === "=")) setZoom(zoom * 1.25);
		else if (onPc && e.key === "-") setZoom(zoom / 1.25);
		else if (onPc && e.key === "0") resetZoom();
	}}
/>

<div
	class={[
		// Above the bottom bar (z-50), so the photo really is full screen.
		// touch-none: the fingers zoom the photo, not the page.
		"fixed inset-0 z-[60] flex touch-none items-center justify-center overflow-hidden bg-black/95",
		{ "cursor-grab": zoomed },
	]}
	role="dialog"
	aria-modal="true"
	tabindex="-1"
	bind:this={viewerEl}
	ontouchstart={onTouchStart}
	ontouchmove={onTouchMove}
	ontouchend={onTouchEnd}
	ontouchcancel={onTouchEnd}
	onwheel={onWheel}
	onpointerdown={onPointerDown}
	onpointermove={onPointerMove}
	onpointerup={onPointerUp}
	ondblclick={() => {
		if (!onPc || current?.kind !== "image") return;
		if (zoomed) resetZoom();
		else setZoom(2.5);
	}}
	ondragstart={(event) => {
		if (onPc) event.preventDefault();
	}}
>
	<button
		type="button"
		aria-label="Cerrar"
		class="absolute top-[calc(var(--safe-area-top)+0.75rem)] left-4 z-10 flex size-10 items-center justify-center rounded-full bg-white/15 text-white"
		onclick={onClose}
	>
		<XIcon class="size-6" />
	</button>
	<button
		type="button"
		aria-label="Descargar"
		class="absolute top-[calc(var(--safe-area-top)+0.75rem)] right-4 z-10 flex size-10 items-center justify-center rounded-full bg-white/15 text-white disabled:opacity-50"
		disabled={downloading}
		onclick={() => void download()}
	>
		{#if downloading}
			<span
				class="size-5 animate-spin rounded-full border-2 border-white/40 border-t-white"
			></span>
		{:else}
			<DownloadSimpleIcon weight="bold" class="size-6" />
		{/if}
	</button>

	{#if index > 0}
		<button
			type="button"
			aria-label="Anterior"
			class="absolute top-1/2 left-2 z-10 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white"
			onclick={() => go(-1)}
		>
			<CaretLeftIcon class="size-6" />
		</button>
	{/if}
	{#if index < items.length - 1}
		<button
			type="button"
			aria-label="Siguiente"
			class="absolute top-1/2 right-2 z-10 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white"
			onclick={() => go(1)}
		>
			<CaretRightIcon class="size-6" />
		</button>
	{/if}

	{#if current && current.kind === "image" && !zoomed}
		<!-- Tap the left/right half of the screen to change photo. -->
		<button
			type="button"
			aria-label="Foto anterior"
			class="absolute inset-y-0 left-0 z-[5] w-1/2"
			onclick={() => onEdgeTap(-1)}
		></button>
		<button
			type="button"
			aria-label="Foto siguiente"
			class="absolute inset-y-0 right-0 z-[5] w-1/2"
			onclick={() => onEdgeTap(1)}
		></button>
	{/if}

	{#if current && src}
		{#if current.kind === "video"}
			<!-- svelte-ignore a11y_media_has_caption -->
			<video
				{src}
				class="max-h-full max-w-full"
				controls
				autoplay
				playsinline
				onerror={() => {
					if (
						receivedArchive.isArchived(current.id) &&
						receivedArchive.displayUrl(current.id) === src
					)
						directFailedFor = current.id;
				}}
			></video>
		{:else}
			<img
				bind:this={imgEl}
				{src}
				alt=""
				class="max-h-full max-w-full object-contain select-none"
				draggable="false"
				style:transform={zoomed
					? `translate(${panX}px, ${panY}px) scale(${zoom})`
					: undefined}
			/>
		{/if}
	{:else}
		<span
			class="size-10 animate-spin rounded-full border-4 border-white/30 border-t-white"
		></span>
	{/if}

	<div
		class="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-xs text-white"
	>
		{index + 1} / {items.length}
	</div>
	{#if saveNote}
		<div
			class="absolute bottom-16 left-1/2 -translate-x-1/2 rounded-full bg-black/85 px-4 py-1.5 text-sm font-medium text-white"
		>
			{saveNote}
		</div>
	{/if}
</div>
