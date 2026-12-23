import { TagIdMap } from "./const.mjs";
import { createPlugin } from "./plugin.mjs";
function createTagSelector(tagName) {
	return {
		matches: (element) => element.name === tagName,
		toString: () => tagName
	};
}
function createIdSelector(selector) {
	const id = selector.slice(1);
	return {
		matches: (element) => element.attributes?.id === id,
		toString: () => `#${id}`
	};
}
function containsWhitespaceSeparatedToken(value, token) {
	if (!token) return false;
	let index = value.indexOf(token);
	if (index === -1) return false;
	for (let i = 0; i < token.length; i++) if (isCssWhitespace(token.charCodeAt(i))) return false;
	while (index !== -1) {
		const before = value.charCodeAt(index - 1);
		if (index === 0 || isCssWhitespace(before)) {
			const end = index + token.length;
			const after = value.charCodeAt(end);
			if (end === value.length || isCssWhitespace(after)) return true;
		}
		index = value.indexOf(token, index + 1);
	}
	return false;
}
function createClassSelector(selector) {
	const className = selector.slice(1);
	return {
		matches: (element) => {
			if (!element.attributes?.class) return false;
			return containsWhitespaceSeparatedToken(element.attributes.class, className);
		},
		toString: () => `.${className}`
	};
}
function findAttributeEnd(selector, start) {
	let quote = 0;
	for (let i = start + 1; i < selector.length; i++) {
		const char = selector.charCodeAt(i);
		if (char === 92) {
			i++;
			continue;
		}
		if (quote) {
			if (char === quote) quote = 0;
			continue;
		}
		if (char === 34 || char === 39) quote = char;
		else if (char === 93) return i;
	}
	return -1;
}
function isCssWhitespace(code) {
	return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}
function trimCssWhitespace(value) {
	let start = 0;
	let end = value.length;
	while (start < end && isCssWhitespace(value.charCodeAt(start))) start++;
	while (end > start && isCssWhitespace(value.charCodeAt(end - 1))) end--;
	return value.slice(start, end);
}
function parseAttributeSelector(selector) {
	if (selector.charCodeAt(0) !== 91) return null;
	const end = findAttributeEnd(selector, 0);
	if (end === -1) return null;
	const inner = trimCssWhitespace(selector.slice(1, end));
	let opIdx = -1;
	for (let i = 0; i < inner.length; i++) {
		const c = inner.charCodeAt(i);
		if (c === 61 || c === 126 || c === 124 || c === 94 || c === 36 || c === 42) {
			opIdx = i;
			break;
		}
	}
	if (opIdx === -1) return { attr: inner };
	const attr = trimCssWhitespace(inner.slice(0, opIdx));
	let opEnd = opIdx + 1;
	if (opEnd < inner.length && inner.charCodeAt(opEnd) === 61) opEnd++;
	const op = inner.slice(opIdx, opEnd);
	let value = trimCssWhitespace(inner.slice(opEnd));
	if (value.length >= 2 && (value.charCodeAt(0) === 34 || value.charCodeAt(0) === 39) && value.charCodeAt(value.length - 1) === value.charCodeAt(0)) value = value.slice(1, -1);
	return {
		attr,
		op,
		value
	};
}
function createAttributeSelector(selector) {
	const parsed = parseAttributeSelector(selector);
	const attrName = parsed ? parsed.attr : selector.slice(1, -1);
	const operator = parsed?.op;
	const attrValue = parsed?.value;
	return {
		matches: (element) => {
			if (!(attrName in (element.attributes || {}))) return false;
			if (!operator || attrValue === void 0) return true;
			const value = element.attributes[attrName];
			if (value === void 0) return false;
			switch (operator) {
				case "=": return value === attrValue;
				case "^=": return attrValue.length > 0 && value.startsWith(attrValue);
				case "$=": return attrValue.length > 0 && value.endsWith(attrValue);
				case "*=": return attrValue.length > 0 && value.includes(attrValue);
				case "~=": return containsWhitespaceSeparatedToken(value, attrValue);
				case "|=": return value === attrValue || value.startsWith(`${attrValue}-`);
				default: return false;
			}
		},
		toString: () => {
			if (!operator || attrValue === void 0) return `[${attrName}]`;
			return `[${attrName}${operator}${attrValue}]`;
		}
	};
}
function createCompoundSelector(selectors) {
	return {
		matches: (element) => selectors.every((selector) => selector.matches(element)),
		toString: () => selectors.map((s) => s.toString()).join("")
	};
}
function createSelectorList(selectors) {
	return {
		matches(element) {
			for (let i = 0; i < selectors.length; i++) if (selectors[i].matches(element)) return true;
			return false;
		},
		toString: () => selectors.map((s) => s.toString()).join(", ")
	};
}
function parseCompoundSelector(selector) {
	const selectorParts = [];
	let current = "";
	for (let i = 0; i < selector.length; i++) {
		const char = selector[i];
		if ((char === "." || char === "#" || char === "[") && current) {
			if (current[0] === ".") selectorParts.push(createClassSelector(current));
			else if (current[0] === "#") selectorParts.push(createIdSelector(current));
			else if (current[0] === "[") selectorParts.push(createAttributeSelector(current));
			else if (current) selectorParts.push(createTagSelector(current));
			current = char;
		} else current += char;
		if (char === "[") {
			const end = findAttributeEnd(selector, i);
			if (end === -1) return createTagSelector(selector);
			current += selector.slice(i + 1, end + 1);
			i = end;
		}
	}
	if (current) {
		if (current[0] === ".") selectorParts.push(createClassSelector(current));
		else if (current[0] === "#") selectorParts.push(createIdSelector(current));
		else if (current[0] === "[") selectorParts.push(createAttributeSelector(current));
		else if (current) selectorParts.push(createTagSelector(current));
	}
	if (selectorParts.length === 1) return selectorParts[0];
	return createCompoundSelector(selectorParts);
}
function parseSelector(selector) {
	selector = selector.trim();
	if (!selector) throw new Error("Empty selector");
	const selectors = [];
	let start = 0;
	for (let i = 0; i < selector.length; i++) {
		const char = selector.charCodeAt(i);
		if (char === 91) {
			const end = findAttributeEnd(selector, i);
			if (end === -1) break;
			i = end;
		} else if (char === 44) {
			const part = selector.slice(start, i).trim();
			if (!part) return createTagSelector(selector);
			selectors.push(parseCompoundSelector(part));
			start = i + 1;
		}
	}
	if (!selectors.length) return parseCompoundSelector(selector);
	const last = selector.slice(start).trim();
	if (!last) return createTagSelector(selector);
	selectors.push(parseCompoundSelector(last));
	return createSelectorList(selectors);
}
function compileSelector(selector) {
	const tagId = TagIdMap[selector];
	if (tagId !== void 0) return {
		matches: (element) => element.tagId === tagId,
		toString: () => selector
	};
	return parseSelector(selector);
}
function compileSelectors(key, selectors) {
	if (!selectors) return [];
	const matchers = [];
	for (const selector of selectors) {
		if (typeof selector !== "string") throw new TypeError(`filterPlugin takes \`${key}\` entries as strings. Pass the tag name or a CSS selector, such as 'form'.`);
		matchers.push(compileSelector(selector));
	}
	return matchers;
}
function isHidden(element) {
	const style = element.attributes?.style;
	if (style && (style.includes("display:none") || style.includes("display: none") || style.includes("visibility:hidden") || style.includes("visibility: hidden") || style.includes("position:absolute") || style.includes("position: absolute") || style.includes("position:fixed") || style.includes("position: fixed"))) return true;
	const hidden = element.attributes?.hidden;
	return hidden !== void 0 && hidden.toLowerCase() !== "until-found";
}
function filterPlugin(options = {}) {
	const includeSelectors = compileSelectors("include", options.include);
	const excludeSelectors = compileSelectors("exclude", options.exclude);
	const processChildren = options.processChildren !== false;
	const skippedSubtrees = /* @__PURE__ */ new WeakSet();
	const skippedByInclude = /* @__PURE__ */ new WeakSet();
	function excludesSubtree(element) {
		if (skippedSubtrees.has(element)) return true;
		if ((element.parent ? skippedSubtrees.has(element.parent) : false) || isHidden(element) || excludeSelectors.some((selector) => selector.matches(element))) {
			skippedSubtrees.add(element);
			return true;
		}
		return false;
	}
	return createPlugin({
		excludesOverflowSubtree: excludesSubtree,
		beforeNodeProcess(event) {
			const { node } = event;
			if (node.type === 2) {
				const textNode = node;
				const parent = textNode.parent;
				if (parent && skippedSubtrees.has(parent)) return { skip: true };
				if (parent && skippedByInclude.has(parent)) textNode.excludedFromMarkdown = true;
				return;
			}
			if (node.type !== 1) return;
			const element = node;
			if (excludesSubtree(element)) return { skip: true };
			if (includeSelectors.length) {
				let currentElement = element;
				while (currentElement) {
					if (includeSelectors.some((selector) => selector.matches(currentElement))) return;
					if (!processChildren) break;
					currentElement = currentElement.parent;
				}
				skippedByInclude.add(element);
				return { skip: true };
			}
		}
	});
}
const BACKSLASH_RE = /\\/g;
const DOUBLE_QUOTE_RE = /"/g;
function frontmatterPlugin(options = {}) {
	return createPlugin(() => createFrontmatterHooks(options));
}
function createFrontmatterHooks(options) {
	const additionalFields = options.additionalFields || {};
	const metaFields = /* @__PURE__ */ new Set([
		"description",
		"keywords",
		"author",
		"date",
		"og:title",
		"og:description",
		"twitter:title",
		"twitter:description",
		...options.metaFields || []
	]);
	const frontmatter = {
		...additionalFields,
		meta: {}
	};
	let inHead = false;
	function formatValue(_name, value) {
		value = value.replace(BACKSLASH_RE, "\\\\").replace(DOUBLE_QUOTE_RE, "\\\"");
		if (value.includes("\n") || value.includes(":") || value.includes("#") || value.includes(" ")) return `"${value}"`;
		return value;
	}
	function rawValue(value) {
		const content = value.startsWith("\"") && value.endsWith("\"") ? value.slice(1, -1) : value;
		let result = "";
		for (let index = 0; index < content.length; index++) {
			const character = content[index];
			const next = content[index + 1];
			if (character === "\\" && (next === "\\" || next === "\"")) {
				result += next;
				index++;
			} else result += character;
		}
		return result;
	}
	function getStructuredData() {
		const result = {};
		if (frontmatter.title) {
			const raw = frontmatter.title;
			result.title = rawValue(raw);
		}
		for (const [k, v] of Object.entries(frontmatter.meta)) result[k] = rawValue(String(v));
		if (additionalFields) {
			for (const [k, v] of Object.entries(additionalFields)) if (typeof v === "string") result[k] = v;
		}
		return Object.keys(result).length > 0 ? result : void 0;
	}
	return createPlugin({
		onDocumentEnd() {
			if (!options.onExtract) return;
			const structured = getStructuredData();
			if (structured) options.onExtract(structured);
		},
		onNodeEnter(node) {
			if (node.excludedFromMarkdown) return;
			if (node.tagId === 1) {
				inHead = true;
				return;
			}
			if (inHead && node.type === 1 && node.tagId === 4) return;
			if (inHead && node.type === 1 && node.tagId === 5) {
				const { name, property, content } = node.attributes || {};
				const metaName = property || name;
				if (metaName && content && metaFields.has(metaName)) frontmatter.meta[metaName] = formatValue(metaName, content);
				return;
			}
		},
		onNodeExit(node, state) {
			if (node.excludedFromMarkdown) return void 0;
			if (node.type === 1 && node.tagId === 1) {
				inHead = false;
				if (state.outputFormat !== "markdown") return void 0;
				if (Object.keys(frontmatter).length > 0) {
					const frontmatterContent = generateFrontmatter();
					if (frontmatterContent) {
						const output = state;
						output.buffer.push(frontmatterContent);
						output.lastContentCache = frontmatterContent;
					}
				}
			}
		},
		processTextNode(node) {
			if (node.parent?.excludedFromMarkdown) return;
			if (!inHead) return;
			const parent = node.parent;
			if (parent && parent.tagId === 4 && node.value) {
				frontmatter.title = formatValue("title", node.value.trim());
				return {
					content: "",
					skip: true
				};
			}
		}
	});
	function generateFrontmatter() {
		if (Object.keys(frontmatter).length === 0) return "";
		const yamlLines = [];
		const entries = Object.entries(frontmatter).sort(([a], [b]) => {
			if (a === "title") return -1;
			if (b === "title") return 1;
			if (a === "description") return -1;
			if (b === "description") return 1;
			return a.localeCompare(b);
		});
		for (const [key, value] of entries) if (key === "meta" && typeof value === "object" && value && Object.keys(value).length > 0) {
			yamlLines.push("meta:");
			const metaEntries = Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([metaKey, metaValue]) => `  ${metaKey.includes(":") ? `"${metaKey}"` : metaKey}: ${metaValue}`);
			yamlLines.push(...metaEntries);
		} else if (key !== "meta" && typeof value === "string") yamlLines.push(`${key}: ${value}`);
		if (yamlLines.length === 0) return "";
		return `---\n${yamlLines.join("\n")}\n---\n\n`;
	}
}
function isolateMainPlugin() {
	return createPlugin(createIsolateMainHooks);
}
function createIsolateMainHooks() {
	let mainElement = null;
	let firstHeaderElement = null;
	let afterFooter = false;
	return createPlugin({ beforeNodeProcess(event) {
		const { node } = event;
		if (node.excludedFromMarkdown || node.parent?.excludedFromMarkdown) return;
		if (node.type === 1) {
			const element = node;
			if (!mainElement && element.tagId === 104 && element.depth <= 50) {
				mainElement = element;
				return;
			}
			if (mainElement) {
				let current = element.parent;
				let isInsideMain = element === mainElement;
				while (current && !isInsideMain) {
					if (current === mainElement) {
						isInsideMain = true;
						break;
					}
					current = current.parent;
				}
				if (!isInsideMain) return { skip: true };
				return;
			}
			if (!firstHeaderElement && element.tagId !== void 0 && element.tagId >= 7 && element.tagId <= 12) {
				let current = element.parent;
				let isInHeaderTag = false;
				while (current) {
					if (current.tagId === 105) {
						isInHeaderTag = true;
						break;
					}
					current = current.parent;
				}
				if (!isInHeaderTag) {
					firstHeaderElement = element;
					return;
				}
			}
			if (firstHeaderElement && !afterFooter && element.tagId === 47) {
				if (element.depth - firstHeaderElement.depth <= 5) {
					afterFooter = true;
					return { skip: true };
				}
			}
			if (!firstHeaderElement) {
				if (element.tagId === 1) return;
				let current = element.parent;
				while (current) {
					if (current.tagId === 1) return;
					current = current.parent;
				}
				return { skip: true };
			}
			if (afterFooter) return { skip: true };
		}
		if (node.type === 2) {
			if (mainElement) {
				let current = node.parent;
				let isInsideMain = false;
				while (current) {
					if (current === mainElement) {
						isInsideMain = true;
						break;
					}
					current = current.parent;
				}
				if (!isInsideMain) return { skip: true };
				return;
			}
			if (!firstHeaderElement || afterFooter) {
				let current = node.parent;
				while (current) {
					if (current.tagId === 1) return;
					current = current.parent;
				}
				return { skip: true };
			}
		}
	} });
}
const UNSET = -1;
function isClassSeparator(code) {
	return code === 32 || code >= 9 && code <= 13 || code === 133 || code === 160 || code === 5760 || code >= 8192 && code <= 8202 || code === 8232 || code === 8233 || code === 8239 || code === 8287 || code === 12288;
}
function breakpointOf(cls) {
	const c = cls.charCodeAt(0);
	if (c === 115 && cls.startsWith("sm:")) return 1;
	if (c === 109 && cls.startsWith("md:")) return 2;
	if (c === 108 && cls.startsWith("lg:")) return 3;
	if (c === 120 && cls.startsWith("xl:")) return 4;
	if (c === 50 && cls.startsWith("2xl:")) return 5;
	return 0;
}
const BREAKPOINT_PREFIX_LENGTH = [
	0,
	3,
	3,
	3,
	3,
	4
];
function supersede(current, breakpoint, enabled) {
	return current === UNSET || breakpoint >= current >> 1 ? breakpoint << 1 | (enabled ? 1 : 0) : current;
}
function processTailwindClasses(classAttr) {
	let weight = UNSET;
	let emphasis = UNSET;
	let decoration = UNSET;
	let displayHidden = UNSET;
	let positionHidden = UNSET;
	const length = classAttr.length;
	let index = 0;
	while (index < length) {
		while (index < length && isClassSeparator(classAttr.charCodeAt(index))) index++;
		if (index >= length) break;
		const start = index;
		while (index < length && !isClassSeparator(classAttr.charCodeAt(index))) index++;
		const cls = classAttr.slice(start, index);
		const breakpoint = breakpointOf(cls);
		const base = breakpoint ? cls.slice(BREAKPOINT_PREFIX_LENGTH[breakpoint]) : cls;
		switch (base) {
			case "italic":
				emphasis = supersede(emphasis, breakpoint, true);
				break;
			case "not-italic":
				emphasis = supersede(emphasis, breakpoint, false);
				break;
			case "font-bold":
			case "font-semibold":
			case "font-black":
			case "font-extrabold":
			case "font-medium":
			case "bold":
				weight = supersede(weight, breakpoint, true);
				break;
			case "line-through":
				decoration = supersede(decoration, breakpoint, true);
				break;
			case "no-underline":
			case "underline":
				decoration = supersede(decoration, breakpoint, false);
				break;
			case "hidden":
				displayHidden = supersede(displayHidden, breakpoint, true);
				break;
			case "block":
			case "flex":
			case "inline":
				displayHidden = supersede(displayHidden, breakpoint, false);
				break;
			case "absolute":
			case "fixed":
			case "sticky":
				positionHidden = supersede(positionHidden, breakpoint, true);
				break;
			case "static":
			case "relative":
				positionHidden = supersede(positionHidden, breakpoint, false);
				break;
			default: if (base.includes("font-")) weight = supersede(weight, breakpoint, false);
			else if (base.includes("invisible")) displayHidden = supersede(displayHidden, breakpoint, true);
		}
	}
	let prefix = "";
	let suffix = "";
	if (weight !== UNSET && weight & 1) {
		prefix += "**";
		suffix += "**";
	}
	if (emphasis !== UNSET && emphasis & 1) {
		prefix += "*";
		suffix = `*${suffix}`;
	}
	if (decoration !== UNSET && decoration & 1) {
		prefix += "~~";
		suffix = `~~${suffix}`;
	}
	const hidden = displayHidden !== UNSET && (displayHidden & 1) === 1 || positionHidden !== UNSET && (positionHidden & 1) === 1;
	return {
		prefix,
		suffix,
		hidden
	};
}
function tailwindPlugin() {
	return createPlugin({
		excludesOverflowSubtree(node) {
			if (node.parent?.context?.tailwind?.hidden) return true;
			const classAttr = node.attributes?.class;
			return classAttr ? processTailwindClasses(classAttr).hidden : false;
		},
		processAttributes(node) {
			const parentHidden = node.parent?.context?.tailwind?.hidden;
			const classAttr = node.attributes?.class;
			if (!classAttr && !parentHidden) return;
			let prefix = "";
			let suffix = "";
			let hidden = false;
			if (classAttr) {
				const result = processTailwindClasses(classAttr);
				prefix = result.prefix;
				suffix = result.suffix;
				hidden = result.hidden;
			}
			node.context = node.context || {};
			node.context.tailwind = {
				prefix,
				suffix,
				hidden: hidden || !!parentHidden
			};
		},
		processTextNode(node, state) {
			const parentNode = node.parent;
			if (!parentNode || parentNode.type !== 1) return;
			const tailwindData = parentNode.context?.tailwind;
			if (tailwindData?.hidden) return {
				content: "",
				skip: true
			};
			const formatsText = state.outputFormat === "markdown" && !state.codeText;
			const prefix = formatsText ? tailwindData?.prefix || "" : "";
			const suffix = formatsText ? tailwindData?.suffix || "" : "";
			if (prefix || suffix) node.generatedMarkdown = {
				prefix,
				suffix
			};
		},
		beforeNodeProcess({ node }) {
			if (node.type === 1) {
				if (node.context?.tailwind?.hidden) return { skip: true };
			}
		}
	});
}
export { filterPlugin, frontmatterPlugin, isolateMainPlugin, parseSelector, tailwindPlugin };
