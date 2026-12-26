import {
  useEffect,
  useMemo,
  useState,
  lazy,
  Suspense,
  type LazyExoticComponent,
  type ComponentType,
  type RefObject,
} from 'react';
import { parseToIR } from '../../utils/diagrams/parser';
import {
  getRenderer,
  type RendererHandle,
  type RendererProps,
} from '../../utils/diagrams/registry';
import type { DiagramIR, DiagramLook, DiagramType, ParseResult } from '../../utils/diagrams/types';

// Cache lazy-loaded renderer components by diagram type so React.lazy is
// invoked exactly once per type, not every render.
const LAZY_RENDERERS = new Map<DiagramType, LazyExoticComponent<ComponentType<RendererProps>>>();

function getLazyRenderer(type: DiagramType) {
  let lazyComp = LAZY_RENDERERS.get(type);
  if (lazyComp) return lazyComp;
  const entry = getRenderer(type);
  if (!entry) return null;
  lazyComp = lazy(entry.loader as () => Promise<{ default: ComponentType<RendererProps> }>);
  LAZY_RENDERERS.set(type, lazyComp);
  return lazyComp;
}

interface DiagramRendererProps {
  /** Mermaid-syntax source string. */
  source: string;
  /** Dark-mode flag; threaded through to the underlying renderer. */
  dark?: boolean;
  /** Drawing mode. Default: what the source asks for, else `default`. */
  look?: DiagramLook;
  /** Brand color for the `presentation` look: hex, `rgb()` or a basic color
   *  name. Default: what the source asks for, else navy. */
  accent?: string;
  /** What to highlight: a label, a path (`A --> B`) or several of them, or `none`. Default: what the source
   *  asks for, else the largest. */
  highlight?: string | string[];
  /** Ref to populate with a RendererHandle so the export toolbar can grab the SVG. */
  handleRef?: RefObject<RendererHandle | null>;
  /** Optional `onError` for parse / render failures. */
  onError?: (message: string) => void;
}

/**
 * Dispatch component. Parses the source to a DiagramIR, then delegates to
 * the matching renderer in the registry.
 *
 * Every diagram type the registry knows about renders natively — there is
 * no mermaid fallback. Unrecognized sources surface a clear error.
 */
export default function DiagramRenderer({ source, dark, look, accent, highlight, handleRef, onError }: DiagramRendererProps) {
  const [parsed, setParsed] = useState<ParseResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    setParsed(null);
    parseToIR(source).then((result) => {
      if (cancelled) return;
      if (!result.ok && onError) onError(result.error);
      setParsed(result);
    });
    return () => {
      cancelled = true;
    };
  }, [source, onError]);

  // A list written in JSX is a new one on every render; don't redraw for that.
  const highlightKey = JSON.stringify(highlight);
  const chosen = useMemo<typeof highlight>(() => highlightKey && JSON.parse(highlightKey), [highlightKey]);

  if (!parsed) {
    return <div className="my-4 text-slate-400 text-xs italic">Parsing diagram…</div>;
  }

  if (!parsed.ok) {
    return (
      <div className="my-4 p-3 bg-red-50 border border-red-200 rounded-lg text-red-600 text-xs font-mono">
        Diagram parse error: {parsed.error}
      </div>
    );
  }

  const ir: DiagramIR = parsed.ir;
  const lazyRenderer = getLazyRenderer(ir.type);
  if (!lazyRenderer) {
    return (
      <div className="my-4 p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-700 text-xs font-mono">
        No renderer registered for "{ir.type}".
      </div>
    );
  }

  const Component = lazyRenderer;
  return (
    <Suspense fallback={<div className="my-4 text-slate-400 text-xs italic">Loading renderer…</div>}>
      <Component ir={ir} dark={dark} look={look ?? parsed.look} accent={accent ?? parsed.accent} highlight={chosen ?? parsed.highlight} handleRef={handleRef} />
    </Suspense>
  );
}
