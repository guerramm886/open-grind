import { cubicOut } from "svelte/easing";

export function hasScrollableOverflowY(el: Element): boolean {
	const { overflowY } = getComputedStyle(el);
	return overflowY === "auto" || overflowY === "scroll";
}

export function nearestScrollableAncestor(node: Element): Element | null {
	let el = node.parentElement;
	while (el) {
		if (hasScrollableOverflowY(el)) return el;
		el = el.parentElement;
	}
	return null;
}

// Asking for an element's style right after others were added to the page
// makes the browser work out the whole page's styles again. A screen with
// hundreds of photos asked once per photo while they were being added, which
// froze it for seconds. So the questions wait until the page is done being
// built and are all answered together, each ancestor looked at once.
type Waiting = { node: Element; use: (scroller: Element | null) => void };
let waiting: Waiting[] = [];

function answerWaiting(): void {
	const batch = waiting;
	waiting = [];
	const known = new Map<Element, Element | null>();
	for (const { node, use } of batch) {
		const walked: Element[] = [];
		let found: Element | null = null;
		for (let el = node.parentElement; el; el = el.parentElement) {
			const cached = known.get(el);
			if (cached !== undefined) {
				found = cached;
				break;
			}
			if (hasScrollableOverflowY(el)) {
				found = el;
				break;
			}
			walked.push(el);
		}
		// Whatever was passed on the way up scrolls inside the same one.
		for (const el of walked) known.set(el, found);
		use(found);
	}
}

/** Like nearestScrollableAncestor, answered a moment later (same tick) and
 *  together with everyone else who asked. Returns a way to stop waiting. */
export function whenScrollerKnown(
	node: Element,
	use: (scroller: Element | null) => void,
): () => void {
	const entry: Waiting = { node, use };
	if (waiting.length === 0) queueMicrotask(answerWaiting);
	waiting.push(entry);
	return () => {
		entry.use = () => {};
	};
}

export function glideScrollTop({
	element,
	durationMs,
	onLanded,
}: {
	element: HTMLElement;
	durationMs: number;
	onLanded: () => void;
}): () => void {
	const from = element.scrollTop;
	const start = performance.now();
	let frame = requestAnimationFrame(function step(now) {
		const progress = Math.min(1, Math.max(0, now - start) / durationMs);
		element.scrollTop = from * (1 - cubicOut(progress));
		if (progress < 1) frame = requestAnimationFrame(step);
		else onLanded();
	});
	return () => cancelAnimationFrame(frame);
}
