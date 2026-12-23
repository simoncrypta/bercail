import { createPlugin } from "./_chunks/plugin.mjs";
import { filterPlugin, frontmatterPlugin, isolateMainPlugin, parseSelector, tailwindPlugin } from "./_chunks/tailwind.mjs";
function extractionPlugin(selectors) {
	const matcherCallbacks = Object.entries(selectors).map(([selector, callback]) => ({
		matcher: parseSelector(selector),
		callback
	}));
	return createPlugin(() => createExtractionHooks(matcherCallbacks));
}
function createExtractionHooks(matcherCallbacks) {
	const trackedElements = /* @__PURE__ */ new Map();
	return createPlugin({
		onNodeEnter(element) {
			let callbacks;
			for (let i = 0; i < matcherCallbacks.length; i++) {
				const { matcher, callback } = matcherCallbacks[i];
				if (matcher.matches(element)) {
					callbacks ||= [];
					callbacks.push(callback);
				}
			}
			if (callbacks) trackedElements.set(element, {
				textContent: "",
				callbacks
			});
		},
		processTextNode(textNode) {
			let currentParent = textNode.parent;
			while (currentParent) {
				const tracked = trackedElements.get(currentParent);
				if (tracked) tracked.textContent += textNode.value;
				currentParent = currentParent.parent;
			}
		},
		onNodeExit(element, state) {
			const tracked = trackedElements.get(element);
			if (tracked) {
				for (let i = 0; i < tracked.callbacks.length; i++) {
					const extractedElement = {
						...element,
						depthMap: element.depthMap,
						attributes: { ...element.attributes },
						textContent: tracked.textContent.trim()
					};
					tracked.callbacks[i](extractedElement, state);
				}
				trackedElements.delete(element);
			}
		}
	});
}
export { createPlugin, extractionPlugin, filterPlugin, frontmatterPlugin, isolateMainPlugin, tailwindPlugin };
