import { whenScrollerKnown } from "$lib/util/scroll";

type ObserveIntersectionOptions = {
	handle?: () => unknown;
	rootMargin?: string;
	once?: boolean;
};

export function observeIntersection(
	node: HTMLElement,
	{ handle, rootMargin, once = false }: ObserveIntersectionOptions,
): { destroy: () => void } {
	if (handle === undefined) return { destroy: () => {} };
	let observer: IntersectionObserver | null = null;
	// What this sits in is found a moment later, together with everything
	// else on the screen (see whenScrollerKnown).
	const stopWaiting = whenScrollerKnown(node, (root) => {
		const watching = new IntersectionObserver(
			(entries) => {
				if (!entries.at(-1)?.isIntersecting) return;
				if (once) watching.disconnect();
				void Promise.resolve(handle()).catch((error: unknown) =>
					console.error(error),
				);
			},
			{ root, rootMargin },
		);
		observer = watching;
		watching.observe(node);
	});
	return {
		destroy: () => {
			stopWaiting();
			observer?.disconnect();
		},
	};
}
