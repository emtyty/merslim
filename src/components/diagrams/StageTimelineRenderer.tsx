import { useEffect, useMemo, useRef } from 'react';
import type { RendererHandle, RendererProps } from '../../utils/diagrams/registry';
import { getDiagramTheme } from './shared/theme';
import { svgStringToElement } from '../../utils/diagrams/svgBuilders';
import { buildStageTimelineSvg } from '../../utils/diagrams/stageTimeline';

type StageTimelineRendererProps = RendererProps<'stagetimeline'>;

export default function StageTimelineRenderer({ ir, dark = false, look, accent, highlight, handleRef }: StageTimelineRendererProps) {
  const theme = getDiagramTheme(dark, look);
  const containerRef = useRef<HTMLDivElement>(null);

  const svg = useMemo(() => buildStageTimelineSvg(ir, { dark, look, accent, highlight }), [ir, dark, look, accent, highlight]);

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
      className="stagetimeline-renderer"
      style={{ width: '100%', background: theme.canvasBg, borderRadius: 12, padding: 12, overflow: 'auto' }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
