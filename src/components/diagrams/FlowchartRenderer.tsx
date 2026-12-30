import { useEffect, useMemo, useRef } from 'react';
import type { RendererHandle, RendererProps } from '../../utils/diagrams/registry';
import { getDiagramTheme } from './shared/theme';
import { flowchartToSvg } from '../../utils/diagrams/convenience';
import { svgStringToElement } from '../../utils/diagrams/svgBuilders';

// The SVG shown on screen is the one that gets exported.

type FlowchartRendererProps = RendererProps<'flowchart'>;

export default function FlowchartRenderer({ ir, dark = false, look, accent, highlight, handleRef }: FlowchartRendererProps) {
  const theme = getDiagramTheme(dark, look);
  const containerRef = useRef<HTMLDivElement>(null);

  const svg = useMemo(() => flowchartToSvg(ir, { dark, look, accent, highlight }), [ir, dark, look, accent, highlight]);

  useEffect(() => {
    if (!handleRef) return;
    const handle: RendererHandle = {
      getSvgElement: () => svgStringToElement(svg),
    };
    handleRef.current = handle;
    return () => {
      if (handleRef.current === handle) handleRef.current = null;
    };
  }, [handleRef, svg]);

  return (
    <div
      ref={containerRef}
      className="flowchart-renderer"
      style={{ width: '100%', background: theme.canvasBg, borderRadius: 12, padding: 12, overflow: 'auto' }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
