<script lang="ts">
	import ArrowLeftIcon from "phosphor-svelte/lib/ArrowLeftIcon";

	import BackLink from "$lib/components/navigation/BackLink.svelte";
	import ProgressiveBlur from "$lib/components/shared/ProgressiveBlur.svelte";
	import { Skeleton } from "$lib/components/ui/skeleton";
	import { topChrome } from "$lib/util/screen-chrome.svelte";
	import { getConversationState } from "../conversation-state.svelte";
	import ChatDecisionButtons from "./ChatDecisionButtons.svelte";
	import ConversationNavBarProfile from "./ConversationNavBarProfile.svelte";
	import OldChatsStrip from "./OldChatsStrip.svelte";
	import ReceivedMediaStrip from "./ReceivedMediaStrip.svelte";

	const conversationState = $derived(getConversationState()());
</script>

<ProgressiveBlur
	direction="topToBottom"
	class="absolute z-10 w-full shrink-0"
	bgClass="bg-linear-to-b max-split:from-background split:from-card to-transparent"
	contentClass="flex flex-col"
	tag="nav"
	aria-label="Conversation"
	{@attach topChrome}
>
	<div class="flex h-19 w-full items-center">
	<BackLink
		href="/chat"
		label="Volver a chats"
		class="flex h-full w-19 items-center justify-center"
	>
		<ArrowLeftIcon size={32} />
	</BackLink>
	{#if conversationState.profile !== null}
		<ConversationNavBarProfile profile={conversationState.profile} />
		<ChatDecisionButtons
			profileId={conversationState.profile.profileId}
			conversationId={conversationState.conversationId}
			name={conversationState.profile.name ?? null}
		/>
		<div class="w-2 shrink-0"></div>
	{:else if conversationState.error}
		<span class="flex-1">No se pudo cargar la conversación</span>
	{:else}
		<div class="flex flex-1 items-center gap-3 py-4 ps-0">
			<Skeleton class="size-avatar rounded-full" />
			<div class="flex flex-col gap-2">
				<Skeleton class="h-4 w-20 rounded-md" />
				<Skeleton class="h-3 w-12 rounded-md" />
			</div>
		</div>
	{/if}
	</div>
	{#if conversationState.profile !== null}
		<ReceivedMediaStrip />
		<OldChatsStrip
			profileId={conversationState.profile.profileId}
			conversationId={conversationState.conversationId}
		/>
	{/if}
</ProgressiveBlur>
