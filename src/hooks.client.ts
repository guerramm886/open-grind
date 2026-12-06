import type { ClientInit, HandleClientError } from "@sveltejs/kit";

import { installErrorBanner, showError } from "$lib/util/error-banner";
import { ws } from "$lib/ws.svelte";

export const init: ClientInit = () => {
	installErrorBanner();
	ws.connect();
	// Starts the automatic copy to the home server (phone app only).
	void import("$lib/backup/home-server.svelte").catch((error: unknown) =>
		console.error("[home-server] could not start", error),
	);
	// A copy of crosses, notes and phrases that survives the app closing.
	void import("$lib/backup/settings-mirror")
		.then(({ startSettingsMirror }) => startSettingsMirror())
		.catch((error: unknown) =>
			console.error("[settings-mirror] could not start", error),
		);
	// The web version picks up the phone's crosses and phrases.
	void import("$lib/backup/shared-settings.svelte")
		.then(({ startWebSharedSync }) => startWebSharedSync())
		.catch((error: unknown) =>
			console.error("[shared-settings] could not start", error),
		);
};

export const handleError: HandleClientError = ({ error, event }) => {
	console.error("Error during request to", event.url.pathname, ":", error);
	showError(event.url.pathname, error);
};
