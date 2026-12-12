/** Minimal Atlassian Document Format builders for Jira descriptions and comments. */

export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  content?: AdfNode[];
}

export interface AdfDoc {
  type: 'doc';
  version: 1;
  content: AdfNode[];
}

export const text = (value: string, strong = false): AdfNode => (strong ? { type: 'text', text: value, marks: [{ type: 'strong' }] } : { type: 'text', text: value });
export const paragraph = (...content: AdfNode[]): AdfNode => ({ type: 'paragraph', content: content.filter((node) => (node.text ?? 'x').length > 0) });
export const bulletList = (items: AdfNode[][]): AdfNode => ({
  type: 'bulletList',
  content: items.map((item) => ({ type: 'listItem', content: [paragraph(...item)] })),
});
export const doc = (...content: AdfNode[]): AdfDoc => ({ type: 'doc', version: 1, content });

/** Plain text (blank lines separate paragraphs) as an ADF document. */
export function textDoc(value: string): AdfDoc {
  const blocks = String(value ?? '')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
  return doc(...(blocks.length ? blocks : ['']).map((block) => paragraph(text(block || ' '))));
}
