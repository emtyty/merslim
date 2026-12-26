// Edge routing for the ASCII renderer.
//
// Finds the cheapest path for each edge over the character grid (A*): boxes
// are walked around, bends and crossings cost extra, and edges only share
// cells when they fork from one source or join at one target, never both in
// one web of lines: that would suggest connections that do not exist. The exit and
// entry sides follow the flow direction, so edges that go back run beside the
// boxes instead of through them.

import type { FlowDirection } from '../types';
import { DOWN, LEFT, RIGHT, UP, glyphFor, type AsciiCanvas } from './canvas';
import { displayWidth } from './textWidth';

export interface BoxRect {
  col: number;
  row: number;
  width: number;
  height: number;
}

export interface EdgeRequest {
  from: BoxRect;
  to: BoxRect;
  label?: string;
  /** Hide the arrowhead at the target. */
  noArrow?: boolean;
  dashed?: boolean;
}

// Directions are indices into these tables; `d ^ 1` is the opposite one.
const STEP_COL = [1, -1, 0, 0];
const STEP_ROW = [0, 0, 1, -1];
const EDGE_BIT = [RIGHT, LEFT, DOWN, UP];
/** Arrowhead for an edge travelling in a direction. */
const ARROWS = ['▶', '◀', '▼', '▲'];
const FLOW: Record<FlowDirection, number> = { LR: 0, RL: 1, TB: 2, BT: 3 };

const TURN = 4;
const CROSSING = 3;
/** Running on top of an unrelated edge: only when there is no other way. */
const OVERLAP = 60;
const THROUGH_BOX = 400;
const BESIDE_BOX = 1;
const BESIDE_LINE = 2;

/** Search steps per drawing before routes may be a little less tidy. */
const CAREFUL_STEPS = 400_000;
/** Limits on time and memory. Past them, edges take a plain path with at most
 *  a few bends, which may cross other lines and pass behind boxes. */
const MAX_STEPS = 2_000_000;
const MAX_CELLS = 1_000_000;

interface Port {
  cell: number;
  /** Direction from the box outwards. */
  out: number;
  cost: number;
}

/** What earlier edges left in a cell. */
interface Track {
  mask: number;
  net: Net;
  /** The edge, while it is alone here. */
  owner: EdgeRequest | null;
  dashed: boolean;
}

/** Lines that touch, with the one source or target they have in common. */
interface Net {
  source: BoxRect | null;
  target: BoxRect | null;
  dashed: boolean;
}

type Shared = 'source' | 'target';

interface Route {
  edge: EdgeRequest;
  cells: number[];
}

/** Draw all edges of a diagram. `boxes` and `frames` must already be on the
 *  canvas. Edges go around boxes, but may cross the border of a frame. */
export function routeEdges(canvas: AsciiCanvas, boxes: BoxRect[], edges: EdgeRequest[], direction: FlowDirection, frames: BoxRect[] = []): void {
  if (edges.length === 0) return;
  // Free columns and rows at the far side for edges that go around.
  const spare = 3 + Math.min(edges.length, 20) * 2;
  const grid = new Grid(canvas, spare, boxes, frames);
  const flow = FLOW[direction];
  const length = ({ from, to }: EdgeRequest) => Math.abs(from.col - to.col) + Math.abs(from.row - to.row);

  // Short edges first: they have the fewest ways to go.
  const order = [...edges].sort((a, b) => Number(isAhead(b, flow)) - Number(isAhead(a, flow)) || length(a) - length(b));
  const routes = order.map((edge): Route => ({ edge, cells: grid.route(edge, flow) }));

  for (const [cell, { mask, dashed }] of grid.tracks) {
    if (!grid.blocked[cell]) canvas.put(cell % grid.width, Math.floor(cell / grid.width), glyphFor(mask, dashed), true);
  }
  for (const { edge, cells } of routes) {
    if (edge.noArrow) continue;
    const [tip, before] = [cells[cells.length - 1], cells[cells.length - 2]];
    canvas.put(tip % grid.width, Math.floor(tip / grid.width), ARROWS[grid.directionOf(before, tip)]);
  }
  for (const route of routes) if (route.edge.label) placeLabel(canvas, grid, route, route.edge.label);
}

/** Whether the target lies entirely further along the flow. */
function isAhead({ from, to }: EdgeRequest, flow: number): boolean {
  switch (flow) {
    case 0:
      return to.col >= from.col + from.width;
    case 1:
      return from.col >= to.col + to.width;
    case 2:
      return to.row >= from.row + from.height;
    default:
      return from.row >= to.row + to.height;
  }
}

class Grid {
  readonly tracks = new Map<number, Track>();
  readonly blocked: Uint8Array;
  readonly width: number;
  readonly height: number;
  // Search state per cell and direction. `seen` holds the number of the search
  // that last wrote an entry, which saves clearing the arrays.
  private readonly best: Int32Array;
  private readonly from: Int32Array;
  private readonly seen: Int32Array;
  private search = 0;
  private steps = 0;

  constructor(private readonly canvas: AsciiCanvas, spare: number, boxes: BoxRect[], frames: BoxRect[]) {
    const width = (this.width = canvas.width + spare);
    const height = (this.height = canvas.height + spare);
    const size = width * height;
    this.blocked = new Uint8Array(size);
    const states = size > MAX_CELLS ? 0 : size * 4;
    if (!states) this.steps = Infinity;
    this.best = new Int32Array(states);
    this.from = new Int32Array(states);
    this.seen = new Int32Array(states);
    for (const b of boxes) {
      for (let r = b.row; r < b.row + b.height; r++) this.blocked.fill(1, r * width + b.col, r * width + b.col + b.width);
    }
    for (const frame of frames) this.addFrame(frame);
  }

  /** A border counts as a line that no edge may run along. */
  private addFrame({ col, row, width, height }: BoxRect): void {
    const net: Net = { source: null, target: null, dashed: false };
    const [right, bottom] = [col + width - 1, row + height - 1];
    const add = (c: number, r: number, mask: number) => {
      const cell = r * this.width + c;
      const glyph = this.canvas.at(c, r);
      if (glyph !== '─' && glyph !== '│' && !'┌┐└┘┼├┤┬┴'.includes(glyph || ' ')) this.blocked[cell] = 1; // the title
      const track = this.tracks.get(cell);
      if (track) track.mask |= mask;
      else this.tracks.set(cell, { mask, net, owner: null, dashed: false });
    };
    for (let c = col + 1; c < right; c++) for (const r of [row, bottom]) add(c, r, LEFT | RIGHT);
    for (let r = row + 1; r < bottom; r++) for (const c of [col, right]) add(c, r, UP | DOWN);
    add(col, row, RIGHT | DOWN);
    add(right, row, LEFT | DOWN);
    add(col, bottom, RIGHT | UP);
    add(right, bottom, LEFT | UP);
  }

  directionOf(a: number, b: number): number {
    return b === a + 1 ? 0 : b === a - 1 ? 1 : b > a ? 2 : 3;
  }

  /** Cells from the border of the source box to the border of the target box. */
  route(edge: EdgeRequest, flow: number): number[] {
    const { from, to } = edge;
    const loop = from === to;
    const ahead = isAhead(edge, flow);
    const sideways = flow < 2 ? 2 : 0;
    // Edges that go back leave and enter at the side, away from the flow.
    const exits = this.ports(from, (d) => (loop ? (d === 0 ? 0 : -1) : ahead ? (d === flow ? 0 : d === (flow ^ 1) ? 30 : 14) : d === sideways ? 0 : 6));
    const entries = this.ports(to, (d) => (loop ? (d === 2 ? 0 : -1) : ahead ? (d === (flow ^ 1) ? 0 : d === flow ? 30 : 14) : d === sideways ? 0 : 6));
    if (this.steps > MAX_STEPS) {
      const cells = this.plainPath(exits, entries);
      this.occupy(edge, cells, 'source');
      return cells;
    }
    const fork = this.find(edge, exits, entries, 'source');
    // Without a line to join, the second search would find the same path.
    const canJoin = [...this.tracks.values()].some((t) => t.net.target === to);
    const join = canJoin ? this.find(edge, exits, entries, 'target') : fork;
    const [{ cells }, shared] = join.cost < fork.cost ? [join, 'target' as const] : [fork, 'source' as const];
    this.occupy(edge, cells, shared);
    return cells;
  }

  /** Border cells of a box, without corners. A negative cost closes a side. */
  private ports(box: BoxRect, sideCost: (out: number) => number): Port[] {
    const ports: Port[] = [];
    const awkward: Port[] = [];
    for (let out = 0; out < 4; out++) {
      const cost = sideCost(out);
      if (cost < 0) continue;
      const vertical = out > 1;
      const length = vertical ? box.width : box.height;
      const middle = Math.floor(length / 2);
      for (let i = 1; i < length - 1; i++) {
        const col = vertical ? box.col + i : out === 0 ? box.col + box.width - 1 : box.col;
        const row = vertical ? (out === 2 ? box.row + box.height - 1 : box.row) : box.row + i;
        const [c, r] = [col + STEP_COL[out], row + STEP_ROW[out]];
        if (c < 0 || r < 0 || c >= this.width || r >= this.height) continue;
        // Not on a divider or a title, if there is another way.
        const plain = this.canvas.at(col, row) === (vertical ? '─' : '│');
        (plain ? ports : awkward).push({ cell: row * this.width + col, out, cost: cost + Math.abs(i - middle) * 2 });
      }
    }
    return ports.length ? ports : awkward;
  }

  private canShare({ net }: Track, edge: EdgeRequest, shared: Shared): boolean {
    return net.dashed === !!edge.dashed && (shared === 'source' ? net.source === edge.from : net.target === edge.to);
  }

  /** Extra cost of entering `cell` in direction `d`. */
  private entryCost(cell: number, d: number, edge: EdgeRequest, shared: Shared): number {
    if (this.blocked[cell]) return THROUGH_BOX;
    const track = this.tracks.get(cell);
    if (!track) {
      const side = d < 2 ? this.width : 1;
      return this.besideCost(cell - side, d, edge, shared) + this.besideCost(cell + side, d, edge, shared);
    }
    if (this.canShare(track, edge, shared)) return 0;
    const across = d < 2 ? UP | DOWN : LEFT | RIGHT;
    return track.mask === across ? CROSSING : OVERLAP;
  }

  /** Keep some distance from boxes and from lines going the same way. */
  private besideCost(cell: number, d: number, edge: EdgeRequest, shared: Shared): number {
    if (this.blocked[cell]) return BESIDE_BOX;
    const track = this.tracks.get(cell);
    return track && track.mask & EDGE_BIT[d] && !this.canShare(track, edge, shared) ? BESIDE_LINE : 0;
  }

  /** Extra cost of leaving `cell` in direction `next` after arriving in `d`. */
  private turnCost(cell: number, d: number, next: number, edge: EdgeRequest, shared: Shared): number {
    if (next === d) return 0;
    const track = this.tracks.get(cell);
    return track && !this.canShare(track, edge, shared) ? TURN + OVERLAP : TURN;
  }

  /** Out of the best exit, along the row, then along the column. */
  private plainPath(exits: Port[], entries: Port[]): number[] {
    const { width } = this;
    const [exit, entry] = [exits, entries].map((ports) => ports.reduce((a, b) => (b.cost < a.cost ? b : a)));
    const beside = (p: Port) => p.cell + STEP_COL[p.out] + STEP_ROW[p.out] * width;
    let cell = beside(exit);
    const goal = beside(entry);
    const cells = [exit.cell, cell];
    // Counted loops: they end whatever the coordinates are.
    const across = (goal % width) - (cell % width);
    for (let i = 0; i < Math.abs(across); i++) cells.push((cell += Math.sign(across)));
    const down = Math.floor(goal / width) - Math.floor(cell / width);
    for (let i = 0; i < Math.abs(down); i++) cells.push((cell += Math.sign(down) * width));
    return [...cells, entry.cell];
  }

  private find(edge: EdgeRequest, exits: Port[], entries: Port[], shared: Shared): { cells: number[]; cost: number } {
    const { width, height, best, from, seen } = this;
    const { to } = edge;
    const search = ++this.search;
    const queue = new BucketQueue();
    // Overestimating what remains makes the search head straight for the target.
    const weight = this.steps > CAREFUL_STEPS ? 4 : 1;
    const goals = new Map<number, Port[]>();
    for (const p of entries) {
      const cell = p.cell + STEP_COL[p.out] + STEP_ROW[p.out] * width;
      goals.set(cell, [...(goals.get(cell) ?? []), p]);
    }
    // Never more than the true remaining cost, so the first goal is the best.
    const remaining = (cell: number) => {
      const c = cell % width;
      const r = Math.floor(cell / width);
      return weight * (Math.max(to.col - c, c - (to.col + to.width - 1), 0) + Math.max(to.row - r, r - (to.row + to.height - 1), 0));
    };
    const push = (cell: number, d: number, cost: number, previous: number) => {
      const state = cell * 4 + d;
      if (seen[state] === search && best[state] <= cost) return;
      seen[state] = search;
      best[state] = cost;
      from[state] = previous;
      queue.push(cost + remaining(cell), state);
    };
    for (const p of exits) {
      const cell = p.cell + STEP_COL[p.out] + STEP_ROW[p.out] * width;
      push(cell, p.out, p.cost + this.entryCost(cell, p.out, edge, shared), -1);
    }

    let goal = { cost: Infinity, state: -1, port: entries[0] };
    for (let state = queue.pop(); state !== undefined; state = queue.pop()) {
      const { priority } = queue;
      if (priority >= goal.cost) break;
      this.steps++;
      const cell = state >> 2;
      const d = state & 3;
      const cost = best[state];
      if (priority > cost + remaining(cell)) continue; // a cheaper entry was handled already
      for (const port of goals.get(cell) ?? []) {
        const inward = port.out ^ 1;
        if (d === port.out) continue;
        const total = cost + port.cost + this.turnCost(cell, d, inward, edge, shared);
        if (total < goal.cost) goal = { cost: total, state, port };
      }
      const c = cell % width;
      const r = Math.floor(cell / width);
      for (let next = 0; next < 4; next++) {
        if (next === (d ^ 1)) continue;
        const [nc, nr] = [c + STEP_COL[next], r + STEP_ROW[next]];
        if (nc < 0 || nr < 0 || nc >= width || nr >= height) continue;
        const neighbor = nr * width + nc;
        push(neighbor, next, cost + 1 + this.turnCost(cell, d, next, edge, shared) + this.entryCost(neighbor, next, edge, shared), state);
      }
    }

    const cells = [goal.port.cell];
    let state = goal.state;
    for (; from[state] !== -1; state = from[state]) cells.push(state >> 2);
    const first = state >> 2;
    const out = state & 3;
    cells.push(first, first - STEP_COL[out] - STEP_ROW[out] * width);
    return { cells: cells.reverse(), cost: goal.cost };
  }

  private occupy(edge: EdgeRequest, cells: number[], shared: Shared): void {
    const net: Net = { source: edge.from, target: edge.to, dashed: !!edge.dashed };
    const joined = new Set<Net>();
    for (let i = 1; i < cells.length - 1; i++) {
      const mask = EDGE_BIT[this.directionOf(cells[i], cells[i - 1])] | EDGE_BIT[this.directionOf(cells[i], cells[i + 1])];
      const track = this.tracks.get(cells[i]);
      if (!track) {
        this.tracks.set(cells[i], { mask, net, owner: edge, dashed: net.dashed });
        continue;
      }
      if (this.canShare(track, edge, shared)) joined.add(track.net);
      track.mask |= mask;
      track.owner = null;
      track.dashed &&= net.dashed;
    }
    // Everything that touches now has to agree on what it shares.
    for (const other of joined) {
      if (other.source !== net.source) net.source = null;
      if (other.target !== net.target) net.target = null;
    }
    if (joined.size) for (const track of this.tracks.values()) if (joined.has(track.net)) track.net = net;
  }
}

/** Write the label next to a part of the path that belongs to this edge only,
 *  as close to its middle as there is room. */
function placeLabel(canvas: AsciiCanvas, grid: Grid, { edge, cells }: Route, label: string): void {
  const width = displayWidth(label);
  const mine = new Set(cells);
  // 0: not next to another edge either; 1: only free cells; 2: over lines.
  const free = (col: number, row: number, effort: number): boolean => {
    if (col < 0 || row < 0) return false;
    for (let c = Math.max(0, col - 1); c <= col + width; c++) {
      if (c < grid.width && row < grid.height && grid.blocked[row * grid.width + c]) return false;
      const inside = c >= col && c < col + width;
      const ch = canvas.at(c, row);
      if (ch !== ' ' && !(LINES.has(ch) && (effort === 2 || !inside))) return false;
      if (effort === 0 && inside) {
        for (const r of [row - 1, row + 1]) {
          if (r >= 0 && LINES.has(canvas.at(c, r)) && !(c < grid.width && mine.has(r * grid.width + c))) return false;
        }
      }
    }
    return true;
  };
  const path = cells.slice(1, -1);
  const own = path.filter((cell) => grid.tracks.get(cell)!.owner === edge);
  const candidates = own.length ? own : path;
  const middle = (candidates.length - 1) / 2;
  const nearest = candidates.map((cell, i) => ({ cell, off: Math.abs(i - middle) })).sort((a, b) => a.off - b.off);

  for (const effort of [0, 1, 2]) {
    for (const { cell } of nearest) {
      const col = cell % grid.width;
      const row = Math.floor(cell / grid.width);
      const mask = grid.tracks.get(cell)!.mask;
      const centered = col - Math.floor((width - 1) / 2);
      const spots = mask & (UP | DOWN) ? [[col + 2, row], [col - width - 1, row]] : [[centered, row - 1], [centered, row + 1]];
      for (const [c, r] of spots) if (free(c, r, effort)) return canvas.drawText(c, r, label);
    }
  }
  // No room anywhere: a label in the way beats a label that is missing.
  const cell = nearest[0]?.cell ?? cells[0];
  canvas.drawText(cell % grid.width, Math.max(0, Math.floor(cell / grid.width) - 1), label);
}

const LINES = new Set('─│┌┐└┘├┤┬┴┼╌╎▶◀▲▼');

/** Priority queue for small whole numbers that never go down by much. */
class BucketQueue {
  private readonly buckets: number[][] = [];
  private lowest = 0;

  push(priority: number, value: number): void {
    (this.buckets[priority] ??= []).push(value);
    if (priority < this.lowest) this.lowest = priority;
  }

  /** The next value, with its priority left in `priority`. */
  pop(): number | undefined {
    for (; this.lowest < this.buckets.length; this.lowest++) {
      const bucket = this.buckets[this.lowest];
      if (bucket?.length) return bucket.pop();
    }
    return undefined;
  }

  get priority(): number {
    return this.lowest;
  }
}
