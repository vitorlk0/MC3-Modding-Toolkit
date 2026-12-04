import { tr, Tx } from "./i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { planMove, verticesToMove, type ConnectMode, type Matrix4Elements } from "../src/mesh-transform";
import { shortcutLabel, shortcutMatches, subscribeShortcuts } from "./shortcuts";
import { hex, type PckDocument } from "../src/pck";
import { applyAnchorRotation } from "./anchor-rotation";
import { anchorWorldPosition, matchLodEntries, resolveGroupShaderId, resolvePieceId, type MeshGeometry } from "../src/mesh";
import { hexToRgb, rgbToHex, shaderColorRgb } from "./shader-color";
import { PieceIdChip, ShaderIdChip } from "./piece-id-chip";
import { registerDiagnosticViewer } from "./diagnostics";
import { countOf, flagsOf, triangleCount, type SelectMode, type SimilarScope, type TriangleCommand, type TriangleFlags } from "./mesh-selection";
import { ContextMenu, type ContextMenuState } from "./context-menu";
import { ToolMenu, ToolMenuItem } from "./tool-menu";
import { loadGamePaint, NO_LIGHTS, saveGamePaint, useGameMaterials, writeShaderGroups, type GameLights } from "./game-look";

type ActiveCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;
type ViewDirection = "front" | "back" | "left" | "right" | "top" | "bottom";
type Projection = "perspective" | "orthographic";
type RenderMode = "solid" | "wireframe" | "solid-wire";
/** What the pieces are drawn with. Random colors are the per-shader colors, with no relation to the material. */
type Look = "game" | "random" | "uv" | "wireframe";
const LOOK_LABELS: Record<Look, string> = { game: "Game look", random: "Random colors", uv: "UV Checker", wireframe: "Wireframe" };
const VIEW_LABELS: Record<ViewDirection, string> = { front: "Front", back: "Back", left: "Left", right: "Right", top: "Top", bottom: "Bottom" };
export type MeshSelection = { meshName: string; meshId: number; shaderId: number | null; group: number | null; triangleIndex: number | null };
type Rgba = [number, number, number, number];

type ViewerRuntime = {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  perspectiveCamera: THREE.PerspectiveCamera;
  orthographicCamera: THREE.OrthographicCamera;
  camera: ActiveCamera;
  controls: OrbitControls;
  modelGroup: THREE.Group;
  grid: THREE.GridHelper;
  raycaster: THREE.Raycaster;
  edgesMaterial: THREE.LineBasicMaterial;
  selectionMaterial: THREE.MeshBasicMaterial;
  pickMaterial: THREE.ShaderMaterial;
  uvChecker: THREE.Texture;
  transformControls: TransformControls;
  /** What the gizmo moves: sits on the selection's pivot, turned to the chosen orientation. */
  gizmoTarget: THREE.Object3D;
};
type TransformMode = "translate" | "rotate" | "scale";
/** Global: the world axes. Normal: Z along the selection's average normal (Blender's Normal orientation). */
type GizmoOrientation = "global" | "normal";
const TRANSFORM_MODE_KEY = "mc3pae.meshTransformMode";
const GIZMO_ORIENTATION_KEY = "mc3pae.meshGizmoOrientation";
const GIZMO_SHOWN_KEY = "mc3pae.meshGizmoShown";
const CONNECT_MODE_KEY = "mc3pae.meshConnectMode";
const AXIS_NAMES = ["X", "Y", "Z"] as const;
const AXIS_COLORS = [0xff4040, 0x60e040, 0x4080ff];
/** A G / R / S transform that follows the mouse, Blender style. `constraint` locks it to one axis of
 *  the orientation, or (plane) to the other two. */
type ModalConstraint = { axis: 0 | 1 | 2; plane: boolean } | null;
const TRANSFORM_LABELS: Record<TransformMode, string> = { translate: "Move", rotate: "Rotate", scale: "Scale" };
// Shift while dragging: 15 degree turns, 1 cm moves, 10% scale steps.
const ROTATION_SNAP = THREE.MathUtils.degToRad(15), TRANSLATION_SNAP = 0.01, SCALE_SNAP = 0.1;
/** A gizmo drag: where the gizmo started and, per piece, the vertices it moves and where they were. */
type TransformDrag = { start: THREE.Matrix4; pieces: { object: THREE.Mesh; parsed: MeshGeometry; triangles: number[]; vertices: number[]; original: Float32Array }[] };
export type TransformRequest = { meshName: string; triangles: number[]; matrix: Matrix4Elements; mode: ConnectMode };
type TriangleHit = { parsed: MeshGeometry; triangle: number };
type BoxRect = { left: number; top: number; right: number; bottom: number };
type SelectTool = "none" | "box" | "brush";
type PickBuffer = { pixels: Uint8Array; width: number; height: number; ratio: number; ranges: { name: string; faceMap: Uint32Array; start: number }[] };
/** The circle's radius in CSS pixels, kept between sessions (a per-viewer convenience). */
const BRUSH_RADIUS_KEY = "mc3pae.brushRadius";
const BRUSH_MIN = 4, BRUSH_MAX = 300;
function loadBrushRadius() { try { const value = Number(localStorage.getItem(BRUSH_RADIUS_KEY)); return value >= BRUSH_MIN && value <= BRUSH_MAX ? value : 30; } catch { return 30; } }

const VIEW_OFFSETS: Record<ViewDirection, THREE.Vector3> = {
  front: new THREE.Vector3(0, 0, -1), back: new THREE.Vector3(0, 0, 1),
  left: new THREE.Vector3(-1, 0, 0), right: new THREE.Vector3(1, 0, 0),
  top: new THREE.Vector3(0, 1, 0), bottom: new THREE.Vector3(0, -1, 0),
};
const VIEW_UP: Record<ViewDirection, THREE.Vector3> = {
  front: new THREE.Vector3(0, 1, 0), back: new THREE.Vector3(0, 1, 0),
  left: new THREE.Vector3(0, 1, 0), right: new THREE.Vector3(0, 1, 0),
  top: new THREE.Vector3(0, 0, -1), bottom: new THREE.Vector3(0, 0, 1),
};
const PERSPECTIVE_FOV = 42;
function frameOrthographic(camera: THREE.OrthographicCamera, distance: number, aspect: number) {
  const halfHeight = Math.max(distance * Math.tan((PERSPECTIVE_FOV * Math.PI / 180) / 2), 0.05);
  camera.left = -halfHeight * aspect; camera.right = halfHeight * aspect;
  camera.top = halfHeight; camera.bottom = -halfHeight;
  camera.zoom = 1;
  camera.updateProjectionMatrix();
}
const UV_CHECKER_URL = new URL("./assets/uv-checker.png", import.meta.url).href;
const CHECKERBOARD = "repeating-conic-gradient(#3a4038 0% 25%,#20241e 0% 50%) 0 0/10px 10px";
// Box selection without X-ray renders each visible triangle in a flat color that encodes its number
// (id + 1 over 24 bits of RGB) and reads back the pixels under the box, so only what the camera
// actually sees gets picked.
const PICK_VERTEX_SHADER = "attribute vec3 pickColor; varying vec3 vPickColor; void main() { vPickColor = pickColor; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }";
const PICK_FRAGMENT_SHADER = "varying vec3 vPickColor; void main() { gl_FragColor = vec4(vPickColor, 1.0); }";
const DRAG_THRESHOLD = 4;
/** Composite shaders whose child the Game look lets you pick, by the local that selects it. */
const COMPOSITE_CHOICES: Record<string, { label: string; options: string[] }> = {
  HoodShaderIdx: { label: "Hood", options: ["Paint", "Carbon"] },
  TaillightCasingShaderIdx: { label: "Light casing", options: ["Paint", "Carbon", "Chrome"] },
};

/** Writes the piece's visible triangles (in order) into the front of the geometry's index and limits
 *  the draw range to them; returns which triangle each drawn face is. The index buffer keeps its full
 *  size so hiding and revealing never allocate a new GPU buffer. */
function writeVisibleIndex(geometry: THREE.BufferGeometry, parsed: MeshGeometry, hidden: Uint8Array | null, only: Uint8Array | null = null) {
  const index = geometry.getIndex()!;
  const array = index.array as Uint32Array;
  const faces: number[] = [];
  for (let triangle = 0; triangle < triangleCount(parsed); triangle += 1) {
    if (hidden?.[triangle] || (only && !only[triangle])) continue;
    const at = faces.length * 3; const from = triangle * 3;
    array[at] = parsed.indices[from]; array[at + 1] = parsed.indices[from + 1]; array[at + 2] = parsed.indices[from + 2];
    faces.push(triangle);
  }
  geometry.setDrawRange(0, faces.length * 3);
  index.needsUpdate = true;
  return Uint32Array.from(faces);
}

/** A world-space change as the piece's own coordinates see it: W^-1 * delta * W. */
function pieceMatrix(object: THREE.Object3D, delta: THREE.Matrix4) {
  return object.matrixWorld.clone().invert().multiply(delta).multiply(object.matrixWorld);
}

/** Frees a piece object's GPU data, with its edge lines and selection overlay. The materials those
 *  children use are shared by the whole viewer and stay. */
function disposePieceObject(object: THREE.Mesh) {
  for (const child of object.children) (child as THREE.Mesh).geometry?.dispose();
  object.geometry?.dispose();
  // The piece's own material; the Game look materials are shared by every piece and owned by the viewer.
  (object.userData.baseMaterial as THREE.Material | undefined)?.dispose();
}

/**
 * "Assign shader ▾": moves the selected triangles to the slot of the chosen shader in each piece.
 * Lists the car's shader bank by name, the shaders the selected pieces already use first.
 */
function AssignShaderMenu({ bank, used, selectedCount, getColor, onPick }: { bank: { id: number; name: string }[] | null; used: number[]; selectedCount: number; getColor(id: number): Rgba; onPick(shaderId: number): void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const close = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); }; window.addEventListener("mousedown", close); return () => window.removeEventListener("mousedown", close); }, []);
  const disabled = !bank || !selectedCount;
  const row = (entry: { id: number; name: string }) => {
    const [r, g, b] = getColor(entry.id);
    return <button key={entry.id} type="button" className="assign-shader-row" onClick={() => { setOpen(false); onPick(entry.id); }}>
      <i style={{ background: `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})` }} /><span>{hex(entry.id, 2)}</span><em>{entry.name || tr("(unnamed)")}</em>
    </button>;
  };
  const inUse = bank ? used.map((id) => bank[id]).filter(Boolean) : [];
  return <div className="assign-shader" ref={ref}>
    <button className={open ? "active" : ""} disabled={disabled} onClick={() => setOpen((value) => !value)} title={!bank ? tr("This car's shader list wasn't found, so there is nothing to assign") : !selectedCount ? tr("Select triangles first") : tr("Move the selected triangles to another shader. Each piece moves them into its slot with that shader, or a new slot when it has none. The file changes; Undo reverts it.")}>{tr("Assign shader ▾")}</button>
    {open && bank && <div className="assign-shader-menu">
      <p><Tx t="Move {0} selected triangles to:" v={[selectedCount.toLocaleString()]} /></p>
      {inUse.length > 0 && <><strong>{tr("In the selected parts")}</strong>{inUse.map(row)}</>}
      <strong>{tr("All shaders of this car")}</strong>
      {bank.map(row)}
    </div>}
  </div>;
}

function ShaderChip({ id, name, rgba, active, onRgbChange, onAlphaChange, onSelectTriangles, onOpenMenu }: { id: number; name: string; rgba: Rgba; active: boolean; onRgbChange(hex: string): void; onAlphaChange(alpha: number): void; onSelectTriangles(deselect: boolean): void; onOpenMenu(x: number, y: number): void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const close = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); }; window.addEventListener("mousedown", close); return () => window.removeEventListener("mousedown", close); }, []);
  const [r, g, b, a] = rgba;
  const [r255, g255, b255] = [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  const solidCss = `rgb(${r255} ${g255} ${b255})`;
  const rgbaCss = `rgba(${r255}, ${g255}, ${b255}, ${a})`;
  const alphaTrack = { "--alpha-track": `linear-gradient(to right, transparent, ${solidCss}), ${CHECKERBOARD}` } as React.CSSProperties;
  return <div className={`shader-legend-chip ${active ? "active" : ""}`} ref={ref} onContextMenu={(event) => { event.preventDefault(); onOpenMenu(event.clientX, event.clientY); }}>
    {/* `background`, not backgroundImage: the checkerboard carries its position/size, which only the shorthand accepts. */}
    <button type="button" className="shader-swatch" style={{ background: `linear-gradient(${rgbaCss}, ${rgbaCss}), ${CHECKERBOARD}` }} onClick={(event) => { if (event.shiftKey) onSelectTriangles(event.ctrlKey || event.metaKey); else setOpen((value) => !value); }} title={tr(`Shader ${hex(id, 2)}${name ? ` ${name}` : ""} — click to recolor, Shift-click to select its triangles (Ctrl+Shift to deselect)`)} />
    <span>{hex(id, 2)}</span>
    {open && <div className="shader-picker-popover">
      <input type="color" className="shader-picker-color" value={rgbToHex([r, g, b])} onChange={(event) => onRgbChange(event.target.value)} />
      <input type="range" className="alpha-slider" style={alphaTrack} min={0} max={100} value={Math.round(a * 100)} onChange={(event) => onAlphaChange(Number(event.target.value) / 100)} />
      <div className="shader-picker-readout"><span>{hex(id, 2)}</span><span>{Math.round(a * 100)}%</span></div>
    </div>}
  </div>;
}

export function MeshEditorViewer({ meshes, visibleNames, document, selection, onSelect, onPieceContextMenu, onRevealPiece, onEditPieceId, onEditGroupShader, onUndo, onRedo, canUndo, canRedo, selectedTriangles, hiddenTriangles, onTriangleCommand, shaderBank, onAssignShader, onTransformSelection, onLookNote, assetsRoot, textureVersion = 0, onExportMaterials }: {
  meshes: MeshGeometry[];
  visibleNames: Set<string>;
  document: PckDocument | null;
  selection: MeshSelection | null;
  onSelect(selection: MeshSelection | null): void;
  onPieceContextMenu(mesh: MeshGeometry, x: number, y: number): void;
  onRevealPiece(meshName: string): void;
  onEditPieceId(newId: number): void;
  onEditGroupShader(group: number, newId: number): void;
  onUndo(): void;
  onRedo(): void;
  canUndo: boolean;
  canRedo: boolean;
  selectedTriangles: TriangleFlags;
  hiddenTriangles: TriangleFlags;
  onTriangleCommand(command: TriangleCommand): void;
  shaderBank: { id: number; name: string }[] | null;
  onAssignShader(shaderId: number): void;
  /** Writes a gizmo drag to the files; returns why nothing was written, or null. */
  onTransformSelection(pieces: TransformRequest[]): string | null;
  /** The Game look's texture note (loading, ASSETS not found, missing textures), shown in the status bar; "" when none. */
  onLookNote(note: string): void;
  /** The game's ASSETS folder for the shown car, where the Game look finds shared textures; null when unknown. */
  assetsRoot: string | null;
  /** Bumped when the car's own textures change (Update atlas), so the Game look redraws them. */
  textureVersion?: number;
  onExportMaterials(): void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const marqueeRef = useRef<HTMLDivElement>(null);
  const brushRef = useRef<HTMLDivElement>(null);
  const runtimeRef = useRef<ViewerRuntime | null>(null);
  const objectsRef = useRef(new Map<THREE.Object3D, MeshGeometry>());
  const edgesRef = useRef(new Map<THREE.Object3D, THREE.LineSegments>());
  // Per piece object: which triangle each drawn face is (hidden ones are left out of the index),
  // the hidden flags that index was written for, and the overlay that tints the selection.
  const faceMapsRef = useRef(new Map<THREE.Object3D, Uint32Array>());
  const appliedHiddenRef = useRef(new Map<THREE.Object3D, Uint8Array | null>());
  const overlaysRef = useRef(new Map<THREE.Object3D, THREE.Mesh>());
  const fittedRef = useRef(false);
  const documentRef = useRef(document);
  const contextMenuRef = useRef(onPieceContextMenu);
  const revealRef = useRef(onRevealPiece);
  const commandRef = useRef(onTriangleCommand);
  const transformRef = useRef(onTransformSelection);
  // Menu hints show the current combos; redraw when they are changed in Help.
  const [, setShortcutTick] = useState(0);
  useEffect(() => subscribeShortcuts(() => setShortcutTick((value) => value + 1)), []);
  const selectedRef = useRef(selectedTriangles);
  const hiddenRef = useRef(hiddenTriangles);
  const [projection, setProjection] = useState<Projection>("perspective");
  const [viewDirection, setViewDirection] = useState<ViewDirection>("front");
  // Game look: each shader drawn like the game's (textures, paint, chrome, glass, lights).
  const [look, setLook] = useState<Look>("game");
  const [wireOverlay, setWireOverlay] = useState(false);
  const renderMode: RenderMode = look === "wireframe" ? "wireframe" : wireOverlay ? "solid-wire" : "solid";
  const renderModeRef = useRef(renderMode);
  const uvChecker = look === "uv";
  const [materialMenu, setMaterialMenu] = useState<ContextMenuState | null>(null);
  const [paint, setPaint] = useState(loadGamePaint);
  const [lights, setLights] = useState<GameLights>(NO_LIGHTS);
  const [composite, setComposite] = useState<Record<string, number>>({});
  const gameOptions = useMemo(() => ({ paint, lights, composite }), [paint, lights, composite]);
  const getRenderer = useCallback(() => runtimeRef.current?.renderer ?? null, []);
  const game = useGameMaterials({ enabled: look === "game", document, getRenderer, assetsRoot, options: gameOptions, meshes, textureVersion });
  const carShaders = game.shaders;
  // Without a shader list there's nothing to draw the Game look from.
  const shownLook: Look = look === "game" && !carShaders ? "random" : look;
  /** Material per shader ID while the Game look is on, shared by every piece (see writeShaderGroups). */
  const gameMaterialsRef = useRef<THREE.Material[] | null>(null);
  // Selection tool on the left button: none (orbit), box or brush.
  const [tool, setTool] = useState<SelectTool>("none");
  const [xray, setXray] = useState(false);
  // On by default: the tab is about shaders, so Linked normally means "this patch of this shader".
  const [delimitShader, setDelimitShader] = useState(true);
  const [similarScope, setSimilarScope] = useState<SimilarScope>("part");
  const toolsRef = useRef({ tool, xray, delimitShader, similarScope });
  // Transform gizmo over the selected triangles.
  const [transformMode, setTransformMode] = useState<TransformMode>(() => { try { const value = localStorage.getItem(TRANSFORM_MODE_KEY); return value === "rotate" || value === "scale" ? value : "translate"; } catch { return "translate"; } });
  const [orientation, setOrientation] = useState<GizmoOrientation>(() => { try { return localStorage.getItem(GIZMO_ORIENTATION_KEY) === "normal" ? "normal" : "global"; } catch { return "global"; } });
  useEffect(() => { try { localStorage.setItem(TRANSFORM_MODE_KEY, transformMode); localStorage.setItem(GIZMO_ORIENTATION_KEY, orientation); } catch { /* storage unavailable */ } }, [transformMode, orientation]);
  // The drag gizmo is optional: G / R / S follow the mouse without it. Off until turned on.
  const [showGizmo, setShowGizmo] = useState(() => { try { return localStorage.getItem(GIZMO_SHOWN_KEY) === "true"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem(GIZMO_SHOWN_KEY, String(showGizmo)); } catch { /* storage unavailable */ } }, [showGizmo]);
  const modalRef = useRef<HTMLDivElement>(null);
  // Detach: only what the file joins to the selection moves (src/mesh-transform.ts). Stretch: every
  // corner at the same place moves too, so the neighbours stretch.
  const [connectMode, setConnectMode] = useState<ConnectMode>(() => { try { return localStorage.getItem(CONNECT_MODE_KEY) === "stretch" ? "stretch" : "detach"; } catch { return "detach"; } });
  useEffect(() => { try { localStorage.setItem(CONNECT_MODE_KEY, connectMode); } catch { /* storage unavailable */ } }, [connectMode]);
  const connectModeRef = useRef(connectMode);
  useEffect(() => { connectModeRef.current = connectMode; }, [connectMode]);
  // G / R / S on a selection whose edge cuts a strip: asked first, then started.
  const [edgePrompt, setEdgePrompt] = useState<TransformMode | null>(null);
  const startModalRef = useRef<((mode: TransformMode) => void) | null>(null);
  const pendingModalRef = useRef<TransformMode | null>(null);
  const dragRef = useRef<TransformDrag | null>(null);
  useEffect(() => {
    documentRef.current = document; contextMenuRef.current = onPieceContextMenu; revealRef.current = onRevealPiece;
    commandRef.current = onTriangleCommand; transformRef.current = onTransformSelection; selectedRef.current = selectedTriangles; hiddenRef.current = hiddenTriangles;
    renderModeRef.current = renderMode; toolsRef.current = { tool, xray, delimitShader, similarScope };
  });
  const [colorOverrides, setColorOverrides] = useState<Map<number, Rgba>>(new Map());
  const getColor = useCallback((shaderId: number): Rgba => {
    const override = colorOverrides.get(shaderId);
    if (override) return override;
    const [r, g, b] = shaderColorRgb(shaderId);
    return [r, g, b, 1];
  }, [colorOverrides]);
  const setShaderRgb = useCallback((shaderId: number, hexColor: string) => {
    setColorOverrides((current) => { const next = new Map(current); const [r, g, b] = hexToRgb(hexColor); next.set(shaderId, [r, g, b, getColor(shaderId)[3]]); return next; });
  }, [getColor]);
  const setShaderAlpha = useCallback((shaderId: number, alpha: number) => {
    setColorOverrides((current) => { const next = new Map(current); const [r, g, b] = getColor(shaderId); next.set(shaderId, [r, g, b, alpha]); return next; });
  }, [getColor]);

  const visible = useMemo(() => meshes.filter((mesh) => visibleNames.has(mesh.name)), [meshes, visibleNames]);
  const shaderLegend = useMemo(() => {
    const counts = new Map<number, number>();
    for (const mesh of visible) for (const id of mesh.groupShaderIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    return [...counts.keys()].sort((a, b) => a - b);
  }, [visible]);
  const visibleTriangleCount = useMemo(() => visible.reduce((sum, mesh) => sum + mesh.triangles, 0), [visible]);
  const selectedCount = useMemo(() => visible.reduce((sum, mesh) => sum + countOf(selectedTriangles, mesh), 0), [visible, selectedTriangles]);
  const selectedPieces = useMemo(() => visible.filter((mesh) => countOf(selectedTriangles, mesh) > 0).length, [visible, selectedTriangles]);
  const hiddenCount = useMemo(() => visible.reduce((sum, mesh) => sum + countOf(hiddenTriangles, mesh), 0), [visible, hiddenTriangles]);
  const selectedPartShaders = useMemo(() => [...new Set(visible.filter((mesh) => countOf(selectedTriangles, mesh) > 0).flatMap((mesh) => mesh.groupShaderIds))].sort((a, b) => a - b), [visible, selectedTriangles]);
  const selectionLodMatches = useMemo(() => (selection && document ? matchLodEntries(selection.meshName, document) : []), [selection, document]);
  // Multiple matches are only a real problem (blocking edits) when they disagree on the current ID —
  // a piece intentionally listed at HLOD *and* MLOD *and* LLOD with the same ID is normal, not ambiguous.
  const selectionLodIdsAgree = selectionLodMatches.length > 0 && new Set(selectionLodMatches.map((entry) => entry.meshId)).size === 1;
  const canEditId = selectionLodMatches.length > 0 && selectionLodIdsAgree;

  const fitCamera = useCallback(() => {
    const runtime = runtimeRef.current; const host = hostRef.current;
    if (!runtime || !host || !runtime.modelGroup.children.length) return;
    const box = new THREE.Box3().setFromObject(runtime.modelGroup);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.x, size.y, size.z, 1);
    const distance = radius * 1.55;
    runtime.controls.target.copy(center);
    runtime.camera.position.copy(center).add(new THREE.Vector3(1.15, 0.72, 1.35).normalize().multiplyScalar(distance));
    runtime.camera.up.set(0, 1, 0);
    runtime.camera.near = Math.max(radius / 1000, 0.002);
    runtime.camera.far = Math.max(radius * 100, 100);
    if (runtime.camera instanceof THREE.OrthographicCamera) frameOrthographic(runtime.camera, distance, host.clientWidth / Math.max(host.clientHeight, 1));
    runtime.camera.updateProjectionMatrix();
    runtime.controls.update();
  }, []);

  const applyView = useCallback((direction: ViewDirection) => {
    const runtime = runtimeRef.current; if (!runtime) return;
    const target = runtime.controls.target.clone();
    const distance = Math.max(runtime.camera.position.distanceTo(target), 0.5);
    runtime.camera.up.copy(VIEW_UP[direction]);
    runtime.camera.position.copy(target).addScaledVector(VIEW_OFFSETS[direction], distance);
    runtime.camera.lookAt(target);
    runtime.controls.update();
  }, []);

  const clearPieceMaps = () => {
    objectsRef.current.clear(); edgesRef.current.clear(); faceMapsRef.current.clear(); appliedHiddenRef.current.clear(); overlaysRef.current.clear();
  };
  /** Leaves the piece's hidden triangles out of what is drawn, raycast and outlined. */
  const applyHidden = (object: THREE.Mesh, parsed: MeshGeometry) => {
    const runtime = runtimeRef.current; if (!runtime) return;
    const hidden = flagsOf(hiddenRef.current, parsed);
    const faceMap = writeVisibleIndex(object.geometry, parsed, hidden);
    writeShaderGroups(object.geometry, parsed, faceMap);
    faceMapsRef.current.set(object, faceMap);
    appliedHiddenRef.current.set(object, hidden);
    const previous = edgesRef.current.get(object);
    if (previous) { object.remove(previous); previous.geometry.dispose(); }
    // Every triangle edge, like Blender's wireframe — not EdgesGeometry, which leaves out the edges
    // between faces in the same plane (a flat quad's diagonal). WireframeGeometry reads the whole
    // index, not the draw range, so it gets a trimmed copy. That copy is never drawn (and never
    // disposed: it shares the position buffer with the piece).
    const visibleOnly = new THREE.BufferGeometry();
    visibleOnly.setAttribute("position", object.geometry.getAttribute("position"));
    visibleOnly.setIndex(new THREE.BufferAttribute((object.geometry.getIndex()!.array as Uint32Array).slice(0, faceMap.length * 3), 1));
    const edges = new THREE.LineSegments(new THREE.WireframeGeometry(visibleOnly), runtime.edgesMaterial);
    edges.renderOrder = 3;
    edges.visible = renderModeRef.current === "solid-wire";
    object.add(edges);
    edgesRef.current.set(object, edges);
  };
  /** Tints the piece's selected triangles with an overlay that shares the piece's positions. */
  const applySelection = (object: THREE.Mesh, parsed: MeshGeometry) => {
    const runtime = runtimeRef.current; if (!runtime) return;
    const selected = flagsOf(selectedRef.current, parsed);
    let overlay = overlaysRef.current.get(object);
    if (!selected) { if (overlay) overlay.visible = false; return; }
    if (!overlay) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", object.geometry.getAttribute("position"));
      geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(triangleCount(parsed) * 3), 1));
      overlay = new THREE.Mesh(geometry, runtime.selectionMaterial);
      overlay.renderOrder = 2;
      object.add(overlay);
      overlaysRef.current.set(object, overlay);
    }
    const drawn = writeVisibleIndex(overlay.geometry, parsed, flagsOf(hiddenRef.current, parsed), selected);
    overlay.visible = drawn.length > 0;
  };


  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0e0c);
    scene.fog = new THREE.Fog(0x0b0e0c, 14, 34);
    const perspectiveCamera = new THREE.PerspectiveCamera(PERSPECTIVE_FOV, 1, 0.01, 200);
    const orthographicCamera = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.01, 200);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.domElement.className = "viewer-canvas";
    host.appendChild(renderer.domElement);
    const controls = new OrbitControls(perspectiveCamera, renderer.domElement);
    controls.enableDamping = true; controls.dampingFactor = 0.08; controls.screenSpacePanning = true; controls.minDistance = 0.25; controls.maxDistance = 80;
    const modelGroup = new THREE.Group(); scene.add(modelGroup);
    const grid = new THREE.GridHelper(20, 40, 0x4a5c36, 0x222a23); scene.add(grid);
    const axes = new THREE.AxesHelper(0.65); axes.position.set(-0.01, 0.01, -0.01); scene.add(axes);
    scene.add(new THREE.HemisphereLight(0xdce8d8, 0x151915, 2.3));
    const key = new THREE.DirectionalLight(0xffffff, 1.4); key.position.set(4, 7, 5); scene.add(key);
    // Transparent only to be drawn in the late pass, after the selection tint, so it never covers the lines.
    const edgesMaterial = new THREE.LineBasicMaterial({ color: 0x000000, transparent: true });
    // MC3 stores V pointing down (the OBJ export writes 1 - v), so the image is sampled from its top
    // row at v = 0 — the same placement Blender shows for an exported OBJ.
    const uvChecker = new THREE.TextureLoader().load(UV_CHECKER_URL);
    uvChecker.flipY = false;
    uvChecker.colorSpace = THREE.SRGBColorSpace;
    uvChecker.wrapS = uvChecker.wrapT = THREE.RepeatWrapping;
    uvChecker.anisotropy = renderer.capabilities.getMaxAnisotropy();

    const selectionMaterial = new THREE.MeshBasicMaterial({ color: 0xff9a1f, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
    const pickMaterial = new THREE.ShaderMaterial({ vertexShader: PICK_VERTEX_SHADER, fragmentShader: PICK_FRAGMENT_SHADER, side: THREE.DoubleSide });

    const gizmoTarget = new THREE.Object3D(); scene.add(gizmoTarget);
    const transformControls = new TransformControls(perspectiveCamera, renderer.domElement);
    transformControls.attach(gizmoTarget);
    scene.add(transformControls.getHelper());
    /** Puts each dragged vertex where the gizmo's change since the drag began takes it, for display only. */
    const previewDrag = (drag: TransformDrag, delta: THREE.Matrix4) => {
      const point = new THREE.Vector3();
      for (const piece of drag.pieces) {
        const attribute = piece.object.geometry.getAttribute("position") as THREE.BufferAttribute;
        const local = pieceMatrix(piece.object, delta);
        piece.vertices.forEach((vertex, k) => {
          point.set(piece.original[k * 3], piece.original[k * 3 + 1], piece.original[k * 3 + 2]).applyMatrix4(local);
          attribute.setXYZ(vertex, point.x, point.y, point.z);
        });
        attribute.needsUpdate = true;
        piece.object.geometry.computeBoundingSphere();
      }
    };
    const dragDelta = (drag: TransformDrag) => { gizmoTarget.updateMatrixWorld(); return gizmoTarget.matrixWorld.clone().multiply(drag.start.clone().invert()); };
    /** The selected triangles of every shown piece, with their welded vertices and where they are now. */
    const collectDrag = (): TransformDrag | null => {
      gizmoTarget.updateMatrixWorld();
      const pieces: TransformDrag["pieces"] = [];
      for (const [object, parsed] of objectsRef.current) {
        const flags = flagsOf(selectedRef.current, parsed); if (!flags) continue;
        const triangles: number[] = []; flags.forEach((flag, triangle) => { if (flag) triangles.push(triangle); });
        const vertices = verticesToMove(parsed, triangles, connectModeRef.current);
        const original = new Float32Array(vertices.length * 3);
        vertices.forEach((vertex, k) => { original[k * 3] = parsed.positions[vertex * 3]; original[k * 3 + 1] = parsed.positions[vertex * 3 + 1]; original[k * 3 + 2] = parsed.positions[vertex * 3 + 2]; });
        object.updateWorldMatrix(true, false);
        pieces.push({ object: object as THREE.Mesh, parsed, triangles, vertices, original });
      }
      return pieces.length ? { start: gizmoTarget.matrixWorld.clone(), pieces } : null;
    };
    /** Writes a finished transform (world-space change since the start) to the files; puts the preview
     *  back when nothing was written. */
    const commitDrag = (drag: TransformDrag, delta: THREE.Matrix4) => {
      const identity = delta.elements.every((value, k) => Math.abs(value - (k % 5 === 0 ? 1 : 0)) < 1e-9);
      const restore = () => { previewDrag(drag, new THREE.Matrix4()); drag.start.decompose(gizmoTarget.position, gizmoTarget.quaternion, gizmoTarget.scale); gizmoTarget.updateMatrixWorld(); };
      if (identity) { restore(); return; }
      const failure = transformRef.current(drag.pieces.map(({ object, parsed, triangles }) => ({ meshName: parsed.name, triangles, matrix: Array.from(pieceMatrix(object, delta).elements), mode: connectModeRef.current })));
      if (failure) restore();
      gizmoTarget.scale.set(1, 1, 1);
    };
    transformControls.addEventListener("dragging-changed", (event) => {
      controls.enabled = !event.value;
      if (event.value) { dragRef.current = collectDrag(); return; }
      const drag = dragRef.current; dragRef.current = null;
      if (drag) commitDrag(drag, dragDelta(drag));
    });

    // G / R / S: the selection follows the mouse until a click (or Enter) confirms or Esc (or a right
    // click) cancels. X / Y / Z lock it to that axis of the chosen orientation, Shift+X / Y / Z to the
    // plane of the other two; the same key again unlocks. Ctrl snaps.
    let modal: { mode: TransformMode; drag: TransformDrag; pivot: THREE.Vector3; basis: THREE.Quaternion; start: { x: number; y: number }; mouse: { x: number; y: number }; constraint: ModalConstraint; snap: boolean; angle: number; lastAngle: number; gizmoWasVisible: boolean } | null = null;
    const constraintLines = new THREE.Group(); scene.add(constraintLines);
    const rayAt = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
      const caster = new THREE.Raycaster(); caster.setFromCamera(ndc, runtimeRef.current!.camera);
      return caster.ray;
    };
    const screenOf = (point: THREE.Vector3) => {
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = point.clone().project(runtimeRef.current!.camera);
      return { x: rect.left + (ndc.x + 1) / 2 * rect.width, y: rect.top + (1 - ndc.y) / 2 * rect.height };
    };
    const axisOf = (basis: THREE.Quaternion, axis: number) => new THREE.Vector3(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0).applyQuaternion(basis);
    /** Where the mouse ray meets a plane through the pivot; null when it runs along the plane. */
    const onPlane = (clientX: number, clientY: number, pivot: THREE.Vector3, normal: THREE.Vector3) => {
      const ray = rayAt(clientX, clientY);
      const denominator = ray.direction.dot(normal);
      if (Math.abs(denominator) < 1e-6) return null;
      const t = pivot.clone().sub(ray.origin).dot(normal) / denominator;
      return ray.origin.clone().addScaledVector(ray.direction, t);
    };
    const viewDirection = () => runtimeRef.current!.camera.getWorldDirection(new THREE.Vector3());
    /** The world-space change the mouse makes now, with what it amounts to for the readout. */
    const modalDelta = (state: NonNullable<typeof modal>): { delta: THREE.Matrix4; readout: string } => {
      const { pivot, basis, constraint, start, mouse, snap } = state;
      const toPivot = new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z);
      const fromPivot = new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z);
      const view = viewDirection();
      if (state.mode === "translate") {
        let move = new THREE.Vector3();
        if (constraint && !constraint.plane) {
          // Along the axis: through the plane that holds the axis and faces the camera most.
          const axis = axisOf(basis, constraint.axis);
          const normal = view.clone().sub(axis.clone().multiplyScalar(view.dot(axis)));
          if (normal.lengthSq() > 1e-8) {
            normal.normalize();
            const a = onPlane(start.x, start.y, pivot, normal), b = onPlane(mouse.x, mouse.y, pivot, normal);
            if (a && b) move = axis.clone().multiplyScalar(b.clone().sub(a).dot(axis));
          }
        } else {
          const normal = constraint ? axisOf(basis, constraint.axis) : view.clone();
          // A plane seen edge-on moves in the view plane instead, without the locked axis.
          const usable = Math.abs(normal.dot(view)) > 0.05 ? normal : view.clone();
          const a = onPlane(start.x, start.y, pivot, usable), b = onPlane(mouse.x, mouse.y, pivot, usable);
          if (a && b) { move = b.clone().sub(a); if (constraint) move.addScaledVector(normal, -move.dot(normal)); }
        }
        const local = move.clone().applyQuaternion(basis.clone().invert());
        if (snap) local.set(Math.round(local.x / TRANSLATION_SNAP) * TRANSLATION_SNAP, Math.round(local.y / TRANSLATION_SNAP) * TRANSLATION_SNAP, Math.round(local.z / TRANSLATION_SNAP) * TRANSLATION_SNAP);
        move = local.clone().applyQuaternion(basis);
        const shown = constraint && !constraint.plane ? `${AXIS_NAMES[constraint.axis]} ${local.getComponent(constraint.axis).toFixed(4)} m` : `${local.x.toFixed(4)}, ${local.y.toFixed(4)}, ${local.z.toFixed(4)} m`;
        return { delta: new THREE.Matrix4().makeTranslation(move.x, move.y, move.z), readout: shown };
      }
      const centre = screenOf(pivot);
      if (state.mode === "rotate") {
        let angle = state.angle;
        if (snap) angle = Math.round(angle / ROTATION_SNAP) * ROTATION_SNAP;
        // Turning the mouse counterclockwise on screen turns the selection counterclockwise as seen.
        const towardViewer = view.clone().negate();
        let axis = towardViewer;
        if (constraint) { axis = axisOf(basis, constraint.axis); if (axis.dot(towardViewer) < 0) axis.negate(); }
        const rotation = new THREE.Matrix4().makeRotationAxis(axis.normalize(), angle);
        const degrees = THREE.MathUtils.radToDeg(constraint && axisOf(basis, constraint.axis).dot(towardViewer) < 0 ? -angle : angle);
        return { delta: toPivot.multiply(rotation).multiply(fromPivot), readout: `${constraint ? `${AXIS_NAMES[constraint.axis]} ` : ""}${degrees.toFixed(1)}°` };
      }
      const startDistance = Math.max(Math.hypot(start.x - centre.x, start.y - centre.y), 8);
      let factor = Math.hypot(mouse.x - centre.x, mouse.y - centre.y) / startDistance;
      if (snap) factor = Math.max(SCALE_SNAP, Math.round(factor / SCALE_SNAP) * SCALE_SNAP);
      factor = Math.max(factor, 1e-3);
      // Uniform, along one axis, or across the plane of the other two.
      const linear = new THREE.Matrix4();
      if (!constraint) linear.makeScale(factor, factor, factor);
      else {
        const axis = axisOf(basis, constraint.axis);
        const along = constraint.plane ? 1 : factor, across = constraint.plane ? factor : 1;
        const e = [0, 1, 2].flatMap((row) => [0, 1, 2].map((column) => (row === column ? across : 0) + (along - across) * axis.getComponent(row) * axis.getComponent(column)));
        linear.set(e[0], e[1], e[2], 0, e[3], e[4], e[5], 0, e[6], e[7], e[8], 0, 0, 0, 0, 1);
      }
      return { delta: toPivot.multiply(linear).multiply(fromPivot), readout: `${constraint ? `${constraint.plane ? "Shift+" : ""}${AXIS_NAMES[constraint.axis]} ` : ""}× ${factor.toFixed(3)}` };
    };
    const drawConstraint = (state: NonNullable<typeof modal>) => {
      for (const line of [...constraintLines.children]) { constraintLines.remove(line); (line as THREE.Line).geometry.dispose(); ((line as THREE.Line).material as THREE.Material).dispose(); }
      if (!state.constraint) return;
      const axes = state.constraint.plane ? [0, 1, 2].filter((axis) => axis !== state.constraint!.axis) : [state.constraint.axis];
      for (const axis of axes) {
        const direction = axisOf(state.basis, axis).multiplyScalar(50);
        const geometry = new THREE.BufferGeometry().setFromPoints([state.pivot.clone().sub(direction), state.pivot.clone().add(direction)]);
        const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: AXIS_COLORS[axis], depthTest: false, transparent: true, fog: false }));
        line.renderOrder = 5;
        constraintLines.add(line);
      }
    };
    const updateModal = () => {
      if (!modal) return;
      const { delta, readout } = modalDelta(modal);
      previewDrag(modal.drag, delta);
      const panel = modalRef.current;
      if (panel) {
        panel.hidden = false;
        const name = modal.mode === "translate" ? "Move" : modal.mode === "rotate" ? "Rotate" : "Scale";
        panel.firstElementChild!.textContent = `${tr(name)} · ${readout}`;
      }
    };
    const endModal = (confirm: boolean) => {
      const state = modal; if (!state) return;
      modal = null;
      controls.enabled = true;
      drawConstraint({ ...state, constraint: null });
      if (modalRef.current) modalRef.current.hidden = true;
      transformControls.getHelper().visible = state.gizmoWasVisible;
      if (confirm) commitDrag(state.drag, modalDelta(state).delta);
      else previewDrag(state.drag, new THREE.Matrix4());
    };
    const startModal = (mode: TransformMode) => {
      if (modal) { modal.mode = mode; modal.start = { ...modal.mouse }; modal.angle = 0; modal.lastAngle = 0; updateModal(); return; }
      if (transformControls.dragging) return;
      const drag = collectDrag(); if (!drag) return;
      const rect = renderer.domElement.getBoundingClientRect();
      const inside = hover && hover.x >= rect.left && hover.x <= rect.right && hover.y >= rect.top && hover.y <= rect.bottom;
      const mouse = inside ? { ...hover! } : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      modal = { mode, drag, pivot: gizmoTarget.position.clone(), basis: gizmoTarget.quaternion.clone(), start: { ...mouse }, mouse, constraint: null, snap: false, angle: 0, lastAngle: 0, gizmoWasVisible: transformControls.getHelper().visible };
      controls.enabled = false;
      transformControls.getHelper().visible = false;
      updateModal();
    };
    startModalRef.current = startModal;
    /** Starts G / R / S, or first asks what to do when the selection's edge cuts a strip. */
    const requestModal = (mode: TransformMode) => {
      if (!modal && connectModeRef.current === "detach" && edgeRef.current.cut > 0) { setEdgePrompt(mode); return; }
      startModal(mode);
    };
    const modalPointerMove = (event: PointerEvent) => {
      if (!modal) return;
      modal.mouse = { x: event.clientX, y: event.clientY };
      modal.snap = event.ctrlKey || event.metaKey;
      // The angle around the pivot on screen, accumulated so it can pass half a turn.
      const centre = screenOf(modal.pivot);
      const at = (point: { x: number; y: number }) => Math.atan2(-(point.y - centre.y), point.x - centre.x);
      let step = at(modal.mouse) - at(modal.start) - modal.lastAngle;
      step -= Math.round(step / (Math.PI * 2)) * Math.PI * 2;
      modal.lastAngle += step; modal.angle = modal.lastAngle;
      updateModal();
    };
    let swallowClick = false;
    const modalPointerDown = (event: PointerEvent) => {
      if (!modal) return;
      event.preventDefault(); event.stopPropagation();
      swallowClick = true;
      endModal(event.button === 0);
    };
    const modalKey = (event: KeyboardEvent) => {
      if (!modal) return;
      if (event.key === "Control" || event.key === "Meta") { modal.snap = event.type === "keydown"; updateModal(); return; }
      if (event.type !== "keydown" || ["Shift", "Alt", "AltGraph"].includes(event.key)) return;
      // Everything else stops here, so Undo or a selection key can't run in the middle of a transform.
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.key === "Escape") { endModal(false); return; }
      if (event.key === "Enter") { endModal(true); return; }
      const axis = ["KeyX", "KeyY", "KeyZ"].indexOf(event.code);
      if (axis >= 0) {
        const plane = event.shiftKey && modal.mode !== "rotate";
        const same = modal.constraint && modal.constraint.axis === axis && modal.constraint.plane === plane;
        modal.constraint = same ? null : { axis: axis as 0 | 1 | 2, plane };
        drawConstraint(modal); updateModal(); return;
      }
      if (shortcutMatches("meshes.move", event)) startModal("translate");
      else if (shortcutMatches("meshes.rotate", event)) startModal("rotate");
      else if (shortcutMatches("meshes.scale", event)) startModal("scale");
    };
    window.addEventListener("pointermove", modalPointerMove);
    window.addEventListener("pointerdown", modalPointerDown, { capture: true });
    window.addEventListener("keydown", modalKey, { capture: true });
    window.addEventListener("keyup", modalKey, { capture: true });
    transformControls.addEventListener("objectChange", () => { const drag = dragRef.current; if (drag) previewDrag(drag, dragDelta(drag)); });
    // A press on the gizmo isn't a click on the model: it neither picks, nor clears, nor starts a box.
    let gizmoPress = false;

    runtimeRef.current = { renderer, scene, perspectiveCamera, orthographicCamera, camera: perspectiveCamera, controls, modelGroup, grid, raycaster: new THREE.Raycaster(), edgesMaterial, selectionMaterial, pickMaterial, uvChecker, transformControls, gizmoTarget };
    const unregisterDiagnostics = registerDiagnosticViewer("Meshes", renderer, () => runtimeRef.current?.camera ?? perspectiveCamera, modelGroup);
    const resize = () => {
      const width = Math.max(host.clientWidth, 1); const height = Math.max(host.clientHeight, 1);
      renderer.setSize(width, height, false);
      const aspect = width / height;
      perspectiveCamera.aspect = aspect; perspectiveCamera.updateProjectionMatrix();
      const currentHalfHeight = (orthographicCamera.top - orthographicCamera.bottom) / 2 || 5;
      orthographicCamera.left = -currentHalfHeight * aspect; orthographicCamera.right = currentHalfHeight * aspect; orthographicCamera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize); observer.observe(host); resize();

    const pointer = new THREE.Vector2();
    /** The visible triangle under a screen point, if any. Hidden triangles aren't in the index, so the
     *  ray can't land on them; the face index it reports is mapped back to the piece's own numbering. */
    const hitAt = (clientX: number, clientY: number): TriangleHit | null => {
      const runtime = runtimeRef.current; if (!runtime) return null;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      runtime.raycaster.setFromCamera(pointer, runtime.camera);
      const hits = runtime.raycaster.intersectObjects(modelGroup.children, false);
      const hit = hits.find((item) => objectsRef.current.has(item.object));
      if (!hit || typeof hit.faceIndex !== "number") return null;
      const faceMap = faceMapsRef.current.get(hit.object);
      const triangle = faceMap ? faceMap[hit.faceIndex] : hit.faceIndex;
      return triangle === undefined ? null : { parsed: objectsRef.current.get(hit.object)!, triangle };
    };
    /** Shows the triangle under the cursor in the readout (or clears it) and returns it. */
    const pickAt = (event: MouseEvent, clearOnMiss = true) => {
      const hit = hitAt(event.clientX, event.clientY);
      if (!hit) { if (clearOnMiss) onSelect(null); return null; }
      const { parsed, triangle } = hit;
      const vertexIndex = parsed.indices[triangle * 3];
      const shaderId = parsed.vertexShaderIds[vertexIndex];
      const group = parsed.vertexGroupIndices[vertexIndex];
      const displayId = resolvePieceId(parsed.name, parsed.meshId, documentRef.current).displayId;
      onSelect({ meshName: parsed.name, meshId: displayId, shaderId, group, triangleIndex: triangle });
      return hit;
    };
    // The browser fires click (and contextmenu) at the end of a drag too, so a left drag that orbited
    // or drew a box, or a right drag that panned, doesn't count as a click.
    let leftDown: { x: number; y: number } | null = null;
    let rightDown: { x: number; y: number } | null = null;
    const moved = (start: { x: number; y: number } | null, event: MouseEvent) => start !== null && Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRAG_THRESHOLD;
    const handleClick = (event: MouseEvent) => {
      const start = leftDown; leftDown = null;
      if (swallowClick) { swallowClick = false; return; }
      if (gizmoPress) { gizmoPress = false; return; }
      if (moved(start, event)) return;
      // With the brush a press already painted its circle; the click that follows must not replace it.
      if (toolsRef.current.tool === "brush") return;
      const hit = pickAt(event, !event.shiftKey);
      if (hit) commandRef.current({ kind: "pick", meshName: hit.parsed.name, triangle: hit.triangle, toggle: event.shiftKey });
      else if (!event.shiftKey) commandRef.current({ kind: "clear" });
    };
    // Double-click also jumps the piece list to the picked piece, expanding its group.
    const handleDoubleClick = (event: MouseEvent) => { const hit = pickAt(event); if (hit) revealRef.current(hit.parsed.name); };
    const handleContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      if (swallowClick) { swallowClick = false; rightDown = null; return; }
      const start = rightDown; rightDown = null;
      if (moved(start, event)) return;
      const hit = pickAt(event);
      if (hit) contextMenuRef.current(hit.parsed, event.clientX, event.clientY);
    };

    // Box and brush selection: with either tool on, the left button selects (OrbitControls has its
    // left button switched off then, see the tool effect). The box selects what it covers when it
    // is released; the brush adds (Ctrl: removes) what passes under its circle while dragging.
    let box: { startX: number; startY: number; endX: number; endY: number } | null = null;
    let stroke: { id: number; buffer: PickBuffer | null; mode: SelectMode; done: Map<string, Set<number>> } | null = null;
    let strokes = 0;
    let hover: { x: number; y: number } | null = null;
    let brushRadius = loadBrushRadius();
    const drawMarquee = () => {
      const marquee = marqueeRef.current; if (!marquee) return;
      if (!box) { marquee.hidden = true; return; }
      marquee.hidden = false;
      marquee.style.left = `${Math.min(box.startX, box.endX)}px`; marquee.style.top = `${Math.min(box.startY, box.endY)}px`;
      marquee.style.width = `${Math.abs(box.endX - box.startX)}px`; marquee.style.height = `${Math.abs(box.endY - box.startY)}px`;
    };
    const localPoint = (event: MouseEvent) => { const rect = renderer.domElement.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top }; };
    const drawBrush = (point: { x: number; y: number } | null) => {
      const circle = brushRef.current; if (!circle) return;
      if (!point || toolsRef.current.tool !== "brush") { circle.hidden = true; return; }
      circle.hidden = false;
      circle.style.left = `${point.x - brushRadius}px`; circle.style.top = `${point.y - brushRadius}px`;
      circle.style.width = circle.style.height = `${brushRadius * 2}px`;
    };
    /** One dab of the brush: what lies under the circle and wasn't taken earlier in this stroke. */
    const paint = (point: { x: number; y: number }) => {
      if (!stroke) return;
      const inside = (x: number, y: number) => (x - point.x) ** 2 + (y - point.y) ** 2 <= brushRadius ** 2;
      const hits = stroke.buffer
        ? pickBufferHits(stroke.buffer, { left: point.x - brushRadius, right: point.x + brushRadius, top: point.y - brushRadius, bottom: point.y + brushRadius }, inside)
        : trianglesThrough(inside);
      const fresh = new Map<string, number[]>();
      for (const [name, list] of hits) {
        const done = stroke.done.get(name) ?? new Set<number>();
        const added = list.filter((triangle) => !done.has(triangle));
        added.forEach((triangle) => done.add(triangle));
        stroke.done.set(name, done);
        if (added.length) fresh.set(name, added);
      }
      if (fresh.size) commandRef.current({ kind: "box", hits: fresh, mode: stroke.mode, stroke: stroke.id });
    };
    const handlePointerDown = (event: PointerEvent) => {
      // TransformControls handles its own press first (its listener was added before this one).
      gizmoPress = event.button === 0 && transformControls.enabled && (transformControls.dragging || transformControls.axis !== null);
      if (gizmoPress) return;
      if (event.button === 0) leftDown = { x: event.clientX, y: event.clientY };
      if (event.button === 2) rightDown = { x: event.clientX, y: event.clientY };
      if (event.button !== 0) return;
      const point = localPoint(event);
      if (toolsRef.current.tool === "box") {
        box = { startX: point.x, startY: point.y, endX: point.x, endY: point.y };
        renderer.domElement.setPointerCapture(event.pointerId);
        drawMarquee();
      } else if (toolsRef.current.tool === "brush") {
        // The camera can't move during a stroke, so the visible-triangle buffer is rendered once.
        strokes += 1;
        stroke = { id: strokes, buffer: toolsRef.current.xray ? null : renderPickBuffer(), mode: event.ctrlKey || event.metaKey ? "remove" : "add", done: new Map() };
        renderer.domElement.setPointerCapture(event.pointerId);
        paint(point);
      }
    };
    const handlePointerMove = (event: PointerEvent) => {
      hover = { x: event.clientX, y: event.clientY };
      const point = localPoint(event);
      drawBrush(point);
      if (stroke) paint(point);
      if (!box) return;
      box.endX = point.x; box.endY = point.y;
      drawMarquee();
    };
    const handlePointerUp = (event: PointerEvent) => {
      if (event.button !== 0) return;
      if (stroke) { stroke = null; return; }
      if (!box) return;
      const finished = box; box = null; drawMarquee();
      // A box this small was a click; the click handler picks the triangle.
      if (Math.abs(finished.endX - finished.startX) <= DRAG_THRESHOLD && Math.abs(finished.endY - finished.startY) <= DRAG_THRESHOLD) return;
      const rect = { left: Math.min(finished.startX, finished.endX), right: Math.max(finished.startX, finished.endX), top: Math.min(finished.startY, finished.endY), bottom: Math.max(finished.startY, finished.endY) };
      const mode: SelectMode = event.shiftKey ? "add" : event.ctrlKey || event.metaKey ? "remove" : "replace";
      const inside = (x: number, y: number) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      if (toolsRef.current.xray) { commandRef.current({ kind: "box", hits: trianglesThrough(inside), mode }); return; }
      const buffer = renderPickBuffer();
      commandRef.current({ kind: "box", hits: buffer ? pickBufferHits(buffer, rect, () => true) : new Map(), mode });
    };
    const handlePointerLeave = () => { hover = null; drawBrush(null); };
    // Shift+wheel sizes the brush. Caught on the way down, before OrbitControls zooms with it.
    const handleWheel = (event: WheelEvent) => {
      if (event.target !== renderer.domElement || toolsRef.current.tool !== "brush" || !event.shiftKey) return;
      event.preventDefault(); event.stopPropagation();
      // With Shift held, some browsers report the wheel as horizontal scrolling.
      const delta = event.deltaY || event.deltaX;
      brushRadius = Math.round(Math.min(BRUSH_MAX, Math.max(BRUSH_MIN, brushRadius * (delta > 0 ? 0.9 : 1.1))));
      try { localStorage.setItem(BRUSH_RADIUS_KEY, String(brushRadius)); } catch { /* storage unavailable */ }
      drawBrush(localPoint(event));
    };

    /** X-ray: every visible triangle whose center lands inside the area on screen, in front of or behind others. */
    const trianglesThrough = (inside: (x: number, y: number) => boolean) => {
      const runtime = runtimeRef.current!;
      const width = Math.max(renderer.domElement.clientWidth, 1); const height = Math.max(renderer.domElement.clientHeight, 1);
      const hits = new Map<string, number[]>();
      const point = new THREE.Vector3();
      for (const [object, parsed] of objectsRef.current) {
        const faceMap = faceMapsRef.current.get(object); if (!faceMap) continue;
        object.updateWorldMatrix(true, false);
        const found: number[] = [];
        for (const triangle of faceMap) {
          const a = parsed.indices[triangle * 3] * 3, b = parsed.indices[triangle * 3 + 1] * 3, c = parsed.indices[triangle * 3 + 2] * 3;
          const p = parsed.positions;
          point.set((p[a] + p[b] + p[c]) / 3, (p[a + 1] + p[b + 1] + p[c + 1]) / 3, (p[a + 2] + p[b + 2] + p[c + 2]) / 3).applyMatrix4(object.matrixWorld).project(runtime.camera);
          if (point.z >= -1 && point.z <= 1 && inside((point.x + 1) / 2 * width, (1 - point.y) / 2 * height)) found.push(triangle);
        }
        if (found.length) hits.set(parsed.name, found);
      }
      return hits;
    };
    /** Renders every visible triangle in a flat color that encodes its number (see PICK_VERTEX_SHADER)
     *  and reads the whole frame back, so only what the camera actually sees gets picked. */
    const renderPickBuffer = (): PickBuffer | null => {
      const runtime = runtimeRef.current!;
      const canvas = renderer.domElement;
      const pickScene = new THREE.Scene();
      const ranges: PickBuffer["ranges"] = [];
      let nextId = 1;
      for (const [object, parsed] of objectsRef.current) {
        const faceMap = faceMapsRef.current.get(object); if (!faceMap?.length) continue;
        const positions = new Float32Array(faceMap.length * 9);
        const colors = new Uint8Array(faceMap.length * 9);
        for (let face = 0; face < faceMap.length; face += 1) {
          const id = nextId + face;
          for (let corner = 0; corner < 3; corner += 1) {
            const vertex = parsed.indices[faceMap[face] * 3 + corner];
            const at = (face * 3 + corner) * 3;
            positions[at] = parsed.positions[vertex * 3]; positions[at + 1] = parsed.positions[vertex * 3 + 1]; positions[at + 2] = parsed.positions[vertex * 3 + 2];
            colors[at] = id & 0xff; colors[at + 1] = (id >> 8) & 0xff; colors[at + 2] = (id >> 16) & 0xff;
          }
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        geometry.setAttribute("pickColor", new THREE.BufferAttribute(colors, 3, true));
        const mesh = new THREE.Mesh(geometry, runtime.pickMaterial);
        object.updateWorldMatrix(true, false);
        mesh.matrixAutoUpdate = false; mesh.matrix.copy(object.matrixWorld); mesh.matrixWorldNeedsUpdate = true;
        pickScene.add(mesh);
        ranges.push({ name: parsed.name, faceMap, start: nextId });
        nextId += faceMap.length;
      }
      if (!ranges.length) return null;
      const target = new THREE.WebGLRenderTarget(canvas.width, canvas.height);
      const clearColor = renderer.getClearColor(new THREE.Color()); const clearAlpha = renderer.getClearAlpha();
      renderer.setRenderTarget(target); renderer.setClearColor(0x000000, 1);
      renderer.render(pickScene, runtime.camera);
      renderer.setRenderTarget(null); renderer.setClearColor(clearColor, clearAlpha);
      const pixels = new Uint8Array(canvas.width * canvas.height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, canvas.width, canvas.height, pixels);
      target.dispose();
      for (const child of pickScene.children) (child as THREE.Mesh).geometry.dispose();
      return { pixels, width: canvas.width, height: canvas.height, ratio: canvas.width / Math.max(canvas.clientWidth, 1), ranges };
    };
    /** The triangles the buffer shows inside a CSS-pixel rectangle, among the pixels `inside` keeps. */
    const pickBufferHits = (buffer: PickBuffer, rect: BoxRect, inside: (x: number, y: number) => boolean) => {
      const ids = new Set<number>();
      const x0 = Math.max(0, Math.floor(rect.left * buffer.ratio)), x1 = Math.min(buffer.width, Math.ceil(rect.right * buffer.ratio));
      const y0 = Math.max(0, Math.floor(rect.top * buffer.ratio)), y1 = Math.min(buffer.height, Math.ceil(rect.bottom * buffer.ratio));
      for (let y = y0; y < y1; y += 1) {
        // Render-target rows count from the bottom.
        const row = (buffer.height - 1 - y) * buffer.width;
        for (let x = x0; x < x1; x += 1) {
          if (!inside((x + 0.5) / buffer.ratio, (y + 0.5) / buffer.ratio)) continue;
          const at = (row + x) * 4;
          const id = buffer.pixels[at] | (buffer.pixels[at + 1] << 8) | (buffer.pixels[at + 2] << 16);
          if (id) ids.add(id);
        }
      }
      const hits = new Map<string, number[]>();
      for (const id of ids) {
        const range = buffer.ranges.find((item) => id >= item.start && id < item.start + item.faceMap.length);
        if (!range) continue;
        const list = hits.get(range.name) ?? []; list.push(range.faceMap[id - range.start]); hits.set(range.name, list);
      }
      return hits;
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;
      const run = (command: TriangleCommand) => { event.preventDefault(); commandRef.current(command); };
      const { delimitShader: delimit, similarScope: scope } = toolsRef.current;
      if (event.key === "Escape") {
        if (box) { box = null; drawMarquee(); } else if (stroke) stroke = null; else setTool("none");
        return;
      }
      if (event.repeat && !event.ctrlKey) return;
      if (shortcutMatches("meshes.invert", event)) run({ kind: "invert" });
      else if (shortcutMatches("meshes.grow", event)) run({ kind: "grow", delimitShader: delimit });
      else if (shortcutMatches("meshes.move", event)) { event.preventDefault(); requestModal("translate"); }
      else if (shortcutMatches("meshes.rotate", event)) { event.preventDefault(); requestModal("rotate"); }
      else if (shortcutMatches("meshes.scale", event)) { event.preventDefault(); requestModal("scale"); }
      else if (shortcutMatches("meshes.selectAll", event)) run({ kind: "all" });
      else if (shortcutMatches("meshes.selectNone", event)) run({ kind: "clear" });
      else if (shortcutMatches("meshes.hide", event)) run({ kind: "hide" });
      else if (shortcutMatches("meshes.isolate", event)) run({ kind: "isolate" });
      else if (shortcutMatches("meshes.reveal", event)) run({ kind: "reveal" });
      // Blender's local view: isolate the selection, and the same key brings everything back.
      else if (shortcutMatches("meshes.localView", event)) run(hiddenRef.current.size ? { kind: "reveal" } : { kind: "isolate" });
      else if (shortcutMatches("meshes.sameShader", event)) run({ kind: "similar", scope });
      else if (shortcutMatches("meshes.box", event)) { event.preventDefault(); setTool((current) => current === "box" ? "none" : "box"); }
      else if (shortcutMatches("meshes.brush", event)) { event.preventDefault(); setTool((current) => current === "brush" ? "none" : "brush"); }
      else if ((shortcutMatches("meshes.linked", event) || shortcutMatches("meshes.unlinked", event)) && hover) {
        const hit = hitAt(hover.x, hover.y);
        if (hit) run({ kind: "linked", meshName: hit.parsed.name, triangle: hit.triangle, deselect: shortcutMatches("meshes.unlinked", event), delimitShader: delimit });
      }
    };
    renderer.domElement.addEventListener("click", handleClick);
    renderer.domElement.addEventListener("dblclick", handleDoubleClick);
    renderer.domElement.addEventListener("pointerdown", handlePointerDown);
    renderer.domElement.addEventListener("pointermove", handlePointerMove);
    renderer.domElement.addEventListener("pointerup", handlePointerUp);
    renderer.domElement.addEventListener("pointerleave", handlePointerLeave);
    window.addEventListener("wheel", handleWheel, { capture: true, passive: false });
    renderer.domElement.addEventListener("contextmenu", handleContextMenu);
    window.addEventListener("keydown", handleKeyDown);
    const handleSnapKey = (event: KeyboardEvent) => {
      if (event.key !== "Shift") return;
      const on = event.type === "keydown";
      transformControls.setRotationSnap(on ? ROTATION_SNAP : null);
      transformControls.setTranslationSnap(on ? TRANSLATION_SNAP : null);
      transformControls.setScaleSnap(on ? SCALE_SNAP : null);
    };
    window.addEventListener("keydown", handleSnapKey); window.addEventListener("keyup", handleSnapKey);

    let frame = 0;
    const render = () => {
      frame = requestAnimationFrame(render);
      const runtime = runtimeRef.current; if (!runtime) return;
      runtime.controls.update();
      runtime.renderer.render(runtime.scene, runtime.camera);
    };
    render();
    return () => {
      unregisterDiagnostics();
      cancelAnimationFrame(frame); observer.disconnect(); controls.dispose();
      renderer.domElement.removeEventListener("click", handleClick);
      renderer.domElement.removeEventListener("dblclick", handleDoubleClick);
      renderer.domElement.removeEventListener("pointerdown", handlePointerDown);
      renderer.domElement.removeEventListener("pointermove", handlePointerMove);
      renderer.domElement.removeEventListener("pointerup", handlePointerUp);
      renderer.domElement.removeEventListener("pointerleave", handlePointerLeave);
      window.removeEventListener("wheel", handleWheel, { capture: true });
      renderer.domElement.removeEventListener("contextmenu", handleContextMenu);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keydown", handleSnapKey); window.removeEventListener("keyup", handleSnapKey);
      window.removeEventListener("pointermove", modalPointerMove);
      window.removeEventListener("pointerdown", modalPointerDown, { capture: true });
      window.removeEventListener("keydown", modalKey, { capture: true });
      window.removeEventListener("keyup", modalKey, { capture: true });
      transformControls.detach(); transformControls.dispose();
      for (const child of modelGroup.children) disposePieceObject(child as THREE.Mesh);
      clearPieceMaps();
      edgesMaterial.dispose(); selectionMaterial.dispose(); pickMaterial.dispose(); uvChecker.dispose();
      renderer.dispose(); renderer.domElement.remove(); runtimeRef.current = null;
    };
    // onSelect is intentionally left out: it's a stable-enough callback from the parent and
    // re-subscribing the click listener on every render would be wasteful for no benefit here.
  }, []);

  useEffect(() => {
    const runtime = runtimeRef.current; const host = hostRef.current;
    if (!runtime || !host) return;
    const nextCamera = projection === "orthographic" ? runtime.orthographicCamera : runtime.perspectiveCamera;
    const previous = runtime.camera;
    if (nextCamera === previous) return;
    const target = runtime.controls.target.clone();
    const distance = Math.max(previous.position.distanceTo(target), 0.5);
    nextCamera.position.copy(previous.position);
    nextCamera.up.copy(previous.up);
    nextCamera.near = previous.near; nextCamera.far = previous.far;
    if (nextCamera instanceof THREE.OrthographicCamera) frameOrthographic(nextCamera, distance, host.clientWidth / Math.max(host.clientHeight, 1));
    else nextCamera.updateProjectionMatrix();
    nextCamera.lookAt(target);
    runtime.camera = nextCamera;
    runtime.controls.object = nextCamera;
    runtime.transformControls.camera = nextCamera;
    runtime.controls.update();
  }, [projection]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    for (const child of [...runtime.modelGroup.children]) {
      runtime.modelGroup.remove(child);
      disposePieceObject(child as THREE.Mesh);
    }
    clearPieceMaps();
    for (const parsed of visible) {
      const geometry = new THREE.BufferGeometry();
      // A copy: a gizmo drag moves these in place to preview, and parsed.positions is the piece as stored.
      geometry.setAttribute("position", new THREE.BufferAttribute(parsed.positions.slice(), 3));
      geometry.setAttribute("normal", new THREE.BufferAttribute(parsed.normals, 3));
      const colors = new Float32Array(parsed.vertexShaderIds.length * 4);
      for (let i = 0; i < parsed.vertexShaderIds.length; i += 1) {
        const [r, g, b, a] = getColor(parsed.vertexShaderIds[i]);
        colors[i * 4] = r; colors[i * 4 + 1] = g; colors[i * 4 + 2] = b; colors[i * 4 + 3] = a;
      }
      geometry.setAttribute("color", new THREE.BufferAttribute(colors, 4));
      geometry.setAttribute("uv", new THREE.BufferAttribute(parsed.uvs, 2));
      // A copy: applyHidden rewrites it in place, and parsed.indices is the piece's own numbering.
      geometry.setIndex(new THREE.BufferAttribute(parsed.indices.slice(), 1));
      geometry.computeBoundingSphere();
      const material = new THREE.MeshStandardMaterial({ vertexColors: !uvChecker, map: uvChecker ? runtime.uvChecker : null, transparent: true, wireframe: renderMode === "wireframe", roughness: 0.7, metalness: 0.05, side: THREE.DoubleSide });
      const object = new THREE.Mesh(geometry, gameMaterialsRef.current ?? material);
      object.userData.baseMaterial = material;
      object.userData.source = parsed.name;
      const position = document ? anchorWorldPosition(document, parsed.anchorIndex ?? 0, "a2") : [0, 0, 0];
      object.position.set(position[0], position[1], position[2]);
      if (document) applyAnchorRotation(object, document, parsed.anchorIndex ?? 0);
      runtime.modelGroup.add(object);
      objectsRef.current.set(object, parsed);
      applyHidden(object, parsed);
      applySelection(object, parsed);
    }
    if (!fittedRef.current && visible.length) { fittedRef.current = true; requestAnimationFrame(fitCamera); }
    // getColor, renderMode and uvChecker are intentionally left out of the deps below: this effect only needs
    // to seed colors/wireframe state at build time, and the effects below update existing
    // objects in place on every subsequent change, without rebuilding geometry. The same goes for
    // the hidden and selected triangles, read through their refs.
  }, [document, fitCamera, visible]);

  useEffect(() => {
    for (const [object, parsed] of objectsRef.current) {
      // Only pieces whose hidden flags changed get their index and edges rewritten.
      if (appliedHiddenRef.current.get(object) === flagsOf(hiddenTriangles, parsed)) continue;
      applyHidden(object as THREE.Mesh, parsed);
    }
    // applyHidden reads the flags through hiddenRef, already current when this runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hiddenTriangles]);

  useEffect(() => {
    for (const [object, parsed] of objectsRef.current) applySelection(object as THREE.Mesh, parsed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTriangles, hiddenTriangles]);

  // The gizmo sits on the middle of the selected triangles' bounds, turned to the orientation chosen,
  // and only shows while something is selected.
  useEffect(() => {
    const runtime = runtimeRef.current; if (!runtime) return;
    const { transformControls, gizmoTarget } = runtime;
    transformControls.mode = transformMode;
    // Scale always runs along the gizmo's own axes; the target's turn is what makes them global or normal.
    transformControls.space = orientation === "normal" ? "local" : "world";
    if (transformControls.dragging) return;
    const box = new THREE.Box3();
    const normal = new THREE.Vector3();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (const [object, parsed] of objectsRef.current) {
      const flags = flagsOf(selectedTriangles, parsed); if (!flags) continue;
      object.updateWorldMatrix(true, false);
      const p = parsed.positions;
      flags.forEach((flag, triangle) => {
        if (!flag) return;
        const [i, j, k] = [parsed.indices[triangle * 3] * 3, parsed.indices[triangle * 3 + 1] * 3, parsed.indices[triangle * 3 + 2] * 3];
        a.set(p[i], p[i + 1], p[i + 2]).applyMatrix4(object.matrixWorld);
        b.set(p[j], p[j + 1], p[j + 2]).applyMatrix4(object.matrixWorld);
        c.set(p[k], p[k + 1], p[k + 2]).applyMatrix4(object.matrixWorld);
        box.expandByPoint(a); box.expandByPoint(b); box.expandByPoint(c);
        // Area-weighted: the cross product's length is twice the triangle's area.
        normal.add(b.clone().sub(a).cross(c.clone().sub(a)));
      });
    }
    const active = !box.isEmpty() && showGizmo;
    transformControls.enabled = active;
    transformControls.getHelper().visible = active;
    if (box.isEmpty()) return;
    box.getCenter(gizmoTarget.position);
    gizmoTarget.scale.set(1, 1, 1);
    gizmoTarget.quaternion.identity();
    if (orientation === "normal" && normal.lengthSq() > 1e-20) {
      const z = normal.normalize();
      const x = new THREE.Vector3(0, 1, 0).cross(z);
      if (x.lengthSq() < 1e-6) x.set(1, 0, 0).cross(z);
      x.normalize();
      const y = z.clone().cross(x);
      gizmoTarget.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
    }
    gizmoTarget.updateMatrixWorld();
  }, [selectedTriangles, hiddenTriangles, visible, document, transformMode, orientation, showGizmo]);

  /** Detach: how many unselected triangles share stored vertices with the selection (its edge cuts
   *  a strip), and the triangles that would grow it to whole strips. */
  const edge = useMemo(() => {
    let cut = 0, added = 0;
    const hits = new Map<string, number[]>();
    if (connectMode !== "detach") return { cut, added, hits };
    for (const mesh of visible) {
      const flags = flagsOf(selectedTriangles, mesh); if (!flags) continue;
      const triangles: number[] = []; flags.forEach((flag, triangle) => { if (flag) triangles.push(triangle); });
      const plan = planMove(mesh, triangles, "detach");
      if (!plan.cut) continue;
      cut += plan.cut;
      const extra = plan.expanded.filter((triangle) => !flags[triangle]);
      added += extra.length;
      if (extra.length) hits.set(mesh.name, extra);
    }
    return { cut, added, hits };
  }, [connectMode, selectedTriangles, visible]);
  const edgeRef = useRef(edge);
  useEffect(() => { edgeRef.current = edge; }, [edge]);
  const expandToStrips = useCallback(() => { if (edge.hits.size) onTriangleCommand({ kind: "box", hits: edge.hits, mode: "add" }); }, [edge, onTriangleCommand]);
  const answerEdgePrompt = useCallback((choice: "expand" | "anyway" | "cancel") => {
    const mode = edgePrompt; setEdgePrompt(null);
    if (!mode || choice === "cancel") return;
    if (choice === "anyway" || !edge.hits.size) { startModalRef.current?.(mode); return; }
    // Starts once the grown selection is in place (the effect below), so the move takes all of it.
    pendingModalRef.current = mode;
    expandToStrips();
  }, [edge, edgePrompt, expandToStrips]);
  useEffect(() => {
    const mode = pendingModalRef.current; if (!mode) return;
    pendingModalRef.current = null;
    startModalRef.current?.(mode);
  }, [selectedTriangles]);
  useEffect(() => {
    if (!edgePrompt) return;
    const key = (event: KeyboardEvent) => {
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.key === "Escape") answerEdgePrompt("cancel");
      else if (event.key === "Enter") answerEdgePrompt("anyway");
      else if (event.code === "KeyE") answerEdgePrompt("expand");
    };
    window.addEventListener("keydown", key, { capture: true });
    return () => window.removeEventListener("keydown", key, { capture: true });
  }, [answerEdgePrompt, edgePrompt]);

  useEffect(() => {
    const runtime = runtimeRef.current; if (!runtime) return;
    // With the Box or Brush tool the left button selects, so orbiting moves to the middle button
    // (Blender's own); right-drag still pans and the wheel still zooms.
    const selecting = tool !== "none";
    runtime.controls.mouseButtons.LEFT = selecting ? null : THREE.MOUSE.ROTATE;
    runtime.controls.mouseButtons.MIDDLE = selecting ? THREE.MOUSE.ROTATE : THREE.MOUSE.DOLLY;
    if (tool !== "brush" && brushRef.current) brushRef.current.hidden = true;
  }, [tool]);

  useEffect(() => {
    for (const [object, parsed] of objectsRef.current) {
      const color = (object as THREE.Mesh).geometry.getAttribute("color") as THREE.BufferAttribute;
      for (let i = 0; i < parsed.vertexShaderIds.length; i += 1) {
        const [r, g, b, a] = getColor(parsed.vertexShaderIds[i]);
        color.setXYZW(i, r, g, b, a);
      }
      color.needsUpdate = true;
    }
  }, [getColor]);

  useEffect(() => {
    const wireframeOn = renderMode === "wireframe";
    for (const object of objectsRef.current.keys()) (object.userData.baseMaterial as THREE.MeshStandardMaterial).wireframe = wireframeOn;
    for (const material of gameMaterialsRef.current ?? []) (material as THREE.MeshStandardMaterial).wireframe = wireframeOn;
    const showEdges = renderMode === "solid-wire";
    for (const edges of edgesRef.current.values()) edges.visible = showEdges;
  }, [renderMode]);

  useEffect(() => {
    const runtime = runtimeRef.current; if (!runtime) return;
    for (const object of objectsRef.current.keys()) {
      const material = object.userData.baseMaterial as THREE.MeshStandardMaterial;
      material.vertexColors = !uvChecker; material.map = uvChecker ? runtime.uvChecker : null; material.needsUpdate = true;
    }
  }, [uvChecker]);

  // The Game look's per-shader materials replace each piece's own while it's on.
  useEffect(() => {
    const materials = game.materials;
    if (materials && renderModeRef.current === "wireframe") for (const material of materials) (material as THREE.MeshStandardMaterial).wireframe = true;
    gameMaterialsRef.current = materials;
    for (const object of objectsRef.current.keys()) (object as THREE.Mesh).material = materials ?? object.userData.baseMaterial;
  }, [game.materials]);
  useEffect(() => { saveGamePaint(paint); }, [paint]);
  const lookNote = shownLook !== "game" ? "" : game.loading ? "Loading textures…" : !assetsRoot ? "ASSETS folder not found above this car: only its own textures are shown" : game.missing.length ? `Missing shared textures: ${game.missing.join(", ")}` : "";
  useEffect(() => { onLookNote(lookNote); }, [lookNote, onLookNote]);
  useEffect(() => () => onLookNote(""), [onLookNote]);
  /** Triangles per shader in the visible pieces, for the Materials list. */
  const materialCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const mesh of visible) for (let at = 0; at + 2 < mesh.indices.length; at += 3) { const id = mesh.vertexShaderIds[mesh.indices[at]]; counts.set(id, (counts.get(id) ?? 0) + 1); }
    return counts;
  }, [visible]);
  const materialRows = useMemo(() => {
    const rows = new Map<number, string>((shaderBank ?? []).map((entry) => [entry.id, entry.name]));
    for (const id of materialCounts.keys()) if (!rows.has(id)) rows.set(id, "");
    return [...rows].map(([id, name]) => ({ id, name, triangles: materialCounts.get(id) ?? 0 })).sort((a, b) => Number(b.triangles > 0) - Number(a.triangles > 0) || a.id - b.id);
  }, [shaderBank, materialCounts]);
  const openMaterialMenu = useCallback((id: number, x: number, y: number) => {
    const triangles = materialCounts.get(id) ?? 0;
    const name = shaderBank?.[id]?.name;
    setMaterialMenu({ x, y, heading: `${hex(id, 2)}${name ? ` · ${name}` : ""}`, items: [
      { label: "Select triangles", disabled: !triangles, title: triangles ? undefined : "No visible part uses this shader", onSelect: () => onTriangleCommand({ kind: "shader", shaderId: id, deselect: false }) },
      { label: "Remove from selection", disabled: !triangles, title: triangles ? undefined : "No visible part uses this shader", onSelect: () => onTriangleCommand({ kind: "shader", shaderId: id, deselect: true }) },
    ] });
  }, [materialCounts, onTriangleCommand, shaderBank]);
  const closeMaterialMenu = useCallback(() => setMaterialMenu(null), []);
  const compositeSelectors = useMemo(() => [...new Set((carShaders?.shaders ?? []).map((shader) => shader.selector?.name).filter((name): name is string => Boolean(name && COMPOSITE_CHOICES[name])))], [carShaders]);

  return <section className="viewer-pane mesh-editor-3d">
    <header className="viewer-header"><div><p className="eyebrow">{tr("SHADER MAP")}</p><strong>{tr("Triangle picking · shader colors")}</strong></div><div className="viewer-tools"><button disabled={!canUndo} onClick={onUndo} title={tr("Undo")}>{tr("↶ Undo")}</button><button disabled={!canRedo} onClick={onRedo} title={tr("Redo")}>{tr("↷ Redo")}</button></div></header>
    {/* One block each for view, selection and look: side by side, and a block that no longer fits moves to the next line whole. */}
    <div className="view-controls mesh-toolbar">
      <div className="mesh-toolbar-row">
        <span className="mesh-toolbar-label">{tr("VIEW")}</span>
        <ToolMenu label={tr(VIEW_LABELS[viewDirection])} title={tr("Point the camera along an axis")}>
          {(Object.keys(VIEW_LABELS) as ViewDirection[]).map((direction) => <ToolMenuItem key={direction} checked={viewDirection === direction} onClick={() => { setViewDirection(direction); applyView(direction); }}>{tr(VIEW_LABELS[direction])}</ToolMenuItem>)}
        </ToolMenu>
        <ToolMenu label={projection === "orthographic" ? tr("Ortho") : tr("Persp")} title={tr("Camera projection")}>
          <ToolMenuItem checked={projection === "perspective"} onClick={() => setProjection("perspective")}>{tr("Perspective")}</ToolMenuItem>
          <ToolMenuItem checked={projection === "orthographic"} onClick={() => setProjection("orthographic")}>{tr("Orthographic")}</ToolMenuItem>
        </ToolMenu>
        <i />
        <ToolMenu label={tr(LOOK_LABELS[shownLook])} title={tr("How the pieces are drawn")}>
          <ToolMenuItem checked={shownLook === "game"} disabled={!carShaders} title={carShaders ? tr("Draw each shader like the game: its textures, car paint, chrome, glass and lights. View only.") : tr("This car's shader list wasn't found")} onClick={() => setLook("game")}>{tr("Game look")}</ToolMenuItem>
          <ToolMenuItem checked={shownLook === "random"} title={tr("One arbitrary color per shader, to tell them apart. Unrelated to the real material.")} onClick={() => setLook("random")}>{tr("Random colors")}</ToolMenuItem>
          <ToolMenuItem checked={shownLook === "uv"} title={tr("Show a numbered test texture on the UVs instead of the shader colors")} onClick={() => setLook("uv")}>{tr("UV Checker")}</ToolMenuItem>
          <ToolMenuItem checked={shownLook === "wireframe"} onClick={() => setLook("wireframe")}>{tr("Wireframe")}</ToolMenuItem>
        </ToolMenu>
        <label className="toolbar-check" title={tr("Draw every triangle edge over the pieces")}><input type="checkbox" checked={wireOverlay} disabled={look === "wireframe"} onChange={(event) => setWireOverlay(event.target.checked)} />{tr("Wireframe overlay")}</label>
        <i />
        <button onClick={fitCamera}>{tr("Frame model")}</button>
      </div>
      <div className="mesh-toolbar-row selection-tools">
        <span className="mesh-toolbar-label">{tr("SELECT")}</span>
        <button className={tool === "box" ? "active" : ""} onClick={() => setTool((current) => current === "box" ? "none" : "box")} title={tr("Box select (B): left-drag draws a box, Shift adds, Ctrl removes. Orbit with the middle button meanwhile; Esc leaves the tool.")}>{tr("Box")}</button>
        <button className={tool === "brush" ? "active" : ""} onClick={() => setTool((current) => current === "brush" ? "none" : "brush")} title={tr("Brush select (C): left-drag paints the selection, Ctrl-drag removes. Shift+wheel resizes the circle; orbit with the middle button meanwhile; Esc leaves the tool.")}>{tr("Brush")}</button>
        <button className={xray ? "active" : ""} onClick={() => setXray((current) => !current)} title={tr("X-ray: the box and the brush also take the triangles behind others, not only what you see")}>{tr("X-ray")}</button>
        <i />
        <ToolMenu label={tr("Selection")}>
          <ToolMenuItem hint={shortcutLabel("meshes.selectAll")} title={tr("Select every visible triangle (A)")} onClick={() => onTriangleCommand({ kind: "all" })}>{tr("All")}</ToolMenuItem>
          <ToolMenuItem hint={shortcutLabel("meshes.selectNone")} title={tr("Clear the selection (Alt+A)")} onClick={() => onTriangleCommand({ kind: "clear" })}>{tr("None")}</ToolMenuItem>
          <ToolMenuItem hint={shortcutLabel("meshes.invert")} title={tr("Invert the selection among the visible triangles (Ctrl+I)")} onClick={() => onTriangleCommand({ kind: "invert" })}>{tr("Invert")}</ToolMenuItem>
          <ToolMenuItem disabled={!edge.cut} title={edge.cut ? tr("Add the rest of those strips to the selection, so it comes loose cleanly") : tr("The selection already comes loose cleanly: its edge cuts no strip")} onClick={expandToStrips}>{edge.cut ? <Tx t="Expand to whole strips (+{0})" v={[edge.added.toLocaleString()]} /> : tr("Expand to whole strips")}</ToolMenuItem>
        </ToolMenu>
        <ToolMenu label={tr("Linked")}>
          <ToolMenuItem hint={shortcutLabel("meshes.grow")} title={tr("Grow the selection to the triangles connected to it by the geometry (Ctrl+L). L selects the connected triangles under the cursor, Shift+L deselects them.")} onClick={() => onTriangleCommand({ kind: "grow", delimitShader })}>{tr("Select linked")}</ToolMenuItem>
          <ToolMenuItem keepOpen checked={delimitShader} title={tr("Linked stops where the shader changes, so it only takes the connected patch of the same shader. Off: it follows the geometry across every shader.")} onClick={() => setDelimitShader((current) => !current)}>{tr("Stop at shader")}</ToolMenuItem>
        </ToolMenu>
        <ToolMenu label={tr("Same shader")}>
          <ToolMenuItem hint={shortcutLabel("meshes.sameShader")} title={tr("Select every triangle with the same shader as the selection, connected or not (Shift+G)")} onClick={() => onTriangleCommand({ kind: "similar", scope: similarScope })}>{tr("Select same shader")}</ToolMenuItem>
          <ToolMenuItem keepOpen checked={similarScope === "part"} title={tr("Same shader looks only in the parts that already have something selected")} onClick={() => setSimilarScope("part")}>{tr("This part")}</ToolMenuItem>
          <ToolMenuItem keepOpen checked={similarScope === "all"} title={tr("Same shader looks in every visible part")} onClick={() => setSimilarScope("all")}>{tr("All parts")}</ToolMenuItem>
        </ToolMenu>
        <ToolMenu label={tr("Visibility")}>
          <ToolMenuItem hint={shortcutLabel("meshes.hide")} title={tr("Hide the selected triangles (H). View only — the file doesn't change.")} onClick={() => onTriangleCommand({ kind: "hide" })}>{tr("Hide")}</ToolMenuItem>
          <ToolMenuItem hint={shortcutLabel("meshes.isolate")} title={tr("Hide everything except the selection (Shift+H)")} onClick={() => onTriangleCommand({ kind: "isolate" })}>{tr("Isolate")}</ToolMenuItem>
          <ToolMenuItem hint={shortcutLabel("meshes.localView")} title={tr("Isolate the selection; the same key shows everything again")} onClick={() => onTriangleCommand(hiddenTriangles.size ? { kind: "reveal" } : { kind: "isolate" })}>{tr("Isolate / show all")}</ToolMenuItem>
          <ToolMenuItem hint={shortcutLabel("meshes.reveal")} title={tr("Show every hidden triangle again (Alt+H)")} onClick={() => onTriangleCommand({ kind: "reveal" })}>{tr("Reveal")}</ToolMenuItem>
        </ToolMenu>
        <i />
        <ToolMenu wide label={tr("Materials")} title={tr("Every shader of this car. Click or right-click one to select its triangles.")}>
          <div className="material-list">
            {materialRows.map((row) => {
              const [r, g, b] = getColor(row.id);
              const open = (event: React.MouseEvent) => { event.preventDefault(); openMaterialMenu(row.id, event.clientX, event.clientY); };
              return <button key={row.id} type="button" className={`material-row tool-menu-keep${row.triangles ? "" : " unused"}`} onClick={open} onContextMenu={open}>
                <i style={{ background: `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})` }} /><span>{hex(row.id, 2)}</span><em>{row.name || tr("(unnamed)")}</em><small>{row.triangles ? row.triangles.toLocaleString() : "—"}</small>
              </button>;
            })}
          </div>
          <ToolMenuItem disabled={!carShaders} onClick={onExportMaterials}>{tr("Export list (TXT)…")}</ToolMenuItem>
        </ToolMenu>
        {/* The one control here that changes the file, set apart at the end. */}
        <AssignShaderMenu bank={shaderBank} used={selectedPartShaders} selectedCount={selectedCount} getColor={getColor} onPick={onAssignShader} />
      </div>
      <div className="mesh-toolbar-row transform-tools">
        <span className="mesh-toolbar-label">{tr("TRANSFORM")}</span>
        {(Object.keys(TRANSFORM_LABELS) as TransformMode[]).map((mode) => <button key={mode} className={showGizmo && transformMode === mode ? "active" : ""} onClick={() => { setTransformMode(mode); setShowGizmo(true); }} title={tr(mode === "translate" ? "Show the move gizmo on the selection. Shift snaps to 1 cm steps. To move with the mouse instead, press G." : mode === "rotate" ? "Show the rotate gizmo on the selection. Shift snaps to 15 degree steps. To rotate with the mouse instead, press R." : "Show the scale gizmo on the selection. Shift snaps to 10% steps. To scale with the mouse instead, press S.")}>{tr(TRANSFORM_LABELS[mode])}</button>)}
        <ToolMenu label={`${tr("Orientation")}: ${tr(orientation === "normal" ? "Normal" : "Global")}`} title={tr("Which way the gizmo's axes point")}>
          <ToolMenuItem checked={orientation === "global"} title={tr("The world axes")} onClick={() => setOrientation("global")}>{tr("Global")}</ToolMenuItem>
          <ToolMenuItem checked={orientation === "normal"} title={tr("Z along the average normal of the selected triangles")} onClick={() => setOrientation("normal")}>{tr("Normal")}</ToolMenuItem>
        </ToolMenu>
        <ToolMenu label={`${tr("Connected")}: ${tr(connectMode === "detach" ? "Detach" : "Stretch")}`} title={tr("What moves with the selection")}>
          <ToolMenuItem checked={connectMode === "detach"} title={tr("Only the selection moves; its neighbours stay where they are. Free and in place unless the selection's edge cuts a strip of the file.")} onClick={() => setConnectMode("detach")}>{tr("Detach")}</ToolMenuItem>
          <ToolMenuItem checked={connectMode === "stretch"} title={tr("Every corner at the same place moves too, so the triangles around the selection stretch to follow it")} onClick={() => setConnectMode("stretch")}>{tr("Stretch")}</ToolMenuItem>
        </ToolMenu>
        <label className="toolbar-check" title={tr("Show the gizmo on the selected triangles")}><input type="checkbox" checked={showGizmo} onChange={(event) => setShowGizmo(event.target.checked)} />{tr("Gizmo")}</label>
      </div>
      {shownLook === "game" && <div className="mesh-toolbar-row game-look-tools">
        <span className="mesh-toolbar-label">{tr("LOOK")}</span>
        <label className="game-paint" title={tr("Car paint color. The game sets it in the garage; it isn't stored in the PCK.")}>{tr("Paint")}<input type="color" value={paint} onChange={(event) => setPaint(event.target.value)} /></label>
        <ToolMenu label={tr("Lights")} active={Object.values(lights).some(Boolean)}>
          {([["head", "Headlights"], ["tail", "Tail"], ["brake", "Brake"], ["reverse", "Reverse"]] as const).map(([key, label]) => <ToolMenuItem key={key} keepOpen checked={lights[key]} onClick={() => setLights((current) => ({ ...current, [key]: !current[key] }))}>{tr(label)}</ToolMenuItem>)}
        </ToolMenu>
        {compositeSelectors.map((selector) => {
          const choice = COMPOSITE_CHOICES[selector];
          const saved = carShaders?.shaders.find((shader) => shader.selector?.name === selector)?.selector?.value ?? 0;
          const current = composite[selector] ?? saved;
          return <ToolMenu key={selector} label={`${tr(choice.label)}: ${tr(choice.options[current] ?? choice.options[0])}`} title={tr("Which of its shaders to show. The game picks it from the garage.")}>
            {choice.options.map((option, index) => <ToolMenuItem key={option} checked={current === index} onClick={() => setComposite((values) => ({ ...values, [selector]: index }))}>{tr(option)}</ToolMenuItem>)}
          </ToolMenu>;
        })}
      </div>}
    </div>
    {materialMenu && <ContextMenu menu={materialMenu} onClose={closeMaterialMenu} />}
    <div className={`viewer-stage ${tool !== "none" ? "select-tool" : ""}`} ref={hostRef}>
      <div className="selection-marquee" ref={marqueeRef} hidden />
      <div className="selection-brush" ref={brushRef} hidden />
      {edgePrompt && <div className="edge-prompt">
        <strong>{tr("The selection's edge cuts a strip")}</strong>
        <p><Tx t="{0} triangles outside the selection share vertices with it in the file, so they would stretch. Growing the selection by {1} triangles to the end of those strips lets it come loose cleanly, in place." v={[edge.cut.toLocaleString(), edge.added.toLocaleString()]} /></p>
        <div><button type="button" className="primary" onClick={() => answerEdgePrompt("expand")}>{tr("Expand and continue (E)")}</button><button type="button" onClick={() => answerEdgePrompt("anyway")}>{tr("Move anyway (Enter)")}</button><button type="button" onClick={() => answerEdgePrompt("cancel")}>{tr("Cancel (Esc)")}</button></div>
      </div>}
      <div className="transform-modal" ref={modalRef} hidden><strong /><span>{tr("X / Y / Z: lock to an axis · Shift+X / Y / Z: lock to a plane · Ctrl: snap · Click or Enter: confirm · Esc or right click: cancel")}</span></div>
      {!visible.length && <div className="viewer-empty"><span>3D</span><strong>{tr("No visible geometry")}</strong><p>{tr("Show some parts in the pieces list to see them colored by shader here.")}</p></div>}
      <div className="viewer-stats"><span><Tx t="{0} parts" v={[visible.length]} /></span><span><Tx t="{0} tris" v={[visibleTriangleCount.toLocaleString()]} /></span><span><Tx t="{0} shaders" v={[shaderLegend.length]} /></span>{selectedCount > 0 && <span className="stat-selected"><Tx t="{0} selected in {1} parts" v={[selectedCount.toLocaleString(), selectedPieces]} /></span>}{hiddenCount > 0 && <span className="stat-hidden"><Tx t="{0} hidden" v={[hiddenCount.toLocaleString()]} /></span>}</div>
      <div className="shader-legend">{shaderLegend.map((id) => <ShaderChip key={id} id={id} name={shaderBank?.[id]?.name ?? ""} rgba={getColor(id)} active={selection?.shaderId === id} onRgbChange={(value) => setShaderRgb(id, value)} onAlphaChange={(value) => setShaderAlpha(id, value)} onSelectTriangles={(deselect) => onTriangleCommand({ kind: "shader", shaderId: id, deselect })} onOpenMenu={(x, y) => openMaterialMenu(id, x, y)} />)}</div>
      {selection && (() => {
        const shaderRgba = selection.shaderId !== null ? getColor(selection.shaderId) : null;
        const standaloneRaw = meshes.find((mesh) => mesh.name === selection.meshName)?.meshId;
        const standaloneMismatch = standaloneRaw !== undefined && standaloneRaw !== selection.meshId;
        const mismatchNote = standaloneMismatch ? ` · mesh.pck has ${hex(standaloneRaw!, 2)}` : "";
        const selectedMesh = selection.group !== null ? meshes.find((mesh) => mesh.name === selection.meshName) : undefined;
        const shaderInfo = selection.group !== null && selectedMesh ? resolveGroupShaderId(selection.meshName, selection.group, selectedMesh, document) : null;
        const lodLine = selectionLodMatches.length === 0
          ? "Not found in HLOD/MLOD/LLOD tables — ID can't be edited here"
          : !selectionLodIdsAgree
            ? `Inconsistent · ${selectionLodMatches.length} table matches disagree on the ID (${selectionLodMatches.map((entry) => `${entry.lod.toUpperCase()} ${hex(entry.meshId, 2)}`).join(", ")})`
            : selectionLodMatches.length > 1
              ? `${selectionLodMatches.map((entry) => `${entry.lod.toUpperCase()} #${entry.index}`).join(" + ")} · ${selectionLodMatches.some((entry) => entry.meshBlockOffset !== null) ? "embedded in this PCK" : "external mesh.pck only"}${mismatchNote}`
              : `${selectionLodMatches[0].lod.toUpperCase()} #${selectionLodMatches[0].index} · ${selectionLodMatches[0].meshBlockOffset !== null ? "embedded in this PCK" : "external mesh.pck only"}${mismatchNote}`;
        return <div className="pick-readout">
          {shaderRgba && <i style={{ background: `rgb(${Math.round(shaderRgba[0] * 255)} ${Math.round(shaderRgba[1] * 255)} ${Math.round(shaderRgba[2] * 255)})` }} />}
          <div>
            <strong>{selection.meshName}</strong>
            <span className="pick-readout-tags">
              <PieceIdChip meshId={selection.meshId} editable={canEditId} onCommit={onEditPieceId} />
              {shaderInfo && <ShaderIdChip shaderId={shaderInfo.displayId} editable={shaderInfo.editable} dirty={shaderInfo.dirty} onCommit={(newId) => onEditGroupShader(selection.group!, newId)} />}
              {selection.triangleIndex !== null && <span><Tx t="Triangle #{0}" v={[selection.triangleIndex]} /></span>}
            </span>
            {(() => {
              // The shader's own name from the car's bank (pending edits included), e.g. emissive_reverselight.
              const shaderId = shaderInfo?.displayId ?? selection.shaderId;
              const name = shaderId !== null ? shaderBank?.[shaderId]?.name : undefined;
              return shaderId !== null && <span className="pick-readout-shader">{hex(shaderId, 2)} · {name || tr("(unnamed)")}</span>;
            })()}
            <span>{lodLine}</span>
          </div>
        </div>;
      })()}
    </div>
    <footer className="viewer-footer"><span>{tr("Click a triangle to identify its piece + shader")}</span><span>{tr("Shift-click adds · L linked · Shift+G same shader · B box · C brush · H hide")}</span><span>{tr("Right-click for piece actions")}</span><span>{tool !== "none" ? tr("Middle-drag to orbit") : tr("Drag to orbit")}</span><span>{tr("Wheel to zoom")}</span></footer>
  </section>;
}
