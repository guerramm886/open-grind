<script lang="ts">
	import CaretRightIcon from "phosphor-svelte/lib/CaretRightIcon";
	import ChatsIcon from "phosphor-svelte/lib/ChatsIcon";
	import XIcon from "phosphor-svelte/lib/XIcon";

	import { messageSearch } from "$lib/chat/message-search.svelte";

	// What you and this same person wrote each other from another account of
	// yours (another chat for Grindr). Read from the text kept on this device:
	// only to read, nothing is sent.
	let {
		profileId,
		conversationId,
	}: { profileId: number; conversationId: string } = $props();

	$effect(() => {
		void messageSearch.load();
	});

	const chats = $derived(messageSearch.chatsWith(profileId, conversationId));
	const count = $derived(
		chats.reduce((sum, chat) => sum + chat.lines.length, 0),
	);
	let open = $state(false);

	// The top bar blurs what is behind it, which would keep a full-screen
	// layer inside the bar: it goes straight under the page instead.
	function toBody(node: HTMLElement) {
		document.body.appendChild(node);
		return () => node.remove();
	}

	const when = (at: number) =>
		new Date(at).toLocaleString("es-AR", {
			day: "numeric",
			month: "numeric",
			year: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
		});
</script>

{#if count > 0}
	<button
		type="button"
		class="flex h-9 w-full shrink-0 items-center gap-2 bg-amber-500/20 px-4 text-sm font-medium text-amber-700 backdrop-blur-sm active:bg-amber-500/35 dark:text-amber-300"
		onclick={() => (open = true)}
	>
		<ChatsIcon weight="bold" class="size-5 shrink-0" />
		<span class="truncate">
			Chat anterior desde tu otra cuenta&nbsp;· {count}
			{count === 1 ? "mensaje" : "mensajes"}
		</span>
		<CaretRightIcon weight="bold" class="ms-auto size-4 shrink-0" />
	</button>
{/if}

{#if open}
	<div
		class="fixed inset-0 z-50 flex flex-col bg-background"
		role="dialog"
		aria-modal="true"
		aria-label="Chat anterior"
		{@attach toBody}
	>
		<div class="flex h-14 shrink-0 items-center gap-2 border-b px-4 pt-safe">
			<p class="flex-1 truncate text-base font-semibold">
				Chat anterior · solo lectura
			</p>
			<button
				type="button"
				aria-label="Cerrar"
				class="flex size-10 items-center justify-center rounded-full hover:bg-input/30"
				onclick={() => (open = false)}
			>
				<XIcon weight="bold" class="size-5" />
			</button>
		</div>
		<div class="flex-1 overflow-y-auto px-3 py-3">
			{#each chats as chat (chat.id)}
				<p class="my-3 text-center text-2xs text-muted-foreground">
					{chat.name} · desde tu otra cuenta
				</p>
				{#each chat.lines as [at, mine, text], index (index)}
					<div class={["mb-2 flex", mine === 1 ? "justify-end" : "justify-start"]}>
						<div
							class={[
								"max-w-[80%] rounded-2xl px-3 py-2 text-sm",
								mine === 1
									? "bg-primary text-primary-foreground"
									: "bg-secondary",
							]}
						>
							<p class="break-words whitespace-pre-wrap">{text}</p>
							<p class="mt-0.5 text-2xs opacity-70">{when(at)}</p>
						</div>
					</div>
				{/each}
			{/each}
			<p class="my-4 text-center text-2xs text-muted-foreground">
				Solo el texto guardado en este dispositivo. Las fotos y videos están
				en «Fotos recibidas».
			</p>
		</div>
	</div>
{/if}
