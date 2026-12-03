import { describe, it, expect, beforeEach } from 'vitest';
import { domTools } from '../src/tools/dom.js';
import { compactAxTree } from '../src/snapshot.js';
import { createContext, type ToolContext } from '../src/context.js';
import { FakeClient } from './helpers/fake-client.js';
import { Method } from '@browpilot/shared';

function tool(name: string) {
  const t = domTools.find((d) => d.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
}

const SAMPLE_AX = {
  nodes: [
    {
      nodeId: '1',
      backendDOMNodeId: 100,
      role: { value: 'button' },
      name: { value: 'Submit' },
      ignored: false,
    },
    {
      nodeId: '2',
      backendDOMNodeId: 200,
      role: { value: 'textbox' },
      name: { value: 'Email' },
      ignored: false,
    },
    {
      nodeId: '3',
      backendDOMNodeId: 300,
      role: { value: 'generic' },
      name: { value: '' },
      ignored: true, // ignored nodes are dropped
    },
  ],
};

describe('compactAxTree', () => {
  it('assigns sequential refs to non-ignored named nodes and maps ref -> backendDOMNodeId', () => {
    const { refs, outline } = compactAxTree(SAMPLE_AX);
    expect([...refs.entries()]).toEqual([
      ['ref1', 100],
      ['ref2', 200],
    ]);
    expect(outline).toContain('[ref1] button "Submit"');
    expect(outline).toContain('[ref2] textbox "Email"');
    expect(outline).not.toContain('generic');
  });

  /** Nested AX nodes in the wire shape (flat list linked by ids). */
  type Spec = { role: string; name?: string; value?: unknown; props?: Record<string, unknown>; ignored?: boolean; kids?: Spec[] };
  function axTree(spec: Spec) {
    const nodes: Array<Record<string, unknown>> = [];
    const add = (s: Spec, parentId?: string): string => {
      const nodeId = String(nodes.length + 1);
      const node: Record<string, unknown> = {
        nodeId, parentId, backendDOMNodeId: 1000 + nodes.length, role: { value: s.role }, name: { value: s.name ?? '' },
        ignored: s.ignored ?? false,
        ...(s.value !== undefined ? { value: { value: s.value } } : {}),
        properties: Object.entries(s.props ?? {}).map(([name, value]) => ({ name, value: { value } })),
      };
      nodes.push(node);
      node.childIds = (s.kids ?? []).map((k) => add(k, nodeId));
      return nodeId;
    };
    add(spec);
    return { nodes } as Parameters<typeof compactAxTree>[0];
  }
  const outlineOf = (spec: Spec) => compactAxTree(axTree(spec)).outline;

  it('nests elements, lifts children out of dropped wrappers and keeps refs sequential', () => {
    const { refs, outline } = compactAxTree(axTree({ role: 'RootWebArea', name: 'Settings', kids: [
      { role: 'generic', kids: [{ role: 'none', ignored: true, kids: [
        { role: 'list', kids: [
          { role: 'listitem', kids: [{ role: 'button', name: 'Save', kids: [{ role: 'StaticText', name: 'Save', kids: [{ role: 'InlineTextBox', name: 'Save' }] }] }] },
        ] },
      ] }] },
      { role: 'paragraph', kids: [{ role: 'StaticText', name: 'Hello' }, { role: 'StaticText', name: '  ' }] },
    ] }));
    expect(outline).toBe([
      '[ref1] RootWebArea "Settings"',
      '  [ref2] list',
      '    [ref3] listitem',
      '      [ref4] button "Save"',
      '  [ref5] text "Hello"',
    ].join('\n'));
    expect([...refs.keys()]).toEqual(['ref1', 'ref2', 'ref3', 'ref4', 'ref5']);
    expect(refs.get('ref4')).toBe(1005);
  });

  it('shows state and value', () => {
    expect(outlineOf({ role: 'switch', name: 'Wifi', props: { checked: 'true', focusable: true } })).toBe('[ref1] switch "Wifi" checked');
    expect(outlineOf({ role: 'checkbox', name: 'All', props: { checked: 'mixed' } })).toBe('[ref1] checkbox "All" mixed');
    expect(outlineOf({ role: 'switch', name: 'Off', props: { checked: 'false', disabled: true } })).toBe('[ref1] switch "Off" unchecked disabled');
    expect(outlineOf({ role: 'button', name: 'Menu', props: { expanded: false, pressed: 'true' } })).toBe('[ref1] button "Menu" pressed collapsed');
    expect(outlineOf({ role: 'heading', name: 'Title', props: { level: 2 } })).toBe('[ref1] heading "Title" level=2');
    expect(outlineOf({ role: 'textbox', name: 'Email', value: 'a@b.c', props: { required: true, invalid: 'true', focused: true }, kids: [
      { role: 'generic', kids: [{ role: 'StaticText', name: 'a@b.c' }] },
    ] })).toBe('[ref1] textbox "Email" value="a@b.c" required focused invalid');
    expect(outlineOf({ role: 'textbox', name: 'Long', value: 'x'.repeat(500) })).toContain(`value="${'x'.repeat(200)}…"`);
  });

  it('keeps text that is not part of the name, and focusable unnamed wrappers', () => {
    expect(outlineOf({ role: 'button', name: 'Close dialog', kids: [{ role: 'StaticText', name: '×' }] })).toBe('[ref1] button "Close dialog"\n  [ref2] text "×"');
    // A dialog is named by a label, not by its content: the body text is not a repeat.
    expect(outlineOf({ role: 'dialog', name: 'Delete file', kids: [{ role: 'StaticText', name: 'file' }] })).toContain('text "file"');
    expect(outlineOf({ role: 'generic', props: { focusable: true }, kids: [{ role: 'StaticText', name: 'Card' }] })).toBe('[ref1] generic\n  [ref2] text "Card"');
  });

  it('survives cycles and nodes missing from their parent', () => {
    const { refs } = compactAxTree({ nodes: [
      { nodeId: '1', childIds: ['2'], backendDOMNodeId: 1, role: { value: 'main' } },
      { nodeId: '2', parentId: '1', childIds: ['1'], backendDOMNodeId: 2, role: { value: 'button' }, name: { value: 'A' } },
      { nodeId: '3', parentId: '1', backendDOMNodeId: 3, role: { value: 'button' }, name: { value: 'B' } },
      { nodeId: '4', parentId: '99', backendDOMNodeId: 4, role: { value: 'button' }, name: { value: 'C' } },
    ] });
    expect([...refs.values()].sort()).toEqual([1, 2, 3, 4]);
  });
});

describe('dom tools', () => {
  let client: FakeClient;
  let ctx: ToolContext;
  beforeEach(() => {
    client = new FakeClient();
    ctx = createContext(client);
  });

  it('browser_snapshot attaches, calls Accessibility.getFullAXTree, and fills ctx.refs', async () => {
    client.onCdp('Accessibility.getFullAXTree', SAMPLE_AX);
    const res = await tool('browser_snapshot').handler({ tabId: 5 }, ctx);
    expect(client.calls[0]).toMatchObject({ method: Method.ATTACH, params: { tabId: 5 } });
    expect(client.cdpCalls()[0]!.method).toBe('Accessibility.getFullAXTree');
    expect(ctx.refs.get('ref1')).toBe(100);
    expect(res.content[0]).toMatchObject({ type: 'text' });
  });

  /** Fake page: ref nodes resolve to handles; page functions answer by what they are. */
  function fakePage(opts: {
    info?: Record<string, unknown>;
    focus?: Array<Record<string, unknown>>;
    hit?: number;
    blocker?: string | null;
  } = {}) {
    const info = { kind: 'text', tag: 'input', type: 'text', multiline: false, readOnly: false, disabled: false, checked: false, ...opts.info };
    const focus = [...(opts.focus ?? [{ focused: true, editable: true, readOnly: false, value: '' }])];
    client.onCdp('DOM.resolveNode', (p: Record<string, unknown>) => ({ object: { objectId: `obj-${p.backendNodeId}` } }));
    client.onCdp('DOM.getContentQuads', { quads: [[10, 20, 110, 20, 110, 60, 10, 60]] });
    client.onCdp('DOM.getNodeForLocation', { backendNodeId: opts.hit ?? 100 });
    client.onCdp('Runtime.callFunctionOn', (p: Record<string, unknown>) => {
      const fn = String(p.functionDeclaration);
      if (fn.includes('scrollIntoView')) return { result: { objectId: 'target' } };
      if (fn.includes("kind = 'other'")) return { result: { value: info } };
      if (fn.includes('activeElement')) return { result: { value: focus.length > 1 ? focus.shift() : focus[0] } };
      if (fn.includes('owners')) return { result: { value: opts.blocker ?? null } };
      if (fn.includes('sel.options')) return { result: { value: 'Shanghai (value "sh")' } };
      return { result: {} };
    });
  }

  it('browser_click_ref scrolls into view, hit-tests, and clicks the content-quad center', async () => {
    ctx.refs.set('ref1', 100);
    fakePage();
    const res = await tool('browser_click_ref').handler({ ref: 'ref1', tabId: 5 }, ctx);
    expect(res.isError).toBeFalsy();
    const cdp = client.cdpCalls();
    expect(cdp.find((c) => c.method === 'DOM.resolveNode')?.params).toMatchObject({ backendNodeId: 100 });
    expect(cdp.some((c) => c.method === 'Runtime.callFunctionOn' && /scrollIntoView/.test(String(c.params?.functionDeclaration)))).toBe(true);
    expect(cdp.find((c) => c.method === 'DOM.getNodeForLocation')?.params).toMatchObject({ x: 60, y: 40 });
    const mouse = cdp.filter((c) => c.method === 'Input.dispatchMouseEvent');
    expect(mouse.map((c) => c.params?.type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased']);
    expect(mouse[1]?.params).toMatchObject({ x: 60, y: 40, button: 'left' });
  });

  it('browser_click_ref hit-tests in document coordinates on a scrolled page but clicks in viewport ones', async () => {
    ctx.refs.set('ref1', 100);
    fakePage();
    client.onCdp('Page.getLayoutMetrics', { cssLayoutViewport: { pageX: 0, pageY: 484 } });
    await tool('browser_click_ref').handler({ ref: 'ref1', tabId: 5 }, ctx);
    const cdp = client.cdpCalls();
    expect(cdp.find((c) => c.method === 'DOM.getNodeForLocation')?.params).toMatchObject({ x: 60, y: 524 });
    expect(cdp.find((c) => c.params?.type === 'mousePressed')?.params).toMatchObject({ x: 60, y: 40 });
  });

  it('browser_click_ref refuses to click through an overlay unless forced', async () => {
    ctx.refs.set('ref1', 100);
    fakePage({ hit: 999, blocker: '<div.modal-mask>' });
    const res = await tool('browser_click_ref').handler({ ref: 'ref1', tabId: 5 }, ctx);
    expect(res.isError).toBe(true);
    expect((res.content[0] as { text: string }).text).toMatch(/covered by <div\.modal-mask>/);
    expect(client.cdpCalls().some((c) => c.method === 'Input.dispatchMouseEvent')).toBe(false);

    const forced = await tool('browser_click_ref').handler({ ref: 'ref1', force: true, tabId: 5 }, ctx);
    expect(forced.isError).toBeFalsy();
    expect(client.cdpCalls().some((c) => c.params?.type === 'mousePressed')).toBe(true);
  }, 10_000);

  it('browser_click_ref holds modifiers around the click', async () => {
    ctx.refs.set('ref1', 100);
    fakePage();
    await tool('browser_click_ref').handler({ ref: 'ref1', modifiers: ['Control'], tabId: 5 }, ctx);
    const input = client.cdpCalls().filter((c) => c.method.startsWith('Input.'));
    expect(input.map((c) => `${c.params?.type}`)).toEqual(['rawKeyDown', 'mouseMoved', 'mousePressed', 'mouseReleased', 'keyUp']);
    expect(input[2]?.params).toMatchObject({ modifiers: 2 });
  });

  it('browser_click_ref errors with a stale-ref message when ref is unknown', async () => {
    const res = await tool('browser_click_ref').handler({ ref: 'refZ', tabId: 5 }, ctx);
    expect(res.isError).toBe(true);
    expect(res.content[0]).toMatchObject({ type: 'text' });
    expect((res.content[0] as { text: string }).text).toMatch(/stale|unknown ref/i);
  });

  it('browser_fill clicks in, selects all + Backspace when non-empty, then types key by key', async () => {
    ctx.refs.set('ref2', 200);
    fakePage({
      hit: 200,
      focus: [
        { focused: true, editable: true, readOnly: false, value: 'old' },
        { focused: true, editable: true, readOnly: false, value: 'a@b' },
      ],
    });
    const res = await tool('browser_fill').handler({ ref: 'ref2', value: 'a@b', tabId: 5 }, ctx);
    expect(res.isError).toBeFalsy();
    expect((res.content[0] as { text: string }).text).toBe('filled ref2');
    const input = client.cdpCalls().filter((c) => c.method.startsWith('Input.'));
    expect(input.slice(0, 3).map((c) => c.params?.type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased']);
    const keys = input.filter((c) => c.method === 'Input.dispatchKeyEvent').map((c) => `${c.params?.type}:${c.params?.key}`);
    expect(keys).toEqual([
      'rawKeyDown:Control', 'rawKeyDown:a', 'keyUp:a', 'keyUp:Control',
      'rawKeyDown:Backspace', 'keyUp:Backspace',
      'keyDown:a', 'keyUp:a', 'rawKeyDown:Shift', 'keyDown:@', 'keyUp:@', 'keyUp:Shift', 'keyDown:b', 'keyUp:b',
    ]);
    expect(input.find((c) => c.params?.key === 'a' && c.params?.modifiers === 2)?.params?.commands).toEqual(['selectAll']);
  });

  it('browser_fill skips clearing an empty field and reports a reformatted value', async () => {
    ctx.refs.set('ref2', 200);
    fakePage({
      hit: 200,
      focus: [
        { focused: true, editable: true, readOnly: false, value: '' },
        { focused: true, editable: true, readOnly: false, value: '123-4' },
      ],
    });
    const res = await tool('browser_fill').handler({ ref: 'ref2', value: '1234', tabId: 5 }, ctx);
    expect(client.cdpCalls().some((c) => c.params?.key === 'Backspace')).toBe(false);
    expect((res.content[0] as { text: string }).text).toMatch(/now shows "123-4"/);
  });

  it('browser_fill refuses read-only inputs without typing', async () => {
    ctx.refs.set('ref2', 200);
    fakePage({ hit: 200, focus: [{ focused: true, editable: true, readOnly: true, value: '' }] });
    const res = await tool('browser_fill').handler({ ref: 'ref2', value: 'x', tabId: 5 }, ctx);
    expect(res.isError).toBe(true);
    expect(client.cdpCalls().some((c) => c.method === 'Input.dispatchKeyEvent')).toBe(false);
  });

  it('browser_fill picks an option of a native select without key events', async () => {
    ctx.refs.set('ref3', 300);
    fakePage({ info: { kind: 'select', tag: 'select' } });
    const res = await tool('browser_fill').handler({ ref: 'ref3', value: 'Shanghai', tabId: 5 }, ctx);
    expect((res.content[0] as { text: string }).text).toBe('selected Shanghai (value "sh") in ref3');
    const call = client.cdpCalls().find((c) => /sel\.options/.test(String(c.params?.functionDeclaration)));
    expect(call?.params?.arguments).toEqual([{ value: 'Shanghai' }]);
  });

  it('browser_fill clicks a checkbox only when its state differs', async () => {
    ctx.refs.set('ref4', 400);
    fakePage({ info: { kind: 'toggle', tag: 'input', type: 'checkbox', checked: true } });
    const res = await tool('browser_fill').handler({ ref: 'ref4', value: 'true', tabId: 5 }, ctx);
    expect((res.content[0] as { text: string }).text).toBe('ref4 is checked');
    expect(client.cdpCalls().some((c) => c.method === 'Input.dispatchMouseEvent')).toBe(false);
  });

  it('browser_query runs Runtime.evaluate with a querySelector expression', async () => {
    client.onCdp('Runtime.evaluate', { result: { value: '["#main"]' } });
    await tool('browser_query').handler({ selector: '#main', tabId: 5 }, ctx);
    const ev = client.cdpCalls()[0]!;
    expect(ev.method).toBe('Runtime.evaluate');
    expect(String(ev.params?.expression)).toContain('#main');
    expect(ev.params).toMatchObject({ returnByValue: true });
  });

  it('browser_get_text evaluates innerText for a selector (or body when omitted)', async () => {
    client.onCdp('Runtime.evaluate', { result: { value: 'hello' } });
    await tool('browser_get_text').handler({ tabId: 5 }, ctx);
    const ev = client.cdpCalls()[0]!;
    expect(String(ev.params?.expression)).toContain('innerText');
  });

  it('browser_eval runs the raw expression and warns in its description', async () => {
    client.onCdp('Runtime.evaluate', { result: { value: 42 } });
    const t = tool('browser_eval');
    expect(t.description.toLowerCase()).toContain('arbitrary');
    const res = await t.handler({ expression: '40 + 2', tabId: 5 }, ctx);
    const ev = client.cdpCalls()[0]!;
    // awaitPromise is required so async expressions resolve instead of returning a bare Promise ({}).
    expect(ev.params).toMatchObject({ expression: '40 + 2', returnByValue: true, awaitPromise: true });
    expect((res.content[0] as { text: string }).text).toBe('42');
  });

  it('browser_eval surfaces a thrown/rejected expression as an error instead of null', async () => {
    client.onCdp('Runtime.evaluate', {
      result: { value: undefined },
      exceptionDetails: { exception: { description: 'ReferenceError: nope is not defined' } },
    });
    const res = await tool('browser_eval').handler({ expression: 'nope', tabId: 5 }, ctx);
    expect(res.isError).toBe(true);
    expect((res.content[0] as { text: string }).text).toMatch(/ReferenceError: nope/);
  });
});
