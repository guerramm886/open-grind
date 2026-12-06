<script lang="ts">
	// Full-screen camera that reads a QR by itself (jsQR, no Google services).
	import jsQR from "jsqr";
	import { onDestroy, onMount } from "svelte";

	import { Button } from "$lib/components/ui/button";

	let {
		onResult,
		onClose,
	}: { onResult: (text: string) => void; onClose: () => void } = $props();

	let video = $state<HTMLVideoElement>();
	let problem = $state<string | null>(null);
	let stream: MediaStream | null = null;
	let frame = 0;
	let done = false;
	const canvas = document.createElement("canvas");
	const context = canvas.getContext("2d", { willReadFrequently: true });

	function stop() {
		done = true;
		cancelAnimationFrame(frame);
		for (const track of stream?.getTracks() ?? []) track.stop();
		stream = null;
	}

	function scan() {
		if (done) return;
		const element = video;
		if (element && context && element.readyState >= 2) {
			// Small frames are enough for a QR and keep old phones fast.
			const scale = Math.min(1, 640 / Math.max(element.videoWidth, 1));
			const width = Math.round(element.videoWidth * scale);
			const height = Math.round(element.videoHeight * scale);
			if (width > 0 && height > 0) {
				canvas.width = width;
				canvas.height = height;
				context.drawImage(element, 0, 0, width, height);
				const image = context.getImageData(0, 0, width, height);
				const code = jsQR(image.data, width, height, {
					inversionAttempts: "dontInvert",
				});
				if (code && code.data) {
					stop();
					onResult(code.data);
					return;
				}
			}
		}
		frame = requestAnimationFrame(scan);
	}

	onMount(async () => {
		try {
			stream = await navigator.mediaDevices.getUserMedia({
				video: { facingMode: { ideal: "environment" } },
				audio: false,
			});
			if (done || !video) {
				stop();
				return;
			}
			video.srcObject = stream;
			await video.play();
			frame = requestAnimationFrame(scan);
		} catch (error) {
			problem =
				error instanceof DOMException && error.name === "NotAllowedError"
					? "La app no tiene permiso para usar la cámara. Dáselo en Ajustes del teléfono › Aplicaciones › Martins Grindr › Permisos."
					: `No se pudo abrir la cámara: ${String(error)}`;
		}
	});

	onDestroy(stop);
</script>

<div class="fixed inset-0 z-50 flex flex-col bg-black text-white">
	<div class="relative flex-1 overflow-hidden">
		<!-- svelte-ignore a11y_media_has_caption -->
		<video
			bind:this={video}
			class="absolute inset-0 size-full object-cover"
			playsinline
			muted
		></video>
		<div
			class="pointer-events-none absolute top-1/2 left-1/2 size-64 -translate-x-1/2 -translate-y-1/2 rounded-2xl border-4 border-white/80"
		></div>
	</div>
	<div class="flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
		{#if problem}
			<p class="text-sm text-red-300">{problem}</p>
		{:else}
			<p class="text-sm">Apuntá al QR del otro celular o del Baúl de Home Assistant.</p>
		{/if}
		<Button
			variant="secondary"
			onclick={() => {
				stop();
				onClose();
			}}
		>
			Cancelar
		</Button>
	</div>
</div>
