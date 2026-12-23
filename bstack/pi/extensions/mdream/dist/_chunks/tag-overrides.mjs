import { TagIdMap } from "./const.mjs";
function checkClean(options) {
	const clean = options.clean;
	if (clean && typeof clean.apply !== "function") throw new TypeError("The clean option needs cleanup rules from clean(). Import it from '@mdream/js/clean'.");
}
const CONVERTER_OPTIONS = "origin, tagOverrides, clean, wrapWidth, plugins";
const SPLITTER_OPTIONS = `${CONVERTER_OPTIONS}, headersToSplitOn, returnEachLine, stripHeaders, chunkSize, chunkOverlap, lengthFunction, keepSeparator`;
function isConverterOption(key) {
	switch (key) {
		case "origin":
		case "tagOverrides":
		case "clean":
		case "wrapWidth":
		case "plugins": return true;
	}
	return false;
}
function isSplitterOption(key) {
	switch (key) {
		case "headersToSplitOn":
		case "returnEachLine":
		case "stripHeaders":
		case "chunkSize":
		case "chunkOverlap":
		case "lengthFunction":
		case "keepSeparator": return true;
	}
	return false;
}
function unknownOptionMessage(key, validOptions) {
	switch (key) {
		case "minimal":
		case "preset": return `@mdream/js has no \`${key}\` option. Use withMinimalPreset() from '@mdream/js/preset/minimal': htmlToMarkdown(html, withMinimalPreset({ origin })).`;
		case "format": return "@mdream/js has no `format` option. Use htmlToText() from '@mdream/js/text' or htmlToSafeHtml() from '@mdream/js/html'.";
		case "hooks": return "@mdream/js has no `hooks` option. Pass the hooks in `plugins`.";
		case "cleanUrls": return "@mdream/js has no `cleanUrls` option. Pass { clean: clean({ urls: true }) } with clean from '@mdream/js/clean'.";
		case "frontmatter":
		case "isolateMain":
		case "tailwind":
		case "filter":
		case "extraction": return `@mdream/js has no \`${key}\` option. Pass { plugins: [${key}Plugin()] } with ${key}Plugin from '@mdream/js/plugins'.`;
	}
	return `@mdream/js has no \`${key}\` option. Valid options: ${validOptions}.`;
}
function assertEngineOptions(options, entry = "converter") {
	const splitter = entry === "splitter";
	for (const key in options) {
		if (isConverterOption(key) || splitter && isSplitterOption(key)) continue;
		if (options[key] !== void 0) throw new TypeError(unknownOptionMessage(key, splitter ? SPLITTER_OPTIONS : CONVERTER_OPTIONS));
	}
	const plugins = options.plugins;
	if (plugins != null && !Array.isArray(plugins)) throw new TypeError("@mdream/js takes `plugins` as an array, such as { plugins: [frontmatterPlugin()] } with frontmatterPlugin from '@mdream/js/plugins'.");
}
function processPluginsForEvent(event, plugins, state, processEvent, onSkipped) {
	state.depth = event.node.depth;
	if (plugins?.length) {
		if (event.node.type === 1 && event.type === 0) {
			const element = event.node;
			let hasCheckedAttributes = false;
			for (let index = 0; index < plugins.length; index++) {
				const plugin = plugins[index];
				if (plugin === void 0) throw new TypeError("Plugin arrays must not contain undefined entries.");
				if (plugin.processAttributes) {
					if (!hasCheckedAttributes) {
						hasCheckedAttributes = true;
						if (!Object.isExtensible(element.attributes)) element.attributes = { ...element.attributes };
					}
					plugin.processAttributes(element, state);
				}
			}
		}
		let shouldSkip = false;
		for (let index = 0; index < plugins.length; index++) {
			const plugin = plugins[index];
			if (plugin === void 0) throw new TypeError("Plugin arrays must not contain undefined entries.");
			const res = plugin.beforeNodeProcess?.(event, state);
			if (typeof res === "object") shouldSkip = res.skip;
		}
		if (shouldSkip) {
			onSkipped?.(event);
			return true;
		}
		if (event.node.type === 1) {
			const element = event.node;
			const fn = event.type === 0 ? "onNodeEnter" : "onNodeExit";
			let pluginOutputs;
			for (let index = 0; index < plugins.length; index++) {
				const plugin = plugins[index];
				if (plugin === void 0) throw new TypeError("Plugin arrays must not contain undefined entries.");
				if (plugin[fn]) {
					const result = plugin[fn](element, state);
					if (result) (pluginOutputs ??= []).push(result);
				}
			}
			if (pluginOutputs) element.pluginOutput = element.pluginOutput ? element.pluginOutput.concat(pluginOutputs) : pluginOutputs;
		} else if (event.node.type === 2 && event.type === 0) {
			const textNode = event.node;
			for (let index = 0; index < plugins.length; index++) {
				const plugin = plugins[index];
				if (plugin === void 0) throw new TypeError("Plugin arrays must not contain undefined entries.");
				if (plugin.processTextNode) {
					const result = plugin.processTextNode(textNode, state);
					if (result) {
						if (result.skip) {
							textNode.excludedFromMarkdown = true;
							return true;
						}
						textNode.value = result.content;
					}
				}
			}
		}
	}
	processEvent(event);
	return false;
}
function endPlugins(plugins, state) {
	if (!plugins) return;
	for (let index = 0; index < plugins.length; index++) {
		const plugin = plugins[index];
		if (plugin === void 0) throw new TypeError("Plugin arrays must not contain undefined entries.");
		plugin.onDocumentEnd?.(state);
	}
}
function buildTagOverrideHandlers(overrides, tagHandlers) {
	const result = /* @__PURE__ */ new Map();
	for (const tagName in overrides) {
		const override = overrides[tagName];
		if (!override) continue;
		if (typeof override === "string") {
			const targetId = TagIdMap[override];
			if (targetId !== void 0) result.set(tagName, {
				...tagHandlers[targetId],
				aliasTagId: targetId
			});
			continue;
		}
		const baseId = TagIdMap[tagName];
		const baseHandler = baseId === void 0 ? void 0 : tagHandlers[baseId];
		const handler = baseHandler ? { ...baseHandler } : baseId === void 0 ? { isInline: true } : {};
		if (override.enter !== void 0) {
			const output = override.enter;
			handler.enter = () => output;
			handler.literalEnter = true;
			let hashes = 0;
			while (hashes < 7 && output.charCodeAt(hashes) === 35) hashes++;
			handler.literalEnterHeading = hashes > 0 && hashes <= 6 && (output.charCodeAt(hashes) === 32 || output.charCodeAt(hashes) === 9);
		}
		if (override.exit !== void 0) {
			const output = override.exit;
			handler.exit = () => output;
			handler.literalExit = true;
			handler.literalExitHasOutput = output.length > 0;
		}
		if (override.spacing !== void 0) handler.spacing = override.spacing;
		if (override.isInline !== void 0) handler.isInline = override.isInline;
		if (override.isSelfClosing !== void 0) handler.isSelfClosing = override.isSelfClosing;
		if (override.collapsesInnerWhiteSpace !== void 0) handler.collapsesInnerWhiteSpace = override.collapsesInnerWhiteSpace;
		result.set(tagName, handler);
	}
	return result;
}
export { assertEngineOptions, buildTagOverrideHandlers, checkClean, endPlugins, processPluginsForEvent };
