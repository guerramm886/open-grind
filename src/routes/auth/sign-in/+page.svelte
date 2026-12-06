<script>
	import { isWebServer } from "$lib/platform/os";
	import SignInForm from "./SignInForm.svelte";
</script>

<svelte:head>
	<title>Sign In</title>
</svelte:head>
<SignInForm />
{#if isWebServer()}
	<!-- Signed out (or the account is gone): the saved photos and videos are
	     still here, by person, without signing in to Grindr. -->
	<a
		href="/baul"
		class="fixed bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-secondary px-4 py-2 text-sm text-foreground"
		>Ver el Baúl de fotos y videos</a
	>
{/if}
