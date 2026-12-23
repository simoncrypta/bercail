import "./const.mjs";
const selfClosing = { isSelfClosing: true };
const rawText = { isNonNesting: true };
const inertRawText = {
	isNonNesting: true,
	excludesTextNodes: true
};
const parserTagHandlers = {
	[4]: inertRawText,
	[52]: inertRawText,
	[53]: inertRawText,
	[5]: selfClosing,
	[6]: selfClosing,
	[13]: selfClosing,
	[27]: selfClosing,
	[29]: { excludesTextNodes: true },
	[30]: { excludesTextNodes: true },
	[38]: { excludesTextNodes: true },
	[39]: { excludesTextNodes: true },
	[54]: selfClosing,
	[55]: selfClosing,
	[56]: selfClosing,
	[57]: selfClosing,
	[58]: selfClosing,
	[59]: selfClosing,
	[60]: selfClosing,
	[61]: selfClosing,
	[62]: selfClosing,
	[63]: selfClosing,
	[64]: selfClosing,
	[66]: rawText,
	[73]: inertRawText,
	[78]: { excludesTextNodes: true },
	[84]: inertRawText,
	[112]: inertRawText,
	[108]: inertRawText,
	[85]: inertRawText,
	[86]: rawText,
	[87]: rawText
};
function isOpenVoidTag(handler, tagId) {
	return handler?.isSelfClosing === false && !!parserTagHandlers[tagId ?? -1]?.isSelfClosing;
}
const HTML_ENTITIES = /* @__PURE__ */ (() => {
	const entities = Object.setPrototypeOf({
		AMP: "&",
		$Dagger: "‡",
		GT: ">",
		LT: "<",
		$OElig: "Œ",
		$Prime: "″",
		QUOT: "\"",
		$Scaron: "Š",
		$Yuml: "Ÿ",
		$alefsym: "ℵ",
		amp: "&",
		$and: "∧",
		$ang: "∠",
		$apos: "'",
		$asymp: "≈",
		$bdquo: "„",
		$bull: "•",
		$cap: "∩",
		$circ: "ˆ",
		$clubs: "♣",
		$cong: "≅",
		copy: "©",
		$crarr: "↵",
		$cup: "∪",
		$dArr: "⇓",
		$dagger: "†",
		$darr: "↓",
		$diams: "♦",
		$empty: "∅",
		$equiv: "≡",
		$euro: "€",
		$exist: "∃",
		$fnof: "ƒ",
		$forall: "∀",
		$frasl: "⁄",
		$ge: "≥",
		gt: ">",
		$hArr: "⇔",
		$harr: "↔",
		$hearts: "♥",
		$hellip: "…",
		$image: "ℑ",
		$infin: "∞",
		$int: "∫",
		$isin: "∈",
		$lArr: "⇐",
		$lang: "⟨",
		$larr: "←",
		$lceil: "⌈",
		$ldquo: "“",
		$le: "≤",
		$lfloor: "⌊",
		$lowast: "∗",
		$loz: "◊",
		$lsaquo: "‹",
		$lsquo: "‘",
		lt: "<",
		$mdash: "—",
		$minus: "−",
		$nabla: "∇",
		$ndash: "–",
		$ne: "≠",
		$ni: "∋",
		$notin: "∉",
		$nsub: "⊄",
		$oelig: "œ",
		$oline: "‾",
		$oplus: "⊕",
		$or: "∨",
		$otimes: "⊗",
		$part: "∂",
		$permil: "‰",
		$perp: "⊥",
		$piv: "ϖ",
		$prime: "′",
		$prod: "∏",
		$prop: "∝",
		quot: "\"",
		$rArr: "⇒",
		$radic: "√",
		$rang: "⟩",
		$rarr: "→",
		$rceil: "⌉",
		$rdquo: "”",
		$real: "ℜ",
		reg: "®",
		$rfloor: "⌋",
		$rsaquo: "›",
		$rsquo: "’",
		$sbquo: "‚",
		$scaron: "š",
		$sdot: "⋅",
		$sigmaf: "ς",
		$sim: "∼",
		$spades: "♠",
		$sub: "⊂",
		$sube: "⊆",
		$sum: "∑",
		$sup: "⊃",
		$supe: "⊇",
		$there4: "∴",
		$thetasym: "ϑ",
		$tilde: "˜",
		$trade: "™",
		$uArr: "⇑",
		$uarr: "↑",
		$upsih: "ϒ",
		$weierp: "℘"
	}, null);
	const latin1Names = "nbsp iexcl cent pound curren yen brvbar sect uml COPY ordf laquo not shy REG macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml".split(" ");
	for (const [index, name] of latin1Names.entries()) if (name) entities[name] = String.fromCharCode(160 + index);
	const greekNames = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho  sigma tau upsilon phi chi psi omega".split(" ");
	for (const [index, name] of greekNames.entries()) {
		if (!name) continue;
		entities[`$${name}`] = String.fromCharCode(945 + index);
		entities[`$${name[0].toUpperCase()}${name.slice(1)}`] = String.fromCharCode(913 + index);
	}
	return entities;
})();
function isBlockChildOfOpenVoid(node) {
	const tagId = node.tagId;
	if (tagId === void 0 || tagId < 0 || node.tagHandler?.isInline) return false;
	const spanExempt = tagId === 35 || tagId === 36 || tagId === 25;
	for (let parent = node.parent; parent; parent = parent.parent) {
		if (!parent.tagHandler?.collapsesInnerWhiteSpace) continue;
		const parentId = parent.tagId;
		if (parentId !== void 0 && parserTagHandlers[parentId]?.isSelfClosing) continue;
		if (parentId === 37 && spanExempt) continue;
		return false;
	}
	return true;
}
function lowerAscii(code) {
	return code >= 65 && code <= 90 ? code + 32 : code;
}
function noteBufferRewrite(state) {
	if (state.markerLine !== void 0) state.markerLine = void 0;
}
function isInsideHeading(depthMap) {
	for (let tagId = 7; tagId <= 12; tagId++) if (depthMap[tagId]) return true;
	return false;
}
function isInsideTableCell(state) {
	const depthMap = state.depthMap;
	return depthMap[32] > 0 || depthMap[31] > 0;
}
function schemeMatches(href, scheme) {
	let matched = 0;
	for (let index = 0; index < href.length; index++) {
		const code = href.charCodeAt(index);
		if (code === 9 || code === 10 || code === 13) continue;
		if (lowerAscii(code) !== scheme.charCodeAt(matched)) return false;
		if (++matched === scheme.length) return true;
	}
	return false;
}
function isDataUrl(src) {
	return schemeMatches(trimUrl(src), "data:");
}
function isEmptyLinkHref(href, localFragments = true) {
	href = trimUrl(href);
	switch (lowerAscii(href.charCodeAt(0))) {
		case 35: return localFragments && href.length === 1;
		case 106: return schemeMatches(href, "javascript:");
		case 100: return schemeMatches(href, "data:");
		case 118: return schemeMatches(href, "vbscript:");
		default: return false;
	}
}
function isSafeHtmlUrl(href, image = false) {
	href = trimUrl(href);
	if (!href) return false;
	for (let index = 0; index < href.length; index++) {
		const code = href.charCodeAt(index);
		if (code === 9 || code === 10 || code === 13) continue;
		if (code === 58) switch (lowerAscii(href.charCodeAt(0))) {
			case 104: return schemeMatches(href, "http:") || schemeMatches(href, "https:");
			case 109: return !image && schemeMatches(href, "mailto:");
			case 116: return !image && schemeMatches(href, "tel:");
			case 102: return !image && schemeMatches(href, "ftp:");
			default: return false;
		}
		if (code === 47 || code === 63 || code === 35) return true;
		const lower = lowerAscii(code);
		if (!(lower >= 97 && lower <= 122 || code >= 48 && code <= 57 || code === 43 || code === 45 || code === 46)) return true;
	}
	return true;
}
function escapeHtml(value, attribute = false, protectMarkdown = false) {
	let escaped = "";
	let copiedUntil = 0;
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		let replacement;
		if (code === 38) replacement = "&amp;";
		else if (code === 60) replacement = "&lt;";
		else if (code === 62) replacement = "&gt;";
		else if (attribute && code === 34) replacement = "&quot;";
		else if (protectMarkdown && code === 91) replacement = "&#91;";
		else if (protectMarkdown && code === 93) replacement = "&#93;";
		if (replacement !== void 0) {
			escaped += value.slice(copiedUntil, index) + replacement;
			copiedUntil = index + 1;
		}
	}
	return copiedUntil === 0 ? value : escaped + value.slice(copiedUntil);
}
const C1_REPLACEMENTS = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
function isAsciiAlphaNumeric(code) {
	return code >= 48 && code <= 57 || code >= 65 && code <= 90 || code >= 97 && code <= 122;
}
function isHtmlAsciiWhitespace(code) {
	return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}
const LANGUAGE_PREFIX = [
	108,
	97,
	110,
	103,
	117,
	97,
	103,
	101,
	45
];
function hasLanguagePrefix(value, start) {
	for (let offset = 0; offset < 9; offset++) if (value.charCodeAt(start + offset) !== LANGUAGE_PREFIX[offset]) return false;
	return true;
}
function isUnsafeFenceInfoCode(code) {
	if (code < 32 || code === 127) return true;
	return code === 34 || code === 39 || code === 38 || code === 60 || code === 62 || code === 96 || code === 126;
}
function getLanguageFromClass(className) {
	if (!className) return "";
	const length = className.length;
	let index = 0;
	while (index < length) {
		if (isHtmlAsciiWhitespace(className.charCodeAt(index))) {
			index++;
			continue;
		}
		const tokenStart = index;
		do
			index++;
		while (index < length && !isHtmlAsciiWhitespace(className.charCodeAt(index)));
		const tokenEnd = index;
		const languageStart = tokenStart + 9;
		if (languageStart >= tokenEnd || !hasLanguagePrefix(className, tokenStart)) continue;
		let valid = true;
		for (let cursor = languageStart; cursor < tokenEnd; cursor++) if (isUnsafeFenceInfoCode(className.charCodeAt(cursor))) {
			valid = false;
			break;
		}
		if (valid) return className.slice(languageStart, tokenEnd);
	}
	return "";
}
const DATA_LANGUAGE_RE = /^[\t\n\f\r ]*([^\0-\x20"&'<>`~\x7F]+)[\t\n\f\r ]*$/;
function getLanguageFromDataAttribute(value) {
	return value ? DATA_LANGUAGE_RE.exec(value)?.[1] ?? "" : "";
}
function getLanguageFromAttributes(attributes) {
	return getLanguageFromClass(attributes?.class) || getLanguageFromDataAttribute(attributes?.["data-language"]) || getLanguageFromDataAttribute(attributes?.["data-lang"]);
}
function hasNonWhitespace(value) {
	for (let i = 0; i < value.length; i++) {
		const c = value.charCodeAt(i);
		if (c !== 32 && c !== 9 && c !== 10 && c !== 12 && c !== 13) return true;
	}
	return false;
}
function suppressesFormattingInPre(tagId) {
	return tagId === 26 || tagId === 46 || tagId === 110 || tagId === 111 || tagId === 106 || tagId >= 14 && tagId <= 21 || tagId >= 79 && tagId <= 83 || tagId >= 89 && tagId <= 94;
}
function parseUnsignedInteger(raw) {
	if (raw === void 0 || !/^[\t\n\f\r ]*\+?\d+[\t\n\f\r ]*$/.test(raw)) return void 0;
	const value = Number(raw);
	return value <= 4294967295 ? value : void 0;
}
function outputLeadLength(value) {
	let start = 0;
	while (start < value.length) {
		const code = value.charCodeAt(start);
		if (code === 32 || code >= 9 && code <= 13) {
			start++;
			continue;
		}
		if (code < 133 || !(code === 133 || code === 160 || code === 5760 || code >= 8192 && code <= 8202 || code === 8232 || code === 8233 || code === 8239 || code === 8287 || code === 12288)) break;
		start++;
	}
	return start;
}
function trimOutputStart(value) {
	const start = outputLeadLength(value);
	return start === 0 ? value : value.slice(start);
}
function leadingWhitespaceLength(value) {
	let start = 0;
	while (start < value.length) {
		const code = value.charCodeAt(start);
		if (code !== 32 && code !== 10 && code !== 9 && code !== 13 && code !== 12) break;
		start++;
	}
	return start;
}
function dropSourceLead(node) {
	const start = Math.min(node.sourceLead, leadingWhitespaceLength(node.value));
	node.sourceLead = 0;
	if (start !== 0) node.value = node.value.slice(start);
}
function trimTextAtLineStart(node, buffer) {
	if (!node.sourceLead) return;
	const last = lastOutputChar(buffer);
	if (last === -1 || last === 10) dropSourceLead(node);
}
function needsSpacing(lastChar, firstChar) {
	if (!lastChar || " \n	".includes(lastChar) || " \n	".includes(firstChar)) return false;
	if (lastChar === "|" && firstChar === "<") return true;
	return !"[(>*_`".includes(lastChar) && !"])<.,!?:;*_`".includes(firstChar);
}
function lastOutputChar(buffer, end = buffer.length) {
	for (let index = end - 1; index >= 0; index--) {
		const fragment = buffer[index];
		if (fragment.length > 0) return fragment.charCodeAt(fragment.length - 1);
	}
	return -1;
}
function endsAtHardBreak(buffer) {
	let fragment = buffer.length - 1;
	let index = fragment >= 0 ? buffer[fragment].length : 0;
	let sawNewline = false;
	let breakSpaces = 0;
	for (;;) {
		while (index === 0) {
			if (--fragment < 0) return false;
			index = buffer[fragment].length;
		}
		const code = buffer[fragment].charCodeAt(--index);
		if (!sawNewline) {
			if (code === 10) sawNewline = true;
			else if (code !== 32) return false;
		} else if (code === 32) {
			if (++breakSpaces === 2) return true;
		} else return false;
	}
}
function blockOpenPrefix(state, prefix, end = state.buffer.length) {
	const buffer = state.buffer;
	switch (lastOutputChar(buffer, end)) {
		case -1: return;
		case 32: {
			let fragment = end - 1;
			let index = buffer[fragment].length;
			for (;;) {
				if (index === 0) {
					if (--fragment < 0) return void 0;
					index = buffer[fragment].length;
					continue;
				}
				const code = buffer[fragment].charCodeAt(--index);
				if (code !== 32) return code === 10 || listMarkerLineStart(buffer, fragment, index, pendingMarkerIndent(state)) ? void 0 : `\n\n${prefix ?? ""}`;
			}
		}
		case 10: return prefix || void 0;
		default: return `\n\n${prefix ?? ""}`;
	}
}
function figcaptionOwnsBlockSpacing(node, plainText) {
	let parent = node.parent;
	while (parent) {
		if (parent.tagId === 32 || parent.tagId === 31) return false;
		if (!plainText && parent.tagId !== 37 && parent.tagHandler?.collapsesInnerWhiteSpace) return false;
		parent = parent.parent;
	}
	return true;
}
function pendingMarkerIndent(state) {
	const widths = state.listIndentWidths;
	return widths?.length ? state.listIndent.length - widths[widths.length - 1] : 3;
}
function listMarkerLineStart(buffer, fragmentIndex, markerIndex, maxIndent = 3) {
	const marker = buffer[fragmentIndex].charCodeAt(markerIndex);
	const ordered = marker === 46 || marker === 41;
	if (!ordered && marker !== 45 && marker !== 42 && marker !== 43) return false;
	let digits = 0;
	let spaces = 0;
	let fragment = fragmentIndex;
	let cursor = markerIndex;
	for (;;) {
		if (cursor === 0) {
			if (--fragment < 0) return !ordered || digits > 0;
			cursor = buffer[fragment].length;
			continue;
		}
		const code = buffer[fragment].charCodeAt(--cursor);
		if (ordered && spaces === 0 && code >= 48 && code <= 57) {
			if (++digits > 9) return false;
			continue;
		}
		if (ordered && digits === 0) return false;
		if (code === 32) {
			if (!(cursor > 0 ? buffer[fragment].charCodeAt(cursor - 1) === 13 : fragment > 0 && buffer[fragment - 1].endsWith("\r")) && ++spaces > maxIndent) return false;
			continue;
		}
		return code === 10 || code === 13;
	}
}
const MAX_ORDERED_START = 999999999;
function orderedItemNumber(list, index) {
	const raw = list?.attributes?.start;
	if (raw === void 0) return index + 1;
	const start = parseUnsignedInteger(raw);
	if (start === void 0 || start > MAX_ORDERED_START) return Math.min(1 + index, MAX_ORDERED_START);
	return Math.min(start + index, MAX_ORDERED_START);
}
function numericReplacement(codePoint) {
	if (codePoint === 0 || codePoint > 1114111 || codePoint >= 55296 && codePoint <= 57343) return "�";
	if (codePoint >= 128 && codePoint <= 159) return C1_REPLACEMENTS[codePoint - 128];
	return String.fromCodePoint(codePoint);
}
function isCharacterReferenceTail(text, start) {
	let index = start;
	if (text.charCodeAt(index) === 35) {
		index++;
		const hex = text.charCodeAt(index) === 120 || text.charCodeAt(index) === 88;
		if (hex) index++;
		const digitStart = index;
		while (index < text.length) {
			const code = text.charCodeAt(index);
			if (!(code >= 48 && code <= 57) && !(hex && (code >= 65 && code <= 70 || code >= 97 && code <= 102))) break;
			index++;
		}
		return index > digitStart && text.charCodeAt(index) === 59;
	}
	const nameStart = index;
	while (index < text.length && isAsciiAlphaNumeric(text.charCodeAt(index))) index++;
	return index > nameStart && text.charCodeAt(index) === 59;
}
function decodedReference(replacement, text, next, protectDecodedEntityReferences) {
	return replacement === "&" && protectDecodedEntityReferences && isCharacterReferenceTail(text, next) ? "\\&" : replacement;
}
function decodeHTMLEntities(text, inAttribute = false, protectDecodedEntityReferences = false) {
	let result = "";
	let i = 0;
	const len = text.length;
	while (i < len) {
		if (text.charCodeAt(i) !== 38) {
			const plainStart = i;
			while (i < len && text.charCodeAt(i) !== 38) i++;
			result += text.slice(plainStart, i);
			continue;
		}
		if (i + 2 < len && text.charCodeAt(i + 1) === 35) {
			let end = i + 2;
			const isHex = text.charCodeAt(end) === 120 || text.charCodeAt(end) === 88;
			if (isHex) end++;
			const digitStart = end;
			let codePoint = 0;
			while (end < len) {
				const code = text.charCodeAt(end);
				let digit = -1;
				if (code >= 48 && code <= 57) digit = code - 48;
				else if (isHex && code >= 65 && code <= 70) digit = code - 55;
				else if (isHex && code >= 97 && code <= 102) digit = code - 87;
				if (digit < 0) break;
				codePoint = codePoint * (isHex ? 16 : 10) + digit;
				end++;
			}
			if (end > digitStart) {
				result += decodedReference(numericReplacement(codePoint), text, text.charCodeAt(end) === 59 ? end + 1 : end, protectDecodedEntityReferences);
				if (text.charCodeAt(end) === 59) end++;
				i = end;
				continue;
			}
		}
		const nameStart = i + 1;
		let nameEnd = nameStart;
		const scanEnd = Math.min(len, nameStart + 8);
		while (nameEnd < scanEnd && isAsciiAlphaNumeric(text.charCodeAt(nameEnd))) nameEnd++;
		if (nameEnd > nameStart && text.charCodeAt(nameEnd) === 59) {
			const name = text.slice(nameStart, nameEnd);
			const direct = HTML_ENTITIES[name];
			const replacement = typeof direct === "string" ? direct : HTML_ENTITIES[`$${name}`];
			if (replacement !== void 0) {
				result += decodedReference(replacement, text, nameEnd + 1, protectDecodedEntityReferences);
				i = nameEnd + 1;
				continue;
			}
		}
		let legacyEnd = Math.min(nameEnd, nameStart + 6);
		let decodedLegacy = false;
		while (legacyEnd > nameStart) {
			const name = text.slice(nameStart, legacyEnd);
			const replacement = HTML_ENTITIES[name];
			if (typeof replacement === "string") {
				const next = text.charCodeAt(legacyEnd);
				if (replacement !== void 0 && !(inAttribute && (next === 61 || isAsciiAlphaNumeric(next)))) {
					result += decodedReference(replacement, text, legacyEnd, protectDecodedEntityReferences);
					i = legacyEnd;
					decodedLegacy = true;
				}
				break;
			}
			legacyEnd--;
		}
		if (decodedLegacy) continue;
		result += "&";
		i++;
	}
	return result;
}
function isInlineNode(node) {
	const isInline = node.tagHandler?.isInline;
	return isInline === void 0 ? node.tagId === -1 : isInline;
}
function traverseUpToFirstBlockNode(node) {
	let firstBlockParent = node;
	const parentsToIncrement = [firstBlockParent];
	while (isInlineNode(firstBlockParent)) {
		if (!firstBlockParent.parent) break;
		firstBlockParent = firstBlockParent.parent;
		parentsToIncrement.push(firstBlockParent);
	}
	return parentsToIncrement;
}
function markRenderedChildContent(node) {
	let parent = node.parent;
	let anchorInScope = false;
	while (parent) {
		parent.childTextNodeIndex = (parent.childTextNodeIndex || 0) + 1;
		if (parent.tagId === 26) anchorInScope = true;
		if (!isInlineNode(parent)) break;
		parent = parent.parent;
	}
	if (anchorInScope) return;
	let anchorFound = false;
	while (parent?.parent) {
		parent = parent.parent;
		if (!anchorFound) {
			if (parent.tagId !== 26) continue;
			anchorFound = true;
		}
		parent.childTextNodeIndex = (parent.childTextNodeIndex || 0) + 1;
		if (!isInlineNode(parent)) return;
	}
}
function trimUrl(url) {
	let start = 0;
	let end = url.length;
	while (start < end && url.charCodeAt(start) <= 32) start++;
	while (end > start && url.charCodeAt(end - 1) <= 32) end--;
	return start === 0 && end === url.length ? url : url.slice(start, end);
}
const URL_SCHEME_RE = /^[A-Z][\dA-Z+.-]*:/i;
const SLASH_CHAR = 47;
const documentBase = Symbol("base");
const renderedFragment = Symbol("open fragment");
function documentUrl(value) {
	try {
		const url = new URL(value);
		url.hash = "";
		return url.href;
	} catch {
		return;
	}
}
function withDocumentBase(options, base) {
	const parsedBase = documentUrl(base);
	if (parsedBase === void 0) return options;
	const fragmentBase = base.split("#", 1)[0];
	const sameDocument = options.origin !== void 0 && parsedBase === documentUrl(options.origin);
	return {
		...options,
		origin: base,
		[documentBase]: sameDocument ? void 0 : fragmentBase
	};
}
function hasDocumentBase(options) {
	return options?.[documentBase] !== void 0;
}
function pathEnd(value, from) {
	const query = value.indexOf("?", from);
	const fragment = value.indexOf("#", from);
	return Math.min(query < 0 ? value.length : query, fragment < 0 ? value.length : fragment);
}
function hasDotSegment(path) {
	return path.includes(".") && (path === "." || path === ".." || path.startsWith("./") || path.startsWith("../") || path.includes("/./") || path.includes("/../") || path.endsWith("/.") || path.endsWith("/.."));
}
function mergeDotSegments(directory, rest) {
	let output = directory;
	let index = 0;
	for (;;) {
		let end = rest.indexOf("/", index);
		const last = end === -1;
		if (last) end = rest.length;
		const segment = rest.slice(index, end);
		if (segment === "..") output = output.slice(0, output.lastIndexOf("/", output.length - 2) + 1);
		else if (segment !== ".") output += last ? segment : `${segment}/`;
		if (last) return output;
		index = end + 1;
	}
}
let baseOrigin;
let baseRoot = "";
let basePath = "";
let baseDirectory = "";
function loadBase(origin) {
	if (origin !== baseOrigin) {
		baseOrigin = origin;
		baseRoot = "";
		const authority = origin.indexOf("://");
		if (authority !== -1) {
			const end = pathEnd(origin, authority + 3);
			const slash = origin.indexOf("/", authority + 3);
			const rootEnd = slash === -1 || slash > end ? end : slash;
			baseRoot = origin.slice(0, rootEnd);
			basePath = origin.slice(rootEnd, end);
			baseDirectory = basePath.slice(0, basePath.lastIndexOf("/") + 1) || "/";
		}
	}
	return baseRoot !== "";
}
function resolveAgainstBase(origin, url) {
	if (!loadBase(origin)) {
		let prefix = origin;
		while (prefix.endsWith("/")) prefix = prefix.slice(0, -1);
		const path = url.startsWith("./") ? url.slice(2) : url;
		return `${prefix}${path.charCodeAt(0) === SLASH_CHAR ? "" : "/"}${path}`;
	}
	const end = pathEnd(url, 0);
	const path = url.slice(0, end);
	const suffix = end === url.length ? "" : url.slice(end);
	if (!path) return `${baseRoot}${basePath}${suffix}`;
	const dot = hasDotSegment(path);
	if (path.charCodeAt(0) === SLASH_CHAR) return `${baseRoot}${dot ? mergeDotSegments("/", path.slice(1)) : path}${suffix}`;
	return `${baseRoot}${dot ? mergeDotSegments(baseDirectory, path) : baseDirectory + path}${suffix}`;
}
function resolveOutputUrl(url, options, origin = options?.origin) {
	url = trimUrl(url);
	if (!url) return url;
	const first = url.charCodeAt(0);
	let resolved = url;
	if (first === 35) {
		const base = options?.[documentBase];
		if (base === void 0) return url;
		resolved = base + url;
	} else if (first === SLASH_CHAR && url.charCodeAt(1) === SLASH_CHAR) {
		let scheme = "https";
		if (origin && loadBase(origin)) scheme = baseRoot.slice(0, baseRoot.indexOf(":"));
		resolved = `${scheme}:${url}`;
	} else if (origin && (first === SLASH_CHAR || !URL_SCHEME_RE.test(url))) resolved = resolveAgainstBase(origin, url);
	const rewrite = (options?.clean)?.url;
	return rewrite ? rewrite(resolved) : resolved;
}
function resolveSafeOutputUrl(url, options, image = false) {
	if (!isSafeHtmlUrl(url, image)) return;
	const resolved = resolveOutputUrl(url, options);
	return isSafeHtmlUrl(resolved, image) ? resolved : void 0;
}
function safeAnchorOutput(node, options, entering, protectMarkdown = false) {
	if (!entering && node[renderedFragment]) return "</a>";
	const href = node.attributes?.href || "";
	const resolved = resolveSafeOutputUrl(href, options);
	if (resolved === void 0) return;
	if (!entering) return "</a>";
	if (hasDocumentBase(options) && trimUrl(href).charCodeAt(0) === 35) node[renderedFragment] = true;
	return `<a href="${escapeHtml(resolved, true, protectMarkdown)}"${node.attributes?.title === void 0 ? "" : ` title="${escapeHtml(node.attributes.title, true, protectMarkdown)}"`}>`;
}
export { blockOpenPrefix, decodeHTMLEntities, dropSourceLead, endsAtHardBreak, escapeHtml, figcaptionOwnsBlockSpacing, getLanguageFromAttributes, hasDocumentBase, hasNonWhitespace, isBlockChildOfOpenVoid, isCharacterReferenceTail, isDataUrl, isEmptyLinkHref, isInsideHeading, isInsideTableCell, isOpenVoidTag, lastOutputChar, leadingWhitespaceLength, listMarkerLineStart, markRenderedChildContent, needsSpacing, noteBufferRewrite, orderedItemNumber, outputLeadLength, parseUnsignedInteger, parserTagHandlers, pendingMarkerIndent, resolveOutputUrl, resolveSafeOutputUrl, safeAnchorOutput, suppressesFormattingInPre, traverseUpToFirstBlockNode, trimOutputStart, trimTextAtLineStart, trimUrl, withDocumentBase };
