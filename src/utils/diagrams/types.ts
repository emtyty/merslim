// Intermediate representation (IR) for diagrams.
//
// Renderers consume an IR and decide how to draw it. Parsers/builders produce
// an IR (today: from mermaid syntax via utils/diagrams/parser.ts; in the
// future: from any source — visual builder, programmatic API, JSON, etc.).
//
// The IR is intentionally renderer-agnostic. ReactFlow-based renderers and
// custom-SVG renderers must both be able to consume it. No DOM types here.

// ── Database schema types (inlined; no external dependency) ──────────────
//
// The ER-diagram IR consumes a parsed database schema. These shapes are
// self-contained so the library has no DB-parser dependency. A consumer
// can produce a ParsedSchema by any means (their own SQL parser, an ORM
// introspector, hand-built JSON, etc.) and feed it to <DiagramRenderer/>.

import type { DiagramLook } from './look';

export type { DiagramLook };

export interface DbColumn {
  name: string;
  type: string;
  isPK: boolean;
  isFK: boolean;
  isNullable: boolean;
  isUnique: boolean;
}

export interface DbRelation {
  fromTable: string;
  fromCol: string;
  toTable: string;
  toCol: string;
  nullable: boolean;
  /** Crow's-foot cardinality at each end. */
  cardinality?: { from: DbCardinality; to: DbCardinality };
  /** Identifying relations (`--`) draw solid, others (`..`) dashed. */
  identifying?: boolean;
}

export type DbCardinality = 'one' | 'zero-or-one' | 'one-or-many' | 'zero-or-many';

export interface DbTable {
  name: string;
  columns: DbColumn[];
}

export interface ParsedSchema {
  tables: DbTable[];
  relations: DbRelation[];
  inputFormat: 'sql' | 'prisma' | 'dbdiagram' | 'unknown';
}

/** Category of node, used for visual styling (color, icon, shape). */
export type NodeKind =
  | 'service'
  | 'database'
  | 'queue'
  | 'storage'
  | 'user'
  | 'client'
  | 'external'
  | 'process'
  | 'decision'
  | 'start'
  | 'end'
  | 'icon' // a node whose primary identity IS the icon (cloud logo, etc.)
  | 'plain';

/** Outline of a flowchart node when it differs from the default for its kind. */
export type NodeShape =
  | 'stadium'
  | 'hexagon'
  | 'parallelogram'
  | 'parallelogram-alt'
  | 'trapezoid'
  | 'trapezoid-alt'
  | 'double-circle'
  | 'flag';

/** Colors set by the author through `style` / `classDef`. */
export interface StyleIR {
  fill?: string;
  stroke?: string;
  color?: string;
  strokeWidth?: string;
  strokeDasharray?: string;
}

export interface NodeIR {
  /** Stable id used by edges to refer to this node. */
  id: string;
  /** Visible label. May contain markdown-ish bold/italic; renderers decide. */
  label: string;
  /** Visual category. Renderer maps this to shape/color/icon. */
  kind: NodeKind;
  /** Optional iconify-style ref (e.g. `logos:aws-rds`). When set, renderer
   *  shows the icon as the primary visual. */
  icon?: string;
  /** Optional subgraph this node belongs to. Maps to a cluster/group. */
  subgraph?: string;
  /** Outline override; when absent the kind decides. */
  shape?: NodeShape;
  /** Author-supplied colors, overriding the kind's palette. */
  style?: StyleIR;
  /** Free-form metadata for renderer-specific extensions. */
  meta?: Record<string, unknown>;
}

export type EdgeKind = 'solid' | 'dashed' | 'thick' | 'dotted' | 'invisible';
export type EdgeArrow = 'none' | 'arrow' | 'open' | 'cross' | 'circle' | 'biarrow';

export interface EdgeIR {
  /** Source node id. */
  source: string;
  /** Target node id. */
  target: string;
  /** Optional label rendered along the edge. */
  label?: string;
  /** Visual style of the edge. */
  kind?: EdgeKind;
  /** Arrow head style on each end. Default: source=none, target=arrow. */
  arrow?: { source?: EdgeArrow; target?: EdgeArrow };
  /** Minimum number of ranks the edge spans (`A ----> B` is 3). Default: 1. */
  minLength?: number;
}

export type FlowDirection = 'TB' | 'BT' | 'LR' | 'RL';

export interface SubgraphIR {
  id: string;
  label: string;
  /** Author-supplied frame colors. */
  style?: StyleIR;
  /** Optional nested subgraphs. */
  subgraphs?: SubgraphIR[];
}

/** A note next to one part of a diagram, from `notes:` in the config. */
export interface NoteIR {
  /** Name of the part: a node, a commit or its tag, or a category of a chart,
   *  with the series before it if that matters (`Sales, Feb`). */
  target: string;
  /** Red if it starts with `error:`. */
  text: string;
}

/** Diagrams that take notes. */
export interface Noted {
  notes?: NoteIR[];
  /** Characters per line in notes, as set with `noteWidth`. */
  noteWidth?: number;
}

export interface FlowchartIR extends Noted {
  type: 'flowchart';
  direction: FlowDirection;
  nodes: NodeIR[];
  edges: EdgeIR[];
  subgraphs?: SubgraphIR[];
}

/** What a state means, when the diagram gives it a meaning. */
export type CycleTone = 'good' | 'bad' | 'warn';

export interface CycleNodeIR extends Omit<NodeIR, 'subgraph'> {
  tone?: CycleTone;
}

/** States on a ring, clockwise from the top. */
export interface CycleIR {
  type: 'cycle';
  nodes: CycleNodeIR[];
  edges: (EdgeIR & { tone?: 'bad' })[];
}

/** ER diagrams reuse the existing ParsedSchema shape so DbSchemaFlow can
 *  consume the IR with zero conversion. */
export interface ERDiagramIR {
  type: 'er';
  schema: ParsedSchema;
}

// ── Chart-shaped diagram IRs (rendered with Recharts) ────────────────────

export interface PieSlice {
  label: string;
  value: number;
}
export interface PieChartIR {
  type: 'pie';
  title?: string;
  slices: PieSlice[];
  /** Whether the percentage label was opted-in via `pie showData`. */
  showData?: boolean;
}

export interface QuadrantPoint {
  label: string;
  /** Both in 0..1 range. */
  x: number;
  y: number;
}
export interface QuadrantChartIR {
  type: 'quadrant';
  title?: string;
  xAxisLabel?: { low: string; high: string };
  yAxisLabel?: { low: string; high: string };
  /** Quadrants in standard math order: 1=top-right, 2=top-left, 3=bottom-left, 4=bottom-right. */
  quadrantLabels?: { q1?: string; q2?: string; q3?: string; q4?: string };
  points: QuadrantPoint[];
}

/** One axis of an XY chart. Only the x axis may have categories. */
export interface XYChartAxis {
  title?: string;
  categories?: string[];
  /** Shown from `min` to `max`; reversed when `min` is the larger one. */
  range?: { min: number; max: number };
}
export interface XYChartSeries {
  kind: 'bar' | 'line';
  /** Named series are listed in the legend. */
  name?: string;
  /** One per x-axis category, or spread evenly over its range. Null is a gap. */
  values: (number | null)[];
  /** Text next to single values, by index. */
  labels?: (string | undefined)[];
  /** Indexes of values given as `null`: listed below the chart as not measured. */
  unmeasured?: number[];
}
/** A line across the plot at one place on the x axis, such as a release. */
export interface XYChartMarker {
  /** An x-axis category, or a number on an axis with a range. */
  at: string;
  label: string;
}
export interface XYChartIR extends Noted {
  type: 'xychart';
  title?: string;
  /** Bars of all series on top of each other instead of side by side. */
  stacked?: boolean;
  markers?: XYChartMarker[];
  /** Bars run sideways, with the x axis on the left. */
  horizontal?: boolean;
  xAxis: XYChartAxis;
  /** Without a range, it is fitted to the values. */
  yAxis: Omit<XYChartAxis, 'categories'>;
  series: XYChartSeries[];
}

/** How long each row took to reach each stage, on a log scale. */
export interface StageTimelineIR {
  type: 'stagetimeline';
  title?: string;
  /** What the values count, such as `minutes`. */
  unit?: string;
  stages: string[];
  rows: StageTimelineRow[];
}
export interface StageTimelineRow {
  name: string;
  /** One per stage, each from the start and not from the stage before. Null is a gap. */
  values: (number | null)[];
  /** Text next to single values, by index. */
  labels?: (string | undefined)[];
  /** Indexes of values given as `null`: listed below the chart as not measured. */
  unmeasured?: number[];
}

export interface JourneyTask {
  label: string;
  score: number; // typically 1..7
  actors: string[];
}
export interface JourneySection {
  title: string;
  tasks: JourneyTask[];
}
export interface JourneyIR {
  type: 'journey';
  title?: string;
  sections: JourneySection[];
}

// ── Sequence diagram IR (custom React renderer) ──────────────────────────

export type SequenceArrow = 'sync' | 'reply' | 'async' | 'cross';

export interface SequenceParticipant {
  id: string;
  label: string;
}
export interface SequenceMessage {
  kind: 'message';
  from: string;
  to: string;
  arrow: SequenceArrow;
  label: string;
  /** Arrow heads on both ends (`<<->>`). */
  bidirectional?: boolean;
}
export interface SequenceNote {
  kind: 'note';
  /** Side relative to the participant(s) the note is anchored to. */
  side: 'left' | 'right' | 'over';
  participants: string[];
  text: string;
}
export type SequenceBlockType = 'loop' | 'alt' | 'opt' | 'par' | 'critical' | 'break';
/** Opens a frame around the steps up to the matching `block-end`. */
export interface SequenceBlockStart {
  kind: 'block-start';
  block: SequenceBlockType;
  label: string;
}
/** Starts another branch of the enclosing frame (`else`, `and`, `option`). */
export interface SequenceBlockBranch {
  kind: 'block-branch';
  label: string;
}
export interface SequenceBlockEnd {
  kind: 'block-end';
}
export type SequenceStep =
  | SequenceMessage
  | SequenceNote
  | SequenceBlockStart
  | SequenceBlockBranch
  | SequenceBlockEnd;

/** A participant being active between two steps (indexes into `steps`). */
export interface SequenceActivation {
  participant: string;
  from: number;
  to: number;
}

export interface SequenceIR {
  type: 'sequence';
  title?: string;
  participants: SequenceParticipant[];
  steps: SequenceStep[];
  /** Number the messages, as requested with `autonumber`. */
  autonumber?: boolean;
  activations?: SequenceActivation[];
  /** Characters per line in notes, as set with `noteWidth`. Default: up to 60,
   *  or more if the note spans participants that are further apart. */
  noteWidth?: number;
}

/** Discriminated union of every native IR type the renderer registry knows
 *  how to draw. Other diagram types still fall through to the mermaid
 *  fallback path until a renderer is registered for them. */
// ── Class diagram IR (rendered with ReactFlow) ──────────────────────────

export type ClassMemberKind = 'attribute' | 'method';
export type ClassVisibility = 'public' | 'private' | 'protected' | 'package';

export interface ClassMember {
  kind: ClassMemberKind;
  visibility?: ClassVisibility;
  name: string;
  /** Type for attributes; return-or-empty for methods. */
  returnType?: string;
  /** Comma-separated parameter list (string for now; we don't model them). */
  parameters?: string;
}

export interface ClassNode {
  id: string;
  label: string;
  members: ClassMember[];
  /** Stereotype like `<<interface>>` or `<<abstract>>`. */
  stereotype?: string;
}

export type ClassRelationKind =
  | 'inheritance' // A <|-- B  (B extends A)
  | 'composition' // A *-- B
  | 'aggregation' // A o-- B
  | 'association' // A -- B
  | 'dependency' // A <.. B
  | 'realization'; // A <|.. B

export interface ClassRelation {
  source: string;
  target: string;
  kind: ClassRelationKind;
  label?: string;
  /** An association with an arrow head (`A --> B`). */
  directed?: boolean;
  /** Cardinality text next to each end, e.g. `1` or `0..*`. */
  sourceCardinality?: string;
  targetCardinality?: string;
}

export interface ClassDiagramIR {
  type: 'class';
  classes: ClassNode[];
  relations: ClassRelation[];
  /** Layout direction. Default: TB. */
  direction?: FlowDirection;
}

// ── State diagram IR (rendered with ReactFlow) ──────────────────────────

export interface StateNode {
  id: string;
  label: string;
  /** Special states: [*] start/end markers; `composite` wraps nested states. */
  kind: 'state' | 'start' | 'end' | 'choice' | 'fork' | 'join' | 'composite';
  /** Parent composite-state id; top-level states have none. */
  parent?: string;
}

export interface StateTransition {
  source: string;
  target: string;
  /** Optional guard / event label. */
  label?: string;
  /** The composite (if any) this transition lives inside. */
  parent?: string;
}

export interface StateDiagramIR {
  type: 'state';
  states: StateNode[];
  transitions: StateTransition[];
  /** Layout direction. Default: TB. */
  direction?: FlowDirection;
}

// ── Gantt diagram IR (rendered with vis-timeline) ───────────────────────

export type GanttItemStatus = 'default' | 'active' | 'done' | 'crit' | 'milestone';

export interface GanttTask {
  id: string;
  label: string;
  /** ISO date string (YYYY-MM-DD or full ISO). */
  start: string;
  /** ISO date string (exclusive end). For milestones equals start. */
  end: string;
  status: GanttItemStatus;
  /** Group / section the task belongs to. */
  section?: string;
}

export interface GanttDiagramIR {
  type: 'gantt';
  title?: string;
  /** Original `dateFormat` directive — informational, parser already
   *  normalizes start/end to ISO. */
  dateFormat?: string;
  /** Optional axis format passed to the timeline renderer. */
  axisFormat?: string;
  tasks: GanttTask[];
}

// ── Timeline diagram IR (rendered with vis-timeline) ────────────────────

export interface TimelineEvent {
  id: string;
  /** Period label, e.g. "2003" / "Q1 2026" / "Day 1". */
  period: string;
  /** Free text describing the event(s) at this period. */
  text: string;
  /** Section this event belongs to, if any. */
  section?: string;
}

export interface TimelineIR {
  type: 'timeline';
  title?: string;
  events: TimelineEvent[];
}

// ── Mindmap diagram IR (rendered with ReactFlow radial) ─────────────────

export type MindmapShape = 'default' | 'square' | 'rounded' | 'circle' | 'cloud' | 'bang' | 'hexagon';

export interface MindmapNode {
  id: string;
  label: string;
  shape: MindmapShape;
  children: MindmapNode[];
  /** Optional iconify-style ref. */
  icon?: string;
}

export interface MindmapIR {
  type: 'mindmap';
  root: MindmapNode;
}

// ── Architecture-beta IR ────────────────────────────────────────────────
//
// Mirrors mermaid v11's architecture-beta syntax:
//   architecture-beta
//     group api(cloud)[API]
//     service db(database)[DB] in api
//     service web(server)[Web]
//     db:L --> R:web

export type ArchSide = 'L' | 'R' | 'T' | 'B';

export interface ArchitectureNode {
  id: string;
  label: string;
  kind: 'group' | 'service';
  /** Iconify-style ref (e.g. `logos:aws-rds`, `cloud`, `database`). */
  icon?: string;
  /** Parent group id when nested. */
  parent?: string;
}

export interface ArchitectureEdge {
  source: string;
  target: string;
  sourceSide?: ArchSide;
  targetSide?: ArchSide;
  /** Which ends carry an arrow head. Default: target. */
  arrow?: 'none' | 'source' | 'target' | 'both';
  label?: string;
}

export interface ArchitectureIR {
  type: 'architecture';
  nodes: ArchitectureNode[];
  edges: ArchitectureEdge[];
}

// ── C4 model IR ──────────────────────────────────────────────────────────
//
// Mirrors mermaid's C4 syntax. Variants C4Context / C4Container /
// C4Component / C4Deployment share the same node + relation primitives.

export type C4Variant = 'context' | 'container' | 'component' | 'deployment';
export type C4ElementKind =
  | 'person'
  | 'person-external'
  | 'system'
  | 'system-external'
  | 'system-db'
  | 'system-queue'
  | 'container'
  | 'container-external'
  | 'container-db'
  | 'container-queue'
  | 'component'
  | 'component-external'
  | 'component-db'
  | 'component-queue'
  | 'boundary'
  | 'system-boundary'
  | 'container-boundary'
  | 'enterprise-boundary'
  | 'node';

export interface C4Element {
  id: string;
  kind: C4ElementKind;
  label: string;
  technology?: string;
  description?: string;
  parent?: string;
}

export interface C4Relation {
  source: string;
  target: string;
  label?: string;
  technology?: string;
}

export interface C4IR {
  type: 'c4';
  variant: C4Variant;
  title?: string;
  elements: C4Element[];
  relations: C4Relation[];
}

// ── GitGraph IR ──────────────────────────────────────────────────────────
//
// Mirrors a subset of mermaid's gitGraph syntax. Each entry is a discrete
// operation that mutates the graph state at parse-time. The builder walks
// these to compute swim-lane positions.

export type GitGraphOp =
  | { kind: 'commit'; id?: string; type?: 'NORMAL' | 'REVERSE' | 'HIGHLIGHT'; tag?: string }
  | { kind: 'branch'; name: string }
  | { kind: 'checkout'; name: string }
  | { kind: 'merge'; from: string; tag?: string }
  | { kind: 'cherry-pick'; commitId: string };

export interface GitGraphIR extends Noted {
  type: 'gitgraph';
  title?: string;
  ops: GitGraphOp[];
}

export type DiagramIR =
  | FlowchartIR
  | CycleIR
  | ERDiagramIR
  | PieChartIR
  | QuadrantChartIR
  | XYChartIR
  | StageTimelineIR
  | JourneyIR
  | SequenceIR
  | ClassDiagramIR
  | StateDiagramIR
  | GanttDiagramIR
  | TimelineIR
  | MindmapIR
  | ArchitectureIR
  | C4IR
  | GitGraphIR;

export type DiagramType = DiagramIR['type'];

/** Surface-level diagram-type label inferred from a mermaid source string.
 *  Includes types that have no native renderer yet (`'unsupported'`).
 *  Used by the registry to decide whether to dispatch native or fall back. */
export type RecognizedDiagramType =
  | DiagramType
  | 'sequence'
  | 'class'
  | 'state'
  | 'gantt'
  | 'pie'
  | 'quadrant'
  | 'mindmap'
  | 'gitgraph'
  | 'timeline'
  | 'journey'
  | 'c4'
  | 'architecture'
  | 'unsupported';

/** Something in the source that was skipped or simplified. The diagram still
 *  renders, but may not show everything the author wrote. */
export interface ParseWarning {
  /** 1-based line in the original source. */
  line: number;
  message: string;
}

/** A successful parse: the inferred type plus its IR. Every recognized type
 *  has a native renderer, so `ir` is always populated when `ok === true`. */
export interface ParseSuccess {
  ok: true;
  type: DiagramType;
  ir: DiagramIR;
  /** Empty when every line of the source was understood. */
  warnings: ParseWarning[];
  /** `title:` from the frontmatter, for diagram types without a title of
   *  their own. Types that have one carry it in the IR instead. */
  title?: string;
  /** `look:` from the frontmatter or an `%%{init}%%` block. */
  look?: DiagramLook;
  /** `accent:` from the same places, as a hex color. */
  accent?: string;
  /** `highlight:` from the same places. */
  highlight?: string | string[];
}

export interface ParseFailure {
  ok: false;
  error: string;
  /** Original source preserved so callers can show diagnostics. */
  source: string;
}

export type ParseResult = ParseSuccess | ParseFailure;
