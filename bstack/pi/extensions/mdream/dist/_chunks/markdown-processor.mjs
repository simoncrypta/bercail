import { BLOCKQUOTE_SPACING, DEFAULT_BLOCK_SPACING, LIST_ITEM_SPACING, NO_SPACING, TABLE_ROW_SPACING, isInsideRawHtmlBlock } from "./const.mjs";
import { blockOpenPrefix, dropSourceLead, endsAtHardBreak, figcaptionOwnsBlockSpacing, getLanguageFromAttributes, hasDocumentBase, hasNonWhitespace, isBlockChildOfOpenVoid, isCharacterReferenceTail, isDataUrl, isEmptyLinkHref, isInsideHeading, isInsideTableCell, isOpenVoidTag, lastOutputChar, listMarkerLineStart, markRenderedChildContent, needsSpacing, noteBufferRewrite, orderedItemNumber, outputLeadLength, parseUnsignedInteger, parserTagHandlers, pendingMarkerIndent, resolveOutputUrl, safeAnchorOutput, suppressesFormattingInPre, traverseUpToFirstBlockNode, trimOutputStart, trimTextAtLineStart } from "./url.mjs";
function serializeMarkdownDestination(destination) {
	if (!/[\t\n\f\r ()\\<>]/.test(destination)) return destination;
	return `<${/[\\<>]/.test(destination) ? destination.replace(/[\\<>]/g, "\\$&") : destination}>`;
}
function stripsEmptyLink(state, href) {
	const clean = state.options?.clean;
	if (!(clean === true || typeof clean === "object" && clean.emptyLinks)) return false;
	return isEmptyLinkHref(href, !hasDocumentBase(state.options));
}
function enterOutputEnd(node, state) {
	return state.preFenceOpener === node ? state.codeFence.fragment : state.buffer.length;
}
function serializeMarkdownTitle(title) {
	return title.replace(/[\r\n<\\"]/g, (character) => {
		switch (character) {
			case "\r": return "&#13;";
			case "\n": return "&#10;";
			case "<": return "&lt;";
			default: return `\\${character}`;
		}
	});
}
function serializeMarkdownResource(destination, title) {
	if (!title) return `(${serializeMarkdownDestination(destination)})`;
	return `(${destination ? serializeMarkdownDestination(destination) : "<>"} "${serializeMarkdownTitle(title)}")`;
}
function serializeImageDescription(alt) {
	return /[\\[\]*_`~<&]/.test(alt) ? alt.replace(/[\\[\]*_`~<&]/g, "\\$&") : alt;
}
function isAutolinkUri(s) {
	if (!(s.startsWith("http://") || s.startsWith("https://") || s.startsWith("ftp://") || s.startsWith("mailto:"))) return false;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		if (c === 32 || c === 60 || c === 62 || c === 10 || c === 13 || c === 9) return false;
	}
	return true;
}
function renderBreak(state) {
	const depthMap = state.depthMap;
	if (state.codeText?.kind === "span") return " ";
	if (isInsideTableCell(state) || isInsideRawHtmlBlock(depthMap) || isInsideHeading(depthMap)) return "<br>";
	if (depthMap[34] || depthMap[23]) return "\n";
	return `  \n${state.listIndent ?? ""}`;
}
const breakHandler = {
	enter: ({ state }) => renderBreak(state),
	isSelfClosing: true,
	spacing: NO_SPACING,
	collapsesInnerWhiteSpace: true,
	isInline: true
};
const CODE_SPAN_ENTER = {
	_tag: "CodeSpanEnter",
	output: "`"
};
const SPACED_CODE_SPAN_ENTER = {
	_tag: "CodeSpanEnter",
	output: " `"
};
const CODE_SPAN_EXIT = { _tag: "CodeSpanExit" };
function inlineCodeEnter(state, separateFromListText = false) {
	const last = lastOutputChar(state.buffer);
	return last === 96 || separateFromListText && last !== -1 && last !== 32 && last !== 10 && last !== 9 && last !== 42 && last !== 95 && last !== 126 && last !== 91 && last !== 62 ? SPACED_CODE_SPAN_ENTER : CODE_SPAN_ENTER;
}
const codeLikeHandler = {
	enter: ({ state }) => isInsideRawHtmlBlock(state.depthMap) ? "`" : inlineCodeEnter(state),
	exit: ({ state }) => isInsideRawHtmlBlock(state.depthMap) ? "`" : CODE_SPAN_EXIT,
	collapsesInnerWhiteSpace: true,
	spacing: NO_SPACING,
	isInline: true
};
const LEAD_GAP = 0;
const LEAD_DIGITS = 1;
const LEAD_INDENT = 2;
function opensBlockLine(buffer, fragment, cursor) {
	let phase = LEAD_GAP;
	let count = 0;
	for (;;) {
		if (cursor === 0) {
			if (--fragment < 0) return phase !== LEAD_DIGITS || count > 0;
			cursor = buffer[fragment].length;
			continue;
		}
		const code = buffer[fragment].charCodeAt(--cursor);
		if (code === 10) return phase !== LEAD_DIGITS || count > 0;
		if (phase === LEAD_DIGITS) {
			if (code >= 48 && code <= 57) {
				if (++count > 9) return false;
				continue;
			}
			if (count === 0) return false;
			phase = LEAD_INDENT;
		}
		if (code === 32) {
			if (phase === LEAD_GAP) count++;
			continue;
		}
		if (phase !== LEAD_GAP || count === 0) return false;
		if (code === 45 || code === 42 || code === 43) phase = LEAD_INDENT;
		else if (code === 46 || code === 41) {
			phase = LEAD_DIGITS;
			count = 0;
		} else return false;
	}
}
function markerOpensBlockLine(state, index, marker) {
	const buffer = state.buffer;
	const memo = state.markerLine;
	if (memo && memo.index === index && buffer[index] === memo.entry && buffer[memo.stop] === memo.stopEntry) return memo.opens;
	const opens = opensBlockLine(buffer, index, marker);
	let fragment = index;
	let cursor = marker;
	for (;;) if (cursor === 0) {
		if (fragment === 0) break;
		cursor = buffer[--fragment].length;
	} else if (isLeadChar(buffer[fragment].charCodeAt(cursor - 1))) cursor--;
	else break;
	state.markerLine = {
		index,
		entry: buffer[index],
		stop: fragment,
		stopEntry: buffer[fragment],
		opens
	};
	return opens;
}
function isLeadChar(code) {
	return code === 32 || code >= 48 && code <= 57 || code === 45 || code === 42 || code === 43 || code === 46 || code === 41;
}
function isBlankEntry(entry) {
	for (let i = 0; i < entry.length; i++) {
		const code = entry.charCodeAt(i);
		if (code !== 32 && code !== 9) return false;
	}
	return true;
}
function escapeTrailingHeadingHashes(state) {
	const buffer = state.buffer;
	let index = buffer.length - 1;
	while (index >= 0 && buffer[index] === "") index--;
	if (index < 0) return;
	const last = index;
	while (index > 0 && isBlankEntry(buffer[index])) index--;
	const entry = buffer[index];
	let end = entry.length;
	while (end > 0 && (entry[end - 1] === " " || entry[end - 1] === "	")) end--;
	let run = end;
	while (run > 0 && entry[run - 1] === "#") run--;
	if (run === end) return;
	let replacement;
	if (opensBlockLine(buffer, index, run)) {
		if (index !== last) return;
		let trimmed = entry.length;
		while (trimmed > end && entry.charCodeAt(trimmed - 1) === 32) trimmed--;
		if (trimmed === entry.length) return;
		replacement = entry.slice(0, trimmed);
		state.outputPositions?.replace(index, index + 1, [replacement]);
	} else {
		const previous = buffer[index - 1];
		const before = run > 0 ? entry[run - 1] : previous?.charAt(previous.length - 1);
		if (before !== " " && before !== "	" || inPreCodeFence(state)) return;
		replacement = `${entry.slice(0, run)}\\${entry.slice(run)}`;
		state.outputPositions?.replace(index, index + 1, [replacement], (offset) => offset > run ? offset + 1 : offset);
	}
	buffer[index] = replacement;
	noteBufferRewrite(state);
	if (state.lastContentCache === entry) state.lastContentCache = replacement;
}
function inPreCodeFence(state) {
	return !!state.codeFence && !state.fencesUnreliable && !!state.depthMap?.[34];
}
function preKeepsInlineDelimiters(node, state) {
	if (isInsideRawHtmlBlock(state.depthMap)) return false;
	for (let parent = node.parent; parent; parent = parent.parent) {
		if (parent.tagId === 26 && !parent.tagHandler?.literalEnter && parent.attributes?.href !== void 0 && !stripsEmptyLink(state, parent.attributes.href)) return true;
		const id = parent.tagId;
		if (!parent.tagHandler?.literalEnter && (id === 14 || id === 15 || id === 91 || id === 16 || id === 17 || id === 18 || id === 110 || id === 111 || id === 90 || id === 106)) return true;
	}
	return false;
}
const LINE_FRESH = -1;
const LINE_OPEN = 0;
const LINE_ROW = 1;
const LINE_CONTENT = 2;
function lineStateBeforeRow(state) {
	const buffer = state.buffer;
	let fragment = buffer.length - 1;
	while (fragment >= 0 && buffer[fragment].length === 0) fragment--;
	if (fragment < 0) return LINE_OPEN;
	const tail = buffer[fragment];
	if (tail.charCodeAt(tail.length - 1) === 10) return LINE_FRESH;
	let firstNonSpace = -1;
	let markerFragment = -1;
	let markerIndex = -1;
	let cursor = tail.length;
	for (;;) {
		if (cursor === 0) {
			if (--fragment < 0) break;
			cursor = buffer[fragment].length;
			continue;
		}
		const code = buffer[fragment].charCodeAt(--cursor);
		if (code === 10) break;
		if (code !== 32 && code !== 9) {
			firstNonSpace = code;
			if (markerFragment < 0) {
				markerFragment = fragment;
				markerIndex = cursor;
			}
		}
	}
	if (firstNonSpace === -1) return LINE_OPEN;
	if (listMarkerLineStart(buffer, markerFragment, markerIndex, pendingMarkerIndent(state))) return LINE_OPEN;
	return firstNonSpace === 124 ? LINE_ROW : LINE_CONTENT;
}
function rowMarker(state) {
	const indent = state.listIndent;
	const lineState = lineStateBeforeRow(state);
	if (!indent) return lineState === LINE_ROW ? "\n| " : lineState === LINE_CONTENT ? "\n\n| " : "| ";
	switch (lineState) {
		case LINE_ROW: return `\n${indent}| `;
		case LINE_CONTENT: return `\n\n${indent}| `;
		case LINE_FRESH: return `${indent}| `;
		default: return "| ";
	}
}
const MAX_CELL_SPAN = 64;
function cellEnter(node, state) {
	if (state.tableRowOpenerPending) return "";
	if (node.index === 0) return "";
	const header = state.tableHeaderCells || 0;
	return header > 0 && (state.tableCurrentRowCells || 0) >= header ? " " : " | ";
}
function cellExit(node, state) {
	const parsedSpan = parseUnsignedInteger(node.attributes?.colspan);
	const span = parsedSpan && parsedSpan < 256 ? Math.min(parsedSpan, MAX_CELL_SPAN) : 1;
	state.tableCurrentRowCells += span;
	return span > 1 ? " |".repeat(span - 1) : void 0;
}
function headingNeedsRawTags(node, state) {
	if (isInsideTableCell(state)) return true;
	if (!state.depthMap?.[26]) return false;
	if (isInsideRawHtmlBlock(state.depthMap)) return true;
	for (let parent = node.parent; parent; parent = parent.parent) if (parent.tagId === 26 && (parent.hasEnterOutput || parent.attributes?.href !== void 0 && !stripsEmptyLink(state, parent.attributes.href))) return true;
	return false;
}
function handleHeading(depth) {
	return {
		enter: ({ node, state }) => {
			if (headingNeedsRawTags(node, state)) return `<h${depth}>`;
			const heading = `${"#".repeat(depth)} `;
			if (state.listIndent && lastOutputChar(state.buffer) === 10 && state.blockquotes?.at(-1)?.fragment !== state.buffer.length) return `\n${state.listIndent}${heading}`;
			if (state.listIndent && node.parent?.tagId === 25) {
				const prefix = state.listIndent;
				const open = blockOpenPrefix(state, prefix);
				if (open !== void 0) return `${open}${heading}`;
			}
			return heading;
		},
		exit: ({ node, state }) => {
			if (headingNeedsRawTags(node, state)) return `</h${depth}>`;
			escapeTrailingHeadingHashes(state);
		},
		collapsesInnerWhiteSpace: true
	};
}
const Strong = {
	enter: ({ state }) => {
		if (state.codeText) return void 0;
		if ((state.depthMap?.[15] || 0) > 1) return "";
		return "**";
	},
	exit: ({ node, state }) => {
		if (state.codeText) return void 0;
		if ((state.depthMap?.[15] || 0) + (node.tagId === 15 ? 1 : 0) > 1) return "";
		return "**";
	},
	collapsesInnerWhiteSpace: true,
	spacing: NO_SPACING,
	isInline: true
};
const Emphasis = {
	enter: ({ state }) => {
		if (state.codeText) return void 0;
		if ((state.depthMap?.[17] || 0) > 1) return "";
		return "*";
	},
	exit: ({ node, state }) => {
		if (state.codeText) return void 0;
		if ((state.depthMap?.[17] || 0) + (node.tagId === 17 ? 1 : 0) > 1) return "";
		return "*";
	},
	collapsesInnerWhiteSpace: true,
	spacing: NO_SPACING,
	isInline: true
};
const Strikethrough = {
	enter: () => "~~",
	exit: () => "~~",
	collapsesInnerWhiteSpace: true,
	spacing: NO_SPACING,
	isInline: true
};
const INERT_RAWTEXT = {
	isNonNesting: true,
	excludesTextNodes: true,
	spacing: NO_SPACING
};
const tagHandlers = {
	[1]: {
		spacing: NO_SPACING,
		collapsesInnerWhiteSpace: true
	},
	[2]: {
		enter: () => "<details>",
		exit: ({ state }) => isInsideTableCell(state) ? "</details>" : "</details>\n\n"
	},
	[3]: {
		enter: () => "<summary>",
		exit: ({ state }) => isInsideTableCell(state) ? "</summary>" : "</summary>\n\n"
	},
	[4]: {
		excludesTextNodes: true,
		collapsesInnerWhiteSpace: true,
		isNonNesting: true,
		spacing: NO_SPACING
	},
	[52]: {
		excludesTextNodes: true,
		isNonNesting: true,
		spacing: NO_SPACING
	},
	[53]: {
		isNonNesting: true,
		excludesTextNodes: true,
		spacing: NO_SPACING
	},
	[5]: {
		collapsesInnerWhiteSpace: true,
		isSelfClosing: true,
		spacing: NO_SPACING
	},
	[6]: breakHandler,
	[7]: handleHeading(1),
	[8]: handleHeading(2),
	[9]: handleHeading(3),
	[10]: handleHeading(4),
	[11]: handleHeading(5),
	[12]: handleHeading(6),
	[13]: {
		enter: ({ node, state }) => {
			if (isInsideTableCell(state)) return "<hr>";
			if (!state.depthMap?.[25]) return "---";
			const prefix = state.listIndent;
			state.listRulePending = prefix;
			const end = enterOutputEnd(node, state);
			if (state.codeFence?.fragment === end - 1 && state.buffer[end - 1].endsWith("\n")) return `${prefix}***`;
			const open = blockOpenPrefix(state, prefix, end);
			return open === void 0 && prefix && !state.lastItemStar ? "***" : `${open ?? ""}---`;
		},
		isSelfClosing: true
	},
	[14]: Strong,
	[15]: Strong,
	[16]: Emphasis,
	[17]: Emphasis,
	[18]: Strikethrough,
	[110]: Strikethrough,
	[111]: Strikethrough,
	[19]: {
		enter: () => "<sub>",
		exit: () => "</sub>",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[20]: {
		enter: () => "<sup>",
		exit: () => "</sup>",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[21]: {
		enter: () => "<ins>",
		exit: () => "</ins>",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[22]: {
		enter: ({ state }) => {
			return {
				_tag: "BlockquoteEnter",
				output: (state.depthMap?.[25] || 0) > 0 && !isInsideTableCell(state) ? "\n" : void 0
			};
		},
		exit: () => ({ _tag: "BlockquoteExit" }),
		spacing: BLOCKQUOTE_SPACING
	},
	[34]: {
		enter: ({ node, state }) => {
			if (isInsideTableCell(state)) return "<pre>";
			if (state.codeText?.kind === "span") return void 0;
			if (!state.preFenceOwnerDepth && !state.preFencePending && preKeepsInlineDelimiters(node, state)) return inlineCodeEnter(state);
			return {
				_tag: "PreEnter",
				language: getLanguageFromAttributes(node.attributes)
			};
		},
		exit: ({ node, state }) => {
			if (isInsideTableCell(state)) return "</pre>";
			return preKeepsInlineDelimiters(node, state) && !state.preFenceOwnerDepth ? CODE_SPAN_EXIT : { _tag: "PreExit" };
		}
	},
	[23]: {
		enter: ({ node, state }) => {
			if ((state.depthMap?.[34] || 0) > 0) {
				if (isInsideTableCell(state)) return "<code>";
				if (state.codeText?.kind === "span") return void 0;
				if (state.preFenceOwnerDepth) return;
				const language = getLanguageFromAttributes(node.attributes) || state.preFenceLang || "";
				if ((state.depthMap?.[25] || 0) > 0) {
					const indent = state.listIndent;
					return {
						_tag: "CodeFenceEnter",
						language,
						output: `${blockOpenPrefix(state, indent) ?? ""}\`\`\`${language}\n`
					};
				}
				return {
					_tag: "CodeFenceEnter",
					language,
					output: `${blockOpenPrefix(state, "") ?? ""}\`\`\`${language}\n`
				};
			}
			if (isInsideRawHtmlBlock(state.depthMap)) return "<code>";
			return inlineCodeEnter(state, !!state.depthMap?.[25]);
		},
		exit: ({ state }) => {
			if ((state.depthMap?.[34] || 0) > 0) {
				if (isInsideTableCell(state)) return "</code>";
				return;
			}
			if (isInsideRawHtmlBlock(state.depthMap)) return "</code>";
			return CODE_SPAN_EXIT;
		},
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[24]: {
		enter: ({ state }) => isInsideTableCell(state) ? "<ul>" : void 0,
		exit: ({ state }) => isInsideTableCell(state) ? "</ul>" : void 0
	},
	[33]: {
		enter: ({ state }) => isInsideTableCell(state) ? "<ol>" : void 0,
		exit: ({ state }) => isInsideTableCell(state) ? "</ol>" : void 0
	},
	[25]: {
		enter: ({ node, state }) => {
			if (isInsideTableCell(state)) return "<li>";
			const isOrdered = node.parent?.tagId === 33;
			const markers = state.listMarkers;
			const character = markers && markers.length > 0 ? markers[markers.length - 1] & 255 : 0;
			const marker = isOrdered ? `${orderedItemNumber(node.parent, node.index)}${character === 41 ? ") " : ". "}` : character === 42 ? "* " : "- ";
			return `${state.listIndent}${marker}`;
		},
		exit: ({ state }) => isInsideTableCell(state) ? "</li>" : void 0,
		spacing: LIST_ITEM_SPACING
	},
	[26]: {
		enter: ({ node, state }) => {
			if (node.attributes?.href !== void 0) {
				if (stripsEmptyLink(state, node.attributes.href)) return;
				if (isInsideRawHtmlBlock(state.depthMap)) return safeAnchorOutput(node, state.options, true, true);
				return "[";
			}
		},
		exit: ({ node, state }) => {
			if (node.attributes?.href === void 0) return "";
			if (stripsEmptyLink(state, node.attributes.href)) return "";
			if (isInsideRawHtmlBlock(state.depthMap) && !node.tagHandler?.literalEnter) return safeAnchorOutput(node, state.options, false, true);
			const href = resolveOutputUrl(node.attributes.href, state.options);
			let title = node.attributes?.title;
			let preservesCodeWhitespace = false;
			if (state.codeText?.kind === "span" && !state.depthMap?.[34] && !state.lastTextNode?.containsWhitespace) {
				const buffer = state.buffer;
				let tail = buffer.length - 1;
				while (tail >= 0 && !buffer[tail]) tail--;
				preservesCodeWhitespace = buffer[tail] === state.lastContentCache;
			}
			const cachedText = preservesCodeWhitespace ? state.lastContentCache : state.lastContentCache?.replace(/[ \t\n\f\r]+$/, "");
			if (title && !state.cacheFollowsSeparator && state.droppedPairAt !== state.buffer.length && cachedText === title.replace(/[ \t\n\f\r]+$/, "")) title = "";
			if (!title && isAutolinkUri(href)) {
				const buf = state.buffer;
				let i = buf.length - 1;
				let textLen = 0;
				let captionBracket = -1;
				let captionTextLen = 0;
				while (i >= 0) {
					const entry = buf[i];
					if (entry === "[") break;
					if (captionBracket < 0 && state.depthMap?.[106] && entry.endsWith("*[")) {
						captionBracket = i;
						captionTextLen = textLen;
					}
					textLen += entry.length;
					i--;
				}
				const captionLink = i < 0 && captionBracket >= 0;
				if (captionLink) {
					i = captionBracket;
					textLen = captionTextLen;
				}
				if (i >= 0 && textLen === href.length && buf.slice(i + 1).join("") === href) {
					if (captionLink) buf[i] = buf[i].slice(0, -1);
					buf.length = i + (captionLink ? 1 : 0);
					const auto = `<${href}>`;
					buf.push(auto);
					state.lastContentCache = auto;
					return "";
				}
			}
			return `]${serializeMarkdownResource(href, title)}`;
		},
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[27]: {
		enter: ({ node, state }) => {
			const alt = node.attributes?.alt || "";
			const rawSrc = node.attributes?.src || "";
			const src = isDataUrl(rawSrc) ? "" : resolveOutputUrl(rawSrc, state.options);
			const clean = state.options?.clean;
			if ((clean === true || clean !== void 0 && clean !== false && clean.emptyImages === true) && !alt.trim()) return void 0;
			markRenderedChildContent(node);
			return `![${serializeImageDescription(alt)}]${serializeMarkdownResource(src, node.attributes?.title)}`;
		},
		collapsesInnerWhiteSpace: true,
		isSelfClosing: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[28]: {
		enter: ({ state }) => {
			if (isInsideTableCell(state)) return "<table>";
			if ((state.depthMap?.[28] || 0) <= 1) state.tableRenderedTable = false;
			state.tableColumnAlignments = [];
			state.tableHeaderCells = 0;
		},
		exit: ({ state }) => isInsideTableCell(state) ? "</table>" : void 0
	},
	[107]: { enter: ({ node, state }) => {
		if ((state.depthMap?.[25] || 0) === 0 || isInsideTableCell(state)) return void 0;
		return blockOpenPrefix(state, state.listIndent, enterOutputEnd(node, state));
	} },
	[29]: {
		enter: ({ state }) => {
			if (isInsideTableCell(state)) return "<thead>";
		},
		exit: ({ state }) => isInsideTableCell(state) ? "</thead>" : void 0,
		spacing: TABLE_ROW_SPACING,
		excludesTextNodes: true
	},
	[30]: {
		enter: ({ node, state }) => {
			if (isInsideTableCell(state)) return "<tr>";
			state.tableCurrentRowCells = 0;
			state.tableRowOpenerPending = !state.tableRenderedTable && !node.tagHandler?.literalEnter && !node.tagHandler?.literalExit;
			if (state.tableRowOpenerPending) return void 0;
			return rowMarker(state);
		},
		exit: ({ state }) => {
			if (isInsideTableCell(state) || (state.depthMap?.[28] || 0) > 1) return "</tr>";
			if (state.tableRowOpenerPending) {
				state.tableRowOpenerPending = false;
				return;
			}
			if (!state.tableRenderedTable) {
				state.tableRenderedTable = true;
				const alignments = state.tableColumnAlignments;
				while (alignments.length < state.tableCurrentRowCells) alignments.push("");
				const alignmentMarkers = alignments.map((align) => {
					switch (align) {
						case "left": return ":---";
						case "center": return ":---:";
						case "right": return "---:";
						default: return "---";
					}
				});
				state.tableHeaderCells = alignments.length;
				return ` |\n${(state.depthMap?.[25] || 0) > 0 ? state.listIndent : ""}| ${alignmentMarkers.join(" | ")} |`;
			}
			return " |";
		},
		excludesTextNodes: true,
		spacing: TABLE_ROW_SPACING
	},
	[31]: {
		enter: ({ node, state }) => {
			if ((state.depthMap?.[28] || 0) > 1) return "<th>";
			const align = node.attributes?.align?.toLowerCase();
			if (align) state.tableColumnAlignments.push(align);
			else if (state.tableColumnAlignments.length <= state.tableCurrentRowCells) state.tableColumnAlignments.push("");
			return cellEnter(node, state);
		},
		exit: ({ node, state }) => {
			if ((state.depthMap?.[28] || 0) > 1) return "</th>";
			return cellExit(node, state);
		},
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING
	},
	[32]: {
		enter: ({ node, state }) => {
			if ((state.depthMap?.[28] || 0) > 1) return "<td>";
			return cellEnter(node, state);
		},
		exit: ({ node, state }) => {
			if ((state.depthMap?.[28] || 0) > 1) return "</td>";
			return cellExit(node, state);
		},
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING
	},
	[35]: { enter: ({ node, state }) => {
		if ((state.depthMap?.[25] || 0) > 0 && !isInsideTableCell(state) && !state.preFencePending && state.preFenceOpener !== node) {
			const last = lastOutputChar(state.buffer, enterOutputEnd(node, state));
			if (last !== -1 && last !== 32 && last !== 10) return `\n\n${state.listIndent}`;
		}
	} },
	[36]: { enter: ({ state }) => {
		if ((state.depthMap?.[25] || 0) > 0 && !isInsideTableCell(state)) {
			let index = state.buffer.length - 1;
			while (index >= 0 && state.buffer[index] === "") index--;
			const entry = state.buffer[index] || "";
			let marker = entry.length;
			while (marker > 0 && entry.length - marker < 7 && entry.charCodeAt(marker - 1) === 35) marker--;
			const hashes = entry.length - marker;
			if (hashes > 0 && hashes <= 6 && markerOpensBlockLine(state, index, marker)) return `\n\n${state.listIndent}`;
		}
	} },
	[37]: {
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[41]: {},
	[42]: {
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[43]: {
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[44]: { spacing: NO_SPACING },
	[45]: {
		enter: ({ state }) => {
			if ((state.depthMap?.[28] || 0) > 1) return "<center>";
		},
		exit: ({ state }) => {
			if ((state.depthMap?.[28] || 0) > 1) return "</center>";
		},
		spacing: NO_SPACING
	},
	[38]: {
		spacing: NO_SPACING,
		excludesTextNodes: true
	},
	[39]: {
		spacing: TABLE_ROW_SPACING,
		excludesTextNodes: true
	},
	[46]: codeLikeHandler,
	[47]: { spacing: NO_SPACING },
	[40]: { spacing: NO_SPACING },
	[54]: {
		isSelfClosing: true,
		spacing: NO_SPACING,
		collapsesInnerWhiteSpace: true,
		isInline: true
	},
	[55]: {
		isSelfClosing: true,
		spacing: NO_SPACING,
		isInline: true,
		collapsesInnerWhiteSpace: true
	},
	[56]: {
		isSelfClosing: true,
		spacing: NO_SPACING,
		isInline: true,
		collapsesInnerWhiteSpace: true
	},
	[57]: {
		isSelfClosing: true,
		spacing: NO_SPACING
	},
	[58]: {
		isSelfClosing: true,
		spacing: NO_SPACING
	},
	[59]: {
		isSelfClosing: true,
		spacing: NO_SPACING,
		isInline: true,
		collapsesInnerWhiteSpace: true
	},
	[60]: {
		isSelfClosing: true,
		spacing: NO_SPACING,
		isInline: true,
		collapsesInnerWhiteSpace: true
	},
	[61]: {
		isSelfClosing: true,
		spacing: NO_SPACING
	},
	[62]: {
		isSelfClosing: true,
		spacing: NO_SPACING
	},
	[63]: {
		isSelfClosing: true,
		spacing: NO_SPACING
	},
	[64]: {
		isSelfClosing: true,
		spacing: NO_SPACING,
		isInline: true,
		collapsesInnerWhiteSpace: true
	},
	[49]: { spacing: NO_SPACING },
	[65]: { spacing: NO_SPACING },
	[66]: {
		isNonNesting: true,
		spacing: NO_SPACING
	},
	[67]: { spacing: NO_SPACING },
	[109]: { spacing: NO_SPACING },
	[68]: { spacing: NO_SPACING },
	[69]: { spacing: NO_SPACING },
	[70]: { spacing: NO_SPACING },
	[71]: { spacing: NO_SPACING },
	[72]: { spacing: NO_SPACING },
	[73]: { ...INERT_RAWTEXT },
	[74]: { spacing: NO_SPACING },
	[75]: { spacing: NO_SPACING },
	[76]: { spacing: NO_SPACING },
	[77]: { spacing: NO_SPACING },
	[78]: {
		excludesTextNodes: true,
		spacing: NO_SPACING
	},
	[79]: {
		enter: () => "",
		exit: () => "",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[80]: {
		enter: () => "<mark>",
		exit: () => "</mark>",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[81]: {
		enter: () => "\"",
		exit: () => "\"",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[82]: codeLikeHandler,
	[83]: {
		enter: () => "",
		exit: () => "",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[84]: { ...INERT_RAWTEXT },
	[112]: { ...INERT_RAWTEXT },
	[108]: {
		isNonNesting: true,
		excludesTextNodes: true,
		spacing: NO_SPACING
	},
	[85]: { ...INERT_RAWTEXT },
	[86]: {
		isNonNesting: true,
		spacing: NO_SPACING
	},
	[87]: {
		isNonNesting: true,
		spacing: NO_SPACING
	},
	[88]: { spacing: NO_SPACING },
	[89]: {
		enter: () => {
			return "<u>";
		},
		exit: () => {
			return "</u>";
		},
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[90]: {
		enter: ({ state }) => state.codeText ? void 0 : "*",
		exit: ({ state }) => state.codeText ? void 0 : "*",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[91]: {
		enter: ({ state }) => state.codeText ? void 0 : "**",
		exit: ({ state }) => state.codeText ? void 0 : "**",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[92]: codeLikeHandler,
	[93]: {
		enter: () => "",
		exit: () => "",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[94]: {
		enter: () => "",
		exit: () => "",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[95]: {
		enter: () => "",
		exit: () => "",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[96]: {
		enter: () => "",
		exit: () => "",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[97]: {
		enter: () => "",
		exit: () => "",
		collapsesInnerWhiteSpace: true,
		spacing: NO_SPACING,
		isInline: true
	},
	[100]: {
		enter: () => "<address>",
		exit: () => "</address>",
		spacing: NO_SPACING,
		collapsesInnerWhiteSpace: true
	},
	[101]: {
		spacing: NO_SPACING,
		enter: () => "<dl>",
		exit: () => "</dl>"
	},
	[99]: {
		enter: () => "<dt>",
		exit: () => "</dt>",
		collapsesInnerWhiteSpace: true,
		spacing: [0, 1]
	},
	[98]: {
		enter: () => "<dd>",
		exit: () => "</dd>",
		spacing: [0, 1]
	},
	[50]: {},
	[51]: {},
	[105]: {},
	[104]: {},
	[102]: {},
	[106]: {
		exit: () => "*",
		collapsesInnerWhiteSpace: true,
		isInline: true
	}
};
const INLINE_MARKER_TYPE = /* @__PURE__ */ new Uint8Array(113);
const MARKER_TYPE_MASK = 7;
const CAPTION_FRAME_SIZE = 4;
const CAPTION_OPEN = 1;
const CAPTION_INTERNAL_BREAK = 2;
const CAPTION_HEADING_BREAK = 4;
const CAPTION_BLOCK_PREFIX = 8;
const CAPTION_DEFAULT_SPACING = -1;
const CAPTION_NO_ANCHOR = -1;
INLINE_MARKER_TYPE[14] = 1;
INLINE_MARKER_TYPE[15] = 1;
INLINE_MARKER_TYPE[91] = 1;
INLINE_MARKER_TYPE[16] = 2;
INLINE_MARKER_TYPE[17] = 2;
INLINE_MARKER_TYPE[18] = 3;
INLINE_MARKER_TYPE[110] = 3;
INLINE_MARKER_TYPE[111] = 3;
INLINE_MARKER_TYPE[90] = 4;
INLINE_MARKER_TYPE[46] = 5;
INLINE_MARKER_TYPE[23] = 5;
INLINE_MARKER_TYPE[82] = 5;
INLINE_MARKER_TYPE[92] = 5;
INLINE_MARKER_TYPE[81] = 6;
function isAsciiPunctuation(code) {
	return code >= 33 && code <= 126 && !isAsciiAlphanumeric(code);
}
function isAsciiAlphanumeric(code) {
	return code >= 48 && code <= 57 || code >= 65 && code <= 90 || code >= 97 && code <= 122;
}
function breaksPendingCloser(output, entering, closer) {
	for (let index = 0; index < output.length; index++) {
		const fragment = output[index];
		if (fragment && (entering || fragment.charCodeAt(0) !== closer || fragment.charCodeAt(fragment.length - 1) !== closer)) return true;
	}
	return false;
}
function newlineRunBefore(buffer, index) {
	let run = 0;
	for (let i = index - 1; i >= 0; i--) {
		const fragment = buffer[i];
		for (let j = fragment.length - 1; j >= 0; j--) {
			if (fragment.charCodeAt(j) !== 10) return run;
			run++;
		}
	}
	return run;
}
function crFollowsLineEnding(buffer, index) {
	let skippedCr = false;
	for (let i = index - 1; i >= 0; i--) {
		const fragment = buffer[i];
		for (let j = fragment.length - 1; j >= 0; j--) {
			if (skippedCr) {
				const code = fragment.charCodeAt(j);
				return code === 10 || code === 13;
			}
			skippedCr = true;
		}
	}
	return false;
}
function newlineRunBeforePrefix(buffer, index, prefix) {
	let fragment = index - 1;
	let offset = fragment >= 0 ? buffer[fragment].length : 0;
	for (let prefixIndex = prefix.length - 1; prefixIndex >= 0; prefixIndex--) {
		while (offset === 0) {
			if (--fragment < 0) return newlineRunBefore(buffer, index);
			offset = buffer[fragment].length;
		}
		if (buffer[fragment].charCodeAt(--offset) !== prefix.charCodeAt(prefixIndex)) return newlineRunBefore(buffer, index);
	}
	let run = 0;
	for (;;) {
		while (offset === 0) {
			if (--fragment < 0) return run;
			offset = buffer[fragment].length;
		}
		if (buffer[fragment].charCodeAt(--offset) !== 10) return run;
		run++;
	}
}
function recordItemMarker(state, index, lastChar) {
	const buffer = state.buffer;
	const marker = buffer.length - 1;
	const run = index === 0 ? newlineRunBefore(buffer, marker) : -1;
	const afterCr = run === 0 && lastChar === "\r";
	if (afterCr ? crFollowsLineEnding(buffer, buffer[marker - 1] === " " ? marker - 1 : marker) : run !== 1) {
		state.emptyItemFragment = void 0;
		return;
	}
	state.emptyItemFragment = marker;
	state.emptyItemAfterCr = afterCr;
}
function resolveItemMarker(state, atExit, unresolvedCaptionFragment = -1, linkOpen = false) {
	const fragment = state.emptyItemFragment;
	if (fragment === void 0) return;
	const buffer = state.buffer;
	let first = -1;
	for (let i = fragment + 1; i < buffer.length && first === -1; i++) {
		const fragment = buffer[i];
		for (let j = 0; j < fragment.length; j++) {
			const code = fragment.charCodeAt(j);
			if (code !== 32) {
				first = code;
				break;
			}
		}
	}
	if (first === -1 && !atExit) return;
	const lineEnds = first === 10 || first === 13;
	if (lineEnds && !atExit) return;
	if (!atExit && unresolvedCaptionFragment !== -1) {
		let captionOpensItem = true;
		for (let index = fragment + 1; index < unresolvedCaptionFragment; index++) if (hasNonWhitespace(buffer[index])) {
			captionOpensItem = false;
			break;
		}
		if (captionOpensItem) return;
	}
	state.emptyItemFragment = void 0;
	if (first !== -1 && !lineEnds) return;
	const afterCr = state.emptyItemAfterCr;
	if (first === -1 && afterCr && linkOpen) return;
	const spaced = afterCr && buffer[fragment - 1] === " ";
	if (spaced) {
		state.outputPositions?.replace(fragment - 1, fragment, ["\n"]);
		buffer[fragment - 1] = "\n";
	}
	const separator = afterCr && !spaced ? "\n\n" : "\n";
	const replacement = separator + buffer[fragment];
	state.outputPositions?.replace(fragment, fragment + 1, [replacement], (offset) => offset + separator.length);
	buffer[fragment] = replacement;
	noteBufferRewrite(state);
}
function updateListIndent(state, element, eventType, output, pluginWrote) {
	if (isInsideTableCell(state)) return;
	if (eventType === 0) {
		const width = element.parent?.tagId === 33 ? String(orderedItemNumber(element.parent, element.index)).length + 2 : 2;
		state.listIndentWidths.push(width);
		state.listIndent += " ".repeat(width);
		const markers = state.listMarkers;
		const top = markers.length - 1;
		const selected = top >= 0 ? markers[top] & 255 : 0;
		let written = 0;
		if (pluginWrote || element.tagHandler?.literalEnter) written = output ? writtenListMarker(output.join("")) : 0;
		else if (output?.some(hasNonWhitespace)) written = selected;
		if (written !== 0 && top >= 0) markers[top] = selected | written << 8;
		state.lastItemStar = written === 42;
	} else if (eventType === 1) {
		const width = state.listIndentWidths.pop() ?? 0;
		state.listIndent = state.listIndent.slice(0, state.listIndent.length - width);
	}
}
function needsMarkdownSpacing(lastChar, firstChar, openMarkerCount) {
	if (lastChar === "~" && openMarkerCount) return firstChar === "~";
	return needsSpacing(lastChar, firstChar);
}
function shouldAddSpacingBeforeText(lastChar, lastNode, textNode) {
	if (!lastChar || "\n 	[>".includes(lastChar)) return false;
	if (lastChar === "`" && lastNode?.tagId === 34) return false;
	if (textNode.joinsPrevious || lastNode && (lastNode.tagHandler ? lastNode.tagHandler.isInline || isOpenVoidTag(lastNode.tagHandler, lastNode.tagId) : lastNode.tagId === -1)) return false;
	const firstChar = textNode.value[0];
	if (firstChar === " ") return false;
	if (firstChar && ".,!?:;_*`)]".includes(firstChar)) return false;
	return true;
}
function canWrapHere(depthMap) {
	if (depthMap[34] || depthMap[23] || depthMap[32] || depthMap[31]) return false;
	return !isInsideHeading(depthMap);
}
function foldPreLinesToBr(value) {
	let start = 0;
	while (start < value.length) {
		const c = value.charCodeAt(start);
		if (c !== 10 && c !== 13) break;
		start++;
	}
	let end = value.length;
	while (end > start) {
		const c = value.charCodeAt(end - 1);
		if (c !== 10 && c !== 13) break;
		end--;
	}
	let out = "";
	for (let i = start; i < end; i++) {
		const c = value.charCodeAt(i);
		if (c === 13) {
			out += "<br>";
			if (i + 1 < end && value.charCodeAt(i + 1) === 10) i++;
		} else if (c === 10) out += "<br>";
		else if (c === 38) out += "&amp;";
		else if (c === 60) out += "&lt;";
		else if (c === 62) out += "&gt;";
		else if (c === 124) out += "&#124;";
		else out += value[i];
	}
	return out;
}
function escapeRawHtmlText(value, depthMap, protectLinkText) {
	const inTable = Boolean(depthMap[28]);
	let escaped = "";
	let copiedUntil = 0;
	let index = 0;
	while (index < value.length) {
		const code = value.charCodeAt(index);
		let replacement;
		if (code === 38) replacement = "&amp;";
		else if (code === 60) replacement = "&lt;";
		else if (code === 62) replacement = "&gt;";
		else if (code === 10) replacement = "&#10;";
		else if (code === 13) replacement = "&#13;";
		else if (inTable && code === 124) replacement = "&#124;";
		else if (protectLinkText && code === 91) replacement = "&#91;";
		else if (protectLinkText && code === 93) replacement = "&#93;";
		if (replacement) {
			escaped += value.slice(copiedUntil, index) + replacement;
			copiedUntil = index + 1;
		}
		index++;
	}
	return copiedUntil === 0 ? value : escaped + value.slice(copiedUntil);
}
function trackRawHtmlMarkdownContext(buffer, scan) {
	if (scan[0]) return true;
	let index = scan[1];
	if (index > buffer.length) index = 0;
	let previous = index > 0 ? buffer[index - 1].charCodeAt(buffer[index - 1].length - 1) : -1;
	for (; index < buffer.length; index++) {
		const fragment = buffer[index];
		if (!fragment) continue;
		if (fragment.includes("\n\n") || previous === 10 && fragment.charCodeAt(0) === 10) {
			scan[0] = true;
			break;
		}
		previous = fragment.charCodeAt(fragment.length - 1);
	}
	scan[1] = buffer.length;
	return scan[0];
}
function lineOpensRawHtmlBlock(buffer, scan) {
	let scanned = scan[2];
	if (scanned > buffer.length) {
		scanned = 0;
		scan[3] = 0;
		scan[4] = 0;
		scan[5] = void 0;
		scan[6] = 0;
	}
	for (let index = scanned; index < buffer.length; index++) {
		const newline = buffer[index].lastIndexOf("\n");
		if (newline !== -1) {
			scan[3] = index;
			scan[4] = newline + 1;
			scan[5] = void 0;
			scan[6] = 0;
		}
	}
	scan[2] = buffer.length;
	if (scan[5] !== void 0) return scan[5];
	let spaces = scan[6];
	let offset = scan[4];
	for (let index = scan[3]; index < buffer.length; index++) {
		const fragment = buffer[index];
		while (offset < fragment.length) {
			const code = fragment.charCodeAt(offset);
			if (code !== 32) return code === 60;
			if (++spaces > 3) return false;
			offset++;
		}
		offset = 0;
	}
	scan[6] = spaces;
	scan[3] = buffer.length;
	scan[4] = 0;
}
function markdownLineIndent(buffer, structuralIndent) {
	let spaces = 0;
	for (let fragmentIndex = buffer.length - 1; fragmentIndex >= 0; fragmentIndex--) {
		const fragment = buffer[fragmentIndex];
		for (let index = fragment.length - 1; index >= 0; index--) {
			const code = fragment.charCodeAt(index);
			if (code === 10 || code === 13) return Math.max(0, spaces - structuralIndent);
			if (code !== 32 || spaces === structuralIndent + 3) return listMarkerLineStart(buffer, fragmentIndex, index) ? 0 : -1;
			spaces++;
		}
	}
	return Math.max(0, spaces - structuralIndent);
}
function isMarkdownMarkerWhitespace(code) {
	return code === 0 || code === 9 || code === 10 || code === 13 || code === 32;
}
function canStartGfmAngleConstruct(code) {
	return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 33 || code === 47 || code === 63;
}
function isDashLine(value, start) {
	for (let index = start; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code === 10 || code === 13) break;
		if (code !== 45 && code !== 32 && code !== 9) return false;
	}
	return true;
}
function isEqualsLine(value, start) {
	let index = start + 1;
	while (index < value.length && value.charCodeAt(index) === 61) index++;
	for (; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code === 10 || code === 13) break;
		if (code !== 32 && code !== 9) return false;
	}
	return true;
}
const GFM_TEXT_NATIVE_TRIGGER = /[\\*_~`[<&\r\n]/;
function lineStartDigits(state, value) {
	const buffer = state.buffer;
	const indent = state.listIndent;
	let lead = 0;
	while (value.charCodeAt(lead) >= 48 && value.charCodeAt(lead) <= 57) lead++;
	let one = lead === 0 || value.charCodeAt(lead - 1) === 49;
	for (let index = 0; one && index < lead - 1; index++) one = value.charCodeAt(index) === 48;
	let fragment = buffer.length - 1;
	let offset = fragment >= 0 ? buffer[fragment].length : 0;
	let digits = 0;
	let spaces = 0;
	let newline = false;
	for (;;) {
		while (offset === 0 && fragment >= 0) {
			fragment--;
			offset = fragment >= 0 ? buffer[fragment].length : 0;
		}
		const code = fragment >= 0 ? buffer[fragment].charCodeAt(--offset) : -1;
		if (newline) return code === -1 || code === 10 || code === 32 || code === 9 || code === 92 || outputStartsAt(state, fragment, offset + 1) ? digits : 0;
		if (spaces === 0 && code >= 48 && code <= 57) {
			if (++digits > 9) return 0;
			one &&= code === (digits === 1 && lead === 0 ? 49 : 48);
			continue;
		}
		if (digits === 0) return 0;
		if (code === 32) {
			if (++spaces > indent.length + 3) return outputStartsAt(state, fragment, offset) ? digits : 0;
			continue;
		}
		if (code === -1 || code === 10) {
			if (spaces > 3 && spaces < indent.length) return 0;
			if (code === -1 || one) return digits;
			newline = true;
			continue;
		}
		return spaces > 0 && spaces <= 3 && listMarkerLineStart(buffer, fragment, offset) || outputStartsAt(state, fragment, offset + 1) ? digits : 0;
	}
}
function outputStartsAt(state, fragment, offset) {
	if (state.drainedContent || state.blockquotes.length !== 0) return false;
	for (let index = fragment; index >= 0; index--) {
		const value = state.buffer[index];
		if (outputLeadLength(value) < (index === fragment ? offset : value.length)) return false;
	}
	return true;
}
function outputStartMarker(value, state) {
	const lead = outputLeadLength(value);
	const marker = value.charCodeAt(lead);
	if (marker !== 35 && marker !== 43 && marker !== 45 && marker !== 61 && marker !== 62 && !(marker >= 48 && marker <= 57)) return -1;
	if (state.depthMap[28]) for (let index = 0; index < lead; index++) {
		const code = value.charCodeAt(index);
		if (code === 10 || code === 13) return -1;
	}
	const last = state.buffer.length - 1;
	return outputStartsAt(state, last, last < 0 ? 0 : state.buffer[last].length) ? lead : -1;
}
function mayNeedGfmTextEscape(value, buffer, depthMap, structuralIndent) {
	if (value.search(GFM_TEXT_NATIVE_TRIGGER) !== -1) return true;
	if (depthMap[28] && value.includes("|") || depthMap[26] && value.includes("]") || depthMap[22] && value.includes(">")) return true;
	const first = value.charCodeAt(0);
	if (!" #+->=".includes(value[0]) && !(first >= 48 && first <= 57)) return false;
	let lineIndent = markdownLineIndent(buffer, structuralIndent);
	if (lineIndent < 0) return false;
	let index = 0;
	while (index < value.length && lineIndent < 3 && value.charCodeAt(index) === 32) {
		index++;
		lineIndent++;
	}
	if (index >= value.length) return false;
	const code = value.charCodeAt(index);
	return "#+->=".includes(value[index]) || code >= 48 && code <= 57;
}
function escapeGfmText(value, buffer, depthMap, structuralIndent, orderedDigits = 0, outputStart = -1) {
	const inTable = Boolean(depthMap[28]);
	const inLink = Boolean(depthMap[26]);
	const inBlockquote = Boolean(depthMap[22]);
	const ampersand = value.lastIndexOf("&");
	const tailLength = value.length - ampersand;
	const referenceStart = ampersand !== -1 && tailLength <= 33 && /^&(?:[A-Z][A-Z0-9]{0,31}|#(?:X[A-F0-9]{0,6}|\d{0,7}))?$/i.exec(value.slice(ampersand))?.[0].length === tailLength ? ampersand : -1;
	let lineIndent = outputStart === -1 ? markdownLineIndent(buffer, structuralIndent) : 0;
	let copiedUntil = 0;
	let escaped = "";
	for (let index = Math.max(0, outputStart); index < value.length; index++) {
		const code = value.charCodeAt(index);
		const character = value[index];
		const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
		if (code === 92 && next === 38 && isCharacterReferenceTail(value, index + 2)) {
			lineIndent = -1;
			orderedDigits = 0;
			index++;
			continue;
		}
		if (inTable && (code === 10 || code === 13)) {
			escaped += value.slice(copiedUntil, index);
			escaped += code === 10 ? "&#10;" : "&#13;";
			copiedUntil = index + 1;
			continue;
		}
		if (code === 13) {
			lineIndent = 0;
			orderedDigits = 0;
			continue;
		}
		let shouldEscape = "\\*_~`[".includes(character) || code === 93 && inLink || code === 124 && inTable || code === 62 && inBlockquote || index === referenceStart || code === 60 && (index + 1 === value.length || canStartGfmAngleConstruct(next));
		if (!shouldEscape && lineIndent >= 0) {
			if (code === 35) {
				let end = index + 1;
				while (end < value.length && value.charCodeAt(end) === 35) end++;
				shouldEscape = end - index <= 6 && (end === value.length || isMarkdownMarkerWhitespace(value.charCodeAt(end)));
			} else if (code === 45 || code === 43) shouldEscape = index + 1 === value.length || isMarkdownMarkerWhitespace(value.charCodeAt(index + 1)) || code === 45 && isDashLine(value, index);
			else if (code === 62) shouldEscape = true;
			else if (code === 61) shouldEscape = isEqualsLine(value, index);
		} else if (!shouldEscape && orderedDigits > 0 && (code === 46 || code === 41)) shouldEscape = index + 1 === value.length || isMarkdownMarkerWhitespace(value.charCodeAt(index + 1));
		if (shouldEscape) {
			escaped += value.slice(copiedUntil, index);
			escaped += `\\${character}`;
			copiedUntil = index + 1;
		}
		if (code === 10) {
			lineIndent = 0;
			orderedDigits = 0;
		} else if (lineIndent >= 0) {
			if (code === 32 && lineIndent < 3) lineIndent++;
			else {
				orderedDigits = code >= 48 && code <= 57 ? 1 : 0;
				lineIndent = -1;
			}
		} else if (orderedDigits > 0) {
			if (code >= 48 && code <= 57 && orderedDigits < 9) orderedDigits++;
			else orderedDigits = 0;
		}
	}
	return copiedUntil === 0 ? value : escaped + value.slice(copiedUntil);
}
function currentColumn(buffer, limit) {
	let col = 0;
	for (let i = buffer.length - 1; i >= 0; i--) {
		const s = buffer[i];
		for (let j = s.length - 1; j >= 0; j--) {
			const code = s.charCodeAt(j);
			if (code === 10) return col;
			if (takesColumn(code) && ++col >= limit) return col;
		}
	}
	return col;
}
function takesColumn(code) {
	return (code & 64512) !== 56320 && code !== 64976 && code !== 64977;
}
const BLOCK_START_WORD = /^(?:>|`{3}|~{3}|(?:#{1,6}|\+|-+|=+|\*|\*{3,}|_{3,}|0{0,8}1[.)])$)/;
function isSetextMarkerRun(word) {
	const first = word.charCodeAt(0);
	return first === 45 ? isDashLine(word, 0) : first === 61 && isEqualsLine(word, 0);
}
function wrapText(value, col, width, prefix) {
	const leading = value.charCodeAt(0) === 32;
	const trailing = value.charCodeAt(value.length - 1) === 32;
	const prefixLen = [...prefix].length;
	let out = "";
	let first = true;
	let i = 0;
	const len = value.length;
	while (i < len) {
		let next = value.indexOf(" ", i);
		if (next === -1) next = len;
		if (next > i) {
			const word = value.slice(i, next);
			const wordLen = [...word].length;
			const needSpace = first ? leading : true;
			if (needSpace && col > prefixLen && col + 1 + wordLen > width && !isSetextMarkerRun(word) && !BLOCK_START_WORD.test(word)) {
				out += `\n${prefix}`;
				col = prefixLen;
			} else if (needSpace) {
				out += " ";
				col += 1;
			}
			out += word;
			col += wordLen;
			first = false;
		}
		i = next + 1;
	}
	if (trailing && out !== "" && !out.endsWith(" ") && !out.endsWith("\n")) out += " ";
	if (out === "" && (leading || trailing)) out = " ";
	return out;
}
function calculateNewLineConfig(node, state, eventType) {
	const depthMap = state.depthMap;
	const tagId = node.tagId;
	if (tagId !== 25 && (depthMap[25] || 0) > 0) return NO_SPACING;
	if (eventType === 0 && tagId === 25 && depthMap[25] > 1 && node.index === 0 && node.parent?.tagId === 33 && orderedItemNumber(node.parent, 0) !== 1 && !isInsideTableCell(state) && !insideOpenInlineDelimiter(node, state) && (blockOpenPrefix(state, "") !== void 0 || endsAtHardBreak(state.buffer))) return DEFAULT_BLOCK_SPACING;
	if (collapsedByAncestor(node, state, eventType)) return NO_SPACING;
	if (node.tagHandler?.spacing) return node.tagHandler?.spacing;
	if (tagId === -1) return NO_SPACING;
	return DEFAULT_BLOCK_SPACING;
}
function collapsedByAncestor(node, state, eventType) {
	const tagId = node.tagId;
	const isBlockElement = tagId !== void 0 && (tagId >= 7 && tagId <= 12 || tagId === 35 || tagId === 36 || tagId === 25 || tagId === 106);
	let currParent = node.parent;
	while (currParent) {
		if (currParent.tagHandler?.collapsesInnerWhiteSpace) {
			if (isBlockElement && currParent.tagId === 37) {
				currParent = currParent.parent;
				continue;
			}
			if (eventType === 1 && tagId !== void 0 && tagId >= 7 && tagId <= 12 && !isInsideTableCell(state) && !wrapperEmitsInlineMarkdown(currParent, state)) {
				currParent = currParent.parent;
				continue;
			}
			return !isBlockChildOfOpenVoid(node);
		}
		currParent = currParent.parent;
	}
	return false;
}
function headingKeptInlineInItem(heading) {
	let blockKept = false;
	let parent = heading.parent;
	while (parent) {
		if (blockKept && parent.tagId !== void 0 && parserTagHandlers[parent.tagId]?.isSelfClosing) return false;
		if (parent.tagId !== 37 && parent.tagHandler?.collapsesInnerWhiteSpace && wrapperWritesDelimiters(parent)) return true;
		blockKept ||= isBlockChildOfOpenVoid(parent);
		parent = parent.parent;
	}
	return false;
}
function wrapperWritesDelimiters(node) {
	const handler = node.tagHandler;
	if (handler?.literalEnter && node.hasEnterOutput || handler?.literalExit && handler.literalExitHasOutput) return true;
	if (handler?.literalEnter && handler.literalExit && !node.hasEnterOutput && !handler.literalExitHasOutput) return false;
	return Boolean(INLINE_MARKER_TYPE[node.tagId]);
}
function wrapperEmitsInlineMarkdown(node, state) {
	const handler = node.tagHandler;
	if (node.hasEnterOutput || handler?.literalExit && handler.literalExitHasOutput !== false) return true;
	const tagId = node.tagId;
	return INLINE_MARKER_TYPE[tagId] !== void 0 && INLINE_MARKER_TYPE[tagId] !== 0 || tagId === 26 && (node.attributes?.href !== void 0 || isInsideRawHtmlBlock(state.depthMap)) || tagId === 19 || tagId === 20 || tagId === 21 || tagId === 89 || tagId === 80;
}
function trimLeadingSpaces(value) {
	let start = 0;
	while (value.charCodeAt(start) === 32) start++;
	return start === 0 ? value : value.slice(start);
}
function exitListMarker(output, continuesItem) {
	let end = output.length;
	while (end > 0 && isAsciiWhitespace(output.charCodeAt(end - 1))) end--;
	if (end === 0) return void 0;
	for (;;) {
		let start = end;
		while (start > 0 && output.charCodeAt(start - 1) !== 10 && output.charCodeAt(start - 1) !== 13) start--;
		if (start === 0 && continuesItem) return void 0;
		const marker = writtenListMarker(output.slice(start, end));
		if (marker !== 0 || start === 0 || start < end && !isAsciiWhitespace(output.charCodeAt(start))) return marker;
		end = start - 1;
	}
}
function writtenListMarker(output) {
	let last = output.length - 1;
	while (last >= 0 && isAsciiWhitespace(output.charCodeAt(last))) last--;
	if (last < 0) return 0;
	let first = output.lastIndexOf("\n", last) + 1;
	while (isAsciiWhitespace(output.charCodeAt(first))) first++;
	let end = first;
	for (let code = output.charCodeAt(end); code >= 48 && code <= 57; code = output.charCodeAt(end)) end++;
	const digits = end - first;
	const marker = output.charCodeAt(end);
	return (digits === 0 ? marker === 45 || marker === 42 || marker === 43 : digits <= 9 && (marker === 46 || marker === 41)) && (end + 1 === output.length || isAsciiWhitespace(output.charCodeAt(end + 1))) ? marker : 0;
}
function insideOpenInlineDelimiter(node, state) {
	const rawHtml = isInsideRawHtmlBlock(state.depthMap);
	for (let parent = node.parent; parent; parent = parent.parent) {
		const tagId = parent.tagId;
		if (parent.tagHandler?.collapsesInnerWhiteSpace && tagId !== 21 && tagId !== 19 && tagId !== 20 && tagId !== 80 && tagId !== 89 && !(rawHtml && tagId === 26) && wrapperEmitsInlineMarkdown(parent, state)) return true;
	}
	return false;
}
function isAsciiWhitespace(code) {
	return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}
const CLOSED_MARKER_REACH = 32;
function isTransientOutput(fragment) {
	for (let index = 0; index < fragment.length; index++) {
		const code = fragment.charCodeAt(index);
		if (code !== 42 && code !== 126 && code !== 96 && code !== 34 && !isAsciiWhitespace(code)) return false;
	}
	return true;
}
function trimAsciiWhitespaceEnd(value) {
	let end = value.length;
	while (end > 0 && isAsciiWhitespace(value.charCodeAt(end - 1))) end--;
	return end === value.length ? value : value.slice(0, end);
}
function dropEmptyMarker(buffer, packed, markerType, positions) {
	const idx = packed >> 3;
	if ((packed & MARKER_TYPE_MASK) === markerType && idx < buffer.length) return dropEmptyLinkText(buffer, idx, positions) ? idx : -1;
	return -1;
}
function isVerticalTabRun(value) {
	for (let i = 0; i < value.length; i++) {
		const c = value.charCodeAt(i);
		if (c !== 11 && !isAsciiWhitespace(c)) return false;
	}
	return true;
}
function dropVerticalTabMarker(buffer, packed, markerType, marker, positions) {
	const idx = packed >> 3;
	const opener = buffer[idx];
	if ((packed & MARKER_TYPE_MASK) !== markerType || opener === void 0 || !opener.endsWith(marker)) return false;
	for (let index = idx + 1; index < buffer.length; index++) if (!isVerticalTabRun(buffer[index])) return false;
	const kept = opener.slice(0, opener.length - marker.length);
	positions?.replace(idx, idx + 1, [kept]);
	buffer[idx] = kept;
	return true;
}
function hasLabelText(value) {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code === 32 || code >= 9 && code <= 13) continue;
		if (code < 133 || !(code === 133 || code === 160 || code === 5760 || code >= 8192 && code <= 8202 || code === 8232 || code === 8233 || code === 8239 || code === 8287 || code === 12288)) return true;
	}
	return false;
}
function dropBlankLink(buffer, openFragment, positions) {
	for (let index = openFragment + 1; index < buffer.length; index++) if (hasLabelText(buffer[index])) return false;
	positions?.replace(openFragment, buffer.length, []);
	buffer.length = openFragment;
	return true;
}
function resetRetractedCaptionFrames(frames, count, fragment) {
	if (!frames) return;
	for (let index = 0; index < count; index++) {
		const offset = index * CAPTION_FRAME_SIZE;
		if (frames[offset + 3] >= fragment) {
			frames[offset + 2] = frames[offset + 2] & -10;
			frames[offset + 3] = CAPTION_NO_ANCHOR;
		}
	}
}
function dropEmptyLinkText(buffer, openFragment, positions) {
	for (let index = openFragment + 1; index < buffer.length; index++) if (hasNonWhitespace(buffer[index])) return false;
	positions?.replace(openFragment, buffer.length, []);
	buffer.length = openFragment;
	return true;
}
function restoreCaptionBreakFlags(frames, snapshot, count) {
	if (!frames || !snapshot) return;
	const end = Math.min(count, snapshot.length);
	for (let index = 0; index < end; index++) {
		const offset = index * CAPTION_FRAME_SIZE + 2;
		frames[offset] = frames[offset] & -3 | snapshot[index];
	}
}
function maxBacktickRun(value) {
	let max = 0;
	let run = 0;
	for (let index = 0; index < value.length; index++) if (value.charCodeAt(index) === 96) {
		run++;
		if (run > max) max = run;
	} else run = 0;
	return max;
}
function maxLineLeadingRun(value, marker, indent) {
	let max = 0;
	let lineStart = 0;
	while (lineStart <= value.length) {
		let index = lineStart;
		if (indent && value.startsWith(indent, index)) index += indent.length;
		let spaces = 0;
		while (spaces < 3 && value.charCodeAt(index) === 32) {
			spaces++;
			index++;
		}
		let run = 0;
		while (value.charCodeAt(index + run) === marker) run++;
		if (run > max) max = run;
		let lineEnd = index + run;
		while (lineEnd < value.length && value.charCodeAt(lineEnd) !== 10 && value.charCodeAt(lineEnd) !== 13) lineEnd++;
		if (lineEnd >= value.length) break;
		lineStart = lineEnd + 1;
	}
	return max;
}
function finalizeCodeSpan(state, span) {
	const preservesEdgeSpaces = span.owner.tagId === 34;
	if (!preservesEdgeSpaces && state.lastTextNode?.containsWhitespace && !state.depthMap[34]) {
		const index = state.buffer.length - 1;
		const fragment = state.buffer[index];
		const trimmed = trimAsciiWhitespaceEnd(fragment);
		if (trimmed.length < fragment.length && index > span.fragment) {
			state.outputPositions?.replace(index, index + 1, [trimmed]);
			state.buffer[index] = trimmed;
			state.pendingInlineWhitespace = true;
			state.pendingLeadingBlank = false;
			state.pendingPairSeparator = false;
			state.pendingDecodedBlank = false;
		}
		state.lastTextNode = void 0;
	}
	const original = state.buffer.slice(span.fragment + 1).join("");
	if (preservesEdgeSpaces) {
		state.lastTextNode = void 0;
		if (!hasNonWhitespace(original)) {
			state.outputPositions?.replace(span.fragment + 1, state.buffer.length, []);
			state.buffer.length = span.fragment + 1;
			state.lastContentCache = state.buffer.at(-1);
			noteBufferRewrite(state);
			return "`";
		}
		markRenderedChildContent(span.owner);
	}
	const escapePipes = !!state.depthMap[28] && original.includes("|");
	const offsetChanges = state.outputPositions ? [] : void 0;
	let delta = 0;
	const content = original.replace(escapePipes ? /\r\n?|\n|\|/g : /\r\n?|\n/g, (match, offset) => {
		if (offsetChanges && match === "|") offsetChanges.push({
			at: offset,
			delta: ++delta
		});
		else if (offsetChanges && match.length === 2) offsetChanges.push({
			at: offset + 1,
			delta: --delta
		});
		return match === "|" ? "\\|" : " ";
	});
	if (content !== original) {
		const mapOffset = offsetChanges?.length ? (offset) => {
			let low = 0;
			let high = offsetChanges.length;
			while (low < high) {
				const mid = low + high >>> 1;
				if (offsetChanges[mid].at < offset) low = mid + 1;
				else high = mid;
			}
			return offset + (offsetChanges[low - 1]?.delta ?? 0);
		} : void 0;
		state.outputPositions?.replace(span.fragment + 1, state.buffer.length, [content], mapOffset);
		state.buffer.length = span.fragment + 1;
		state.buffer.push(content);
		noteBufferRewrite(state);
	}
	const delimiter = "`".repeat(Math.max(1, maxBacktickRun(content) + 1));
	const padded = content.startsWith("`") || content.endsWith("`") || preservesEdgeSpaces && content.startsWith(" ") && content.endsWith(" ");
	const opening = `${span.prefix}${delimiter}${padded ? " " : ""}`;
	if (state.outputPositions && opening !== state.buffer[span.fragment]) state.outputPositions?.replace(span.fragment, span.fragment + 1, [opening]);
	state.buffer[span.fragment] = opening;
	noteBufferRewrite(state);
	return `${padded ? " " : ""}${delimiter}`;
}
function hasLiteralTagOverride(overrides) {
	for (const name in overrides) {
		const override = overrides[name];
		if (override && typeof override === "object" && (override.enter !== void 0 || override.exit !== void 0)) return true;
	}
	return false;
}
function notePluginFences(state, output) {
	if (!state.fencesUnreliable && !state.codeFence && output?.some((part) => part.includes("`") || part.includes("~"))) state.fencesUnreliable = true;
}
function noteGeneratedFences(state, delimiters) {
	if (!state.fencesUnreliable && !state.codeFence && (mayOpenFence(delimiters.prefix) || mayOpenFence(delimiters.suffix))) state.fencesUnreliable = true;
}
function mayOpenFence(delimiter) {
	return delimiter.includes("`") || delimiter.includes("~~~");
}
function startCodeFence(state, fragment, language, indent) {
	const markerOffset = state.buffer[fragment].lastIndexOf("```");
	if (!state.fencesUnreliable && !opensBlockLine(state.buffer, fragment, markerOffset)) state.fencesUnreliable = true;
	state.codeFence = {
		fragment,
		markerOffset,
		indent,
		language
	};
	state.onCodeFenceOpen?.(language);
}
function finalizeCodeFence(state) {
	const fence = state.codeFence;
	if (!fence) return;
	state.codeFence = void 0;
	state.preFenceOpener = void 0;
	const marker = fence.language.includes("`") ? "~" : "`";
	const markerCode = marker.charCodeAt(0);
	const content = state.buffer.slice(fence.fragment + 1).join("");
	const delimiter = marker.repeat(Math.max(3, maxLineLeadingRun(content, markerCode, fence.indent) + 1));
	let opening = state.buffer[fence.fragment];
	if (content === "" && fence.indent && opening.endsWith(fence.indent)) opening = opening.slice(0, -fence.indent.length);
	const replacement = `${opening.slice(0, fence.markerOffset)}${delimiter}${opening.slice(fence.markerOffset + 3)}`;
	if (state.outputPositions && replacement !== opening) state.outputPositions?.replace(fence.fragment, fence.fragment + 1, [replacement], (offset) => offset <= fence.markerOffset ? offset : offset + delimiter.length - 3);
	state.buffer[fence.fragment] = replacement;
	noteBufferRewrite(state);
	return delimiter;
}
function stripBlockquoteListIndent(line, listIndent) {
	return listIndent && line.startsWith(listIndent) ? line.slice(listIndent.length) : line;
}
function quotedOffset(content, listIndent, offset) {
	if (offset > content.length) return -1;
	let sourceStart = 0;
	let outputStart = 0;
	while (true) {
		const newline = content.indexOf("\n", sourceStart);
		const lineEnd = newline === -1 ? content.length : newline;
		const removed = listIndent && content.startsWith(listIndent, sourceStart) ? listIndent.length : 0;
		const unindentedLength = Math.max(0, lineEnd - sourceStart - removed);
		const prefixLength = listIndent.length + 1 + (unindentedLength > 0 ? 1 : 0);
		if (offset <= lineEnd) return outputStart + prefixLength + Math.max(0, offset - sourceStart - removed);
		outputStart += prefixLength + unindentedLength + 1;
		sourceStart = lineEnd + 1;
	}
}
function onItemMarkerLine(state, end = state.buffer.length) {
	if (!state.listIndent) return false;
	for (let fragment = end - 1; fragment >= 0; fragment--) {
		const value = state.buffer[fragment];
		for (let index = value.length - 1; index >= 0; index--) if (value.charCodeAt(index) !== 32) return listMarkerLineStart(state.buffer, fragment, index, pendingMarkerIndent(state));
	}
	return false;
}
function finalizeBlockquote(state) {
	const frame = state.blockquotes.pop();
	if (!frame) return false;
	state.bufferedBlockquoteDepth = state.blockquotes.length;
	const buffer = state.buffer;
	const content = trimAsciiWhitespaceEnd(buffer.slice(frame.fragment).join(""));
	if (!content && frame.followsWhitespace) {
		if (frame.itemSeparatorFragments && !endsAtHardBreak(state.buffer)) {
			const start = frame.fragment - frame.itemSeparatorFragments;
			state.outputPositions?.replace(start, buffer.length, []);
			buffer.length = start;
			state.lastContentCache = buffer.at(-1);
			state.lastTextNode = void 0;
			noteBufferRewrite(state);
		}
		return false;
	}
	const prefix = `${frame.listIndent}>`;
	const quoted = content.split("\n").map((line) => {
		const unindented = stripBlockquoteListIndent(line, frame.listIndent);
		return unindented ? `${prefix} ${unindented}` : prefix;
	}).join("\n");
	let sourceStart = 0;
	let quotedStart = 0;
	const mapPosition = state.outputPositions ? (position, kind) => {
		const offset = Math.min(position, content.length);
		while (true) {
			const newline = content.indexOf("\n", sourceStart);
			const lineEnd = newline === -1 ? content.length : newline;
			const removed = frame.listIndent && content.startsWith(frame.listIndent, sourceStart) ? frame.listIndent.length : 0;
			const lineLength = Math.max(0, lineEnd - sourceStart - removed);
			const prefixLength = frame.listIndent.length + 1 + (lineLength > 0 ? 1 : 0);
			if (offset <= lineEnd) return kind === "boundary" && offset === sourceStart ? quotedStart : quotedStart + prefixLength + Math.max(0, offset - sourceStart - removed);
			quotedStart += prefixLength + lineLength + 1;
			sourceStart = lineEnd + 1;
		}
	} : void 0;
	const fence = state.codeFence;
	if (fence && fence.fragment >= frame.fragment) {
		let openerStart = 0;
		for (let index = frame.fragment; index < fence.fragment; index++) openerStart += buffer[index].length;
		const openerEnd = openerStart + buffer[fence.fragment].length;
		const remap = (offset) => {
			const mapped = quotedOffset(content, frame.listIndent, offset);
			return mapped === -1 ? quoted.length : mapped;
		};
		const start = remap(openerStart);
		const end = remap(openerEnd);
		fence.markerOffset = remap(openerStart + fence.markerOffset) - start;
		if (state.outputPositions) {
			const replacement = [quoted.slice(start, end)];
			if (start > 0) replacement.unshift(quoted.slice(0, start));
			if (end < quoted.length) replacement.push(quoted.slice(end));
			state.outputPositions.replace(frame.fragment, buffer.length, replacement, mapPosition);
		}
		buffer.length = frame.fragment;
		if (start > 0) buffer.push(quoted.slice(0, start));
		fence.fragment = buffer.length;
		buffer.push(quoted.slice(start, end));
		if (end < quoted.length) buffer.push(quoted.slice(end));
		state.lastContentCache = buffer.at(-1);
		noteBufferRewrite(state);
		return true;
	}
	state.outputPositions?.replace(frame.fragment, buffer.length, [quoted], mapPosition);
	buffer.splice(frame.fragment, buffer.length - frame.fragment, quoted);
	state.lastContentCache = quoted;
	noteBufferRewrite(state);
	return true;
}
function collapseNestedBlockquoteSeparator(buffer, positions) {
	if (newlineRunBefore(buffer, buffer.length) < 2) return;
	const last = buffer.at(-1);
	positions?.replace(buffer.length - 1, buffer.length, last.length === 1 ? [] : [last.slice(0, -1)]);
	if (last.length === 1) buffer.pop();
	else buffer[buffer.length - 1] = last.slice(0, -1);
}
function flushPreFence(state) {
	state.preFencePending = false;
	state.headingBreakPending = false;
	state.preFenceOwnerDepth = state.preFencePendingDepth;
	const lang = state.preFenceLang || "";
	const fence = `${blockOpenPrefix(state, state.listIndent) ?? ""}\`\`\`${lang}\n${state.listIndent}`;
	state.buffer.push(fence);
	startCodeFence(state, state.buffer.length - 1, lang, state.listIndent);
	state.lastContentCache = fence;
}
function codeOwnsPendingPreFence(state, element) {
	return element.tagId === 23 && element.parent?.tagId === 34 && state.depthMap[34] === state.preFencePendingDepth;
}
function consumePendingPreChild(state, node, eventType, beforeFlush) {
	if (eventType !== 0) return false;
	if (node.type === 1) {
		const element = node;
		if (codeOwnsPendingPreFence(state, element)) state.preFencePending = false;
		else if (element.tagId !== 34 && element.tagId !== 106 && !suppressesFormattingInPre(element.tagId)) {
			beforeFlush();
			flushPreFence(state);
			state.preFenceOpener = element;
		}
		return false;
	}
	if (hasNonWhitespace(node.value)) {
		beforeFlush();
		flushPreFence(state);
		return false;
	}
	return true;
}
function consumeGfmAction(action, state, lifecycle) {
	switch (action._tag) {
		case "BlockquoteEnter": return action.output;
		case "BlockquoteExit":
			lifecycle.quoteWritten = finalizeBlockquote(state);
			return;
		case "PreEnter":
			if (!state.preFenceOwnerDepth && !state.preFencePending) {
				state.preFencePending = true;
				state.preFencePendingDepth = state.depthMap[34];
				state.preFenceLang = action.language;
			}
			return;
		case "PreExit": {
			const depth = state.depthMap[34] + 1;
			if (state.preFencePendingDepth === depth) {
				state.preFencePending = false;
				state.preFenceLang = "";
			}
			if (state.preFenceOwnerDepth !== depth) return void 0;
			state.preFenceOwnerDepth = 0;
			state.preFenceLang = "";
			state.lastTextNode = void 0;
			const indent = state.listIndent;
			const output = (state.depthMap[25] || 0) > 0 ? `\n${indent}\`\`\`\n\n${indent}` : `\n\`\`\``;
			const delimiter = finalizeCodeFence(state);
			return delimiter ? output.replace("```", delimiter) : output;
		}
		case "CodeSpanEnter": return action.output;
		case "CodeSpanExit": {
			const span = lifecycle.openCodeSpans.pop();
			return span ? finalizeCodeSpan(state, span) : "`";
		}
		case "CodeFenceEnter":
			state.preFencePending = false;
			state.preFenceOwnerDepth = state.depthMap[34];
			return action.output;
	}
}
function commitGfmAction(action, state, lifecycle, outputStart, owner, keepsQuoteSeparator, rawHtmlQuoteBoundary = false) {
	switch (action._tag) {
		case "BlockquoteEnter": {
			if (state.blockquotes.length > 0 && !keepsQuoteSeparator && (!rawHtmlQuoteBoundary || newlineRunBefore(state.buffer, state.buffer.length) > 2)) {
				collapseNestedBlockquoteSeparator(state.buffer, state.outputPositions);
				for (const frame of state.blockquotes) frame.fragment = Math.min(frame.fragment, state.buffer.length);
				outputStart = Math.min(outputStart, state.buffer.length);
				noteBufferRewrite(state);
			}
			const before = lastOutputChar(state.buffer);
			state.blockquotes.push({
				fragment: state.buffer.length,
				itemSeparatorFragments: onItemMarkerLine(state, outputStart) ? state.buffer.length - outputStart : 0,
				listIndent: isInsideTableCell(state) ? "" : state.listIndent,
				followsWhitespace: before === -1 ? state.lastContentCache !== void 0 && isAsciiWhitespace(state.lastContentCache.charCodeAt(state.lastContentCache.length - 1)) : isAsciiWhitespace(before)
			});
			state.bufferedBlockquoteDepth = state.blockquotes.length;
			break;
		}
		case "CodeSpanEnter":
			for (let index = outputStart; index < state.buffer.length; index++) {
				const output = state.buffer[index];
				if (output.endsWith("`")) {
					const span = {
						kind: "span",
						owner,
						fragment: index,
						prefix: output.slice(0, -1)
					};
					lifecycle.openCodeSpans.push(span);
					if (!owner.tagHandler?.literalEnter) state.codeText ??= span;
					break;
				}
			}
			break;
		case "CodeFenceEnter": {
			const buffer = state.buffer;
			let fenceFragment = -1;
			for (let index = outputStart; index < buffer.length; index++) if (buffer[index].includes("```")) {
				fenceFragment = index;
				break;
			}
			if (fenceFragment < 0) throw new Error("code fence opener missing from output");
			startCodeFence(state, fenceFragment, action.language, state.listIndent);
			break;
		}
	}
}
function createMarkdownProcessor(options = {}, createStream) {
	const state = {
		options,
		outputFormat: "markdown",
		buffer: [],
		outputPositions: void 0,
		codeText: void 0,
		depthMap: /* @__PURE__ */ new Uint16Array(113),
		depth: 0,
		listIndent: "",
		listIndentWidths: [],
		blockquotes: [],
		bufferedBlockquoteDepth: 0,
		emptyItemFragment: void 0,
		headingBreakPending: false,
		emptyItemAfterCr: false,
		pendingLeadingBlank: false,
		pendingPairSeparator: false,
		pendingDecodedBlank: false,
		separatorPending: false,
		cacheFollowsSeparator: false,
		tableRenderedTable: false,
		tableCurrentRowCells: 0,
		tableColumnAlignments: [],
		tableHeaderCells: 0,
		preFencePending: false,
		preFencePendingDepth: 0,
		preFenceOwnerDepth: 0,
		listMarkers: [],
		lastItemStar: false,
		fencesUnreliable: hasLiteralTagOverride(options.tagOverrides),
		preFenceOpener: void 0
	};
	let siblingListMarker = 0;
	let siblingListDepth = 0;
	let siblingListQuotes = 0;
	const listMarkerOwners = options.plugins?.length ? [] : void 0;
	const listMarkerDepths = listMarkerOwners ? [] : void 0;
	const eventPath = listMarkerOwners ? [] : void 0;
	const missingAncestors = listMarkerOwners ? [] : void 0;
	let inGapEvent = false;
	let listClosedInGap = false;
	const bufferScan = [
		false,
		0,
		0,
		0,
		0,
		void 0,
		0
	];
	let inRawHtmlRegion = false;
	let rawHtmlNeedsBoundary = false;
	let pendingRawHtmlBoundary = false;
	const openMarkers = [];
	let openMarkerCount = 0;
	let pendingCloser = 0;
	const openMarkerClosers = [];
	const closedMarkers = [];
	let closedMarkerCount = 0;
	let reopenedDelimiter = "";
	let reopenedType = 0;
	let unmergedOpener = -1;
	let unmergedSlot = -1;
	function heldClosedMarker() {
		if (closedMarkerCount === 0) return Infinity;
		const buffer = state.buffer;
		let reach = CLOSED_MARKER_REACH;
		for (let index = closedMarkers[closedMarkerCount - 1] + 1; index < buffer.length; index++) {
			const fragment = buffer[index];
			reach -= fragment.length;
			if (reach < 0 || !isTransientOutput(fragment)) {
				closedMarkerCount = 0;
				return Infinity;
			}
		}
		if (closedMarkers[closedMarkerCount - 1] >= buffer.length) {
			closedMarkerCount = 0;
			return Infinity;
		}
		return closedMarkers[0];
	}
	const openMarkerFollowsSpace = [];
	const openMarkerSeparatorTrimmed = [];
	const openMarkerRunLength = [];
	let silentMarkerCount = 0;
	let blankMarkerCount = 0;
	let breakAfterLastText = false;
	let pendingSpaceFragment = -1;
	let pendingSpaceOwned = false;
	let pendingSpaceTrimmed = false;
	const literalOpeners = [];
	let captionFrames;
	let captionFrameCount = 0;
	let captionBoundary = 0;
	let quoteTentativeSpacing;
	let captionBoundarySpacing = 0;
	let captionBreakRun = 0;
	let captionLineEnd = 0;
	let captionLineTail = "";
	let captionLineFragment = -1;
	let captionLineHead = "";
	let captionLineOpens = false;
	const gfmLifecycle = {
		openCodeSpans: [],
		quoteWritten: false
	};
	let openLinkFragment = -1;
	let openLinkHeadingBreak = false;
	let openLinkCaptionBreakRun = 0;
	let openLinkCaptionFlags;
	let blankCaptionFrames = 0;
	const clean = options.clean;
	const cleanRules = typeof clean === "object" && clean !== null ? clean : void 0;
	const cleanEmptyLinkText = clean === true || cleanRules?.emptyLinkText === true;
	const cleanPass = typeof cleanRules?.apply === "function" ? cleanRules.apply(state) : void 0;
	let rawHtmlLink;
	let hasYieldedContent = false;
	function captionNeedsPreparation() {
		return captionBoundary !== 0 || captionFrameCount !== 0 && (captionFrames[(captionFrameCount - 1) * CAPTION_FRAME_SIZE + 2] & CAPTION_OPEN) === 0;
	}
	function openLink(fragment, headingBreak) {
		openLinkHeadingBreak = headingBreak;
		if (!cleanEmptyLinkText) {
			openLinkFragment = -fragment - 2;
			return;
		}
		openLinkFragment = fragment;
		openLinkCaptionBreakRun = captionBreakRun;
		const snapshot = openLinkCaptionFlags?.length === captionFrameCount ? openLinkCaptionFlags : new Uint8Array(captionFrameCount);
		for (let index = 0; index < captionFrameCount; index++) snapshot[index] = captionFrames[index * CAPTION_FRAME_SIZE + 2] & CAPTION_INTERNAL_BREAK;
		openLinkCaptionFlags = snapshot;
	}
	function pushCaptionFrame(element, handler) {
		let enterSpacing = 0;
		let exitSpacing = 0;
		if (!state.depthMap[34] && figcaptionOwnsBlockSpacing(element, false)) {
			const spacing = handler?.spacing;
			if (spacing) {
				enterSpacing = spacing[0];
				exitSpacing = spacing[1];
			} else {
				enterSpacing = CAPTION_DEFAULT_SPACING;
				exitSpacing = CAPTION_DEFAULT_SPACING;
			}
		}
		const frames = captionFrames || (captionFrames = []);
		const offset = captionFrameCount * CAPTION_FRAME_SIZE;
		frames[offset] = enterSpacing;
		frames[offset + 1] = exitSpacing;
		frames[offset + 2] = 0;
		frames[offset + 3] = CAPTION_NO_ANCHOR;
		captionFrameCount++;
	}
	function captionSpacingPrefix(spacing, includeListIndent, beforeFragment) {
		if (spacing === 0) return "";
		if (spacing === CAPTION_DEFAULT_SPACING) spacing = DEFAULT_BLOCK_SPACING[0];
		const indent = includeListIndent ? state.listIndent : "";
		const blockPrefix = blockOpenPrefix(state, indent, beforeFragment);
		const trailingNewLines = newlineRunBeforePrefix(state.buffer, beforeFragment, indent);
		if (blockPrefix === void 0 && trailingNewLines === 0) return "";
		const missingNewLines = Math.max(0, spacing - trailingNewLines);
		const prefix = missingNewLines === 0 ? blockPrefix || "" : `${"\n".repeat(missingNewLines)}${indent}`;
		if (!prefix) return "";
		const lastIndex = beforeFragment - 1;
		const last = state.buffer[lastIndex];
		if (captionBoundary !== 3 && captionBoundary !== 4 && prefix.charCodeAt(0) === 10 && last?.endsWith(" ")) {
			const trimmed = last.slice(0, -1);
			state.outputPositions?.replace(lastIndex, lastIndex + 1, [trimmed]);
			state.buffer[lastIndex] = trimmed;
			if (state.lastContentCache === last) state.lastContentCache = trimmed;
			state.lastTextNode = void 0;
			noteBufferRewrite(state);
		}
		return prefix;
	}
	function appendCaptionSpacing(spacing, includeListIndent) {
		const prefix = captionSpacingPrefix(spacing, includeListIndent, state.buffer.length);
		if (!prefix) return false;
		state.buffer.push(prefix);
		state.lastContentCache = prefix;
		state.pendingInlineWhitespace = false;
		return true;
	}
	function restoreQuoteParentBoundary() {
		if (captionBoundary === 4 && quoteTentativeSpacing && state.buffer.at(-1) === quoteTentativeSpacing) {
			const index = state.buffer.length - 1;
			state.outputPositions?.replace(index, index + 1, []);
			state.buffer.pop();
			state.lastContentCache = state.buffer.at(-1);
			state.lastTextNode = void 0;
			noteBufferRewrite(state);
			captionBoundary = 3;
			quoteTentativeSpacing = void 0;
		}
	}
	function prepareCaptionOutput(explicitTop, includeBoundaryListIndent = true) {
		let changed = false;
		if (captionBoundary === 1 || captionBoundary === 3) changed = appendCaptionSpacing(captionBoundarySpacing, includeBoundaryListIndent);
		const frames = captionFrames;
		if (frames) {
			let insertedFragment = -1;
			let insertedLength = 0;
			for (let index = 0; index < captionFrameCount; index++) {
				const offset = index * CAPTION_FRAME_SIZE;
				let flags = frames[offset + 2];
				if (flags & CAPTION_OPEN) continue;
				const anchor = frames[offset + 3];
				const beforeFragment = anchor === CAPTION_NO_ANCHOR ? state.buffer.length : anchor;
				let opening = flags & CAPTION_INTERNAL_BREAK && !(flags & CAPTION_BLOCK_PREFIX) ? "" : captionSpacingPrefix(frames[offset], true, beforeFragment);
				if (state.pendingInlineWhitespace) {
					if (!opening) {
						const last = lastOutputChar(state.buffer, beforeFragment);
						if (last !== -1 && last !== 32 && last !== 10 && last !== 9 && last !== 13) opening = " ";
					}
					state.pendingInlineWhitespace = false;
				}
				flags |= CAPTION_OPEN;
				if (!explicitTop || index !== captionFrameCount - 1) opening += "*";
				if (opening) {
					if (beforeFragment === state.buffer.length) {
						state.buffer.push(opening);
						state.lastContentCache = opening;
					} else {
						const anchored = state.buffer[beforeFragment];
						const at = insertedFragment === beforeFragment ? insertedLength : 0;
						const replacement = anchored.slice(0, at) + opening + anchored.slice(at);
						state.outputPositions?.replace(beforeFragment, beforeFragment + 1, [replacement], (offset) => offset >= at ? offset + opening.length : offset);
						state.buffer[beforeFragment] = replacement;
						insertedFragment = beforeFragment;
						insertedLength = at + opening.length;
						noteBufferRewrite(state);
						const codeSpan = gfmLifecycle.openCodeSpans.at(-1);
						if (codeSpan?.fragment === beforeFragment) codeSpan.prefix = codeSpan.prefix.slice(0, at) + opening + codeSpan.prefix.slice(at);
						if (state.lastContentCache === anchored) state.lastContentCache = replacement;
					}
					changed = true;
				}
				frames[offset + 2] = flags;
			}
		}
		return changed;
	}
	function trimTrailingSpaces(buff) {
		let floor = state.codeFence ? state.codeFence.fragment + 1 : 0;
		const span = gfmLifecycle.openCodeSpans.at(-1);
		if (span && span.fragment >= floor) floor = span.fragment + 1;
		const quote = state.blockquotes.at(-1);
		if (quote && quote.fragment > floor) floor = quote.fragment;
		for (let index = buff.length - 1; index >= floor; index--) {
			const fragment = buff[index];
			let end = fragment.length;
			while (end > 0 && fragment.charCodeAt(end - 1) === 32) end--;
			if (end !== fragment.length) {
				state.outputPositions?.replace(index, index + 1, [fragment.slice(0, end)]);
				buff[index] = fragment.slice(0, end);
			}
			if (end > 0) break;
		}
	}
	function consumeCaptionTransition(isInlineElement, tagId) {
		if (!isInlineElement || tagId === 27 || tagId === 6) captionBoundary = 0;
		else if (captionBoundary === 3) {
			captionBoundary = 4;
			quoteTentativeSpacing = void 0;
		} else if (captionBoundary < 4) captionBoundary = 2;
	}
	function settleBlankCaption() {
		const frames = captionFrames;
		const end = Math.min(blankCaptionFrames, captionFrameCount);
		for (let index = 0; index < end; index++) if ((frames[index * CAPTION_FRAME_SIZE + 2] & CAPTION_OPEN) === 0) {
			state.headingBreakPending = false;
			flushCaptionBreakRun();
			prepareCaptionOutput(false);
			commitCaptionFrames();
			return;
		}
		if (openLinkFragment < 0 && openMarkerCount === 0) commitCaptionFrames();
	}
	function anchorPendingCaptions(fragment) {
		const frames = captionFrames;
		if (!frames) return;
		for (let index = 0; index < captionFrameCount; index++) {
			const offset = index * CAPTION_FRAME_SIZE;
			if ((frames[offset + 2] & CAPTION_OPEN) === 0 && frames[offset + 3] === CAPTION_NO_ANCHOR) {
				frames[offset + 3] = fragment;
				if (!(frames[offset + 2] & CAPTION_INTERNAL_BREAK)) frames[offset + 2] |= CAPTION_BLOCK_PREFIX;
			}
		}
	}
	function commitCaptionFrames() {
		blankCaptionFrames = 0;
		const frames = captionFrames;
		if (!frames) return;
		for (let index = 0; index < captionFrameCount; index++) {
			const offset = index * CAPTION_FRAME_SIZE;
			if (frames[offset + 2] & CAPTION_OPEN) frames[offset + 3] = CAPTION_NO_ANCHOR;
		}
	}
	function flushCaptionBreakRun(beforeText = false) {
		if (captionBreakRun === 0) return false;
		let index = state.buffer.length;
		while (index !== 0) {
			const value = state.buffer[--index];
			let end = value.length;
			while (end !== 0 && value.charCodeAt(end - 1) === 32) end--;
			if (end === value.length) break;
			if (end !== 0) {
				state.outputPositions?.replace(index, state.buffer.length, [value.slice(0, end)]);
				state.buffer[index] = value.slice(0, end);
				state.buffer.length = index + 1;
				noteBufferRewrite(state);
				break;
			}
			state.outputPositions?.replace(index, state.buffer.length, []);
			state.buffer.length = index;
			noteBufferRewrite(state);
		}
		const output = (gfmLifecycle.openCodeSpans.length ? "\n" : `  \n${state.listIndent}`).repeat(captionBreakRun);
		captionBreakRun = 0;
		if (beforeText && !gfmLifecycle.openCodeSpans.length && openMarkerCount && (openMarkers[openMarkerCount - 1] & MARKER_TYPE_MASK) <= 4) for (let frame = 0; frame < captionFrameCount; frame++) {
			const offset = frame * CAPTION_FRAME_SIZE;
			const anchor = captionFrames[offset + 3];
			if (captionFrames[offset + 2] & CAPTION_OPEN || anchor === CAPTION_NO_ANCHOR) continue;
			let onlyOpeners = true;
			for (let index = anchor; index < state.buffer.length && onlyOpeners; index++) {
				const fragment = state.buffer[index];
				for (let at = 0; at < fragment.length; at++) {
					const code = fragment.charCodeAt(at);
					if (code !== 42 && code !== 126) {
						onlyOpeners = false;
						break;
					}
				}
			}
			if (onlyOpeners) {
				prepareCaptionOutput(false);
				const fragment = state.buffer[anchor];
				let at = fragment.length;
				while (at > 0 && (fragment.charCodeAt(at - 1) === 42 || fragment.charCodeAt(at - 1) === 126)) at--;
				const replacement = fragment.slice(0, at) + output + fragment.slice(at);
				state.outputPositions?.replace(anchor, anchor + 1, [replacement], (position) => position >= at ? position + output.length : position);
				state.buffer[anchor] = replacement;
				state.lastContentCache = state.buffer.at(-1);
				noteBufferRewrite(state);
				return true;
			}
		}
		state.buffer.push(output);
		state.lastContentCache = output;
		return true;
	}
	function finishCaptionFrame() {
		if (captionFrameCount === 0) return;
		const offset = (captionFrameCount - 1) * CAPTION_FRAME_SIZE;
		const frames = captionFrames;
		const exitSpacing = frames[offset + 1];
		const opened = (frames[offset + 2] & CAPTION_OPEN) !== 0;
		const anchor = frames[offset + 3];
		frames.length = offset;
		captionFrameCount--;
		if (opened) {
			captionBoundary = exitSpacing === 0 ? 0 : 1;
			captionBoundarySpacing = exitSpacing;
		} else if (anchor !== CAPTION_NO_ANCHOR) {
			state.outputPositions?.replace(anchor, state.buffer.length, []);
			state.buffer.length = anchor;
			state.lastContentCache = state.buffer.at(-1);
			state.lastTextNode = void 0;
			noteBufferRewrite(state);
			restoreQuoteParentBoundary();
		} else if (captionBreakRun !== 0 && captionFrameCount === 0 && captionBoundary < 3) captionBoundary = 2;
	}
	function hoistOpenerSpace() {
		const buffer = state.buffer;
		const depthMap = state.depthMap;
		const index = openMarkerCount - 1;
		let fragment = openMarkers[index] >> 3;
		const reopened = (openMarkers[index] & MARKER_TYPE_MASK) === MARKER_TYPE_MASK;
		if ((reopened ? fragment !== buffer.length : fragment !== buffer.length - 1 || (openMarkers[index] & MARKER_TYPE_MASK) > 4) || depthMap[23] || depthMap[34] || depthMap[46] || depthMap[82] || depthMap[92]) return false;
		if (reopened) {
			const before = lastOutputChar(buffer);
			if (before !== -1 && before !== 32 && before !== 10 && before !== 9) {
				buffer.push(" ");
				openMarkers[index] = buffer.length << 3 | MARKER_TYPE_MASK;
				openMarkerFollowsSpace[index] = true;
			}
			return true;
		}
		if (state.blockquotes.at(-1)?.fragment === fragment + 1) return false;
		fragment -= openMarkerRunLength[index] - 1;
		if (literalOpeners.length) {
			const link = openLinkFragment < -1 ? -openLinkFragment - 2 : openLinkFragment;
			let at = fragment;
			while (at > 0 && !buffer[at - 1]) at--;
			if (followsLiteralOpener(link >= 0 && link === at - 1 ? link : fragment)) return true;
		}
		if (buffer[fragment].charCodeAt(0) === 32) return true;
		let previous = fragment;
		let before = -1;
		while (before === -1 && --previous >= 0) {
			const value = buffer[previous];
			if (value) before = value.charCodeAt(value.length - 1);
		}
		if (previous >= 0 && previous === (openLinkFragment < -1 ? -openLinkFragment - 2 : openLinkFragment)) before = lastOutputChar(buffer, previous);
		if (before !== -1 && before !== 32 && before !== 10 && before !== 9) {
			const opener = ` ${buffer[fragment]}`;
			state.outputPositions?.replace(fragment, fragment + 1, [opener], (offset) => offset > 0 ? offset + 1 : offset);
			buffer[fragment] = opener;
			noteBufferRewrite(state);
		}
		return true;
	}
	function placeLeadingBlank() {
		const depthMap = state.depthMap;
		if (depthMap[23] || depthMap[34] || depthMap[46] || depthMap[82] || depthMap[92] || openMarkerCount && hoistOpenerSpace()) return;
		const end = state.buffer.length - 1;
		const link = openLinkFragment < -1 ? -openLinkFragment - 2 : openLinkFragment;
		const opener = openMarkerCount ? openMarkers[openMarkerCount - 1] : MARKER_TYPE_MASK;
		if (!((opener & MARKER_TYPE_MASK) !== MARKER_TYPE_MASK && opener >> 3 === end) && !(link >= 0 && link === end) && !(literalOpeners.length && followsLiteralOpener(end + 1))) {
			state.pendingInlineWhitespace = true;
			state.pendingLeadingBlank = true;
			state.pendingPairSeparator = false;
			state.pendingDecodedBlank = false;
		}
	}
	function followsLiteralOpener(fragment) {
		const end = literalOpeners[literalOpeners.length - 1];
		if (end < 0 || end > fragment || fragment > state.buffer.length) return false;
		for (let index = end; index < fragment; index++) if (state.buffer[index]) return false;
		return true;
	}
	function holdLiteralOpener(held) {
		const end = literalOpeners[literalOpeners.length - 1];
		if (end < 0 || end >= held) return held;
		const limit = Math.min(held, state.buffer.length);
		for (let index = end; index < limit; index++) if (state.buffer[index]) {
			for (let pair = 1; pair < literalOpeners.length; pair += 2) literalOpeners[pair] = -1;
			return held;
		}
		return end;
	}
	function captionExitOpensBlockLine(buff) {
		let fragment = buff.length - 1;
		let cursor = buff[fragment].length;
		let runFragment = -1;
		let runCursor = 0;
		for (;;) {
			if (fragment === captionLineEnd - 1 && cursor === buff[fragment].length && captionLineFragment >= 0 && buff[fragment] === captionLineTail && buff[captionLineFragment] === captionLineHead) {
				captionLineEnd = buff.length;
				captionLineTail = buff[captionLineEnd - 1];
				return captionLineOpens;
			}
			if (cursor === 0) {
				if (fragment === 0) break;
				cursor = buff[--fragment].length;
				continue;
			}
			if (buff[fragment].charCodeAt(cursor - 1) !== 32) break;
			runFragment = fragment;
			runCursor = --cursor;
		}
		captionLineEnd = buff.length;
		captionLineTail = buff[captionLineEnd - 1];
		captionLineFragment = runFragment;
		captionLineHead = runFragment < 0 ? "" : buff[runFragment];
		captionLineOpens = runFragment < 0 ? opensBlockLine(buff, buff.length - 1, buff.at(-1).length) : opensBlockLine(buff, runFragment, runCursor + 1);
		return captionLineOpens;
	}
	function finishRawHtmlBlock(value, generated = false) {
		if (!pendingRawHtmlBoundary || isInsideRawHtmlBlock(state.depthMap) || !hasNonWhitespace(value)) return;
		pendingRawHtmlBoundary = false;
		let leadingNewlines = 0;
		if (generated) for (let i = 0; i < value.length; i++) {
			const code = value.charCodeAt(i);
			if (code === 10) leadingNewlines++;
			else if (code !== 32 && code !== 9 && code !== 13) break;
		}
		let newlines = leadingNewlines;
		let scanning = true;
		for (let i = state.buffer.length - 1; i >= 0 && scanning; i--) {
			const fragment = state.buffer[i];
			for (let j = fragment.length - 1; j >= 0; j--) {
				const code = fragment.charCodeAt(j);
				if (code === 10) {
					if (++newlines === 2) return;
				} else if (code !== 32 && code !== 9 && code !== 13) {
					scanning = false;
					break;
				}
			}
		}
		const separator = "\n".repeat(Math.max(0, 2 - newlines)) + (leadingNewlines ? "" : state.listIndent);
		state.buffer.push(separator);
		state.lastContentCache = separator;
		state.lastTextNode = void 0;
	}
	function processTextNode(textNode, lastNode, lastChar) {
		if (pendingRawHtmlBoundary) {
			finishRawHtmlBlock(textNode.value);
			if (!pendingRawHtmlBoundary) {
				const value = textNode.value;
				let start = 0;
				while (start < value.length) {
					const code = value.charCodeAt(start);
					if (code !== 32 && code !== 9 && code !== 10 && code !== 13) break;
					start++;
				}
				if (start !== 0) textNode.value = value.slice(start);
				lastChar = "\n";
			}
		}
		if (textNode.trimsAtLineStart) trimTextAtLineStart(textNode, state.buffer);
		if (textNode.sourceLead && openLinkFragment !== -1 && (openLinkFragment < -1 ? -openLinkFragment - 2 : openLinkFragment) === state.buffer.length - 1) dropSourceLead(textNode);
		if (textNode.value) {
			if (textNode.excludedFromMarkdown) return;
			const ownsCaptionSpace = captionNeedsPreparation();
			if (ownsCaptionSpace) {
				if (captionBoundary !== 5 && textNode.value.charCodeAt(0) === 32) textNode.value = textNode.value.slice(1);
				if (!hasNonWhitespace(textNode.value)) return;
				flushCaptionBreakRun(true);
				prepareCaptionOutput(false);
				if (openLinkFragment >= 0 && !hasLabelText(textNode.value)) blankCaptionFrames = captionFrameCount;
				else commitCaptionFrames();
				captionBoundary = 0;
			}
			if (state.pendingInlineWhitespace) {
				const blank = !hasNonWhitespace(textNode.value);
				if (blank) {
					if (!state.pendingLeadingBlank || state.pendingPairSeparator) return;
					if (textNode.value !== " " || !textNode.containsWhitespace) {
						state.pendingDecodedBlank = true;
						return;
					}
				}
				if (!blank && lastChar && !" \n	\r".includes(lastChar) && !" \n	\r".includes(textNode.value[0] || "") && !(literalOpeners.length && followsLiteralOpener(state.buffer.length)) && !(openMarkerCount && hoistOpenerSpace())) {
					if (textNode.generatedMarkdown?.prefix || state.pendingLeadingBlank) {
						state.buffer.push(" ");
						state.lastContentCache = " ";
						state.separatorPending = true;
						lastChar = " ";
					} else textNode.value = ` ${textNode.value}`;
				}
				state.pendingInlineWhitespace = false;
			}
			if (textNode.value === " " && (lastChar === " " || lastChar === "\n" || lastChar === "	" || lastChar === "\r")) return;
			const inPreSpan = state.codeText?.kind === "span" && !!state.depthMap[34];
			if (!inPreSpan && !ownsCaptionSpace && shouldAddSpacingBeforeText(lastChar, lastNode, textNode)) textNode.value = ` ${textNode.value}`;
			if (openMarkerCount && textNode.value.charCodeAt(0) === 32 && hoistOpenerSpace()) {
				let start = 1;
				while (textNode.value.charCodeAt(start) === 32) start++;
				textNode.value = textNode.value.slice(start);
				if (!textNode.value) return;
			}
			if (!inPreSpan && (state.depthMap[34] || 0) > 0 && (state.depthMap[25] || 0) > 0) {
				const indent = state.listIndent;
				let value = textNode.value.replace(/\n(?!\n|$)/g, `\n${indent}`);
				if (lastChar === "\n" && value[0] && value[0] !== "\n") value = indent + value;
				textNode.value = value;
			}
			if (state.depthMap[34] > 0 && isInsideTableCell(state)) textNode.value = foldPreLinesToBr(textNode.value);
			const insideRawHtmlBlock = isInsideRawHtmlBlock(state.depthMap);
			let rawHtmlMarkdown = false;
			if (insideRawHtmlBlock) rawHtmlMarkdown = trackRawHtmlMarkdownContext(state.buffer, bufferScan);
			if (!state.depthMap[34] && insideRawHtmlBlock) {
				let parent = rawHtmlLink ? textNode.parent : void 0;
				while (parent && parent !== rawHtmlLink) parent = parent.parent;
				textNode.value = escapeRawHtmlText(textNode.value, state.depthMap, rawHtmlLink !== void 0 && parent === rawHtmlLink);
			}
			const last = lastChar.charCodeAt(0);
			const first = last >= 48 && last <= 57 ? textNode.value.charCodeAt(0) : 0;
			const orderedDigits = (first >= 48 && first <= 57 || first === 46 || first === 41) && !textNode.generatedMarkdown?.prefix ? lineStartDigits(state, textNode.value) : 0;
			const outputStart = textNode.generatedMarkdown?.prefix ? -1 : outputStartMarker(textNode.value, state);
			if (!state.depthMap[34] && !state.depthMap[23] && state.codeText?.kind !== "span" && (!insideRawHtmlBlock || rawHtmlMarkdown) && (orderedDigits > 0 || outputStart !== -1 || mayNeedGfmTextEscape(textNode.value, state.buffer, state.depthMap, state.listIndent.length)) && (!insideRawHtmlBlock || !lineOpensRawHtmlBlock(state.buffer, bufferScan))) textNode.value = escapeGfmText(textNode.value, state.buffer, state.depthMap, state.listIndent.length, orderedDigits, outputStart);
			if (textNode.generatedMarkdown && textNode.value) {
				noteGeneratedFences(state, textNode.generatedMarkdown);
				textNode.value = `${textNode.generatedMarkdown.prefix}${textNode.value}${textNode.generatedMarkdown.suffix}`;
			}
			if (pendingCloser && textNode.value) {
				const code = textNode.value.charCodeAt(0);
				const written = ownsCaptionSpace ? lastOutputChar(state.buffer) : -1;
				if ((written === -1 ? lastChar.charCodeAt(0) : written) === pendingCloser && isAsciiAlphanumeric(code)) textNode.value = `&#${code};${textNode.value.slice(1)}`;
				pendingCloser = 0;
			}
			state.cacheFollowsSeparator = state.separatorPending === true;
			state.separatorPending = false;
			state.droppedPairAt = void 0;
			const wrapWidth = state.options?.wrapWidth;
			if (wrapWidth && state.codeText?.kind !== "span" && canWrapHere(state.depthMap)) {
				const column = currentColumn(state.buffer, Math.max(wrapWidth, state.listIndent.length + 1));
				const wrapped = wrapText(textNode.value, column, wrapWidth, state.listIndent);
				state.buffer.push(wrapped);
				state.lastContentCache = wrapped;
			} else {
				state.buffer.push(textNode.value);
				state.lastContentCache = textNode.value;
			}
			if (openMarkerCount || openLinkFragment >= 0) {
				const hasVisibleText = textNode.containsWhitespace === false || hasNonWhitespace(textNode.value);
				if (openLinkFragment >= 0 && hasVisibleText && hasLabelText(textNode.value)) openLinkFragment = -openLinkFragment - 2;
				if (openMarkerCount && hasNonWhitespace(textNode.value)) {
					const first = textNode.value.charCodeAt(0);
					if (first !== 11 && !isAsciiWhitespace(first) || (openMarkers[openMarkerCount - 1] + 1 & MARKER_TYPE_MASK) > 5 || !isVerticalTabRun(textNode.value)) openMarkerCount = 0;
					if (openLinkFragment < 0) commitCaptionFrames();
				} else if (openMarkerCount && textNode.containsWhitespace !== true && textNode.value && (openMarkers[openMarkerCount - 1] + 1 & MARKER_TYPE_MASK) > 5) {
					if (silentMarkerCount >= openMarkerCount) openMarkerCount = 0;
					else blankMarkerCount = openMarkerCount;
				}
			}
		}
		state.lastTextNode = textNode;
		breakAfterLastText = false;
	}
	function nextListMarker(list, ordered) {
		const sibling = siblingListMarker;
		if (sibling !== 0 && siblingListDepth === state.depthMap[25] && siblingListQuotes === state.blockquotes.length && (sibling === 46 || sibling === 41) === ordered) {
			if (sibling === 45 && listItemsOpenLines(list)) return 42;
			if (sibling === 46) return 41;
		}
		return ordered ? 46 : 45;
	}
	function listItemsOpenLines(list) {
		if (captionFrameCount !== 0) return false;
		let ancestor = list;
		while (ancestor && (!ancestor.tagHandler?.collapsesInnerWhiteSpace || ancestor.tagId === 37)) ancestor = ancestor.parent;
		if (!ancestor) return true;
		const last = lastOutputChar(state.buffer);
		return last === 10 || last === -1;
	}
	function reconcileListPath(event) {
		const node = event.node;
		const path = eventPath;
		let ancestor = node.parent;
		let top = path.at(-1);
		while (ancestor !== top) if (top && (!ancestor || top.depth >= ancestor.depth)) {
			path.pop();
			if (top !== node && top === listMarkerOwners.at(-1)) {
				listMarkerOwners.pop();
				const depth = listMarkerDepths.pop();
				const marker = state.listMarkers.pop();
				if (marker !== void 0 && marker > 255) {
					siblingListMarker = marker >> 8;
					siblingListDepth = depth;
					siblingListQuotes = state.blockquotes.length;
				}
			}
			top = path.at(-1);
		} else if (ancestor) {
			missingAncestors.push(ancestor);
			ancestor = ancestor.parent;
		} else break;
		while (missingAncestors.length) path.push(missingAncestors.pop());
		if (node.type === 1 && event.type === 0) path.push(node);
	}
	function closeListMarker(element, exitOutput) {
		if (listMarkerOwners) {
			if (listMarkerOwners.at(-1) !== element) return;
			listMarkerOwners.pop();
			listMarkerDepths.pop();
		}
		let marker = state.listMarkers.pop();
		if (exitOutput && marker !== void 0) {
			const written = exitListMarker(exitOutput, marker > 255);
			if (written !== void 0) {
				marker = marker & 255 | written << 8;
				siblingListMarker = 0;
			}
		}
		if (marker !== void 0 && marker > 255) {
			siblingListMarker = marker >> 8;
			siblingListDepth = state.depthMap[25];
			siblingListQuotes = state.blockquotes.length;
			listClosedInGap = true;
		}
	}
	function processGapEvent(event) {
		const fragments = state.buffer.length;
		inGapEvent = true;
		listClosedInGap = false;
		processEvent(event);
		inGapEvent = false;
		if (listClosedInGap) return;
		const buffer = state.buffer;
		if (openMarkerCount === 0 && openLinkFragment < 0 && gfmLifecycle.openCodeSpans.length === 0) {
			for (let index = Math.min(fragments, buffer.length); index < buffer.length; index++) if (hasNonWhitespace(buffer[index])) {
				siblingListMarker = 0;
				break;
			}
		}
	}
	function settleHeadingBreakAtEvent(node, eventType) {
		if (node.type === 2 && eventType === 0) {
			const textNode = node;
			if (textNode.excludedFromMarkdown || !hasNonWhitespace(textNode.value)) return true;
			const separator = `\n\n${state.listIndent}`;
			state.buffer.push(separator);
			state.lastContentCache = separator;
			state.headingBreakPending = false;
			if (!state.depthMap[34]) {
				const value = textNode.value;
				let start = 0;
				let code = value.charCodeAt(0);
				while (code === 32 || code === 9 || code === 10 || code === 12 || code === 13) code = value.charCodeAt(++start);
				if (start !== 0) textNode.value = value.slice(start);
			}
		} else if (node.type === 1 && eventType === 1 && node.tagId === 25) state.headingBreakPending = false;
		return false;
	}
	function processEvent(event) {
		if (eventPath && !inGapEvent) reconcileListPath(event);
		if (siblingListMarker !== 0 && !inGapEvent) return processGapEvent(event);
		const { type: eventType, node } = event;
		state.depth = node.depth;
		if (blankCaptionFrames !== 0) settleBlankCaption();
		if (node.type === 1 ? node.excludedFromMarkdown : node.parent?.excludedFromMarkdown) return;
		if (state.depthMap[34] && state.codeText?.kind === "span" && node.type === 1) {
			const element = node;
			const literal = eventType === 0 ? element.tagHandler?.literalEnter : element.tagHandler?.literalExit;
			if (element !== state.codeText.owner && element.tagId !== 6 && !element.pluginOutput?.length && !literal) return;
		}
		const codeCaption = state.codeText !== void 0 && node.type === 1 && node.tagId === 106;
		if (codeCaption) {
			const element = node;
			const literalOutput = eventType === 0 ? element.tagHandler?.literalEnter : element.tagHandler?.literalExit;
			if (!element.pluginOutput?.length && !literalOutput) return;
		}
		if (closedMarkerCount) heldClosedMarker();
		if (pendingRawHtmlBoundary && eventType === 0 && node.type === 1 && node.tagId === 34 && !node.tagHandler?.literalEnter) pendingRawHtmlBoundary = false;
		const blank = node.type === 2 && node.leadingBlank ? node.value : void 0;
		if (blank !== void 0 && !hasNonWhitespace(blank)) {
			if (blank && !node.excludedFromMarkdown && !state.pendingInlineWhitespace && !captionNeedsPreparation()) placeLeadingBlank();
			return;
		}
		if (state.tableRowOpenerPending && state.depthMap[28] <= 1) {
			const tagId = node.type === 1 ? node.tagId : void 0;
			const cellEvent = tagId === 32 || tagId === 31;
			if (!(cellEvent && eventType === 0) && (state.depthMap[32] || state.depthMap[31] || cellEvent)) {
				state.tableRowOpenerPending = false;
				const opener = rowMarker(state);
				state.buffer.push(opener);
				state.lastContentCache = opener;
				state.lastTextNode = void 0;
			}
		}
		if (state.listRulePending !== void 0) {
			const isVisibleText = node.type === 2 && eventType === 0 && !node.excludedFromMarkdown && hasNonWhitespace(node.value);
			const opensVisibleElement = node.type === 1 && eventType === 0 && !node.tagHandler?.excludesTextNodes;
			if (isVisibleText || opensVisibleElement) {
				const separator = `\n\n${state.listRulePending}`;
				state.buffer.push(separator);
				state.lastContentCache = separator;
				state.listRulePending = void 0;
			} else if (node.type === 1 && eventType === 1 && node.tagId === 25) state.listRulePending = void 0;
			else if (node.type === 2) return;
		}
		if (state.headingBreakPending && settleHeadingBreakAtEvent(node, eventType)) return;
		const lastNode = state.lastNode;
		state.lastNode = event.node;
		const buff = state.buffer;
		const closerBefore = pendingCloser;
		if (state.preFencePending) {
			const preparePendingPreFence = () => {
				if (captionNeedsPreparation()) {
					flushCaptionBreakRun();
					prepareCaptionOutput(false);
					captionBoundary = 0;
				}
			};
			if (node.type === 1) {
				const pendingElement = node;
				const pendingHandler = pendingElement.tagHandler;
				const literalOverride = eventType === 0 ? pendingHandler?.literalEnter : pendingHandler?.literalExit;
				if (literalOverride && codeOwnsPendingPreFence(state, pendingElement)) {
					const language = getLanguageFromAttributes(pendingElement.attributes);
					if (language) state.preFenceLang = language;
				}
				if (pendingElement.pluginOutput?.length || literalOverride) {
					preparePendingPreFence();
					flushPreFence(state);
					notePluginFences(state, pendingElement.pluginOutput);
				} else if (consumePendingPreChild(state, node, eventType, preparePendingPreFence)) return;
			} else if (consumePendingPreChild(state, node, eventType, preparePendingPreFence)) return;
		}
		let lastBuffEntry = buff.at(-1);
		let lastChar = lastBuffEntry?.charAt(lastBuffEntry.length - 1) || "";
		if (!lastChar && buff.length > 1) {
			const code = lastOutputChar(buff);
			if (code !== -1) lastChar = String.fromCharCode(code);
		}
		if (node.type === 2 && eventType === 0) {
			processTextNode(node, lastNode, lastChar);
			return;
		}
		if (node.type !== 1) return;
		const element = node;
		const handler = node.tagHandler;
		const tagId = element.tagId;
		if (eventType === 1 && state.codeText?.owner === element) state.codeText = void 0;
		if ((tagId === 24 || tagId === 33) && eventType === 0) {
			state.listMarkers.push(nextListMarker(element, tagId === 33));
			listMarkerOwners?.push(element);
			listMarkerDepths?.push(state.depthMap[25]);
		}
		if (eventType === 1) while (literalOpeners.length && literalOpeners[literalOpeners.length - 2] >= element.depth) literalOpeners.length -= 2;
		const insideRawHtmlRegion = isInsideRawHtmlBlock(state.depthMap);
		if (captionBoundary === 3 && tagId === 22 && eventType === 0 && onItemMarkerLine(state)) captionBoundary = 0;
		let emptyQuoteItemExit = false;
		if (captionBoundary >= 3 && tagId === 25) {
			restoreQuoteParentBoundary();
			if (eventType === 1 && onItemMarkerLine(state)) {
				buff.push("\n");
				state.lastContentCache = "\n";
				lastChar = "\n";
				emptyQuoteItemExit = true;
			}
			captionBoundary = 0;
		}
		if (eventType === 0 && state.depthMap[25] && !insideRawHtmlRegion && (tagId === 35 || tagId === 36 || tagId === 34 || tagId === 28 || tagId === 13 && !state.listIndent) && !handler?.literalEnter && endsAtHardBreak(buff)) {
			trimTrailingSpaces(buff);
			const separator = tagId === 35 || tagId === 36 ? `\n${state.listIndent}` : "\n";
			buff.push(separator);
			state.lastContentCache = separator;
			state.lastTextNode = void 0;
			state.headingBreakPending = false;
			lastBuffEntry = separator;
			lastChar = separator.charAt(separator.length - 1);
		}
		if (insideRawHtmlRegion && !inRawHtmlRegion) {
			bufferScan[0] = false;
			bufferScan[1] = state.buffer.length;
			inRawHtmlRegion = true;
		}
		if (eventType === 0 && handler === breakHandler && !element.pluginOutput?.length) {
			const inPre = state.depthMap[34] !== 0;
			let breakOutput = renderBreak(state);
			if (captionBoundary !== 0 || captionFrameCount !== 0) {
				if (captionBoundary === 5) captionBoundary = 4;
				const pendingCaption = captionFrameCount !== 0 && (captionFrames[(captionFrameCount - 1) * CAPTION_FRAME_SIZE + 2] & CAPTION_OPEN) === 0;
				if (!inPre && breakOutput && !hasNonWhitespace(breakOutput) && buff.length === 0 && !hasYieldedContent && state.blockquotes.length === 0 && pendingCaption) breakOutput = void 0;
				if (breakOutput && hasNonWhitespace(breakOutput) && captionNeedsPreparation()) {
					flushCaptionBreakRun();
					prepareCaptionOutput(false);
					commitCaptionFrames();
					consumeCaptionTransition(false, 6);
					lastBuffEntry = buff.at(-1);
					lastChar = lastBuffEntry?.charAt(lastBuffEntry.length - 1) || "";
				}
			}
			if (pendingRawHtmlBoundary && breakOutput) finishRawHtmlBlock(breakOutput, true);
			const captionHasAnchor = captionFrameCount !== 0 && (captionFrames[(captionFrameCount - 1) * CAPTION_FRAME_SIZE + 2] & CAPTION_OPEN) === 0 && captionFrames[(captionFrameCount - 1) * CAPTION_FRAME_SIZE + 3] !== CAPTION_NO_ANCHOR;
			if (state.pendingInlineWhitespace && !captionHasAnchor) {
				state.pendingInlineWhitespace = false;
				if (breakOutput?.charCodeAt(0) === 60) {
					const last = lastOutputChar(buff);
					if (last !== -1 && last !== 32 && last !== 10 && last !== 9 && last !== 13) {
						buff.push(" ");
						state.lastContentCache = " ";
						state.separatorPending = true;
					}
				}
			}
			if (state.headingBreakPending && breakOutput) {
				if (breakOutput.includes("\n")) state.headingBreakPending = false;
				else if (hasNonWhitespace(breakOutput)) {
					state.headingBreakPending = false;
					breakOutput = `\n\n${state.listIndent}${breakOutput}`;
				}
			}
			const lastFragment = state.lastContentCache;
			const lastTextNode = state.lastTextNode;
			if (lastFragment && lastTextNode?.containsWhitespace && typeof lastTextNode.value === "string") {
				let parent = element.parent;
				let parentInPre = false;
				while (parent) {
					if (parent.tagId === 34) {
						parentInPre = true;
						break;
					}
					parent = parent.parent;
				}
				if (!parentInPre || element.parent?.tagId === 34) {
					if (breakOutput?.endsWith("\n") && !parentInPre && !breakAfterLastText) {
						const trimmed = trimAsciiWhitespaceEnd(lastFragment);
						if (trimmed.length !== lastFragment.length && buff.at(-1) === lastFragment) {
							state.outputPositions?.replace(buff.length - 1, buff.length, [trimmed]);
							buff[buff.length - 1] = trimmed;
						}
					}
					state.lastTextNode = void 0;
				}
			}
			if (!inPre && breakOutput?.endsWith("\n") && lastOutputChar(buff) === 32) trimTrailingSpaces(buff);
			const pendingCaption = captionFrameCount !== 0 && (captionFrames[(captionFrameCount - 1) * CAPTION_FRAME_SIZE + 2] & CAPTION_OPEN) === 0;
			if (breakOutput && breakOutput !== " " && pendingCaption && !hasNonWhitespace(breakOutput)) {
				for (let index = 0; index < captionFrameCount; index++) {
					const offset = index * CAPTION_FRAME_SIZE + 2;
					if ((captionFrames[offset] & CAPTION_OPEN) === 0) captionFrames[offset] = captionFrames[offset] | CAPTION_INTERNAL_BREAK;
				}
				captionBreakRun++;
			} else if (breakOutput) {
				if (breakOutput.charCodeAt(0) === 60 && lastOutputChar(buff) === 124) buff.push(" ");
				buff.push(breakOutput);
				state.lastContentCache = breakOutput;
				if (openMarkerCount && hasNonWhitespace(breakOutput)) openMarkerCount = 0;
			}
			return;
		}
		let output;
		const pluginOutput = element.pluginOutput;
		const hasPluginOutput = !!pluginOutput?.length;
		if (pluginOutput?.length) {
			notePluginFences(state, pluginOutput);
			output = pluginOutput;
			element.pluginOutput = void 0;
		}
		let captionBufferChanged = false;
		const eventFn = eventType === 0 ? "enter" : "exit";
		let isInlineElement = handler ? handler.isInline === true : tagId === -1;
		let closesQuote = false;
		let closesQuoteWrapper = false;
		let keepsQuoteSeparator = false;
		let gfmAction;
		let handlerOutput;
		const suppressedInPre = !!state.depthMap[34] && suppressesFormattingInPre(tagId) && !(eventType === 0 ? handler?.literalEnter : handler?.literalExit);
		const emptyTableRow = eventType === 1 && tagId === 30 && state.tableRowOpenerPending && !output && !handler?.literalExit;
		if (eventType === 1 && (handler?.literalExit || output) && gfmLifecycle.openCodeSpans.at(-1)?.owner === element) gfmLifecycle.openCodeSpans.pop();
		if (cleanPass && eventType === 1) cleanPass.exit(element);
		if (!output && !suppressedInPre && handler?.[eventFn] && (tagId !== 36 || state.depthMap[25] || handler[eventFn] !== tagHandlers[36].enter)) {
			if (openLinkFragment >= 0 && eventType === 1 && tagId === 26) {
				if (dropBlankLink(buff, openLinkFragment, state.outputPositions)) {
					noteBufferRewrite(state);
					if (openLinkHeadingBreak) {
						state.outputPositions?.replace(openLinkFragment - 1, openLinkFragment, []);
						buff.length--;
						state.headingBreakPending = true;
					}
					if (captionFrameCount !== 0) {
						captionBreakRun = openLinkCaptionBreakRun;
						restoreCaptionBreakFlags(captionFrames, openLinkCaptionFlags, captionFrameCount);
						resetRetractedCaptionFrames(captionFrames, captionFrameCount, openLinkFragment);
					}
					state.lastContentCache = buff.at(-1);
					state.lastTextNode = void 0;
					openLinkFragment = -1;
					restoreQuoteParentBoundary();
					return;
				}
			}
			if (cleanPass && eventType === 1 && tagId === 26 && cleanPass.unwrap(element)) {
				noteBufferRewrite(state);
				openLinkFragment = -1;
				return;
			}
			if (eventType === 1 && tagId === 26 && openLinkFragment !== -1 && !handler.literalExit && !insideRawHtmlRegion && !gfmLifecycle.openCodeSpans.length && lastChar === " ") {
				const bracket = openLinkFragment < -1 ? -openLinkFragment - 2 : openLinkFragment;
				let removed = 0;
				for (let index = buff.length - 1; index > bracket; index--) {
					const fragment = buff[index];
					let end = fragment.length;
					while (end > 0 && fragment.charCodeAt(end - 1) === 32) end--;
					removed += fragment.length - end;
					if (end === 0) continue;
					if (removed && !isAsciiWhitespace(fragment.charCodeAt(end - 1))) {
						trimTrailingSpaces(buff);
						const cache = state.lastContentCache;
						if (cache) state.lastContentCache = cache.slice(0, Math.max(0, cache.length - removed));
						state.pendingInlineWhitespace = true;
						state.pendingLeadingBlank = false;
						state.pendingPairSeparator = false;
						state.pendingDecodedBlank = false;
						lastBuffEntry = buff.at(-1);
						lastChar = String.fromCharCode(lastOutputChar(buff));
					}
					break;
				}
			}
			const res = handler[eventFn]({
				node: element,
				state
			});
			if (typeof res === "string") {
				if (res) {
					output = [res];
					handlerOutput = res;
				}
			} else if (res) {
				const span = gfmLifecycle.openCodeSpans.at(-1);
				if (res._tag === "CodeSpanEnter" && span || res._tag === "CodeSpanExit" && (span ? span.owner !== element : tagId === 34)) handlerOutput = void 0;
				else {
					gfmAction = res;
					if (tagId === 34 && (res._tag === "CodeSpanEnter" || res._tag === "CodeSpanExit")) isInlineElement = true;
					if (res._tag === "BlockquoteExit") closesQuote = state.blockquotes.length > 0;
					if (res._tag === "CodeSpanEnter" && res.output === " `" && (captionBoundary === 3 || captionFrameCount !== 0 && (captionFrames[(captionFrameCount - 1) * CAPTION_FRAME_SIZE + 2] & CAPTION_OPEN) === 0)) gfmAction = CODE_SPAN_ENTER;
					handlerOutput = consumeGfmAction(gfmAction, state, gfmLifecycle);
				}
				if (handlerOutput) output = [handlerOutput];
				if (res._tag === "BlockquoteExit") {
					captionBufferChanged = true;
					if (gfmLifecycle.quoteWritten || siblingListQuotes > state.blockquotes.length) siblingListMarker = 0;
				}
			}
		}
		let eventMarkerType = INLINE_MARKER_TYPE[tagId];
		if (tagId === 34 && (gfmAction?._tag === "CodeSpanEnter" || gfmAction?._tag === "CodeSpanExit")) eventMarkerType = 5;
		if (eventType === 0 && (tagId === 32 || tagId === 31) && state.tableRowOpenerPending && state.depthMap[28] <= 1) {
			state.tableRowOpenerPending = false;
			const opener = rowMarker(state);
			if (output) output.unshift(opener);
			else output = [opener];
		}
		if (emptyTableRow) return;
		if (eventType === 0 && output && handler?.collapsesInnerWhiteSpace && (hasPluginOutput || handler.literalEnter)) element.hasEnterOutput = output.some((fragment) => fragment.length > 0);
		const captionEvent = tagId === 106 && !codeCaption;
		if (captionBreakRun && !(captionEvent && eventType === 1) && output) {
			flushCaptionBreakRun();
			if (gfmAction?._tag !== "BlockquoteEnter") anchorPendingCaptions(state.buffer.length);
			captionBufferChanged = true;
		}
		let captionTransition = false;
		if (captionEvent || captionBoundary !== 0 || captionFrameCount !== 0) {
			if (captionBoundary === 3 && eventType === 0 && output?.[0]?.startsWith("\n\n")) captionBoundary = 2;
			if (captionBoundary >= 4 && eventType === 0 && !isInlineElement && !openMarkerCount) captionBoundary = 0;
			const holdsQuoteBoundary = captionBoundary === 3 && tagId === 26 && eventType === 1 && handlerOutput !== void 0 && !handler?.literalExit && !insideRawHtmlRegion;
			if (holdsQuoteBoundary) captionBoundary = 0;
			const captionEnter = captionEvent && eventType === 0 && !state.depthMap[34];
			const captionExit = captionEvent && eventType === 1 && !state.depthMap[34];
			if (captionEnter) pushCaptionFrame(element, handler);
			let dropBlockquoteOutput = false;
			if ((captionBoundary === 1 || captionBoundary === 3) && eventType === 0 && gfmAction?._tag === "BlockquoteEnter") {
				if (captionBoundary === 3) {
					let last = lastOutputChar(state.buffer);
					if (last === -1 && state.lastContentCache) last = state.lastContentCache.charCodeAt(state.lastContentCache.length - 1);
					keepsQuoteSeparator = last !== -1 && last !== 10;
				}
				captionBufferChanged = appendCaptionSpacing(captionBoundarySpacing, false) || captionBufferChanged;
				captionTransition = true;
				captionBoundary = 0;
				dropBlockquoteOutput = true;
				output = void 0;
				handlerOutput = void 0;
			}
			const literalOutput = eventType === 0 ? handler?.literalEnter : handler?.literalExit;
			let meaningfulOutput = !dropBlockquoteOutput && output?.some(hasNonWhitespace) === true;
			closesQuoteWrapper = meaningfulOutput && eventType === 1 && isInlineElement && !captionExit && captionBoundary >= 3 && tagId !== 26 && !handler?.literalExit;
			if (captionBoundary === 5 && meaningfulOutput && eventType === 0) {
				captionBoundary = 4;
				quoteTentativeSpacing = void 0;
			}
			if (meaningfulOutput && handlerOutput !== void 0) {
				if ((eventMarkerType || tagId === 26 && eventType === 0) && !literalOutput) {
					if (captionBoundary === 1 || captionBoundary === 3) {
						const quoteBoundary = captionBoundary === 3;
						const appended = appendCaptionSpacing(captionBoundarySpacing, true);
						captionBufferChanged = appended || captionBufferChanged;
						captionTransition = true;
						captionBoundary = quoteBoundary ? 4 : 2;
						if (quoteBoundary) quoteTentativeSpacing = appended ? state.buffer.at(-1) : void 0;
					}
					if (eventType === 0) {
						if (captionFrameCount !== 0 && (captionFrames[(captionFrameCount - 1) * CAPTION_FRAME_SIZE + 2] & CAPTION_OPEN) === 0) captionTransition = true;
						anchorPendingCaptions(state.buffer.length);
					}
					meaningfulOutput = false;
				}
			}
			const defaultCaptionExit = captionExit && handlerOutput !== void 0 && !handler?.literalExit;
			if (defaultCaptionExit) meaningfulOutput = false;
			if (captionExit && captionFrameCount !== 0) {
				const offset = (captionFrameCount - 1) * CAPTION_FRAME_SIZE;
				const opened = (captionFrames[offset + 2] & CAPTION_OPEN) !== 0;
				const restoresHeadingBreak = !opened && defaultCaptionExit && (captionFrames[offset + 2] & CAPTION_HEADING_BREAK) !== 0;
				if (!opened && defaultCaptionExit) {
					output = void 0;
					handlerOutput = void 0;
				} else if (meaningfulOutput && captionNeedsPreparation()) {
					if (flushCaptionBreakRun()) captionBufferChanged = true;
					captionBufferChanged = prepareCaptionOutput(false) || captionBufferChanged;
					captionTransition = true;
					consumeCaptionTransition(isInlineElement && !literalOutput, tagId);
				}
				finishCaptionFrame();
				if (!opened && flushCaptionBreakRun()) captionBufferChanged = true;
				if (restoresHeadingBreak && buff.length > 0 && !captionExitOpensBlockLine(buff)) state.headingBreakPending = true;
			} else if (meaningfulOutput && captionNeedsPreparation()) {
				captionBufferChanged = prepareCaptionOutput(captionEnter, tagId !== 25) || captionBufferChanged;
				captionTransition = true;
				consumeCaptionTransition(isInlineElement && !literalOutput, tagId);
			}
			if (meaningfulOutput) commitCaptionFrames();
			if (holdsQuoteBoundary) captionBoundary = 3;
		}
		if (eventType === 1 && tagId === 25 && !state.depthMap[34] && !isInsideTableCell(state) && !handler?.literalExit && endsAtHardBreak(buff)) {
			trimTrailingSpaces(buff);
			state.lastContentCache = buff.at(-1);
			state.lastTextNode = void 0;
			lastBuffEntry = buff.at(-1);
			const lastCode = lastOutputChar(buff);
			lastChar = lastCode === -1 ? "" : String.fromCharCode(lastCode);
		}
		const lastFragment = state.lastContentCache;
		if (captionBufferChanged) {
			lastBuffEntry = buff.at(-1);
			lastChar = lastBuffEntry?.charAt(lastBuffEntry.length - 1) || "";
		}
		const secondLastChar = lastBuffEntry && lastBuffEntry.length > 1 ? lastBuffEntry.charAt(lastBuffEntry.length - 2) : buff.length > 1 ? buff[buff.length - 2]?.at(-1) : void 0;
		if (element.tagId === 26) {
			if (eventType === 0) rawHtmlLink = insideRawHtmlRegion && handlerOutput !== void 0 && !handler?.literalExit ? element : void 0;
			else rawHtmlLink = void 0;
		}
		let lastNewLines = 0;
		if (lastChar === "\n") {
			lastNewLines++;
			if (secondLastChar === "\n") lastNewLines++;
		}
		if (eventType === 1 && openMarkerCount) {
			const markerType = handlerOutput === void 0 ? 0 : eventMarkerType;
			if (markerType && (tagId !== 23 || !state.depthMap[34] && !isInsideRawHtmlBlock(state.depthMap)) && !handler?.literalExit) {
				const slot = --openMarkerCount;
				const packed = openMarkers[slot];
				if ((packed & MARKER_TYPE_MASK) === MARKER_TYPE_MASK) {
					const start = packed >> 3;
					let index = start;
					while (index < buff.length && !hasNonWhitespace(buff[index])) index++;
					if (index === buff.length && (markerType === 1 || markerType === 2 || markerType === 4)) {
						const owesSeparator = openMarkerFollowsSpace[slot] && buff[start - 1] === " ";
						const at = owesSeparator ? start - 1 : start;
						state.outputPositions?.replace(at, buff.length, [handlerOutput]);
						buff.length = at;
						buff.push(handlerOutput);
						noteBufferRewrite(state);
						state.lastContentCache = handlerOutput;
						pendingCloser = openMarkerClosers[slot];
						if (closedMarkerCount && closedMarkers[closedMarkerCount - 1] !== at - 1) closedMarkerCount = 0;
						closedMarkers[closedMarkerCount++] = at;
						if (owesSeparator) {
							state.pendingInlineWhitespace = true;
							state.pendingLeadingBlank = true;
							state.pendingPairSeparator = openMarkerSeparatorTrimmed[slot];
							state.pendingDecodedBlank = false;
						}
						return;
					}
				} else {
					const hoisted = markerType <= 4 && buff[packed >> 3]?.charCodeAt(0) === 32;
					const owned = markerType > 4 && openMarkerFollowsSpace[slot] && buff[packed >> 3]?.charCodeAt(0) === 32;
					const restoresHeadingBreak = buff[packed >> 3]?.includes("\n");
					let idx = dropEmptyMarker(buff, packed, markerType, state.outputPositions);
					if (idx >= 0) {
						pendingCloser = openMarkerClosers[slot];
						noteBufferRewrite(state);
						if (hoisted) {
							state.pendingInlineWhitespace = true;
							state.pendingLeadingBlank = true;
							state.pendingPairSeparator = false;
							state.pendingDecodedBlank = false;
						}
						if (openMarkerFollowsSpace[slot] && (owned || buff[idx - 1] === " ")) {
							if (!owned) {
								idx--;
								state.outputPositions?.replace(idx, buff.length, []);
								buff.length = idx;
							}
							state.pendingInlineWhitespace = true;
							state.pendingLeadingBlank = true;
							state.pendingPairSeparator = openMarkerSeparatorTrimmed[slot];
							state.pendingDecodedBlank = false;
						}
						if (restoresHeadingBreak) state.headingBreakPending = true;
						resetRetractedCaptionFrames(captionFrames, captionFrameCount, idx);
						state.lastContentCache = idx > 0 ? buff[idx - 1] : void 0;
						state.droppedPairAt = buff.length;
						restoreQuoteParentBoundary();
						if (unmergedSlot === openMarkerCount - 1 && unmergedOpener === buff.length - 1 && openMarkers[unmergedSlot] >> 3 === unmergedOpener && closedMarkerCount && closedMarkers[closedMarkerCount - 1] === unmergedOpener - 1 && buff[unmergedOpener] === buff[unmergedOpener - 1]) {
							closedMarkerCount--;
							state.outputPositions?.replace(unmergedOpener - 1, buff.length, []);
							buff.length = unmergedOpener - 1;
							noteBufferRewrite(state);
							state.lastContentCache = buff[buff.length - 1];
							openMarkers[unmergedSlot] = buff.length << 3 | MARKER_TYPE_MASK;
							unmergedSlot = -1;
						}
						return;
					}
					if (markerType <= 4 && dropVerticalTabMarker(buff, packed, markerType, handlerOutput, state.outputPositions)) {
						noteBufferRewrite(state);
						state.lastContentCache = buff[buff.length - 1];
						return;
					}
				}
				openMarkerCount = 0;
			}
		}
		if (closesQuoteWrapper) {
			captionBoundary = 5;
			quoteTentativeSpacing = void 0;
			const block = traverseUpToFirstBlockNode(element.parent).at(-1);
			block.childTextNodeIndex = (block.childTextNodeIndex || 0) + 1;
		}
		if (tagId === 6 && !state.depthMap[34] && output?.length === 1 && output[0] === "\n" && lastChar === "\n" && secondLastChar === "\n") output = void 0;
		const rawBlockTag = tagId === 100 || tagId === 101 || tagId === 99 || tagId === 98 || tagId === 2 || tagId === 3;
		if (rawBlockTag && rawHtmlNeedsBoundary && trackRawHtmlMarkdownContext(buff, bufferScan)) rawHtmlNeedsBoundary = false;
		if (rawBlockTag && !isInsideTableCell(state) && !state.depthMap[34] && !(eventType === 0 ? handler?.literalEnter : handler?.literalExit) && handlerOutput && (pendingRawHtmlBoundary || blockOpenPrefix(state, void 0) === void 0)) {
			rawHtmlNeedsBoundary = true;
			bufferScan[0] = false;
			bufferScan[1] = buff.length;
		}
		const endsRawHtmlBlock = rawBlockTag && eventType === 1 && !insideRawHtmlRegion;
		if (endsRawHtmlBlock) {
			pendingRawHtmlBoundary = rawHtmlNeedsBoundary && !handler?.literalExit;
			rawHtmlNeedsBoundary = false;
		} else if (rawBlockTag && eventType === 0) pendingRawHtmlBoundary = false;
		if (eventType === 1 && (tagId === 25 || tagId === 22)) pendingRawHtmlBoundary = false;
		const voidSpacingAtEnter = isOpenVoidTag(handler, tagId) && !handler?.literalExitHasOutput && !(eventType === 1 && pluginOutput?.some(hasNonWhitespace));
		let openVoidLines = 0;
		if (eventType === 0 && voidSpacingAtEnter) {
			const exitLines = suppressedInPre ? 0 : calculateNewLineConfig(element, state, 1)[1];
			let enterNewlines = 0;
			let visible = false;
			for (let i = (output?.length || 0) - 1; i >= 0 && !visible; i--) {
				const fragment = output[i];
				let end = fragment.length;
				while (end > 0 && fragment.charCodeAt(end - 1) === 10) {
					end--;
					enterNewlines++;
				}
				visible = end > 0;
			}
			const cappedLines = tagId === 13 && state.blockquotes.length > 0 ? Math.min(1, exitLines) : exitLines;
			const owedLines = Math.max(0, cappedLines - enterNewlines);
			if (!visible) openVoidLines = owedLines;
			else if (owedLines > 0) output = [...output, "\n".repeat(owedLines)];
		}
		const newLineConfig = suppressedInPre ? NO_SPACING : calculateNewLineConfig(node, state, eventType);
		const quoteAtStart = eventType === 0 && state.blockquotes.at(-1)?.fragment === state.buffer.length;
		let configuredNewLines = quoteAtStart || captionEvent || captionTransition || eventType === 1 && voidSpacingAtEnter ? 0 : eventType === 1 && tagId === 13 && state.blockquotes.length > 0 ? Math.min(1, newLineConfig[eventType] || 0) : openVoidLines ? Math.max(newLineConfig[eventType] || 0, openVoidLines) : newLineConfig[eventType] || 0;
		let measureFromOutputTail = false;
		if (eventType === 1 && gfmAction?._tag === "PreExit" && output) for (let i = output.length - 1; i >= 0; i--) {
			const frag = output[i];
			if (frag) {
				measureFromOutputTail = frag.endsWith("```") || frag.endsWith("~~~");
				break;
			}
		}
		const effectiveLastNewLines = measureFromOutputTail ? 0 : lastNewLines;
		if (measureFromOutputTail) configuredNewLines = Math.max(configuredNewLines, 2);
		let newLines = Math.max(0, configuredNewLines - effectiveLastNewLines);
		if (newLines > 0 && buff.length === 0 && !hasYieldedContent) newLines = 0;
		pendingSpaceFragment = -1;
		pendingSpaceOwned = false;
		if (state.pendingInlineWhitespace && !(captionFrameCount !== 0 && (captionFrames[(captionFrameCount - 1) * CAPTION_FRAME_SIZE + 2] & CAPTION_OPEN) === 0 && (captionTransition || captionFrames[(captionFrameCount - 1) * CAPTION_FRAME_SIZE + 3] !== CAPTION_NO_ANCHOR || !output && newLines === 0 && (eventType === 1 || tagId === 49 || tagId === 52 || tagId === 53)))) {
			const firstOutput = output?.[0]?.[0] || "";
			const opensQuote = eventType === 0 && tagId === 22;
			const pairOwed = !!state.pendingPairSeparator && !opensQuote;
			const owed = pairOwed || !!state.pendingDecodedBlank && !opensQuote;
			if (eventType === 0) {
				if (!isInlineElement && (tagId !== 36 || firstOutput) && !owed || newLines > 0 || firstOutput === "\n" || firstOutput === "\r") state.pendingInlineWhitespace = false;
				else if (firstOutput) {
					if (lastChar && !" \n	\r".includes(lastChar) && !" \n	\r".includes(firstOutput) && !(literalOpeners.length && followsLiteralOpener(state.buffer.length))) {
						if (openMarkerCount && hoistOpenerSpace()) {
							if ((openMarkers[openMarkerCount - 1] & MARKER_TYPE_MASK) === MARKER_TYPE_MASK) lastChar = " ";
						} else {
							pendingCloser = 0;
							state.buffer.push(" ");
							state.lastContentCache = " ";
							lastChar = " ";
							pendingSpaceFragment = state.buffer.length - 1;
							pendingSpaceTrimmed = !state.pendingLeadingBlank || pairOwed;
						}
					} else if (firstOutput === " ") {
						pendingSpaceOwned = true;
						pendingSpaceTrimmed = !state.pendingLeadingBlank || pairOwed;
					}
					state.pendingInlineWhitespace = false;
				}
			} else if (!isInlineElement && !owed || newLines > 0) state.pendingInlineWhitespace = false;
		}
		if (newLines > 0) {
			pendingCloser = 0;
			if (!buff.length && !captionEvent && !captionTransition) {
				if (output) {
					for (const fragment of output) if (fragment) {
						state.buffer.push(fragment);
						state.lastContentCache = fragment;
					}
				}
				if (gfmAction) commitGfmAction(gfmAction, state, gfmLifecycle, state.buffer.length, element, keepsQuoteSeparator);
				if (eventType === 1 && (tagId === 24 || tagId === 33)) closeListMarker(element, hasPluginOutput || handler?.literalExit ? output?.join("") : void 0);
				if (tagId === 25) updateListIndent(state, element, eventType, output, hasPluginOutput);
				return;
			}
			if (lastChar === " " && buff?.length) {
				trimTrailingSpaces(buff);
				state.lastTextNode = void 0;
				if (!measureFromOutputTail) newLines = Math.max(0, configuredNewLines - newlineRunBefore(buff, buff.length));
			}
			const newlinesStr = "\n".repeat(newLines);
			if (eventType === 1 || !output) breakAfterLastText = true;
			if (eventType === 0) {
				if (output) output.unshift(newlinesStr);
				else output = [newlinesStr];
			} else if (output) output.push(newlinesStr);
			else output = [newlinesStr];
		} else if (lastFragment && state.lastTextNode?.containsWhitespace && !(breakAfterLastText && !(output && eventType === 1)) && (!!node.parent || isInlineElement) && "value" in state.lastTextNode && typeof state.lastTextNode.value === "string") {
			let parent = node.parent;
			let parentInPre = false;
			while (parent) {
				if (parent.tagId === 34) {
					parentInPre = true;
					break;
				}
				parent = parent.parent;
			}
			if (!parentInPre || node.parent?.tagId === 34) {
				const collapsesWhiteSpace = node.tagHandler?.collapsesInnerWhiteSpace;
				const hasSpacing = node.tagHandler?.spacing && Array.isArray(node.tagHandler.spacing);
				const isBlockElement = !isInlineElement && configuredNewLines > 0 && !(eventType === 1 ? node.parent?.tagHandler?.collapsesInnerWhiteSpace : collapsesWhiteSpace);
				if (!quoteAtStart && !(tagId === 34 && eventType === 1 && isInsideTableCell(state)) && (tagId === 6 && output?.[0]?.endsWith("\n") && !parentInPre || (!isInlineElement || eventType === 1) && !isBlockElement && !(collapsesWhiteSpace && eventType === 0) && !(hasSpacing && eventType === 0))) {
					const originalLength = lastFragment.length;
					const trimmed = trimAsciiWhitespaceEnd(lastFragment);
					if (originalLength - trimmed.length > 0) {
						if (buff?.length && buff.at(-1) === lastFragment) {
							if (trimmed || buff.length < 2 || buff[buff.length - 2] !== "") {
								state.outputPositions?.replace(buff.length - 1, buff.length, [trimmed]);
								buff[buff.length - 1] = trimmed;
							} else {
								state.outputPositions?.replace(buff.length - 1, buff.length, []);
								buff.length--;
							}
						}
						if (eventType === 1 && isInlineElement) {
							state.pendingInlineWhitespace = true;
							state.pendingLeadingBlank = false;
							state.pendingPairSeparator = false;
							state.pendingDecodedBlank = false;
						}
					}
				}
				state.lastTextNode = void 0;
			}
		}
		let linkHeadingBreak = false;
		if (state.headingBreakPending && eventType === 0) {
			if (tagId === 25 || captionEvent || output?.[0] && trimLeadingSpaces(output[0]).startsWith("\n")) {
				state.headingBreakPending = false;
				if (captionEvent && !state.depthMap[34] && captionFrameCount !== 0) captionFrames[(captionFrameCount - 1) * CAPTION_FRAME_SIZE + 2] |= CAPTION_HEADING_BREAK;
			} else if (output?.some(hasNonWhitespace)) {
				state.headingBreakPending = false;
				const separator = `\n\n${state.listIndent}`;
				if (tagId === 26 && output[0] === "[") {
					linkHeadingBreak = true;
					buff.push(separator);
					state.lastContentCache = separator;
					lastChar = " ";
				} else {
					const first = output[0];
					output[0] = `${separator}${trimLeadingSpaces(first)}`;
					if (handlerOutput === first) handlerOutput = output[0];
					if (gfmAction?._tag === "CodeSpanEnter") gfmAction = {
						_tag: "CodeSpanEnter",
						output: `${separator}${trimLeadingSpaces(gfmAction.output)}`
					};
				}
			}
		}
		if (eventType === 0 && tagId >= 7 && tagId <= 12 && state.depthMap[25] && !handler?.literalEnter && !hasPluginOutput && output?.[0]?.startsWith("\n") && buff.length > 0 && !opensBlockLine(buff, buff.length - 1, buff.at(-1).length)) {
			if (headingKeptInlineInItem(element)) {
				output[0] = `${"#".repeat(tagId - 7 + 1)} `;
				handlerOutput = output[0];
			} else trimTrailingSpaces(buff);
		}
		if (eventType === 0 && tagId >= 7 && tagId <= 12 && state.depthMap[25] && !state.depthMap[34] && !isInsideTableCell(state) && !hasPluginOutput && output?.length === 1 && output[0]?.charCodeAt(0) === 35 && (handler?.literalEnterHeading || !handler?.literalEnter && output[0] === `${"#".repeat(tagId - 7 + 1)} `) && captionFrameCount === 0 && !headingKeptInlineInItem(element) && buff.length > 0 && !opensBlockLine(buff, buff.length - 1, buff.at(-1).length)) {
			trimTrailingSpaces(buff);
			output[0] = `\n\n${state.listIndent}${output[0]}`;
			handlerOutput = output[0];
		}
		if (!captionTransition && output?.[0]?.[0] && (tagId !== 6 || output[0][0] === "<") && eventType === 0 && !handler?.literalEnter && lastChar && needsMarkdownSpacing(lastChar, output[0][0], openMarkerCount) && !(pendingRawHtmlBoundary && newLines < 2 && !isInsideRawHtmlBlock(state.depthMap))) {
			pendingCloser = 0;
			state.buffer.push(" ");
			state.lastContentCache = " ";
		}
		if (eventType === 1 && handlerOutput) {
			const markerType = eventMarkerType;
			if (markerType && markerType <= 4) {
				const mark = handlerOutput.charCodeAt(0);
				const previous = lastOutputChar(buff);
				if (previous !== mark && isAsciiPunctuation(previous) && !handler?.literalExit && !options.tagOverrides && !captionFrameCount && !insideRawHtmlRegion && !state.depthMap[34] && !state.depthMap[23] && !state.depthMap[46] && !state.depthMap[82] && !state.depthMap[92]) pendingCloser = mark;
			}
		}
		let trailingEmphasisWhitespace = "";
		if (eventType === 1 && !handler?.literalExit && eventMarkerType >= 1 && eventMarkerType <= 4 && (output?.[0]?.charCodeAt(0) === 42 || output?.[0]?.charCodeAt(0) === 126)) {
			let firstFragment = buff.length;
			let firstOffset = 0;
			let hasVerticalTab = false;
			for (let index = buff.length - 1; index >= 0; index--) {
				const fragment = buff[index];
				let end = fragment.length;
				while (end > 0) {
					const code = fragment.charCodeAt(end - 1);
					if (code !== 11 && !isAsciiWhitespace(code)) break;
					hasVerticalTab ||= code === 11;
					end--;
				}
				if (end < fragment.length) {
					firstFragment = index;
					firstOffset = end;
				}
				if (end > 0) break;
			}
			if (hasVerticalTab) {
				for (let index = firstFragment; index < buff.length; index++) {
					const fragment = buff[index];
					const end = index === firstFragment ? firstOffset : 0;
					trailingEmphasisWhitespace += fragment.slice(end);
					const trimmed = fragment.slice(0, end);
					state.outputPositions?.replace(index, index + 1, [trimmed]);
					buff[index] = trimmed;
				}
				noteBufferRewrite(state);
				if (newLines > 0 && output) {
					output.splice(output.length - 1, 0, trailingEmphasisWhitespace);
					trailingEmphasisWhitespace = "";
				}
			}
		}
		if (pendingCloser && output && breaksPendingCloser(output, eventType === 0, pendingCloser)) pendingCloser = 0;
		if (eventType === 1 && tagId >= 7 && tagId <= 12 && state.depthMap[25] && !state.depthMap[34] && captionFrameCount === 0 && !state.depthMap[26] && !isInsideTableCell(state) && (!handler?.literalEnter || handler.literalEnterHeading) && !headingKeptInlineInItem(element)) {
			if (handler?.literalEnterHeading) {
				if (handler.literalExit) escapeTrailingHeadingHashes(state);
				trimTrailingSpaces(buff);
			}
			state.headingBreakPending = true;
		}
		if (eventType === 0 && tagId === 6 && !state.depthMap[34] && !handler?.literalEnter && output?.at(-1)?.endsWith("\n") && lastOutputChar(buff) === 32) trimTrailingSpaces(buff);
		const rawHtmlQuoteBoundary = pendingRawHtmlBoundary && gfmAction?._tag === "BlockquoteEnter";
		if (rawHtmlQuoteBoundary) finishRawHtmlBlock(`${output?.join("") ?? ""}>`, true);
		if (pendingRawHtmlBoundary && !endsRawHtmlBlock && output && eventType === 0) {
			if (newLines >= 2) pendingRawHtmlBoundary = false;
			else finishRawHtmlBlock(output.join(""), true);
		}
		let outputStart = state.buffer.length;
		if (output) {
			outputStart = state.buffer.length;
			for (const fragment of output) if (fragment) {
				state.buffer.push(fragment);
				state.lastContentCache = fragment;
			}
		}
		if (eventType === 0 && handler?.literalEnter && (handler.isInline ?? tagId === -1) && outputStart < buff.length) literalOpeners.push(element.depth, buff.length);
		if (trailingEmphasisWhitespace) {
			state.buffer.push(trailingEmphasisWhitespace);
			state.lastContentCache = trailingEmphasisWhitespace;
		}
		if (gfmAction) commitGfmAction(gfmAction, state, gfmLifecycle, outputStart, element, keepsQuoteSeparator, rawHtmlQuoteBoundary);
		else if (eventType === 0 && (tagId === 23 && handlerOutput === "<code>" || (tagId === 46 || tagId === 82 || tagId === 92) && handlerOutput === "`") && !state.codeText && !handler?.literalEnter) state.codeText = {
			owner: element,
			kind: "raw"
		};
		if (tagId === 25 && !isInsideTableCell(state)) {
			if (eventType === 0) recordItemMarker(state, element.index, handler?.literalEnter ? "" : lastChar);
			else resolveItemMarker(state, true, -1, openLinkFragment !== -1);
		}
		if (eventType === 0 && tagId === 26 && outputStart < buff.length && buff.at(-1) === "[") openLink(buff.length - 1, linkHeadingBreak);
		if (cleanPass) {
			if (eventType === 0) cleanPass.enter(element, outputStart, closerBefore);
			else if (handlerOutput) {
				cleanPass.closed(element, outputStart, handlerOutput, closerBefore);
				if (tagId === 26) noteBufferRewrite(state);
			}
		}
		if (eventType === 1 && handlerOutput !== void 0 && !handler?.literalExit && !handler?.literalEnter) {
			const closedType = eventMarkerType;
			if ((closedType === 1 || closedType === 2 || closedType === 4) && buff[buff.length - 1] === handlerOutput) {
				let previous = buff.length - 2;
				while (previous >= 0 && buff[previous] === "") previous--;
				if (closedMarkerCount && closedMarkers[closedMarkerCount - 1] !== previous) closedMarkerCount = 0;
				const before = lastOutputChar(buff, buff.length - 1);
				if (closedMarkerCount && buff[closedMarkers[closedMarkerCount - 1]] === handlerOutput) closedMarkerCount = 0;
				else if (before !== -1 && before !== 96 && !isAsciiWhitespace(before)) closedMarkers[closedMarkerCount++] = buff.length - 1;
			}
		}
		if (eventType === 0 && handlerOutput !== void 0 && isInlineElement && !handler?.literalEnter) {
			const markerType = eventMarkerType;
			if (markerType && (tagId !== 23 || !state.depthMap[34] && !isInsideRawHtmlBlock(state.depthMap)) && buff[buff.length - 1] === handlerOutput) {
				openMarkerClosers[openMarkerCount] = closerBefore;
				if (silentMarkerCount > openMarkerCount) silentMarkerCount = openMarkerCount;
				if (blankMarkerCount > openMarkerCount) blankMarkerCount = 0;
				let closer = buff.length - 2;
				while (closer >= 0 && buff[closer] === "") closer--;
				const merges = (markerType === 1 || markerType === 2 || markerType === 4) && (handlerOutput === "*" || handlerOutput === "**") && !handler?.literalExit && !(state.blockquotes.length && state.blockquotes[state.blockquotes.length - 1].fragment > closer) && !captionNeedsPreparation();
				const reopened = openMarkerCount ? openMarkers[openMarkerCount - 1] : 0;
				if (merges && (reopened & MARKER_TYPE_MASK) === MARKER_TYPE_MASK && closer < reopened >> 3 && reopenedDelimiter === handlerOutput && !openMarkerFollowsSpace[openMarkerCount - 1]) {
					const opener = buff.length - 1;
					state.outputPositions?.replace(opener, opener, [handlerOutput, handlerOutput]);
					buff.splice(opener, 0, handlerOutput, handlerOutput);
					noteBufferRewrite(state);
					if (closedMarkerCount && closedMarkers[closedMarkerCount - 1] !== closer) closedMarkerCount = 0;
					closedMarkers[closedMarkerCount++] = opener;
					unmergedOpener = opener + 1;
					unmergedSlot = openMarkerCount - 1;
					openMarkers[unmergedSlot] = unmergedOpener << 3 | reopenedType;
					openMarkerRunLength[unmergedSlot] = 1;
					openMarkerFollowsSpace[unmergedSlot] = false;
					openMarkerSeparatorTrimmed[unmergedSlot] = false;
					openMarkerRunLength[openMarkerCount] = 2;
					openMarkerFollowsSpace[openMarkerCount] = false;
					openMarkerSeparatorTrimmed[openMarkerCount] = false;
					openMarkers[openMarkerCount++] = buff.length - 1 << 3 | markerType;
				} else if (merges && closedMarkerCount && closedMarkers[closedMarkerCount - 1] === closer && buff[closer] === handlerOutput && (markerType === 1 ? state.depthMap[14] + state.depthMap[15] + state.depthMap[91] : state.depthMap[16] + state.depthMap[17] + state.depthMap[90] + state.depthMap[106]) < 2) {
					reopenedDelimiter = handlerOutput;
					reopenedType = markerType;
					closedMarkerCount--;
					state.outputPositions?.replace(closer, buff.length, []);
					buff.length = closer;
					noteBufferRewrite(state);
					state.lastContentCache = buff[buff.length - 1];
					for (let index = openMarkerCount - 1; index >= 0 && openMarkers[index] >> 3 > buff.length; index--) openMarkers[index] = buff.length << 3 | MARKER_TYPE_MASK;
					if (unmergedSlot >= openMarkerCount) unmergedSlot = -1;
					openMarkerRunLength[openMarkerCount] = 1;
					openMarkerFollowsSpace[openMarkerCount] = false;
					openMarkerSeparatorTrimmed[openMarkerCount] = false;
					openMarkers[openMarkerCount++] = buff.length << 3 | MARKER_TYPE_MASK;
				} else {
					if (unmergedSlot >= openMarkerCount) unmergedSlot = -1;
					const previous = openMarkers[openMarkerCount - 1];
					openMarkerRunLength[openMarkerCount] = openMarkerCount > 0 && markerType <= 4 && (previous & MARKER_TYPE_MASK) <= 4 && previous >> 3 === buff.length - 2 ? openMarkerRunLength[openMarkerCount - 1] + 1 : 1;
					const followsSpace = pendingSpaceFragment === buff.length - 2 || pendingSpaceOwned && handlerOutput.charCodeAt(0) === 32;
					openMarkerFollowsSpace[openMarkerCount] = followsSpace;
					openMarkerSeparatorTrimmed[openMarkerCount] = followsSpace && pendingSpaceTrimmed;
					openMarkers[openMarkerCount++] = buff.length - 1 << 3 | markerType;
				}
			} else if (openMarkerCount && !(tagId === 26 && cleanEmptyLinkText) && hasNonWhitespace(handlerOutput)) {
				openMarkerCount = 0;
				commitCaptionFrames();
			}
		} else if (openMarkerCount && (eventType === 1 && handler?.literalExit || tagId !== -1 && !isInlineElement && (output !== void 0 || configuredNewLines > 0) || output?.some(hasNonWhitespace))) openMarkerCount = 0;
		else if (openMarkerCount && eventType === 1 && tagId !== -1 && !isInlineElement) {
			if (blankMarkerCount && blankMarkerCount <= openMarkerCount) {
				const kept = openMarkerCount - blankMarkerCount;
				for (let i = 0; i < kept; i++) {
					openMarkers[i] = openMarkers[i + blankMarkerCount];
					openMarkerClosers[i] = openMarkerClosers[i + blankMarkerCount];
					openMarkerFollowsSpace[i] = openMarkerFollowsSpace[i + blankMarkerCount];
					openMarkerSeparatorTrimmed[i] = openMarkerSeparatorTrimmed[i + blankMarkerCount];
					openMarkerRunLength[i] = openMarkerRunLength[i + blankMarkerCount];
				}
				openMarkerCount = kept;
				blankMarkerCount = 0;
			}
			silentMarkerCount = openMarkerCount;
		}
		if (eventType === 1 && tagId === 26) openLinkFragment = -1;
		if (closesQuote && state.depthMap[25] && !state.depthMap[34] && !insideRawHtmlRegion && !isInsideTableCell(state)) {
			captionBoundary = 3;
			captionBoundarySpacing = 2;
			state.listRulePending = void 0;
		}
		if (eventType === 1 && (tagId === 24 || tagId === 33)) closeListMarker(element, hasPluginOutput || handler?.literalExit ? output?.join("") : void 0);
		if (tagId === 25) updateListIndent(state, element, eventType, output, hasPluginOutput);
		if (emptyQuoteItemExit) {
			captionBoundary = 3;
			captionBoundarySpacing = 2;
		}
		if (!insideRawHtmlRegion && inRawHtmlRegion) {
			bufferScan[0] = false;
			bufferScan[1] = state.buffer.length;
			inRawHtmlRegion = false;
		}
	}
	function getMarkdown() {
		const result = trimAsciiWhitespaceEnd(trimOutputStart(state.buffer.join("")));
		state.buffer.length = 0;
		return cleanPass ? cleanPass.finish(result).markdown : result;
	}
	function getNonQuoteHeldOutputFragment(final = false) {
		let heldFragment = final ? Infinity : Math.min(openMarkerCount ? openMarkers[0] >> 3 : Infinity, heldClosedMarker(), gfmLifecycle.openCodeSpans[0]?.fragment ?? Infinity, state.emptyItemFragment ?? Infinity, state.codeFence?.fragment ?? Infinity, openLinkFragment === -1 ? Infinity : openLinkFragment < -1 ? -openLinkFragment - 2 : openLinkFragment - Number(openLinkHeadingBreak));
		if (!final && literalOpeners.length) heldFragment = holdLiteralOpener(heldFragment);
		if (cleanPass && !final) heldFragment = Math.min(heldFragment, cleanPass.held());
		const captionHoldCount = final ? 0 : captionFrameCount;
		for (let index = 0; index < captionHoldCount; index++) {
			const offset = index * CAPTION_FRAME_SIZE;
			const anchor = captionFrames[offset + 3];
			if ((captionFrames[offset + 2] & CAPTION_OPEN) === 0 && anchor !== CAPTION_NO_ANCHOR) {
				heldFragment = Math.min(heldFragment, anchor);
				break;
			}
		}
		if (heldFragment > state.buffer.length) heldFragment = Infinity;
		return heldFragment;
	}
	function getHeldOutputFragment(final = false) {
		let heldFragment = getNonQuoteHeldOutputFragment(final);
		const quoteHoldCount = final ? 0 : state.blockquotes.length;
		for (let index = 0; index < quoteHoldCount; index++) {
			const frame = state.blockquotes[index];
			const fragment = frame.fragment - frame.itemSeparatorFragments;
			if (fragment < heldFragment) heldFragment = fragment;
		}
		return heldFragment > state.buffer.length ? Infinity : heldFragment;
	}
	const processor = {
		processEvent,
		skipEvent(event) {
			if (event.type !== 1) return;
			if (state.codeText?.owner === event.node) state.codeText = void 0;
			const span = gfmLifecycle.openCodeSpans.at(-1);
			if (span?.owner !== event.node) return;
			gfmLifecycle.openCodeSpans.pop();
			if (openMarkerCount && openMarkers[openMarkerCount - 1] === (span.fragment << 3 | 5)) openMarkerCount--;
		},
		getMarkdown,
		state,
		getHeldOutputFragment: cleanPass ? getHeldOutputFragment : void 0,
		finishOutput: cleanPass?.holdsOutput ? (markdown) => cleanPass.finish(markdown) : void 0
	};
	if (!createStream) return processor;
	return {
		...processor,
		...createStream({
			state,
			options,
			bufferScan,
			getMarkdown,
			holdsOutput: !!cleanPass?.holdsOutput,
			inRawHtmlRegion: () => inRawHtmlRegion,
			getNonQuoteHeldOutputFragment,
			getHeldOutputFragment,
			compactPrefix(fragment, retained) {
				if (!closedMarkerCount || cleanPass && cleanPass.held() !== Infinity || state.outputPositions || state.blockquotes.length || gfmLifecycle.openCodeSpans.length || openLinkFragment !== -1 || captionFrameCount || literalOpeners.length || state.codeFence || state.emptyItemFragment !== void 0) return false;
				const removed = fragment - 1;
				state.buffer.splice(0, fragment, retained);
				for (let index = 0; index < openMarkerCount; index++) openMarkers[index] = openMarkers[index] - (removed << 3);
				for (let index = 0; index < closedMarkerCount; index++) closedMarkers[index] -= removed;
				if (unmergedOpener >= fragment) unmergedOpener -= removed;
				else unmergedOpener = unmergedSlot = -1;
				pendingSpaceFragment = pendingSpaceFragment >= fragment ? pendingSpaceFragment - removed : -1;
				captionLineEnd = 0;
				captionLineFragment = -1;
				noteBufferRewrite(state);
				return true;
			},
			settleItemMarker() {
				let unresolvedCaptionFragment = -1;
				if (state.emptyItemFragment !== void 0 && captionFrames) for (let index = 0; index < captionFrameCount; index++) {
					const offset = index * CAPTION_FRAME_SIZE;
					const anchor = captionFrames[offset + 3];
					if (anchor !== CAPTION_NO_ANCHOR) {
						unresolvedCaptionFragment = anchor;
						break;
					}
				}
				if (openLinkFragment >= 0 && (unresolvedCaptionFragment === -1 || openLinkFragment < unresolvedCaptionFragment)) unresolvedCaptionFragment = openLinkFragment;
				if (openMarkerCount) {
					const markerFragment = openMarkers[0] >> 3;
					if (unresolvedCaptionFragment === -1 || markerFragment < unresolvedCaptionFragment) unresolvedCaptionFragment = markerFragment;
				}
				const codeSpanFragment = gfmLifecycle.openCodeSpans[0]?.fragment;
				if (codeSpanFragment !== void 0 && (unresolvedCaptionFragment === -1 || codeSpanFragment < unresolvedCaptionFragment)) unresolvedCaptionFragment = codeSpanFragment;
				resolveItemMarker(state, false, unresolvedCaptionFragment);
			},
			markYielded() {
				hasYieldedContent = true;
			}
		})
	};
}
export { createMarkdownProcessor, isAsciiWhitespace, lineOpensRawHtmlBlock, stripBlockquoteListIndent, tagHandlers, trimAsciiWhitespaceEnd };
