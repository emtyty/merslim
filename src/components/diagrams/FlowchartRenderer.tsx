import { useEffect, useMemo, useRef } from 'react';
import { layoutFlowchart } from '../../utils/diagrams/layout/dagreLayout';
import type { RendererProps, RendererHandle } from '../../utils/diagrams/registry';
import { getDiagramTheme } from './shared/theme';
import { buildFlowchartSvg, svgStringToElement } from '../../utils/diagrams/svgBuilders';

// SVG-first rendering. The same builder produces both the on-screen view
// and the SVG/PNG download — guaranteed WYSIWYG by construction. Drops
// the ReactFlow runtime for flowcharts; dagre is still used for layout.

type FlowchartRendererProps = RendererProps<'flowchart'>;

export default function FlowchartRenderer({ ir, dark = false, handleRef }: FlowchartRendererProps) {
  const theme = getDiagramTheme(dark);
  const containerRef = useRef<HTMLDivElement>(null);

  const svg = useMemo(() => {
    const layout = layoutFlowchart(ir);
    return buildFlowchartSvg(ir, layout.nodePositions, { dark });
  }, [ir, dark]);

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
