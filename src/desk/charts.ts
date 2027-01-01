import type { Span } from "lovely-mermaid";
import { render } from "lovely-mermaid";
import { filterDiagram } from "../shep/diagram.ts";

// An overwritten label can still be a substring of another, or appear once
// on two edges. Account for one whole span per label. Keep aliases with the
// arrows and, for syntax we don't recognise, keep the statements as written.
function transitions(source: string, spans: Array<Span>) {
  const lines = source
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("%%"));
  if (!/^stateDiagram(?:-v2)?$/i.test(lines[0] ?? "")) {
    return lines;
  }
  const body = lines.slice(1).filter((s) => !/^direction (TB|LR|RL|BT)$/i.test(s));
  const labels = spans.flatMap((s) => (s.role === "edgeLabel" ? [s.text.trim()] : []));
  const nodes = new Set(spans.flatMap((s) => (s.role === "text" ? [s.text.trim()] : [])));
  nodes.add("[*]");
  for (const line of body) {
    const arrow = /^([\w.-]+|\[\*\])\s*-->\s*([\w.-]+|\[\*\])(?:\s*:\s*(.+))?$/.exec(line);
    if (!arrow || !nodes.has(arrow[1] ?? "") || !nodes.has(arrow[2] ?? "")) {
      return body;
    }
    if (arrow[3]) {
      const index = labels.indexOf(arrow[3]);
      if (index < 0) {
        return body;
      }
      labels.splice(index, 1);
    }
  }
  return undefined;
}

function chart(source: string, ordinal: number) {
  // Layout runs synchronously inside the desk's five-second read.
  if (ordinal > 4 || source.length > 4096 || source.split(/[;\n]/).length > 64) {
    return { source };
  }
  try {
    const art = render(source);
    if (!art || art.warnings.length || art.width > 240 || art.styled.length > 160) {
      return { source };
    }
    // GPUI rounds each span's width separately, so split rows drift out of alignment.
    const rows = art.plain.map((text, i) => {
      const spans = art.styled[i] ?? [];
      const label = spans.find((s) => s.role === "text" || s.role === "edgeLabel");
      return { text, role: label?.role ?? spans.find((s) => s.role !== "none")?.role };
    });
    return { source, width: art.width, art: rows, transitions: transitions(source, art.styled.flat()) };
  } catch {
    return { source };
  }
}

export function jobBlocks(text: string | null) {
  const blocks: Array<string | ReturnType<typeof chart>> = [];
  let start = 0;
  let count = 0;
  let open: RegExpExecArray | undefined;
  const section = text ?? "";
  for (const fence of section.matchAll(/^[ \t]*(`{3,}|~{3,})(.*)$/gm)) {
    if (!open) {
      if (fence[1]?.startsWith("`") && fence[2]?.includes("`")) {
        continue;
      }
      open = fence;
      continue;
    }
    if (fence[2]?.trim() || !fence[1]?.startsWith(open[1] ?? "")) {
      continue;
    }
    if (open[1]?.startsWith("`") && open[2]?.trim().toLowerCase() === "mermaid") {
      if (start < open.index) {
        blocks.push(section.slice(start, open.index));
      }
      const raw = section.slice(open.index + open[0].length, fence.index).replaceAll(/^\r?\n|\r?\n$/g, "");
      blocks.push(chart(filterDiagram(raw), ++count));
      start = fence.index + fence[0].length;
    }
    open = undefined;
  }
  if (count && start < section.length) {
    blocks.push(section.slice(start));
  }
  return count ? blocks : undefined;
}
