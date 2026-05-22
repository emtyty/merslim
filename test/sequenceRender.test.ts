// Verify SequenceRenderer renders <br/> as multi-line tspans (not literal text).
// Uses renderToStaticMarkup so we don't need a full DOM or interactive React
// runtime — just check the produced SVG string. Lives outside renderers.test.ts
// because we exercise actual rendering, not just module loading.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import SequenceRenderer from '../src/components/diagrams/SequenceRenderer';
import type { SequenceIR } from '../src/utils/diagrams/types';

describe('SequenceRenderer <br/> handling', () => {
  it('splits message and note labels on <br/> into separate tspans', () => {
    const ir: SequenceIR = {
      type: 'sequence',
      participants: [
        { id: 'A', label: 'Client<br/>app' },
        { id: 'B', label: 'Server' },
      ],
      steps: [
        { kind: 'message', from: 'A', to: 'B', arrow: 'solid', label: 'request<br/>payload' },
        { kind: 'note', side: 'over', participants: ['A', 'B'], text: 'note line one<br/>note line two' },
      ],
    };
    const html = renderToStaticMarkup(createElement(SequenceRenderer, { ir }));
    expect(html).not.toMatch(/&lt;br/i);
    // Each segment must appear in the markup.
    for (const seg of ['Client', 'app', 'request', 'payload', 'note line one', 'note line two']) {
      expect(html).toContain(seg);
    }
    // And second-line content must come from a dy-shifted tspan.
    expect(html).toMatch(/<tspan[^>]*dy="\d+"[^>]*>app<\/tspan>/);
    expect(html).toMatch(/<tspan[^>]*dy="\d+"[^>]*>payload<\/tspan>/);
    expect(html).toMatch(/<tspan[^>]*dy="\d+"[^>]*>note line two<\/tspan>/);
  });
});
