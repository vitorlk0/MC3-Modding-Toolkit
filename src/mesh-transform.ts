import type { MeshGeometry } from "./mesh";
import { packetCullingBounds } from "./obj";

/**
 * Moves, rotates or scales a piece's selected triangles, the Meshes tab's transform gizmo.
 *
 * Everything is rewritten in place, so the piece keeps its exact size and layout:
 * - each moved vertex's s16 position in its packet's vertex stream (V3-16, KB §10.5), on the grid
 *   the packet already uses (`packet_scale`);
 * - its 3 normal bytes when the transform turns or stretches it (inverse transpose of the matrix),
 *   with the face flag (bit 0 of the first byte) kept as it was. A plain move leaves them alone;
 * - the culling bounds (CenterY, CenterZ, Radius at packet+0x08) of every packet a vertex moved in,
 *   recomputed from the quantized vertices the way the converter does (KB §10.4.1).
 * UVs and the crash-deformation damage bytes are never touched.
 *
 * What moves with the selection (`ConnectMode`):
 * - "detach": only what the file itself joins to it. A packet stores triangle strips: triangle k is
 *   closed by vertex k and uses the stored vertices k-2, k-1, k, so two drawn triangles share stored
 *   vertices only when their closing vertices are at most 2 apart in the same packet (a strip run).
 *   Any other corner at the same place is an independent copy: another strip, the next packet (which
 *   repeats the last two vertices of the one before, KB §10.3), another shader (always another packet).
 *   Those copies stay, so the selection comes loose from its neighbours, like Blender's Split.
 *   When the selection's edge cuts a strip run, the unselected triangles on that run share vertices
 *   with it and are carried or stretched; `planMove` counts them (`cut`) and lists the whole runs
 *   (`expanded`), so the selection can be grown to them first.
 * - "stretch": every vertex of the piece at exactly the same position as a moved one moves too
 *   (welded): the unselected triangles around the selection stretch to follow it, the way a face move
 *   behaves in Blender.
 *
 * Refused, with the reason, rather than written approximately:
 * - a vertex that would leave the packet's s16 range (±4 m from the piece origin at the usual
 *   1/8192 grid). Coarsening the packet's grid would re-round its other vertices and open cracks
 *   against the neighbouring packets;
 * - a moved vertex in a packet with compressed (V3-8) positions, which can't be rewritten in place;
 * - a mirroring transform (negative determinant): it would turn the triangles' winding inside out
 *   against the strip order the game draws them in.
 *
 * `source` is the bytes the piece was parsed from (a loose mesh.pck, or the car PCK for an embedded
 * copy). The result lists the byte ranges that changed, as offsets into `source`, so the same edit
 * can be written into a car PCK without touching anything else in it.
 */
export type TransformPatch = { offset: number; bytes: Uint8Array };
export type TransformResult = { patches: TransformPatch[]; vertices: number; packets: number };

/** Column-major 4×4 (THREE.Matrix4.elements), in the piece's own coordinates. */
export type Matrix4Elements = ArrayLike<number>;

const S16_MAX = 32767;

/** Banker's rounding, the way the converter quantizes (src/obj.ts). */
function roundHalfToEven(value: number) {
  const floor = Math.floor(value), diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}
const signed8 = (value: number) => value >= 128 ? value - 256 : value;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export type ConnectMode = "detach" | "stretch";
export type MovePlan = {
  /** The stored vertices the transform rewrites. */
  vertices: number[];
  /** Detach only: unselected triangles drawn on a strip run the selection's edge cuts, which share
   *  stored vertices with it and so would be carried or stretched (degenerate ones that stay flat
   *  aren't counted). 0 when the selection comes loose cleanly. */
  cut: number;
  /** Detach only: the selection grown to every drawn triangle of the strip runs it cuts, which
   *  comes loose cleanly. Equal to the selection when `cut` is 0. */
  expanded: number[];
};

// Bit-identical positions, the same weld "Select linked" uses (app/mesh-selection.ts); -0 is 0.
const positionKey = (mesh: MeshGeometry, vertex: number) => `${mesh.positions[vertex * 3] + 0},${mesh.positions[vertex * 3 + 1] + 0},${mesh.positions[vertex * 3 + 2] + 0}`;

/** Every face-enabled strip triangle of the piece by packet, grouped into runs of triangles that share
 *  stored vertices (closing vertices at most 2 apart). `drawn` is the triangle's number in
 *  `mesh.indices`, or -1 for one the parser drops as degenerate. */
type StripRun = { packet: number; closings: number[]; drawn: number[] };
const runsCache = new WeakMap<MeshGeometry, StripRun[]>();
function stripRuns(mesh: MeshGeometry): StripRun[] {
  const cached = runsCache.get(mesh);
  if (cached) return cached;
  const numberOf = new Map<number, number>();
  mesh.triangleSources.forEach((source, triangle) => numberOf.set(source, triangle));
  const runs: StripRun[] = [];
  mesh.packets.forEach((packet, packetIndex) => {
    let run: StripRun | null = null;
    for (let closing = 2; closing < packet.count; closing += 1) {
      if (!mesh.vertexFaceEnabled[packet.firstVertex + closing]) continue;
      if (!run || closing - run.closings[run.closings.length - 1] > 2) { run = { packet: packetIndex, closings: [], drawn: [] }; runs.push(run); }
      run.closings.push(closing);
      run.drawn.push(numberOf.get(packetIndex * 256 + closing) ?? -1);
    }
  });
  runsCache.set(mesh, runs);
  return runs;
}

/** What moving these triangles rewrites, and (detach) whether their edge cuts a strip run. */
export function planMove(mesh: MeshGeometry, triangles: Iterable<number>, mode: ConnectMode = "stretch"): MovePlan {
  const triangleTotal = Math.floor(mesh.indices.length / 3);
  const selected = new Set([...triangles].filter((triangle) => triangle >= 0 && triangle < triangleTotal));
  if (!selected.size) return { vertices: [], cut: 0, expanded: [] };
  const keys = new Set<string>();
  for (const triangle of selected) for (let corner = 0; corner < 3; corner += 1) keys.add(positionKey(mesh, mesh.indices[triangle * 3 + corner]));
  const vertexTotal = mesh.positions.length / 3;
  if (mode === "stretch") {
    const moving: number[] = [];
    for (let vertex = 0; vertex < vertexTotal; vertex += 1) if (keys.has(positionKey(mesh, vertex))) moving.push(vertex);
    return { vertices: moving, cut: 0, expanded: [...selected] };
  }
  const moving = new Set<number>();
  let cut = 0;
  const expanded = new Set(selected);
  for (const run of stripRuns(mesh)) {
    const packet = mesh.packets[run.packet];
    const drawnCount = run.drawn.filter((triangle) => triangle >= 0).length;
    const inRun = run.drawn.filter((triangle) => triangle >= 0 && selected.has(triangle)).length;
    if (!inRun) continue;
    const first = packet.firstVertex + run.closings[0] - 2, last = packet.firstVertex + run.closings[run.closings.length - 1];
    if (inRun === drawnCount) {
      // The whole run is selected: it moves as one piece, its flat joining triangles included.
      for (let vertex = first; vertex <= last; vertex += 1) moving.add(vertex);
      continue;
    }
    // Part of the run: the selection's corners, and the run's repeats of the same points (the
    // duplicated vertices a strip uses to turn or restart), so nothing inside the selection tears.
    for (let vertex = first; vertex <= last; vertex += 1) if (keys.has(positionKey(mesh, vertex))) moving.add(vertex);
    run.closings.forEach((closing, k) => {
      const triangle = run.drawn[k];
      if (triangle >= 0 && selected.has(triangle)) return;
      const touched = [closing - 2, closing - 1, closing].filter((local) => moving.has(packet.firstVertex + local)).length;
      // A flat joining triangle moved whole stays flat; anything else touched is carried or stretched.
      if (touched && !(triangle < 0 && touched === 3)) cut += 1;
    });
    for (const triangle of run.drawn) if (triangle >= 0) expanded.add(triangle);
  }
  return { vertices: [...moving].sort((a, b) => a - b), cut, expanded: cut ? [...expanded] : [...selected] };
}

/** The vertices the transform moves (see `planMove`). */
export function verticesToMove(mesh: MeshGeometry, triangles: Iterable<number>, mode: ConnectMode = "stretch"): number[] {
  return planMove(mesh, triangles, mode).vertices;
}

export function transformTriangles(source: Uint8Array, mesh: MeshGeometry, triangles: Iterable<number>, matrix: Matrix4Elements, mode: ConnectMode = "stretch"): TransformResult {
  const e = Array.from(matrix);
  if (e.length !== 16 || !e.every(Number.isFinite)) throw new Error("The transform is not a valid matrix.");
  const [a, b, c, d, f, g, h, i, j] = [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]];
  // Upper 3×3, row-major: [a b c; d f g; h i j].
  const det = a * (f * j - g * i) - b * (d * j - g * h) + c * (d * i - f * h);
  if (!(det > 1e-12)) throw new Error(det < 0 ? "Mirroring isn't supported: it would turn the triangles inside out." : "The transform flattens the selection to nothing.");
  const linearIdentity = [a - 1, b, c, d, f - 1, g, h, i, j - 1].every((value) => Math.abs(value) < 1e-12);
  // Inverse transpose of the 3×3, for the normals: cofactor matrix / det.
  const normalMatrix = [
    (f * j - g * i) / det, -(d * j - g * h) / det, (d * i - f * h) / det,
    -(b * j - c * i) / det, (a * j - c * h) / det, -(a * i - b * h) / det,
    (b * g - c * f) / det, -(a * g - c * d) / det, (a * f - b * d) / det,
  ];

  const moving = verticesToMove(mesh, triangles, mode);
  if (!moving.length) return { patches: [], vertices: 0, packets: 0 };

  const packetOf = new Int32Array(mesh.positions.length / 3).fill(-1);
  mesh.packets.forEach((packet, index) => { for (let k = 0; k < packet.count; k += 1) packetOf[packet.firstVertex + k] = index; });

  const out = source.slice();
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const touched = new Map<number, { normalLow: number; normalHigh: number }>();
  for (const vertex of moving) {
    const packetIndex = packetOf[vertex];
    const packet = mesh.packets[packetIndex];
    if (!packet) throw new Error(`${mesh.name}: vertex ${vertex} isn't in any packet.`);
    if (packet.packedPositions) throw new Error(`${mesh.name} stores these vertices compressed (V3-8), so they can't be moved in place.`);
    if (!Number.isFinite(packet.scale) || packet.scale <= 0) throw new Error(`${mesh.name} has a packet with an invalid scale.`);
    const at = packet.vertexOffset + (vertex - packet.firstVertex) * 6;
    if (at < 0 || at + 6 > out.length) throw new Error(`${mesh.name}: a vertex is outside its file.`);
    const [x, y, z] = [0, 1, 2].map((k) => view.getInt16(at + k * 2, true) * packet.scale);
    const moved = [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]];
    const raw = moved.map((value) => roundHalfToEven(value / packet.scale));
    if (raw.some((value) => Math.abs(value) > S16_MAX)) {
      const reach = (S16_MAX * packet.scale).toFixed(2);
      throw new Error(`${mesh.name}: a vertex would end up more than ${reach} m from the piece's origin, past what its packets can store.`);
    }
    raw.forEach((value, k) => view.setInt16(at + k * 2, value, true));

    const range = touched.get(packetIndex) ?? { normalLow: Infinity, normalHigh: -Infinity };
    touched.set(packetIndex, range);
    if (linearIdentity) continue;
    const normalAt = mesh.vertexNormalOffsets[vertex];
    if (normalAt + 3 > out.length) throw new Error(`${mesh.name}: a normal is outside its file.`);
    const flag = out[normalAt] & 0x01;
    const n = [signed8(out[normalAt] & 0xfe), signed8(out[normalAt + 1]), signed8(out[normalAt + 2])].map((value) => value / 127);
    const turned = [0, 1, 2].map((row) => normalMatrix[row * 3] * n[0] + normalMatrix[row * 3 + 1] * n[1] + normalMatrix[row * 3 + 2] * n[2]);
    const length = Math.hypot(turned[0], turned[1], turned[2]);
    // A zero normal stays zero: there is no direction to turn.
    if (length > 1e-9) {
      const packed = turned.map((value) => clamp(roundHalfToEven((value / length) * 127), -128, 127) & 0xff);
      out[normalAt] = (packed[0] & 0xfe) | flag; out[normalAt + 1] = packed[1]; out[normalAt + 2] = packed[2];
    }
    range.normalLow = Math.min(range.normalLow, normalAt); range.normalHigh = Math.max(range.normalHigh, normalAt + 3);
  }

  const patches: TransformPatch[] = [];
  const copy = (offset: number, end: number) => { if (end > offset) patches.push({ offset, bytes: out.slice(offset, end) }); };
  for (const [packetIndex, range] of touched) {
    const packet = mesh.packets[packetIndex];
    const vertexEnd = packet.vertexOffset + packet.count * 6;
    const [centerY, centerZ, radius] = packetCullingBounds(out.subarray(packet.vertexOffset, vertexEnd), packet.scale);
    view.setFloat32(packet.offset + 0x08, centerY, true);
    view.setFloat32(packet.offset + 0x0c, centerZ, true);
    view.setFloat32(packet.offset + 0x10, radius, true);
    copy(packet.offset + 0x08, packet.offset + 0x14);
    copy(packet.vertexOffset, vertexEnd);
    copy(range.normalLow, range.normalHigh);
  }
  // Only ranges that really differ, so an edit that changes nothing leaves the file clean.
  const changed = patches.filter((patch) => patch.bytes.some((value, k) => value !== source[patch.offset + k]));
  return { patches: changed, vertices: moving.length, packets: touched.size };
}

/** Writes patches into a copy of `bytes`. */
export function applyPatches(bytes: Uint8Array, patches: TransformPatch[]) {
  const out = bytes.slice();
  for (const patch of patches) out.set(patch.bytes, patch.offset);
  return out;
}
