import "./const.mjs";
import { isInsideHeading, noteBufferRewrite, outputLeadLength, trimOutputStart } from "./url.mjs";
import { createMarkdownProcessor, isAsciiWhitespace, lineOpensRawHtmlBlock, stripBlockquoteListIndent, tagHandlers, trimAsciiWhitespaceEnd } from "./markdown-processor.mjs";
import { assertEngineOptions, buildTagOverrideHandlers, checkClean, endPlugins, processPluginsForEvent } from "./tag-overrides.mjs";
import { commitPlainTextPrefix, finalizeParse, parseHtmlStream } from "./parse.mjs";
import { resolvePlugins } from "./plugin.mjs";
function resetBufferScanCursors(scan) {
	scan[1] = 0;
	scan[2] = 0;
	scan[3] = 0;
	scan[4] = 0;
}
function flushBlockquoteLines(state) {
	const buffer = state.buffer;
	const frames = state.blockquotes;
	let start = buffer.length;
	let previous = -1;
	for (const frame of frames) {
		if (frame.fragment < previous) return false;
		start = Math.min(start, frame.fragment);
		previous = frame.fragment;
	}
	let length = 0;
	for (let index = start; index < buffer.length; index++) length += buffer[index].length;
	if (length < 8192) return false;
	const content = buffer.slice(start).join("");
	const stableEnd = trimAsciiWhitespaceEnd(content).length;
	let end = content.lastIndexOf("\n", stableEnd - 1) + 1;
	while (end >= 2 && content.charCodeAt(end - 2) === 10) end--;
	if (end === 0) return false;
	const starts = [];
	for (const frame of frames) {
		let offset = 0;
		for (let index = start; index < frame.fragment; index++) offset += buffer[index].length;
		if (offset >= end || starts.length > 0 && offset < starts[starts.length - 1]) return false;
		starts.push(offset);
	}
	let quoted = content.slice(0, end);
	for (let index = frames.length - 1; index >= 0; index--) {
		const frame = frames[index];
		const offset = starts[index];
		const prefix = `${frame.listIndent}>`;
		const body = quoted.slice(offset, -1);
		quoted = `${quoted.slice(0, offset) + body.split("\n").map((line) => {
			const unindented = stripBlockquoteListIndent(line, frame.listIndent);
			return unindented ? `${prefix} ${unindented}` : prefix;
		}).join("\n")}\n`;
	}
	let cut = start;
	let remaining = end;
	while (remaining >= buffer[cut].length) {
		remaining -= buffer[cut].length;
		cut++;
	}
	const tail = buffer.slice(cut);
	if (remaining !== 0) {
		const original = tail[0];
		tail[0] = original.slice(remaining);
		if (cut === buffer.length - 1 && state.lastContentCache === original) state.lastContentCache = tail[0];
	}
	buffer.length = start;
	buffer.push(quoted);
	for (const fragment of tail) buffer.push(fragment);
	for (const frame of frames) {
		frame.fragment = start + 1;
		frame.itemSeparatorFragments = 0;
		frame.followsWhitespace = true;
	}
	noteBufferRewrite(state);
	return true;
}
function prepareQuoteOutput(state, bufferScan, quoteScan) {
	const owner = state.blockquotes[0];
	let start = owner.fragment;
	for (let index = 1; index < state.blockquotes.length; index++) start = Math.min(start, state.blockquotes[index].fragment);
	if (!quoteScan || quoteScan.owner !== owner || quoteScan.depth !== state.blockquotes.length || quoteScan.start !== start || state.buffer[quoteScan.fragment - 1] !== quoteScan.lastFragment) quoteScan = {
		owner,
		depth: state.blockquotes.length,
		start,
		fragment: start,
		lastFragment: void 0,
		length: 0,
		newline: -1,
		settledEnd: -1,
		attemptedEnd: -1
	};
	for (; quoteScan.fragment < state.buffer.length; quoteScan.fragment++) {
		const fragment = state.buffer[quoteScan.fragment];
		const lastNewline = fragment.lastIndexOf("\n");
		const contentEnd = trimAsciiWhitespaceEnd(fragment).length;
		if (contentEnd > 0) {
			const settled = lastNewline < contentEnd ? lastNewline : fragment.lastIndexOf("\n", contentEnd - 1);
			quoteScan.settledEnd = settled === -1 ? quoteScan.newline : quoteScan.length + settled;
		}
		if (lastNewline !== -1) quoteScan.newline = quoteScan.length + lastNewline;
		quoteScan.length += fragment.length;
		quoteScan.lastFragment = fragment;
	}
	if (quoteScan.length >= 8192 && quoteScan.settledEnd > quoteScan.attemptedEnd) {
		quoteScan.attemptedEnd = quoteScan.settledEnd;
		const lineLead = lineOpensRawHtmlBlock(state.buffer, bufferScan);
		if (flushBlockquoteLines(state)) {
			quoteScan = void 0;
			bufferScan[5] = lineLead;
			bufferScan[1] = 0;
			bufferScan[2] = 0;
			bufferScan[3] = 0;
			bufferScan[4] = 0;
		}
	}
	return quoteScan;
}
function createMarkdownDrain(context, _hasPlugins) {
	const { state, options, bufferScan } = context;
	let lastYieldedLength = 0;
	let hasYieldedContent = false;
	let quoteScan;
	function prepareDrain(final) {
		context.settleItemMarker();
		if (!final && state.blockquotes.length > 0 && !state.outputPositions && context.getNonQuoteHeldOutputFragment() === Infinity) quoteScan = prepareQuoteOutput(state, bufferScan, quoteScan);
		else quoteScan = void 0;
		return context.getHeldOutputFragment(final);
	}
	function observeStableOutput(content, end) {
		bufferScan[5] = lineOpensRawHtmlBlock(state.buffer, bufferScan);
		if (!context.inRawHtmlRegion() || bufferScan[0]) return;
		let start = 0;
		const scannedTo = bufferScan[1] > state.buffer.length ? 0 : bufferScan[1];
		for (let index = 0; index < scannedTo; index++) start += state.buffer[index].length;
		const blankLine = content.indexOf("\n\n", Math.max(0, start - 1));
		if (blankLine !== -1 && blankLine + 2 <= end) bufferScan[0] = true;
	}
	function compactHeldPrefix(fragment, content, start) {
		if (start <= 0) return 0;
		if (state.blockquotes.length > 0) {
			if (state.outputPositions || context.getNonQuoteHeldOutputFragment() !== Infinity) return 0;
			state.buffer.splice(0, fragment, content.slice(start));
			noteBufferRewrite(state);
			for (const frame of state.blockquotes) frame.fragment -= fragment - 1;
		} else if (!context.compactPrefix(fragment, content.slice(start))) return 0;
		quoteScan = void 0;
		bufferScan[1] = Math.max(0, bufferScan[1] - fragment + 1);
		bufferScan[2] = 1;
		bufferScan[3] = bufferScan[5] === void 0 ? 1 : 0;
		bufferScan[4] = 0;
		return start;
	}
	function noteDrained(content, end) {
		if (!state.drainedContent && end > outputLeadLength(content)) state.drainedContent = true;
	}
	function getMarkdownChunk(final = false) {
		if (context.holdsOutput) return final ? context.getMarkdown() : "";
		const heldFragment = prepareDrain(final);
		const fragmentHeld = heldFragment !== Infinity;
		const content = fragmentHeld ? state.buffer.slice(0, heldFragment).join("") : state.buffer.join("");
		const currentContent = hasYieldedContent ? content : trimOutputStart(content);
		const leadingTrimmed = content.length - currentContent.length;
		const yieldedLength = Math.max(0, lastYieldedLength - leadingTrimmed);
		const inPre = state.depthMap[34] !== 0 && state.preFenceOwnerDepth !== 0;
		let stableLength = currentContent.length;
		let retainMutableFragments = false;
		if (inPre && !fragmentHeld) {
			const trailingCode = currentContent.charCodeAt(stableLength - 1);
			while (stableLength > 0 && currentContent.charCodeAt(stableLength - 1) === 32) stableLength--;
			retainMutableFragments = stableLength < currentContent.length;
			if (state.lastTextNode?.containsWhitespace && isAsciiWhitespace(trailingCode)) {
				stableLength = trimAsciiWhitespaceEnd(currentContent).length;
				retainMutableFragments = stableLength < currentContent.length;
			}
		} else {
			let holdVerticalTabs;
			while (stableLength > 0) {
				const code = currentContent.charCodeAt(stableLength - 1);
				if (!isAsciiWhitespace(code)) {
					if (code !== 11) break;
					holdVerticalTabs ??= !final && !!(state.depthMap[16] || state.depthMap[17] || state.depthMap[14] || state.depthMap[15] || state.depthMap[90] || state.depthMap[91] || state.depthMap[18] || state.depthMap[110] || state.depthMap[111]);
					if (!holdVerticalTabs) break;
				}
				stableLength--;
			}
			retainMutableFragments = stableLength < currentContent.length;
		}
		const headingHeld = !final && isInsideHeading(state.depthMap);
		if (headingHeld) {
			let headingPos = stableLength;
			while (headingPos > 0) {
				const code = currentContent.charCodeAt(headingPos - 1);
				if (code !== 35 && code !== 32 && code !== 9) break;
				headingPos--;
			}
			if (headingPos < stableLength) stableLength = headingPos;
		}
		if (stableLength < yieldedLength) stableLength = yieldedLength;
		const newContent = currentContent.slice(yieldedLength, stableLength);
		if (newContent || hasYieldedContent) lastYieldedLength = stableLength + leadingTrimmed;
		if (newContent && !hasYieldedContent) {
			hasYieldedContent = true;
			context.markYielded();
		}
		const wrapping = !!options.wrapWidth;
		if (hasYieldedContent && fragmentHeld && !headingHeld && !inPre && (!wrapping || leadingTrimmed === 0)) {
			observeStableOutput(content, stableLength + leadingTrimmed);
			let retainedStart = stableLength + leadingTrimmed - 17;
			if (wrapping) retainedStart = Math.min(retainedStart, content.lastIndexOf("\n", stableLength + leadingTrimmed - 1));
			const removed = compactHeldPrefix(heldFragment, content, Math.max(0, retainedStart));
			noteDrained(content, removed);
			lastYieldedLength -= removed;
		}
		if (hasYieldedContent && !fragmentHeld && !headingHeld && (!retainMutableFragments || !inPre) && (!wrapping || leadingTrimmed === 0)) {
			observeStableOutput(content, stableLength + leadingTrimmed);
			let contextStart = stableLength - 17;
			if (wrapping) {
				const lineStart = currentContent.lastIndexOf("\n", stableLength - 1);
				if (lineStart < contextStart) contextStart = lineStart;
			}
			if (retainMutableFragments && leadingTrimmed === 0) {
				const lastFragment = state.buffer.at(-1);
				const fragmentStart = currentContent.length - lastFragment.length;
				const tailStart = Math.max(0, Math.min(contextStart, fragmentStart));
				const emittedTail = currentContent.slice(tailStart, fragmentStart);
				const stableTailLength = Math.max(0, Math.min(stableLength, fragmentStart) - tailStart);
				const stableTail = emittedTail.slice(0, stableTailLength);
				const mutableTail = emittedTail.slice(stableTailLength);
				noteDrained(currentContent, tailStart);
				state.buffer.length = 0;
				resetBufferScanCursors(bufferScan);
				if (stableTail) state.buffer.push(stableTail);
				bufferScan[1] = state.buffer.length;
				if (mutableTail) state.buffer.push(mutableTail);
				state.buffer.push(lastFragment);
				noteBufferRewrite(state);
				lastYieldedLength = stableLength - tailStart;
			} else if (!retainMutableFragments) {
				const tailStart = Math.max(0, contextStart);
				const emittedTail = currentContent.slice(tailStart, stableLength);
				noteDrained(currentContent, tailStart);
				state.buffer.length = 0;
				resetBufferScanCursors(bufferScan);
				if (emittedTail) state.buffer.push(emittedTail);
				noteBufferRewrite(state);
				lastYieldedLength = emittedTail.length;
			}
			if (!retainMutableFragments) bufferScan[1] = state.buffer.length;
			bufferScan[2] = state.buffer.length;
			if (bufferScan[5] === void 0) bufferScan[3] = state.buffer.length;
		}
		return newContent;
	}
	function drainKeepingDroppedPair(final = false) {
		const pending = state.droppedPairAt === state.buffer.length;
		const chunk = getMarkdownChunk(final);
		state.droppedPairAt = pending ? state.buffer.length : void 0;
		return chunk;
	}
	return { getMarkdownChunk: drainKeepingDroppedPair };
}
async function* streamHtmlToMarkdown$1(htmlStream, options = {}, resolvedPlugins = [], tagOverrideHandlers) {
	if (!htmlStream) throw new Error("Invalid HTML stream provided");
	const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
	const reader = htmlStream.getReader();
	const processor = createMarkdownProcessor(options, (context) => createMarkdownDrain(context, resolvedPlugins.length > 0));
	const parseState = {
		depthMap: processor.state.depthMap,
		depth: 0,
		resolvedPlugins,
		tagHandlers,
		tagOverrideHandlers,
		plainText: false,
		urlBaseTarget: processor.state,
		discardExcludedText: resolvedPlugins.length === 0
	};
	const handleEvent = resolvedPlugins.length ? (event) => processPluginsForEvent(event, resolvedPlugins, processor.state, processor.processEvent, processor.skipEvent) : processor.processEvent;
	const incrementalPlainText = resolvedPlugins.length === 0 && !options.wrapWidth && !tagOverrideHandlers?.size;
	let remainingHtml = "";
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value === "") continue;
			const decoded = typeof value === "string" ? decoder.decode() + value : decoder.decode(value, { stream: true });
			const htmlContent = `${remainingHtml}${decoded}`;
			remainingHtml = parseHtmlStream(htmlContent, parseState, handleEvent);
			if (incrementalPlainText) remainingHtml = commitPlainTextPrefix(remainingHtml, parseState, handleEvent);
			const chunk = processor.getMarkdownChunk();
			if (chunk) yield chunk;
		}
		const decoderTail = decoder.decode();
		const finalHtml = remainingHtml + decoderTail;
		const leftover = finalHtml ? parseHtmlStream(finalHtml, parseState, handleEvent) : "";
		finalizeParse(leftover, parseState, handleEvent);
		endPlugins(resolvedPlugins, processor.state);
		const finalChunk = processor.getMarkdownChunk(true);
		if (finalChunk) yield finalChunk;
	} finally {
		reader.releaseLock();
	}
}
function htmlToMarkdown(html, options = {}) {
	assertEngineOptions(options);
	checkClean(options);
	const tagOverrideHandlers = options.tagOverrides ? buildTagOverrideHandlers(options.tagOverrides, tagHandlers) : void 0;
	const plugins = resolvePlugins(options.plugins);
	const processor = createMarkdownProcessor(options);
	const parseState = {
		depthMap: processor.state.depthMap,
		depth: 0,
		resolvedPlugins: plugins,
		tagHandlers,
		tagOverrideHandlers,
		plainText: false,
		urlBaseTarget: processor.state
	};
	const handleEvent = plugins.length ? (event) => processPluginsForEvent(event, plugins, processor.state, processor.processEvent, processor.skipEvent) : processor.processEvent;
	const leftover = parseHtmlStream(html, parseState, handleEvent);
	finalizeParse(leftover, parseState, handleEvent);
	endPlugins(plugins, processor.state);
	return processor.getMarkdown();
}
function streamHtmlToMarkdown(htmlStream, options = {}) {
	assertEngineOptions(options);
	checkClean(options);
	const tagOverrideHandlers = options.tagOverrides ? buildTagOverrideHandlers(options.tagOverrides, tagHandlers) : void 0;
	return streamHtmlToMarkdown$1(htmlStream, options, resolvePlugins(options.plugins), tagOverrideHandlers);
}
export { htmlToMarkdown, streamHtmlToMarkdown };
