/** Minimal shape of an Accessibility.getFullAXTree node we care about. */
interface AxNode {
  nodeId?: string;
  parentId?: string;
  childIds?: string[];
  backendDOMNodeId?: number;
  role?: { value?: string };
  name?: { value?: string };
  value?: { value?: unknown };
  properties?: Array<{ name: string; value?: { value?: unknown } }>;
  ignored?: boolean;
}

export interface AxTree {
  nodes: AxNode[];
}

export interface CompactSnapshot {
  /** ref string -> backendDOMNodeId */
  refs: Map<string, number>;
  /** Human-readable outline: nested [refN] role "name" state lines. */
  outline: string;
}

const MAX_VALUE = 200;

/** Layout and text wrappers that say nothing unless they have a name or take focus. */
const WRAPPERS = new Set([
  'generic', 'none', 'presentation', 'unknown', 'paragraph', 'LabelText', 'Section',
  'strong', 'emphasis', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell',
]);

/** Pieces of a text run; the StaticText above them already has the words. */
const TEXT_PARTS = new Set(['InlineTextBox', 'LineBreak', 'ListMarker']);

/** Roles named by their own content, so text inside that is part of the name is a repeat. */
const NAMED_BY_CONTENT = new Set([
  'button', 'link', 'heading', 'checkbox', 'radio', 'switch', 'tab', 'option', 'treeitem', 'tooltip',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'cell', 'gridcell', 'columnheader', 'rowheader',
  'DisclosureTriangle', 'LabelText', 'MenuListOption',
]);

function stateOf(node: AxNode, name: string): string[] {
  const props = new Map((node.properties ?? []).map((p) => [p.name, p.value?.value]));
  const out: string[] = [];
  const tri = (key: string, on: string, off: string): void => {
    if (!props.has(key)) return;
    const v = String(props.get(key));
    out.push(v === 'mixed' ? 'mixed' : v === 'true' ? on : off);
  };
  const value = node.value?.value;
  if (value !== undefined && value !== null && String(value) !== '' && String(value) !== name) {
    const text = String(value);
    out.push(`value=${JSON.stringify(text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE)}…` : text)}`);
  }
  if (node.role?.value === 'heading' && props.has('level')) out.push(`level=${String(props.get('level'))}`);
  tri('checked', 'checked', 'unchecked');
  tri('pressed', 'pressed', 'unpressed');
  tri('expanded', 'expanded', 'collapsed');
  for (const flag of ['selected', 'disabled', 'required', 'readonly', 'focused']) {
    if (props.get(flag) === true) out.push(flag);
  }
  const invalid = props.get('invalid');
  if (invalid !== undefined && String(invalid) !== 'false') out.push('invalid');
  return out;
}

/**
 * Compacts an AX tree to a nested ref list. Nodes that carry no information
 * (ignored, unnamed wrappers, text repeating its control's name or value) are
 * dropped and their children take their place. Refs are sequential: ref1, ref2, ...
 */
export function compactAxTree(tree: AxTree): CompactSnapshot {
  const nodes = tree.nodes ?? [];
  const byId = new Map(nodes.flatMap((node) => (node.nodeId !== undefined ? [[node.nodeId, node] as const] : [])));
  const refs = new Map<string, number>();
  const lines: string[] = [];
  const seen = new Set<AxNode>();

  const visit = (node: AxNode, depth: number, owner: AxNode | null): void => {
    if (seen.has(node)) return;
    seen.add(node);
    const role = node.role?.value ?? 'unknown';
    if (TEXT_PARTS.has(role)) return;
    const name = (node.name?.value ?? '').trim();
    const isText = role === 'StaticText';

    let keep = !node.ignored && typeof node.backendDOMNodeId === 'number';
    if (keep && isText) {
      const repeats = owner !== null && (
        (NAMED_BY_CONTENT.has(owner.role?.value ?? '') && (owner.name?.value ?? '').includes(name)) ||
        String(owner.value?.value ?? '').includes(name)
      );
      keep = name !== '' && !repeats;
    } else if (keep && name === '' && WRAPPERS.has(role)) {
      keep = (node.properties ?? []).some((p) => p.name === 'focusable' && p.value?.value === true);
    }

    if (keep) {
      const ref = `ref${refs.size + 1}`;
      refs.set(ref, node.backendDOMNodeId as number);
      lines.push(
        '  '.repeat(depth) +
          [`[${ref}]`, isText ? 'text' : role, ...(name ? [JSON.stringify(name)] : []), ...stateOf(node, name)].join(' '),
      );
    }
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) visit(child, keep ? depth + 1 : depth, keep ? node : owner);
    }
  };

  for (const node of nodes) if (node.parentId === undefined || !byId.has(node.parentId)) visit(node, 0, null);
  // Nodes their parent does not list still deserve a ref.
  for (const node of nodes) visit(node, 0, null);
  return { refs, outline: lines.join('\n') };
}
