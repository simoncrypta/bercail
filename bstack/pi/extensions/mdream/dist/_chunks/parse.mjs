import { NO_SPACING, TagIdMap, isInsideRawHtmlBlock } from "./const.mjs";
import { decodeHTMLEntities, hasNonWhitespace, leadingWhitespaceLength, parserTagHandlers, resolveOutputUrl, traverseUpToFirstBlockNode, withDocumentBase } from "./url.mjs";
const HTTP_BASE_RE = /^https?:\/\/[^\s/\\?#]/i;
const MAX_BASE_HREF_LENGTH = 2048;
const MAX_ELEMENT_DEPTH = 512;
function captureBaseHref(state, href) {
	const target = state.urlBaseTarget;
	if (!target || href === void 0 || state.depthMap[26] || state.depthMap[78] || state.depth >= MAX_ELEMENT_DEPTH) return;
	state.baseHrefSeen = true;
	const base = resolveOutputUrl(href, void 0, target.options.origin).replace(/[\t\n\r]/g, "");
	if (HTTP_BASE_RE.test(base) && base.length <= MAX_BASE_HREF_LENGTH && new TextEncoder().encode(base).length <= MAX_BASE_HREF_LENGTH) target.options = withDocumentBase(target.options, base);
}
const UNKNOWN_TAG_HANDLER = {
	isInline: true,
	spacing: NO_SPACING
};
const LT_CHAR = 60;
const GT_CHAR = 62;
const SLASH_CHAR = 47;
const EQUALS_CHAR = 61;
const QUOTE_CHAR = 34;
const APOS_CHAR = 39;
const EXCLAMATION_CHAR = 33;
const QUESTION_CHAR = 63;
const AMPERSAND_CHAR = 38;
const HASH_CHAR = 35;
const DASH_CHAR = 45;
const SPACE_CHAR = 32;
const TAB_CHAR = 9;
const NEWLINE_CHAR = 10;
const FORM_FEED_CHAR = 12;
const CARRIAGE_RETURN_CHAR = 13;
const OPEN_BRACKET_CHAR = 91;
const ATTRIBUTE_GAP = 0;
const ATTRIBUTE_NAME = 1;
const ATTRIBUTE_AFTER_NAME = 2;
const ATTRIBUTE_BEFORE_VALUE = 3;
const ATTRIBUTE_QUOTED_VALUE = 4;
const ATTRIBUTE_UNQUOTED_VALUE = 5;
function isAsciiAlpha(code) {
	return code >= 65 && code <= 90 || code >= 97 && code <= 122;
}
function shouldProtectDecodedEntityReferences(state) {
	const depthMap = state.depthMap;
	return !state.plainText && !depthMap[4] && !depthMap[34] && !depthMap[23] && !isInsideRawHtmlBlock(depthMap);
}
function keepsLeadingBlank(node) {
	return node.tagHandler?.isInline ?? node.tagId === -1;
}
const SCRIPT_DATA = 0;
const SCRIPT_DATA_ESCAPED = 1;
const SCRIPT_DATA_ESCAPED_DASH = 2;
const SCRIPT_DATA_ESCAPED_DASH_DASH = 3;
const SCRIPT_DATA_DOUBLE_ESCAPED = 4;
const SCRIPT_DATA_DOUBLE_ESCAPED_DASH = 5;
const SCRIPT_DATA_DOUBLE_ESCAPED_DASH_DASH = 6;
const SCRIPT_SEQUENCE_NO_MATCH = -1;
const SCRIPT_SEQUENCE_INCOMPLETE = -2;
const SCRIPT_SCAN_COMPLETE = -1;
const HEAD_CONTENT_TAGS = /* @__PURE__ */ new Set([
	4,
	5,
	54,
	56,
	53,
	52,
	84,
	78
]);
const CLOSES_P = (() => {
	const t = /* @__PURE__ */ new Uint8Array(113);
	for (const id of [
		36,
		35,
		24,
		33,
		101,
		25,
		98,
		99,
		28,
		7,
		8,
		9,
		10,
		11,
		12,
		22,
		51,
		50,
		105,
		47,
		41,
		88,
		34,
		13,
		40,
		68,
		102,
		106,
		100,
		104,
		45,
		2,
		3,
		75
	]) t[id] = 1;
	return t;
})();
const NEEDS_IMPLIED_END_RECOVERY = (() => {
	const t = CLOSES_P.slice();
	for (const id of [
		26,
		32,
		31,
		30,
		29,
		38,
		39,
		67,
		109,
		65
	]) t[id] = 1;
	return t;
})();
const P_SCOPE_BOUNDARY = /* @__PURE__ */ new Set([
	43,
	32,
	31,
	107,
	28,
	78,
	0,
	24,
	33,
	101,
	25
]);
const LI_SCOPE_BOUNDARY = /* @__PURE__ */ new Set([
	24,
	33,
	28,
	32,
	31,
	107,
	78,
	0
]);
const DL_SCOPE_BOUNDARY = /* @__PURE__ */ new Set([
	101,
	24,
	33,
	25,
	28,
	32,
	31,
	107,
	78,
	0
]);
const CELL_SCOPE_BOUNDARY = /* @__PURE__ */ new Set([
	30,
	29,
	38,
	39,
	28,
	107,
	78,
	0
]);
const A_SCOPE_BOUNDARY = /* @__PURE__ */ new Set([
	35,
	36,
	25,
	24,
	33,
	101,
	98,
	99,
	28,
	32,
	31,
	30,
	107,
	22,
	51,
	50,
	105,
	47,
	41,
	88,
	104,
	40,
	68,
	102,
	43,
	7,
	8,
	9,
	10,
	11,
	12,
	78,
	0
]);
const HEADINGS = /* @__PURE__ */ new Set([
	7,
	8,
	9,
	10,
	11,
	12
]);
const SINGLE_P = /* @__PURE__ */ new Set([35]);
const SINGLE_LI = /* @__PURE__ */ new Set([25]);
const SINGLE_A = /* @__PURE__ */ new Set([26]);
const DT_DD = /* @__PURE__ */ new Set([99, 98]);
const TD_TH = /* @__PURE__ */ new Set([32, 31]);
const TR_CELLS = /* @__PURE__ */ new Set([
	32,
	31,
	30
]);
const SECTION_CELLS = /* @__PURE__ */ new Set([
	32,
	31,
	30,
	29,
	38,
	39,
	107
]);
function closeImpliedTo(state, target, boundary, handleEvent) {
	if (state.flattenedTagName) {
		const id = state.flattenedTagId;
		if (id !== void 0 && target.has(id)) {
			clearFlattenedElements(state);
			return;
		}
		if (id !== void 0 && boundary.has(id)) return;
	}
	let found = false;
	for (let node = state.currentNode; node; node = node.parent) {
		const id = node.tagId;
		if (id !== void 0 && target.has(id)) {
			found = true;
			break;
		}
		if (id !== void 0 && boundary.has(id)) break;
	}
	if (!found) return;
	clearFlattenedElements(state);
	while (state.currentNode) {
		const id = state.currentNode.tagId;
		const isTarget = id !== void 0 && target.has(id);
		closeNode(state.currentNode, state, handleEvent);
		if (isTarget) break;
	}
}
function closeTableContext(state, closeable, handleEvent) {
	if (state.flattenedTagName) {
		const id = state.flattenedTagId;
		if (id === void 0 || !closeable.has(id)) return;
		clearFlattenedElements(state);
	}
	let closeCount = 0;
	let walked = 0;
	for (let node = state.currentNode; node; node = node.parent) {
		const id = node.tagId;
		if (id !== void 0 && closeable.has(id)) {
			walked++;
			closeCount = walked;
		} else if (id === 28 || id === 78 || id === 107) break;
		else walked++;
	}
	for (let i = 0; i < closeCount && state.currentNode; i++) closeNode(state.currentNode, state, handleEvent);
}
function closeSelectTo(state, targetId, handleEvent) {
	if (state.flattenedTagName) {
		const id = state.flattenedTagId;
		if (id === targetId) {
			clearFlattenedElements(state);
			return true;
		}
		if (id === 65 && targetId !== 65 || id === 78) return false;
	}
	let target;
	for (let node = state.currentNode; node; node = node.parent) {
		if (node.tagId === targetId) {
			target = node;
			break;
		}
		if (node.tagId === 65 || node.tagId === 78) break;
	}
	if (!target) return false;
	clearFlattenedElements(state);
	while (state.currentNode && state.currentNode !== target) closeNode(state.currentNode, state, handleEvent);
	closeNode(target, state, handleEvent);
	return true;
}
function parserTagDepth(state, tagId) {
	return (state.depthMap[tagId] || 0) + (state.flattenedTagId === tagId ? state.flattenedTagDepth || 0 : 0);
}
function parserLastTagId(state) {
	return state.flattenedTagName ? state.flattenedTagId : state.currentNode?.tagId;
}
function popParserTop(state, handleEvent) {
	if (state.flattenedTagName) clearFlattenedElements(state);
	else closeNode(state.currentNode, state, handleEvent);
}
function findIncompleteTagResidualIndex(leftover) {
	let index = leftover.indexOf("<");
	while (index !== -1) {
		if (index + 1 === leftover.length) return index;
		const c = leftover.charCodeAt(index + 1);
		if (isAsciiAlpha(c) || c === SLASH_CHAR || c === EXCLAMATION_CHAR || c === QUESTION_CHAR) return index;
		index = leftover.indexOf("<", index + 1);
	}
	return -1;
}
function finalizeParse(leftover, state, handleEvent) {
	if (state.currentNode && isScriptElement(state.currentNode)) {
		pushScriptTextChunk(state, leftover);
		const scriptText = takeScriptText(state);
		if (scriptText) processTextBuffer(scriptText, state, handleEvent);
	} else if (leftover.length > 0) {
		const trailing = state.trailingText || "";
		let text = trailing;
		if (state.currentNode?.tagHandler?.isNonNesting) {
			if (state.rawtextEndTagPending) text = "";
			else if (!(state.discardExcludedText && state.currentNode.tagHandler.excludesTextNodes) && hasNonWhitespace(text)) state.textBufferContainsNonWhitespace = true;
		} else {
			const incompleteTagIndex = findIncompleteTagResidualIndex(trailing);
			if (incompleteTagIndex !== -1) text = trailing.slice(0, incompleteTagIndex);
		}
		if (text) processTextBuffer(text, state, handleEvent);
	}
	state.trailingText = void 0;
	while (state.currentNode) closeNode(state.currentNode, state, handleEvent);
}
const EMPTY_ATTRIBUTES = Object.freeze({});
var ParsedElementNode = class {
	type = 1;
	name;
	attributes;
	parent;
	depth;
	index;
	tagId;
	tagHandler;
	currentWalkIndex;
	childTextNodeIndex;
	containsWhitespace;
	pluginOutput;
	context;
	cachedDepthMap;
	constructor(name, attributes, parent, depth, index, tagId, tagHandler) {
		this.name = name;
		this.attributes = attributes;
		this.parent = parent;
		this.depth = depth;
		this.index = index;
		this.tagId = tagId;
		this.tagHandler = tagHandler;
	}
	get depthMap() {
		if (this.cachedDepthMap) return this.cachedDepthMap;
		const depthMap = /* @__PURE__ */ new Uint16Array(113);
		if (this.tagId >= 0 && this.tagId < 113) depthMap[this.tagId] = 1;
		let node = this.parent;
		while (node) {
			const tagId = node.tagId;
			if (tagId !== void 0 && tagId >= 0 && tagId < 113) depthMap[tagId] = (depthMap[tagId] || 0) + 1;
			node = node.parent;
		}
		this.cachedDepthMap = depthMap;
		return depthMap;
	}
};
function isWhitespace(charCode) {
	return charCode === SPACE_CHAR || charCode === TAB_CHAR || charCode === NEWLINE_CHAR || charCode === FORM_FEED_CHAR || charCode === CARRIAGE_RETURN_CHAR;
}
function scriptSequenceEnd(html, nameStart) {
	const name = "script";
	for (let offset = 0; offset < 6; offset++) {
		const index = nameStart + offset;
		if (index >= html.length) return SCRIPT_SEQUENCE_INCOMPLETE;
		if ((html.charCodeAt(index) | 32) !== name.charCodeAt(offset)) return SCRIPT_SEQUENCE_NO_MATCH;
	}
	const delimiterIndex = nameStart + 6;
	if (delimiterIndex >= html.length) return SCRIPT_SEQUENCE_INCOMPLETE;
	const delimiter = html.charCodeAt(delimiterIndex);
	return delimiter === GT_CHAR || delimiter === SLASH_CHAR || isWhitespace(delimiter) ? delimiterIndex + 1 : SCRIPT_SEQUENCE_NO_MATCH;
}
function inInertRawText(state) {
	const node = state.currentNode;
	const handler = node?.tagHandler;
	return !!handler?.isNonNesting && !!handler.excludesTextNodes && node.tagId !== 4 && !isScriptElement(node);
}
function isScriptElement(node) {
	return node.tagId === 52 && node.name === "script";
}
function scriptScanResult(parseState, scriptState, result) {
	parseState.scriptDataState = scriptState;
	return result;
}
function findScriptEndTag(html, start, parseState) {
	let state = parseState.scriptDataState ?? SCRIPT_DATA;
	let i = start;
	while (i < html.length) {
		const charCode = html.charCodeAt(i);
		if (charCode === LT_CHAR) {
			if (i + 1 === html.length) return scriptScanResult(parseState, state, -i - 2);
			const next = html.charCodeAt(i + 1);
			if (state === SCRIPT_DATA) {
				if (next === SLASH_CHAR) {
					const sequenceEnd = scriptSequenceEnd(html, i + 2);
					if (sequenceEnd >= 0) return scriptScanResult(parseState, state, i);
					if (sequenceEnd === SCRIPT_SEQUENCE_INCOMPLETE) return scriptScanResult(parseState, state, -i - 2);
				} else if (next === EXCLAMATION_CHAR) {
					const marker = "<!--";
					const available = Math.min(html.length - i, 4);
					if (html.startsWith(marker.substring(0, available), i)) {
						if (available < 4) return scriptScanResult(parseState, state, -i - 2);
						state = SCRIPT_DATA_ESCAPED_DASH_DASH;
						i += 4;
						continue;
					}
				}
			} else {
				const escaped = state < SCRIPT_DATA_DOUBLE_ESCAPED;
				state = escaped ? SCRIPT_DATA_ESCAPED : SCRIPT_DATA_DOUBLE_ESCAPED;
				const isEndTag = next === SLASH_CHAR;
				if (isEndTag || escaped) {
					const sequenceEnd = scriptSequenceEnd(html, i + (isEndTag ? 2 : 1));
					if (sequenceEnd >= 0) {
						if (isEndTag) {
							if (escaped) return scriptScanResult(parseState, state, i);
							state = SCRIPT_DATA_ESCAPED;
						} else state = SCRIPT_DATA_DOUBLE_ESCAPED;
						i = sequenceEnd;
						continue;
					}
					if (sequenceEnd === SCRIPT_SEQUENCE_INCOMPLETE) return scriptScanResult(parseState, state, -i - 2);
				}
			}
		} else if (charCode === DASH_CHAR) {
			if (state === SCRIPT_DATA_ESCAPED || state === SCRIPT_DATA_ESCAPED_DASH) state++;
			else if (state === SCRIPT_DATA_DOUBLE_ESCAPED || state === SCRIPT_DATA_DOUBLE_ESCAPED_DASH) state++;
		} else if (state === SCRIPT_DATA_ESCAPED_DASH || state === SCRIPT_DATA_ESCAPED_DASH_DASH) state = charCode === GT_CHAR && state === SCRIPT_DATA_ESCAPED_DASH_DASH ? SCRIPT_DATA : SCRIPT_DATA_ESCAPED;
		else if (state === SCRIPT_DATA_DOUBLE_ESCAPED_DASH || state === SCRIPT_DATA_DOUBLE_ESCAPED_DASH_DASH) state = charCode === GT_CHAR && state === SCRIPT_DATA_DOUBLE_ESCAPED_DASH_DASH ? SCRIPT_DATA : SCRIPT_DATA_DOUBLE_ESCAPED;
		i++;
	}
	return scriptScanResult(parseState, state, SCRIPT_SCAN_COMPLETE);
}
function pushScriptTextChunk(state, text) {
	if (!text || state.discardExcludedText && state.currentNode?.tagHandler?.excludesTextNodes) return;
	(state.scriptTextChunks ??= []).push(text);
	state.textBufferContainsNonWhitespace = true;
	state.lastCharWasWhitespace = false;
	state.justClosedTag = false;
}
function scanScriptChunk(html, start, state) {
	const result = findScriptEndTag(html, start, state);
	if (state.discardExcludedText && state.currentNode?.tagHandler?.excludesTextNodes) {
		if ((result === SCRIPT_SCAN_COMPLETE ? html.length : result <= SCRIPT_SEQUENCE_INCOMPLETE ? -result - 2 : result) > start) {
			state.lastCharWasWhitespace = false;
			state.justClosedTag = false;
			state.textBufferContainsWhitespace = false;
		}
		return result;
	}
	if (result === SCRIPT_SCAN_COMPLETE) pushScriptTextChunk(state, html.substring(start));
	else if (result <= SCRIPT_SEQUENCE_INCOMPLETE) pushScriptTextChunk(state, html.substring(start, -result - 2));
	else pushScriptTextChunk(state, html.substring(start, result));
	return result;
}
function takeScriptText(state) {
	const chunks = state.scriptTextChunks;
	const text = chunks?.length ? chunks.length === 1 ? chunks[0] : chunks.join("") : "";
	if (chunks) chunks.length = 0;
	state.scriptDataState = SCRIPT_DATA;
	return text;
}
function normalizeTagName(tagName) {
	for (let i = 0; i < tagName.length; i++) {
		const code = tagName.charCodeAt(i);
		if (code >= 65 && code <= 90) return tagName.toLowerCase();
	}
	return tagName;
}
function effectiveTagId(tagName, fallbackTagId, state) {
	return state.tagOverrideHandlers?.get(tagName)?.aliasTagId ?? fallbackTagId;
}
function matchesClosingTag(node, tagName, tagId, closingIsAlias) {
	if (node.tagId !== tagId) return false;
	if (tagId === -1) return node.name === tagName;
	const nodeIsAlias = node.tagHandler?.aliasTagId !== void 0;
	return node.name === tagName || !nodeIsAlias && !closingIsAlias;
}
function parseHtml(html, options = {}) {
	const events = [];
	const state = {
		depthMap: /* @__PURE__ */ new Uint16Array(113),
		depth: 0,
		resolvedPlugins: options.resolvedPlugins || [],
		tagHandlers: options.tagHandlers
	};
	let remainingHtml = parseHtmlInternal(html, state, (event) => {
		events.push(event);
	});
	if (state.scriptTextChunks?.length) remainingHtml = `${takeScriptText(state)}${remainingHtml}`;
	return {
		events,
		remainingHtml
	};
}
function commitPlainTextPrefix(remainingHtml, state, onEvent) {
	const text = state.trailingText;
	if (!state.textBufferContainsWhitespace || remainingHtml.length < 65536 || !text || text.length < 65536 || state.currentNode?.tagId !== 35 && state.currentNode?.tagId !== 25 || state.hasEncodedHtmlEntity || state.flattenedTagName || state.depthMap[34] || state.depthMap[23] || state.depthMap[28] || isInsideRawHtmlBlock(state.depthMap)) return remainingHtml;
	const boundary = text.lastIndexOf(" ") + 1;
	if (!boundary) return remainingHtml;
	for (let offset = 0; offset < remainingHtml.length; offset++) {
		const code = remainingHtml.charCodeAt(offset);
		if (code !== SPACE_CHAR && !isAsciiAlpha(code) && code !== 44) return remainingHtml;
	}
	const suffix = text.substring(boundary);
	processTextBuffer(text.substring(0, boundary), state, onEvent);
	state.trailingText = suffix;
	state.textBufferContainsWhitespace = false;
	state.textBufferContainsNonWhitespace = suffix.length > 0;
	state.lastCharWasWhitespace = true;
	return suffix;
}
function parseHtmlStream(html, state, onEvent) {
	return parseHtmlInternal(html, state, onEvent);
}
function parseHtmlInternal(htmlChunk, state, handleEvent) {
	let textBuffer = "";
	let runStart = 0;
	let declarationPending = false;
	state.depthMap ??= /* @__PURE__ */ new Uint16Array(113);
	state.depth ??= 0;
	state.lastCharWasWhitespace ??= true;
	state.justClosedTag ??= false;
	state.isFirstTextInElement ??= false;
	state.scriptDataState ??= SCRIPT_DATA;
	state.listItemCounts ??= void 0;
	state.rawtextEndTagPending = false;
	state.entitySeals = void 0;
	let i = 0;
	const chunkLength = htmlChunk.length;
	if (state.currentNode && isScriptElement(state.currentNode)) {
		const scanResult = scanScriptChunk(htmlChunk, i, state);
		if (scanResult < 0) return scanResult <= SCRIPT_SEQUENCE_INCOMPLETE ? htmlChunk.substring(-scanResult - 2) : "";
		textBuffer = takeScriptText(state);
		i = scanResult;
	}
	while (i < chunkLength) {
		const currentCharCode = htmlChunk.charCodeAt(i);
		if (currentCharCode !== LT_CHAR) {
			if (currentCharCode === AMPERSAND_CHAR) state.hasEncodedHtmlEntity = true;
			if (isWhitespace(currentCharCode)) {
				const inPreTag = (state.depthMap[34] || 0) > 0;
				if (state.justClosedTag) {
					state.justClosedTag = false;
					state.lastCharWasWhitespace = false;
				}
				if (!inPreTag && state.lastCharWasWhitespace) {
					if (textBuffer.length === 0) runStart = i + 1;
					i++;
					continue;
				}
				if (inPreTag) {
					const whitespaceStart = i;
					while (i + 1 < chunkLength && isWhitespace(htmlChunk.charCodeAt(i + 1))) i++;
					textBuffer += htmlChunk.substring(whitespaceStart, i + 1);
				} else if (currentCharCode === SPACE_CHAR || !state.lastCharWasWhitespace) textBuffer += " ";
				state.lastCharWasWhitespace = true;
				state.textBufferContainsWhitespace = true;
			} else {
				state.textBufferContainsNonWhitespace = true;
				state.lastCharWasWhitespace = false;
				state.justClosedTag = false;
				const textStart = i++;
				i = scanTextRun(htmlChunk, i, chunkLength, state);
				textBuffer += htmlChunk.substring(textStart, i);
				continue;
			}
			i++;
			continue;
		}
		if (i + 1 >= chunkLength) {
			textBuffer += htmlChunk[i];
			break;
		}
		const nextCharCode = htmlChunk.charCodeAt(i + 1);
		if (state.flattenedRawTagName) {
			if (nextCharCode === SLASH_CHAR) {
				let peekEnd = i + 2;
				while (peekEnd < chunkLength) {
					const c = htmlChunk.charCodeAt(peekEnd);
					if (c === GT_CHAR || c === SLASH_CHAR || isWhitespace(c)) break;
					peekEnd++;
				}
				if (peekEnd === chunkLength) {
					textBuffer += htmlChunk.substring(i);
					break;
				}
				if (normalizeTagName(htmlChunk.substring(i + 2, peekEnd)) !== state.flattenedRawTagName) {
					textBuffer += htmlChunk[i++];
					continue;
				}
			} else {
				textBuffer += htmlChunk[i++];
				continue;
			}
		}
		if (state.currentNode?.tagHandler?.isNonNesting && nextCharCode !== SLASH_CHAR) {
			state.textBufferContainsNonWhitespace = true;
			state.lastCharWasWhitespace = false;
			textBuffer += htmlChunk[i++];
			continue;
		}
		if (nextCharCode === EXCLAMATION_CHAR && state.currentNode?.tagHandler?.isNonNesting) {
			textBuffer += htmlChunk[i++];
			continue;
		} else if (nextCharCode === EXCLAMATION_CHAR) {
			const discardDeclaration = state.discardExcludedText;
			if (htmlChunk.charCodeAt(i + 2) === OPEN_BRACKET_CHAR) {
				if (htmlChunk.startsWith("<![CDATA[", i)) {
					const end = htmlChunk.indexOf("]]>", i + 9);
					if (end === -1) {
						if (discardDeclaration && !state.tagOverrideHandlers?.has("#cdata-section")) {
							if (textBuffer.length > 0) processTextBuffer(textBuffer, state, handleEvent);
							const boundary = `<![CDATA[${htmlChunk.slice(-2)}`;
							state.trailingText = boundary;
							return boundary;
						}
						declarationPending = true;
						textBuffer += htmlChunk.substring(i);
						break;
					}
					if (textBuffer.length > 0) {
						processTextBuffer(textBuffer, state, handleEvent);
						textBuffer = "";
						runStart = i;
					}
					processCdataSection(htmlChunk.substring(i + 9, end), state, handleEvent);
					i = end + 3;
					runStart = i;
					continue;
				}
				if (chunkLength - i < 9 && "<![CDATA[".startsWith(htmlChunk.substring(i))) {
					declarationPending = true;
					textBuffer += htmlChunk.substring(i);
					break;
				}
			}
			const declaration = (htmlChunk.charCodeAt(i + 2) | 32) === 100 || i + 2 === chunkLength ? htmlChunk.substring(i, i + 9).toLowerCase() : "";
			if (declaration && declaration.length < 9 && "<!doctype".startsWith(declaration)) {
				declarationPending = true;
				textBuffer += htmlChunk.substring(i);
				break;
			}
			if (htmlChunk.startsWith("<!--", i)) {
				if (textBuffer.length > 0) {
					processTextBuffer(textBuffer, state, handleEvent);
					textBuffer = "";
				}
				runStart = i;
			} else sealTextRun(textBuffer, state);
			const result = processCommentOrDoctype(htmlChunk, i);
			if (result.complete) {
				i = result.newPosition;
				if (textBuffer.length === 0) runStart = i;
			} else {
				declarationPending = true;
				if (discardDeclaration && htmlChunk.length - i >= 4) {
					const boundary = htmlChunk.charCodeAt(i + 2) === DASH_CHAR && htmlChunk.charCodeAt(i + 3) === DASH_CHAR ? result.remainingText.length <= 7 ? result.remainingText : `<!--x${result.remainingText.slice(-3)}` : "<!x";
					if (textBuffer.length > 0 && isWhitespace(htmlChunk.charCodeAt(runStart))) state.lastCharWasWhitespace = false;
					state.trailingText = textBuffer;
					return htmlChunk.substring(runStart, i) + boundary;
				}
				textBuffer += result.remainingText;
				break;
			}
		} else if ((nextCharCode === QUESTION_CHAR || nextCharCode === SLASH_CHAR && i + 2 < chunkLength && htmlChunk.charCodeAt(i + 2) !== GT_CHAR && !isAsciiAlpha(htmlChunk.charCodeAt(i + 2))) && !state.currentNode?.tagHandler?.isNonNesting) {
			sealTextRun(textBuffer, state);
			const end = htmlChunk.indexOf(">", i + 2);
			if (end === -1) {
				if (textBuffer.length > 0 && isWhitespace(htmlChunk.charCodeAt(runStart))) state.lastCharWasWhitespace = false;
				state.trailingText = textBuffer;
				return `${htmlChunk.substring(runStart, i)}<!x`;
			}
			i = end + 1;
			if (textBuffer.length === 0) runStart = i;
		} else if (nextCharCode === SLASH_CHAR) {
			if (i + 2 === chunkLength) {
				textBuffer += htmlChunk.substring(i);
				break;
			}
			if (state.currentNode?.tagHandler?.isNonNesting) {
				let peekEnd = i + 2;
				while (peekEnd < chunkLength) {
					const c = htmlChunk.charCodeAt(peekEnd);
					if (c === GT_CHAR || c === SLASH_CHAR || isWhitespace(c)) break;
					peekEnd++;
				}
				if (peekEnd === chunkLength) {
					if (!state.currentNode.name.startsWith(normalizeTagName(htmlChunk.substring(i + 2, peekEnd)))) {
						state.textBufferContainsNonWhitespace = true;
						state.lastCharWasWhitespace = false;
					}
					textBuffer += htmlChunk.substring(i);
					break;
				}
				const peekTagName = normalizeTagName(htmlChunk.substring(i + 2, peekEnd));
				const peekHandler = state.tagOverrideHandlers?.get(peekTagName);
				const peekTagId = effectiveTagId(peekTagName, TagIdMap[peekTagName] ?? -1, state);
				if (!matchesClosingTag(state.currentNode, peekTagName, peekTagId, peekHandler?.aliasTagId !== void 0)) {
					textBuffer += htmlChunk[i++];
					continue;
				}
				if (inInertRawText(state)) {
					if (state.inertBodyBlankPending || i > 0 && isWhitespace(htmlChunk.charCodeAt(i - 1))) state.lastCharWasWhitespace = false;
					state.inertBodyBlankPending = false;
				}
			}
			if (textBuffer.length > 0) {
				processTextBuffer(textBuffer, state, handleEvent);
				textBuffer = "";
				runStart = i;
			}
			const result = processClosingTag(htmlChunk, i, state, handleEvent);
			if (result.complete) {
				i = result.newPosition;
				runStart = i;
			} else {
				state.rawtextEndTagPending = state.flattenedRawTagName !== void 0 || !!state.currentNode?.tagHandler?.isNonNesting;
				textBuffer += result.remainingText;
				break;
			}
		} else if (!isAsciiAlpha(nextCharCode) && nextCharCode !== QUESTION_CHAR) {
			state.textBufferContainsNonWhitespace = true;
			state.lastCharWasWhitespace = false;
			state.justClosedTag = false;
			textBuffer += htmlChunk[i++];
			continue;
		} else {
			let i2 = i + 1;
			const tagNameStart = i2;
			let tagNameEnd = -1;
			while (i2 < chunkLength) {
				const c = htmlChunk.charCodeAt(i2);
				if (isWhitespace(c) || c === SLASH_CHAR || c === GT_CHAR) {
					tagNameEnd = i2;
					break;
				}
				i2++;
			}
			if (tagNameEnd === -1) {
				textBuffer += htmlChunk.substring(i);
				break;
			}
			const rawTagName = htmlChunk.substring(tagNameStart, tagNameEnd);
			let tagName = rawTagName;
			if (typeof TagIdMap[tagName] !== "number") tagName = normalizeTagName(rawTagName);
			const mappedTagId = TagIdMap[tagName];
			const tagId = effectiveTagId(tagName, typeof mappedTagId === "number" ? mappedTagId : -1, state);
			i2 = tagNameEnd;
			if (!tagName) {
				state.textBufferContainsNonWhitespace = true;
				state.lastCharWasWhitespace = false;
				state.justClosedTag = false;
				textBuffer += htmlChunk[i++];
				continue;
			}
			if (textBuffer.length > 0) {
				processTextBuffer(textBuffer, state, handleEvent);
				textBuffer = "";
				runStart = i;
			}
			const result = processOpeningTag(tagName, tagId, htmlChunk, i2, state, handleEvent);
			if (result.skip) {
				i = result.newPosition;
				runStart = i;
			} else if (result.complete) {
				i = result.newPosition;
				if (!result.selfClosing) {
					state.isFirstTextInElement = true;
					if (tagId === 52 && tagName === "script") {
						const scanResult = scanScriptChunk(htmlChunk, i, state);
						if (scanResult < 0) {
							if (scanResult <= SCRIPT_SEQUENCE_INCOMPLETE) {
								runStart = -scanResult - 2;
								textBuffer = htmlChunk.substring(runStart);
							} else textBuffer = "";
							break;
						}
						textBuffer = takeScriptText(state);
						i = scanResult;
					}
				}
				if (textBuffer.length === 0) runStart = i;
			} else {
				textBuffer += result.remainingText;
				break;
			}
		}
	}
	let remainingHtml = textBuffer.length > 0 ? htmlChunk.substring(runStart) : "";
	if (state.discardExcludedText && (state.flattenedRawExcludesText || state.currentNode?.tagHandler?.isNonNesting && state.currentNode.tagHandler.excludesTextNodes) && remainingHtml && !declarationPending && !(state.currentNode && isScriptElement(state.currentNode))) {
		const boundary = state.rawtextEndTagPending ? 0 : remainingHtml.lastIndexOf("<");
		const tagName = state.flattenedRawTagName || state.currentNode.name;
		let keepBoundary = boundary >= 0 && remainingHtml.charCodeAt(boundary + 1) === SLASH_CHAR;
		if (boundary === remainingHtml.length - 1) keepBoundary = true;
		else if (keepBoundary && !state.rawtextEndTagPending) {
			const available = remainingHtml.length - boundary - 2;
			const nameLength = Math.min(available, tagName.length);
			for (let offset = 0; offset < nameLength; offset++) {
				const code = remainingHtml.charCodeAt(boundary + 2 + offset);
				if ((code >= 65 && code <= 90 ? code + 32 : code) !== tagName.charCodeAt(offset)) {
					keepBoundary = false;
					break;
				}
			}
			if (available > tagName.length) {
				const delimiter = remainingHtml.charCodeAt(boundary + 2 + tagName.length);
				keepBoundary = keepBoundary && (delimiter === GT_CHAR || delimiter === SLASH_CHAR || isWhitespace(delimiter));
			}
		}
		remainingHtml = keepBoundary ? remainingHtml.substring(boundary) : "";
		textBuffer = remainingHtml;
		state.textBufferContainsWhitespace = false;
		state.textBufferContainsNonWhitespace = false;
		state.hasEncodedHtmlEntity = false;
		state.entitySeals = void 0;
	}
	if (remainingHtml.length > 0 && isWhitespace(remainingHtml.charCodeAt(0))) state.lastCharWasWhitespace = false;
	if (inInertRawText(state)) {
		const last = chunkLength - remainingHtml.length - 1;
		if (last >= 0 && isWhitespace(htmlChunk.charCodeAt(last))) state.inertBodyBlankPending = true;
	}
	state.trailingText = textBuffer;
	return remainingHtml;
}
function scanTextRun(htmlChunk, i, chunkLength, state) {
	while (i < chunkLength) {
		const code = htmlChunk.charCodeAt(i);
		if (code === LT_CHAR || isWhitespace(code)) break;
		if (code === AMPERSAND_CHAR) state.hasEncodedHtmlEntity = true;
		i++;
	}
	return i;
}
function sealTextRun(textBuffer, state) {
	const at = textBuffer.length;
	if (!state.hasEncodedHtmlEntity || at === 0) return;
	const seals = state.entitySeals ??= [];
	if (seals[seals.length - 1] !== at) seals.push(at);
}
function openReferenceStart(text, from, to) {
	let amp = to - 1;
	while (amp >= from && text.charCodeAt(amp) !== AMPERSAND_CHAR) amp--;
	if (amp < from) return -1;
	let k = amp + 1;
	if (k < to && text.charCodeAt(k) === HASH_CHAR) {
		k++;
		const hex = k < to && (text.charCodeAt(k) | 32) === 120;
		if (hex) k++;
		for (; k < to; k++) {
			const code = text.charCodeAt(k);
			if (!(code >= 48 && code <= 57) && !(hex && (code | 32) >= 97 && (code | 32) <= 102)) return -1;
		}
		return amp;
	}
	for (; k < to; k++) {
		const code = text.charCodeAt(k);
		if (!(code >= 48 && code <= 57) && !isAsciiAlpha(code)) return -1;
	}
	return amp;
}
function endedReference(reference) {
	if (reference.charCodeAt(1) === HASH_CHAR) {
		const digitStart = (reference.charCodeAt(2) | 32) === 120 ? 3 : 2;
		if (reference.length > digitStart) return `${reference};`;
	}
	const decoded = decodeHTMLEntities(reference, false, false);
	return decoded === reference ? `&amp;${reference.slice(1)}` : decoded.replaceAll("&", "&amp;");
}
function endReferencesAtSeals(text, seals) {
	let ended = "";
	let from = 0;
	for (let k = 0; k < seals.length; k++) {
		const at = Math.min(seals[k], text.length);
		const amp = openReferenceStart(text, from, at);
		ended += amp === -1 ? text.slice(from, at) : text.slice(from, amp) + endedReference(text.slice(amp, at));
		from = at;
	}
	return ended + text.slice(from);
}
function processTextBuffer(textBuffer, state, handleEvent) {
	if (state.entitySeals) {
		textBuffer = endReferencesAtSeals(textBuffer, state.entitySeals);
		state.entitySeals = void 0;
	}
	const containsNonWhitespace = state.textBufferContainsNonWhitespace;
	const containsWhitespace = state.textBufferContainsWhitespace;
	state.textBufferContainsNonWhitespace = false;
	state.textBufferContainsWhitespace = false;
	if (!state.currentNode) {
		let rootText = textBuffer;
		if (rootText.length === 0) return;
		const sourceLead = containsWhitespace ? leadingWhitespaceLength(rootText) : 0;
		if (state.hasEncodedHtmlEntity) {
			rootText = decodeHTMLEntities(String(rootText), false, shouldProtectDecodedEntityReferences(state));
			state.hasEncodedHtmlEntity = false;
		}
		const rootTextNode = {
			type: 2,
			value: rootText,
			parent: null,
			index: 0,
			depth: state.depth,
			containsWhitespace,
			excludedFromMarkdown: false
		};
		if (state.endTagClosedNothing) rootTextNode.joinsPrevious = true;
		if (sourceLead !== 0) {
			rootTextNode.trimsAtLineStart = true;
			rootTextNode.sourceLead = sourceLead;
		}
		state.endTagClosedNothing = false;
		handleEvent({
			type: 0,
			node: rootTextNode
		});
		state.lastTextNode = rootTextNode;
		return;
	}
	const excludesTextNodes = (state.flattenedOpaqueDepth || 0) > 0 || state.flattenedRawExcludesText || state.currentNode?.tagHandler?.excludesTextNodes || state.currentNode?.excludedFromMarkdown;
	const inPreTag = (state.depthMap[34] || 0) > 0;
	const isLeadingBlank = !inPreTag && !containsNonWhitespace && !state.currentNode.childTextNodeIndex;
	if (isLeadingBlank && (state.plainText && !state.keepLeadingBlanks || !keepsLeadingBlank(state.currentNode))) return;
	let text = textBuffer;
	if (text.length === 0) return;
	let parentsToIncrement;
	if (isLeadingBlank && !state.resolvedPlugins?.length) {
		if (state.leadingBlankParent !== state.currentNode) {
			state.leadingBlankParent = state.currentNode;
			state.leadingBlankAncestors = traverseUpToFirstBlockNode(state.currentNode);
		}
		parentsToIncrement = state.leadingBlankAncestors;
	} else parentsToIncrement = traverseUpToFirstBlockNode(state.currentNode);
	const firstBlockParent = parentsToIncrement.at(-1);
	const firstInBlock = containsWhitespace && !firstBlockParent.childTextNodeIndex;
	const inlineAtRoot = firstInBlock && !firstBlockParent.parent && (firstBlockParent.tagHandler?.isInline ?? firstBlockParent.tagId === -1);
	if (firstInBlock && !inlineAtRoot) {
		let start = 0;
		while (start < text.length && (inPreTag ? text.charCodeAt(start) === NEWLINE_CHAR || text.charCodeAt(start) === CARRIAGE_RETURN_CHAR : isWhitespace(text.charCodeAt(start)))) start++;
		if (start > 0) text = text.substring(start);
	}
	if (isLeadingBlank) {
		if (text) {
			const blank = {
				type: 2,
				value: text,
				parent: state.currentNode,
				index: state.currentNode.currentWalkIndex,
				depth: state.depth,
				containsWhitespace,
				excludedFromMarkdown: excludesTextNodes,
				leadingBlank: true
			};
			handleEvent({
				type: 0,
				node: blank
			});
			if (!blank.excludedFromMarkdown && hasNonWhitespace(blank.value)) {
				state.currentNode.currentWalkIndex++;
				for (const parent of parentsToIncrement) parent.childTextNodeIndex = (parent.childTextNodeIndex || 0) + 1;
			}
		}
		return;
	}
	const sourceLead = containsWhitespace && !inPreTag ? leadingWhitespaceLength(text) : 0;
	if (state.hasEncodedHtmlEntity) {
		text = decodeHTMLEntities(String(text), false, shouldProtectDecodedEntityReferences(state));
		state.hasEncodedHtmlEntity = false;
	}
	const textNode = {
		type: 2,
		value: text,
		parent: state.currentNode,
		index: state.currentNode.currentWalkIndex++,
		depth: state.depth,
		containsWhitespace,
		excludedFromMarkdown: excludesTextNodes
	};
	if (state.endTagClosedNothing) textNode.joinsPrevious = true;
	if (inlineAtRoot) textNode.trimsAtLineStart = true;
	if (sourceLead !== 0) textNode.sourceLead = sourceLead;
	state.endTagClosedNothing = false;
	for (const parent of parentsToIncrement) parent.childTextNodeIndex = (parent.childTextNodeIndex || 0) + 1;
	handleEvent({
		type: 0,
		node: textNode
	});
	state.lastTextNode = textNode;
}
function processClosingTag(htmlChunk, position, state, handleEvent) {
	let i = position + 2;
	const tagNameStart = i;
	const chunkLength = htmlChunk.length;
	let tagNameEnd = -1;
	let quoteChar = 0;
	let foundClose = false;
	while (i < chunkLength) {
		const charCode = htmlChunk.charCodeAt(i);
		if (tagNameEnd !== -1) {
			if (quoteChar) {
				if (charCode === quoteChar) quoteChar = 0;
				i++;
				continue;
			}
			if (charCode === QUOTE_CHAR || charCode === APOS_CHAR) {
				quoteChar = charCode;
				i++;
				continue;
			}
		}
		if (charCode === GT_CHAR) {
			foundClose = true;
			break;
		}
		if (tagNameEnd === -1 && (isWhitespace(charCode) || charCode === SLASH_CHAR)) tagNameEnd = i;
		i++;
	}
	if (!foundClose) return {
		complete: false,
		newPosition: position,
		remainingText: htmlChunk.substring(position)
	};
	const rawTagName = htmlChunk.substring(tagNameStart, tagNameEnd === -1 ? i : tagNameEnd);
	let tagName = rawTagName;
	if (typeof TagIdMap[tagName] !== "number") tagName = normalizeTagName(rawTagName);
	const tagHandler = state.tagOverrideHandlers?.get(tagName);
	const mappedTagId = TagIdMap[tagName];
	const tagId = effectiveTagId(tagName, typeof mappedTagId === "number" ? mappedTagId : -1, state);
	const closingIsAlias = tagHandler?.aliasTagId !== void 0;
	if ((state.flattenedOpaqueDepth || 0) > 0) {
		if (state.flattenedRawTagName !== void 0) {
			state.flattenedRawTagName = void 0;
			state.flattenedRawExcludesText = void 0;
		}
		if (tagName === state.flattenedOpaqueTagName) {
			state.flattenedOpaqueDepth--;
			if (!state.flattenedOpaqueDepth) {
				state.flattenedOpaqueTagName = void 0;
				if (tagName === state.flattenedTagName) {
					state.flattenedTagDepth--;
					if (!state.flattenedTagDepth) clearFlattenedElements(state);
				}
			}
		}
		state.justClosedTag = true;
		return {
			complete: true,
			newPosition: i + 1,
			remainingText: ""
		};
	}
	const stopAtTemplate = tagId !== 78 && (state.depthMap[78] || 0) > 0;
	let curr;
	if (state.flattenedTagName) {
		const closedRaw = state.flattenedRawTagName !== void 0;
		if (closedRaw) {
			state.flattenedRawTagName = void 0;
			state.flattenedRawExcludesText = void 0;
		}
		if (tagName === state.flattenedTagName) {
			state.flattenedTagDepth--;
			if (!state.flattenedTagDepth) clearFlattenedElements(state);
			state.justClosedTag = true;
			return {
				complete: true,
				newPosition: i + 1,
				remainingText: ""
			};
		}
		if (!closedRaw) {
			curr = state.currentNode;
			while (curr && !matchesClosingTag(curr, tagName, tagId, closingIsAlias)) {
				if (stopAtTemplate && curr.tagId === 78) {
					curr = null;
					break;
				}
				curr = curr.parent;
			}
			if (curr) clearFlattenedElements(state);
			else {
				state.justClosedTag = true;
				return {
					complete: true,
					newPosition: i + 1,
					remainingText: ""
				};
			}
		}
		if (closedRaw) {
			state.justClosedTag = true;
			return {
				complete: true,
				newPosition: i + 1,
				remainingText: ""
			};
		}
	}
	if (state.currentNode?.tagHandler?.isNonNesting && !matchesClosingTag(state.currentNode, tagName, tagId, closingIsAlias)) return {
		complete: false,
		newPosition: position,
		remainingText: htmlChunk.substring(position)
	};
	if (!curr) {
		curr = state.currentNode;
		while (curr && !matchesClosingTag(curr, tagName, tagId, closingIsAlias)) {
			if (stopAtTemplate && curr.tagId === 78) {
				curr = null;
				break;
			}
			curr = curr.parent;
		}
	}
	if (curr) {
		while (state.currentNode && state.currentNode !== curr) closeNode(state.currentNode, state, handleEvent);
		closeNode(curr, state, handleEvent);
	} else state.endTagClosedNothing = true;
	state.justClosedTag = true;
	return {
		complete: true,
		newPosition: i + 1,
		remainingText: ""
	};
}
function closeNode(node, state, handleEvent) {
	if (!node) return;
	if (node.tagId === 26 && !node.childTextNodeIndex) {
		const prefix = node.attributes?.title || node.attributes?.["aria-label"] || "";
		if (prefix) {
			node.childTextNodeIndex = 1;
			handleEvent({
				type: 0,
				node: {
					type: 2,
					value: prefix,
					parent: node,
					index: 0,
					depth: node.depth + 1
				}
			});
			for (const parent of traverseUpToFirstBlockNode(node)) parent.childTextNodeIndex = (parent.childTextNodeIndex || 0) + 1;
		}
	}
	const tagId = node.tagId;
	if (tagId !== void 0 && tagId >= 0 && tagId < 113) state.depthMap[tagId] = Math.max(0, (state.depthMap[tagId] || 0) - 1);
	if (tagId === 33 || tagId === 24) state.listItemCounts.pop();
	state.depth--;
	state.endTagClosedNothing = false;
	handleEvent({
		type: 1,
		node
	});
	state.currentNode = state.currentNode.parent;
	state.hasEncodedHtmlEntity = false;
	state.justClosedTag = true;
}
function clearFlattenedElements(state) {
	state.flattenedTagName = void 0;
	state.flattenedTagId = void 0;
	state.flattenedTagDepth = void 0;
	state.flattenedRawTagName = void 0;
	state.flattenedRawExcludesText = void 0;
}
function startsOpaqueFlattening(state, tagName, tagId, attributes, tagHandler) {
	if (tagId === 78) return true;
	const plugins = state.resolvedPlugins;
	if (!plugins) return false;
	let node;
	for (const plugin of plugins) {
		if (!plugin.excludesOverflowSubtree) continue;
		node ||= new ParsedElementNode(tagName, attributes, state.currentNode, state.depth + 1, 0, tagId, tagHandler);
		if (plugin.excludesOverflowSubtree(node)) return true;
	}
	return false;
}
function enterOpaqueFlattening(state, tagName, tagHandler) {
	state.flattenedOpaqueTagName = tagName;
	state.flattenedOpaqueDepth = 1;
	if (tagHandler?.isNonNesting) {
		state.flattenedRawTagName = tagName;
		state.flattenedRawExcludesText = tagHandler.excludesTextNodes;
	}
}
function processCommentOrDoctype(htmlChunk, position) {
	let i = position;
	const chunkLength = htmlChunk.length;
	if (i + 3 < chunkLength && htmlChunk.charCodeAt(i + 2) === DASH_CHAR && htmlChunk.charCodeAt(i + 3) === DASH_CHAR) {
		i += 4;
		if (i < chunkLength && htmlChunk.charCodeAt(i) === GT_CHAR) return {
			complete: true,
			newPosition: i + 1,
			remainingText: ""
		};
		if (i + 1 < chunkLength && htmlChunk.charCodeAt(i) === DASH_CHAR && htmlChunk.charCodeAt(i + 1) === GT_CHAR) return {
			complete: true,
			newPosition: i + 2,
			remainingText: ""
		};
		while (i + 2 < chunkLength) {
			const dash = htmlChunk.indexOf("-", i);
			if (dash < 0 || dash + 2 >= chunkLength) break;
			i = dash;
			if (htmlChunk.charCodeAt(i + 1) === DASH_CHAR) {
				const afterDashes = htmlChunk.charCodeAt(i + 2);
				if (afterDashes === GT_CHAR) return {
					complete: true,
					newPosition: i + 3,
					remainingText: ""
				};
				if (afterDashes === EXCLAMATION_CHAR && i + 3 < chunkLength && htmlChunk.charCodeAt(i + 3) === GT_CHAR) return {
					complete: true,
					newPosition: i + 4,
					remainingText: ""
				};
			}
			i++;
		}
		return {
			complete: false,
			newPosition: position,
			remainingText: htmlChunk.substring(position)
		};
	} else {
		i += 2;
		while (i < chunkLength) {
			if (htmlChunk.charCodeAt(i) === GT_CHAR) {
				i++;
				return {
					complete: true,
					newPosition: i,
					remainingText: ""
				};
			}
			i++;
		}
		return {
			complete: false,
			newPosition: i,
			remainingText: htmlChunk.substring(position, i)
		};
	}
}
function processCdataSection(content, state, handleEvent) {
	if (!state.tagOverrideHandlers?.has("#cdata-section")) return;
	const open = processOpeningTag("#cdata-section", -1, ">", 0, state, handleEvent);
	if (!open.complete || open.selfClosing || open.skip) return;
	const node = state.currentNode;
	if (content.length > 0 && !node.tagHandler?.excludesTextNodes) {
		const textNode = {
			type: 2,
			value: content,
			parent: node,
			index: node.currentWalkIndex++,
			depth: state.depth,
			containsWhitespace: false
		};
		for (const parent of traverseUpToFirstBlockNode(node)) parent.childTextNodeIndex = (parent.childTextNodeIndex || 0) + 1;
		handleEvent({
			type: 0,
			node: textNode
		});
		state.lastTextNode = textNode;
	}
	closeNode(state.currentNode ?? null, state, handleEvent);
}
function processOpeningTag(tagName, tagId, htmlChunk, i, state, handleEvent) {
	const isBase = tagId === 56;
	tagId = effectiveTagId(tagName, tagId, state);
	if (state.currentNode?.tagHandler?.isNonNesting) closeNode(state.currentNode, state, handleEvent);
	const tagHandler = state.tagOverrideHandlers?.get(tagName) ?? (tagId === -1 ? UNKNOWN_TAG_HANDLER : state.tagHandlers?.[tagId] ?? parserTagHandlers[tagId]);
	const result = scanTagAttributes(htmlChunk, i, tagHandler);
	if (result._tag === "incomplete") return {
		complete: false,
		newPosition: i,
		remainingText: `<${tagName}${result.attrBuffer}`,
		selfClosing: false
	};
	if ((state.flattenedOpaqueDepth || 0) > 0) {
		if (!result.selfClosing && tagName === state.flattenedOpaqueTagName) state.flattenedOpaqueDepth++;
		if (!result.selfClosing && tagHandler?.isNonNesting) {
			state.flattenedRawTagName = tagName;
			state.flattenedRawExcludesText = tagHandler.excludesTextNodes;
		}
		return {
			complete: true,
			newPosition: result.newPosition,
			remainingText: "",
			selfClosing: result.selfClosing,
			skip: true
		};
	}
	if (!state.flattenedTagName && (state.depthMap[1] || 0) > 0 && (state.depthMap[78] || 0) === 0 && !HEAD_CONTENT_TAGS.has(tagId)) {
		while (state.currentNode && state.currentNode.tagId !== 1) closeNode(state.currentNode, state, handleEvent);
		const headNode = state.currentNode;
		if (headNode && headNode.tagId === 1) closeNode(headNode, state, handleEvent);
	}
	if (tagId >= 0 && tagId < 113 && NEEDS_IMPLIED_END_RECOVERY[tagId] === 1) {
		if (tagId === 65 && parserTagDepth(state, 65) > 0) {
			if (closeSelectTo(state, 65, handleEvent)) return {
				complete: true,
				newPosition: result.newPosition,
				remainingText: "",
				selfClosing: false,
				skip: true
			};
		} else if (tagId === 67) {
			if (parserTagDepth(state, 65) > 0) closeSelectTo(state, 67, handleEvent);
			else if (parserLastTagId(state) === 67) popParserTop(state, handleEvent);
		} else if (tagId === 109 && parserTagDepth(state, 65) > 0) {
			closeSelectTo(state, 67, handleEvent);
			closeSelectTo(state, 109, handleEvent);
		} else if (tagId === 26) {
			if (parserTagDepth(state, 26) > 0) closeImpliedTo(state, SINGLE_A, A_SCOPE_BOUNDARY, handleEvent);
		} else if (tagId === 32 || tagId === 31 || tagId === 30 || tagId === 29 || tagId === 38 || tagId === 39) {
			if (parserTagDepth(state, 28) > 0) {
				if (tagId === 32 || tagId === 31) {
					if (parserTagDepth(state, 32) > 0 || parserTagDepth(state, 31) > 0) closeImpliedTo(state, TD_TH, CELL_SCOPE_BOUNDARY, handleEvent);
				} else if (tagId === 30) {
					if (parserTagDepth(state, 30) > 0) closeTableContext(state, TR_CELLS, handleEvent);
				} else closeTableContext(state, SECTION_CELLS, handleEvent);
			}
		} else if (CLOSES_P[tagId] === 1) {
			if (parserTagDepth(state, 35) > 0) closeImpliedTo(state, SINGLE_P, P_SCOPE_BOUNDARY, handleEvent);
			if (HEADINGS.has(tagId)) {
				const topId = parserLastTagId(state);
				if (topId !== void 0 && HEADINGS.has(topId)) popParserTop(state, handleEvent);
			} else if (tagId === 25) {
				if (parserTagDepth(state, 25) > 0) closeImpliedTo(state, SINGLE_LI, LI_SCOPE_BOUNDARY, handleEvent);
			} else if (tagId === 99 || tagId === 98) {
				if (parserTagDepth(state, 99) > 0 || parserTagDepth(state, 98) > 0) closeImpliedTo(state, DT_DD, DL_SCOPE_BOUNDARY, handleEvent);
			}
		}
	}
	if (state.flattenedTagName && !result.selfClosing) {
		if (tagName === state.flattenedTagName) state.flattenedTagDepth++;
		if (startsOpaqueFlattening(state, tagName, tagId, result.attributes, tagHandler)) enterOpaqueFlattening(state, tagName, tagHandler);
		else if (tagHandler?.isNonNesting) {
			state.flattenedRawTagName = tagName;
			state.flattenedRawExcludesText = tagHandler.excludesTextNodes;
		}
		return {
			complete: true,
			newPosition: result.newPosition,
			remainingText: "",
			selfClosing: false,
			skip: true
		};
	}
	if (isBase && !state.baseHrefSeen) captureBaseHref(state, result.attributes.href);
	if (!result.selfClosing && state.depth >= MAX_ELEMENT_DEPTH) {
		state.flattenedTagName = tagName;
		state.flattenedTagId = tagId;
		state.flattenedTagDepth = 1;
		if (startsOpaqueFlattening(state, tagName, tagId, result.attributes, tagHandler)) enterOpaqueFlattening(state, tagName, tagHandler);
		else if (tagHandler?.isNonNesting) {
			state.flattenedRawTagName = tagName;
			state.flattenedRawExcludesText = tagHandler.excludesTextNodes;
		}
		return {
			complete: true,
			newPosition: result.newPosition,
			remainingText: "",
			selfClosing: false,
			skip: true
		};
	}
	if (tagId >= 0 && tagId < 113) state.depthMap[tagId] = (state.depthMap[tagId] || 0) + 1;
	state.depth++;
	i = result.newPosition;
	if (state.currentNode) state.currentNode.currentWalkIndex = state.currentNode.currentWalkIndex || 0;
	let index = state.currentNode ? state.currentNode.currentWalkIndex++ : 0;
	if (tagId === 33 || tagId === 24) (state.listItemCounts ||= []).push(0);
	else if (tagId === 25 && state.listItemCounts?.length && (state.currentNode?.tagId === 33 || state.currentNode?.tagId === 24)) index = state.listItemCounts[state.listItemCounts.length - 1]++;
	const tag = new ParsedElementNode(tagName, result.attributes, state.currentNode, state.depth, index, tagId, tagHandler);
	if (tagId === 78 || state.currentNode?.excludedFromMarkdown) tag.excludedFromMarkdown = true;
	state.lastTextNode = tag;
	state.endTagClosedNothing = false;
	handleEvent({
		type: 0,
		node: tag
	});
	const parentNode = tag;
	parentNode.currentWalkIndex = 0;
	state.currentNode = parentNode;
	state.hasEncodedHtmlEntity = false;
	if (result.selfClosing) {
		closeNode(tag, state, handleEvent);
		state.justClosedTag = true;
	} else state.justClosedTag = false;
	return {
		complete: true,
		newPosition: i,
		remainingText: "",
		selfClosing: result.selfClosing
	};
}
function setAttribute(attributes, rawName, rawValue) {
	if (!rawName) return attributes;
	const name = rawName.toLowerCase();
	if (Object.hasOwn(attributes, name)) return attributes;
	const result = attributes === EMPTY_ATTRIBUTES ? {} : attributes;
	result[name] = rawValue.includes("&") ? decodeHTMLEntities(rawValue, true) : rawValue;
	return result;
}
function scanAttributes(source, position, selfClosing, stopAtTagEnd) {
	const length = source.length;
	let attributes = EMPTY_ATTRIBUTES;
	let state = ATTRIBUTE_GAP;
	let nameStart = 0;
	let nameEnd = 0;
	let valueStart = 0;
	let quoteChar = 0;
	let newPosition = -1;
	let valueEnd = length;
	let i = position;
	while (i < length) {
		const charCode = source.charCodeAt(i);
		if (charCode === SLASH_CHAR && state <= ATTRIBUTE_AFTER_NAME) {
			if (stopAtTagEnd && i + 1 < length && source.charCodeAt(i + 1) === GT_CHAR) {
				selfClosing = true;
				valueEnd = i;
				newPosition = i + 2;
				break;
			}
			if (state !== ATTRIBUTE_GAP) {
				attributes = setAttribute(attributes, source.substring(nameStart, state === ATTRIBUTE_NAME ? i : nameEnd), "");
				state = ATTRIBUTE_GAP;
			}
			i++;
			continue;
		}
		if (stopAtTagEnd && state !== ATTRIBUTE_QUOTED_VALUE) {
			if (charCode === GT_CHAR) {
				valueEnd = i;
				newPosition = i + 1;
				break;
			}
		}
		const isSpace = isWhitespace(charCode);
		switch (state) {
			case ATTRIBUTE_GAP:
				if (!isSpace) {
					state = ATTRIBUTE_NAME;
					nameStart = i;
				}
				break;
			case ATTRIBUTE_NAME:
				if (charCode === EQUALS_CHAR || isSpace) {
					nameEnd = i;
					state = charCode === EQUALS_CHAR ? ATTRIBUTE_BEFORE_VALUE : ATTRIBUTE_AFTER_NAME;
				}
				break;
			case ATTRIBUTE_AFTER_NAME:
				if (charCode === EQUALS_CHAR) state = ATTRIBUTE_BEFORE_VALUE;
				else if (!isSpace) {
					attributes = setAttribute(attributes, source.substring(nameStart, nameEnd), "");
					state = ATTRIBUTE_NAME;
					nameStart = i;
				}
				break;
			case ATTRIBUTE_BEFORE_VALUE:
				if (charCode === QUOTE_CHAR || charCode === APOS_CHAR) {
					quoteChar = charCode;
					state = ATTRIBUTE_QUOTED_VALUE;
					valueStart = i + 1;
				} else if (!isSpace) {
					state = ATTRIBUTE_UNQUOTED_VALUE;
					valueStart = i;
				}
				break;
			case ATTRIBUTE_QUOTED_VALUE:
				if (charCode === quoteChar) {
					attributes = setAttribute(attributes, source.substring(nameStart, nameEnd), source.substring(valueStart, i));
					state = ATTRIBUTE_GAP;
				}
				break;
			case ATTRIBUTE_UNQUOTED_VALUE: if (isSpace || !stopAtTagEnd && charCode === GT_CHAR) {
				attributes = setAttribute(attributes, source.substring(nameStart, nameEnd), source.substring(valueStart, i));
				state = ATTRIBUTE_GAP;
			}
		}
		i++;
	}
	if (stopAtTagEnd && newPosition === -1) return {
		_tag: "incomplete",
		attrBuffer: source.substring(position)
	};
	switch (state) {
		case ATTRIBUTE_NAME:
			attributes = setAttribute(attributes, source.substring(nameStart, valueEnd), "");
			break;
		case ATTRIBUTE_AFTER_NAME:
		case ATTRIBUTE_BEFORE_VALUE:
			attributes = setAttribute(attributes, source.substring(nameStart, nameEnd), "");
			break;
		case ATTRIBUTE_QUOTED_VALUE:
		case ATTRIBUTE_UNQUOTED_VALUE: attributes = setAttribute(attributes, source.substring(nameStart, nameEnd), source.substring(valueStart, valueEnd));
	}
	return {
		_tag: "complete",
		newPosition: stopAtTagEnd ? newPosition : length,
		attributes,
		selfClosing
	};
}
function scanTagAttributes(htmlChunk, position, tagHandler) {
	return scanAttributes(htmlChunk, position, tagHandler?.isSelfClosing || false, true);
}
function parseAttributes(attrStr) {
	if (!attrStr) return {};
	const result = scanAttributes(attrStr, 0, false, false);
	if (result._tag === "incomplete") throw new Error("Isolated attribute scans always complete at EOF");
	return result.attributes === EMPTY_ATTRIBUTES ? {} : result.attributes;
}
export { commitPlainTextPrefix, finalizeParse, parseAttributes, parseHtml, parseHtmlStream };
