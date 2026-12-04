import { tr, Tx } from "./i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LodMeshEntry, PckDocument } from "../src/pck";
import { defaultHiddenReason, matchLodEntries, visibilityRules, type MeshGeometry, type MeshPckDocument } from "../src/mesh";
import { registerDiagnosticSource } from "./diagnostics";
import { roleLabels, roles, sizeLabel, type VehicleRole, type VehicleSlots } from "./vehicle-types";
import { MeshEditorViewer, type MeshSelection } from "./mesh-editor-viewer";
import { MeshPieceList } from "./mesh-piece-list";
import { ResizeHandle } from "./resize-handle";
import { ContextMenu, type ContextMenuState } from "./context-menu";
import { applyTriangleCommand, countOf, flaggedSources, flagsOf, NO_TRIANGLES, withSources, type TriangleCommand, type TriangleState } from "./mesh-selection";
import type { ConnectMode, Matrix4Elements } from "../src/mesh-transform";

const plannedFeatures = [
  { title: "Piece ID + shader editing", detail: "Edit a piece's ID and per-group shader IDs, kept in sync across the Player, Garage and Opponent PCKs." },
  { title: "Garage (_g.pck) piece updater", detail: "Re-embed a loose mesh.pck into the PCKs that bake it in, appending and repointing when the geometry size changes." },
];

// Visibility here is keyed by the mesh's own (unique) filename, not by the fuzzy anchor-name match
// used for 3D positioning — some pieces (e.g. the LOD group meshes) all resolve to the same anchor
// via that heuristic, which would make them share one visibility flag if we reused it.
// Pieces start visible at HLOD only — embedded or loose, since some cars ship their M/L body as
// loose "stk" files — so the M/L copies of the same shell don't sit on top of it; the shadow planes
// (neonglow, Shadow_Neon) are flat sheets under the car and would just cover the grid.
function defaultVisibleNames(meshes: MeshGeometry[], document: PckDocument | null) {
  const rules = visibilityRules(meshes, document);
  return new Set(meshes.filter((mesh) => !defaultHiddenReason(mesh, document, rules)).map((mesh) => mesh.name));
}

export function MeshEditorWorkspace({ document, activeRole, slots, onSelectRole, meshes, onEditPieceId, onEditGroupShader, onAssignShader, onTransformSelection, onLookNote, shaderBank, assetsRoot, textureVersion, onUpdateAtlas, onExportMaterials, onRecordSelection, onRegisterSelectionApplier, onUpdateEmbedded, onRemoveEmbedded, onUpdateAllEmbedded, onConvertObjs, zeroShellId, onSetZeroShellId, compactStreams, onSetCompactStreams, onExportObj, embeddedUnreadable, embeddedEmpty, objFolder, describeEmbedTarget, describePieceSize, onUndo, onRedo, canUndo, canRedo, vehicleBase, loadedCount, onOpenFolder, recentVehicleFolders, onOpenRecentFolder, onClearRecentFolders, listWidth, onResizeList }: {
  document: PckDocument | null;
  activeRole: VehicleRole | null;
  slots: VehicleSlots;
  onSelectRole(role: VehicleRole): void;
  meshes: MeshGeometry[];
  onEditPieceId(meshName: string, entries: LodMeshEntry[], newId: number): void;
  onEditGroupShader(meshName: string, group: number, newId: number): void;
  /** Moves each piece's listed triangles to the slot using `shaderId` (a new slot if it has none). */
  onAssignShader(pieces: { meshName: string; triangles: number[] }[], shaderId: number): void;
  /** Moves/rotates/scales each piece's listed triangles by its matrix (piece coordinates). Returns why
   *  nothing was written, or null. */
  onTransformSelection(pieces: { meshName: string; triangles: number[]; matrix: Matrix4Elements; mode: ConnectMode }[]): string | null;
  /** The viewer's texture note for the status bar ("" when none). */
  onLookNote(note: string): void;
  /** The car's shader bank (index = shader ID), limited to what every loaded PCK defines; null when not found. */
  shaderBank: { id: number; name: string }[] | null;
  assetsRoot: string | null;
  textureVersion: number;
  onUpdateAtlas(): void;
  onExportMaterials(): void;
  /** Puts a selection change on the shared Meshes undo history (`merge`: same brush stroke as the last step). */
  onRecordSelection(before: TriangleState, after: TriangleState, merge: boolean): void;
  /** Hands the page the function that restores a recorded selection (null when the tab closes). */
  onRegisterSelectionApplier(apply: ((state: TriangleState) => void) | null): void;
  onUpdateEmbedded(meshName: string): void;
  /** Takes the piece's embedded copy out of every loaded PCK; its table row stays. */
  onRemoveEmbedded(meshName: string): void;
  onUpdateAllEmbedded(): void;
  onConvertObjs(): void;
  /** Sync (and Convert OBJs' embed) sets the table ID of pieces named "shell" to 0 first. */
  zeroShellId: boolean;
  /** Convert OBJs with the compact stream layout (smaller pieces, same geometry). */
  compactStreams: boolean;
  onSetCompactStreams(value: boolean): void;
  onSetZeroShellId(value: boolean): void;
  onExportObj(mesh: MeshGeometry): void;
  /** Embedded-only pieces the parser couldn't read, so they're missing from the list. */
  embeddedUnreadable: string[];
  /** Embedded pieces that parse but draw nothing (placeholders); counted, not listed. */
  embeddedEmpty: string[];
  objFolder: string;
  describeEmbedTarget(meshName: string): { targets: string[]; inserting: boolean; hasRow: boolean };
  describePieceSize(meshName: string): { embedded: number | null; embeddedSaved: number | null; loose: number | null; looseSaved: number | null; embeddedHere: boolean };
  onUndo(): void;
  onRedo(): void;
  canUndo: boolean;
  canRedo: boolean;
  vehicleBase: string;
  loadedCount: number;
  onOpenFolder(): void;
  recentVehicleFolders: string[];
  onOpenRecentFolder(path: string): void;
  onClearRecentFolders(): void;
  listWidth: number;
  onResizeList(deltaX: number): void;
}) {
  const [selection, setSelection] = useState<MeshSelection | null>(null);
  const [visibleNames, setVisibleNames] = useState<Set<string>>(() => defaultVisibleNames(meshes, document));
  // `meshes` is a new array after every edit (each piece is re-parsed), so visibility only goes back
  // to the defaults for another PCK; a piece that shows up later (embedded-only pieces, Convert OBJs)
  // gets its own default without touching what was shown or hidden by hand.
  const knownPiecesRef = useRef<{ document: PckDocument | null; names: Set<string> }>({ document: null, names: new Set() });
  useEffect(() => {
    const known = knownPiecesRef.current;
    if (known.document !== document) setVisibleNames(defaultVisibleNames(meshes, document));
    else {
      const added = meshes.filter((mesh) => !known.names.has(mesh.name));
      if (added.length) {
        const defaults = defaultVisibleNames(meshes, document);
        setVisibleNames((current) => { const next = new Set(current); for (const mesh of added) if (defaults.has(mesh.name)) next.add(mesh.name); return next; });
      }
    }
    knownPiecesRef.current = { document, names: new Set(meshes.map((mesh) => mesh.name)) };
    setSelection(null);
  }, [meshes, document]);
  // What the Meshes tab is showing right now, for the diagnostic report.
  useEffect(() => registerDiagnosticSource("meshEditor", () => ({ role: activeRole, visibleNames })), [activeRole, visibleNames]);
  // Picked and hidden triangles: view state that outlives shader/ID edits (mesh-selection.ts drops a
  // piece's flags on its own once that piece's geometry changes), cleared with the vehicle set.
  const [triangles, setTriangles] = useState<TriangleState>({ selected: NO_TRIANGLES, hidden: NO_TRIANGLES });
  useEffect(() => { const empty = { selected: NO_TRIANGLES, hidden: NO_TRIANGLES }; trianglesRef.current = empty; setTriangles(empty); }, [vehicleBase]);
  const visibleMeshes = useMemo(() => meshes.filter((mesh) => visibleNames.has(mesh.name)), [meshes, visibleNames]);
  // Every change is recorded for Undo; the ref keeps the state the next command starts from in step
  // with what was recorded, even when several commands land before a re-render (brush dabs).
  const trianglesRef = useRef(triangles);
  const lastStrokeRef = useRef<number | null>(null);
  const runTriangleCommand = (command: TriangleCommand) => {
    const before = trianglesRef.current;
    const after = applyTriangleCommand(before, command, visibleMeshes);
    if (after.selected === before.selected && after.hidden === before.hidden) return;
    const stroke = command.kind === "box" ? command.stroke ?? null : null;
    onRecordSelection(before, after, stroke !== null && stroke === lastStrokeRef.current);
    lastStrokeRef.current = stroke;
    trianglesRef.current = after;
    setTriangles(after);
  };
  useEffect(() => {
    onRegisterSelectionApplier((state) => { trianglesRef.current = state; lastStrokeRef.current = null; setTriangles(state); });
    return () => onRegisterSelectionApplier(null);
  }, [onRegisterSelectionApplier]);
  const describeTriangles = (mesh: MeshGeometry) => ({ selected: countOf(triangles.selected, mesh), hidden: countOf(triangles.hidden, mesh) });
  // Selected triangles of the visible pieces, piece by piece: what "Assign shader" acts on.
  const assignSelectionShader = (shaderId: number) => {
    const pieces = visibleMeshes.flatMap((mesh) => {
      const flags = flagsOf(triangles.selected, mesh); if (!flags) return [];
      const list: number[] = []; flags.forEach((flag, triangle) => { if (flag) list.push(triangle); });
      return list.length ? [{ meshName: mesh.name, triangles: list }] : [];
    });
    if (pieces.length) onAssignShader(pieces, shaderId);
  };
  // A transform can make sliver triangles appear or vanish, which renumbers the piece's triangles and
  // drops its flags. What was selected and hidden is kept by strip position and put back on the
  // piece once it comes back re-parsed. Not a step of its own: the transform is the step.
  const pendingRemapRef = useRef(new Map<string, { selected: Set<number>; hidden: Set<number> }>());
  const transformSelection = (pieces: { meshName: string; triangles: number[]; matrix: Matrix4Elements; mode: ConnectMode }[]) => {
    for (const { meshName } of pieces) {
      const mesh = visibleMeshes.find((item) => item.name === meshName);
      if (mesh) pendingRemapRef.current.set(meshName, { selected: flaggedSources(triangles.selected, mesh), hidden: flaggedSources(triangles.hidden, mesh) });
    }
    const failure = onTransformSelection(pieces);
    if (failure) pendingRemapRef.current.clear();
    return failure;
  };
  useEffect(() => {
    if (!pendingRemapRef.current.size) return;
    let state = trianglesRef.current;
    for (const [meshName, kept] of pendingRemapRef.current) {
      const mesh = meshes.find((item) => item.name === meshName);
      if (!mesh) continue;
      if (kept.selected.size && !flagsOf(state.selected, mesh)) state = { ...state, selected: withSources(state.selected, mesh, kept.selected) };
      if (kept.hidden.size && !flagsOf(state.hidden, mesh)) state = { ...state, hidden: withSources(state.hidden, mesh, kept.hidden) };
    }
    pendingRemapRef.current.clear();
    if (state !== trianglesRef.current) { trianglesRef.current = state; setTriangles(state); }
  }, [meshes]);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  // A fresh object per request so double-clicking the same piece twice still re-scrolls to it.
  const [revealRequest, setRevealRequest] = useState<{ meshName: string } | null>(null);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const openPieceMenu = (mesh: MeshGeometry, x: number, y: number) => {
    const plan = describeEmbedTarget(mesh.name);
    const where = plan.targets.map((role) => roleLabels[role as VehicleRole] ?? role).join(", ");
    const embeddedIn = roles.filter((role) => slots[role] && matchLodEntries(mesh.name, slots[role]!.document).some((entry) => entry.meshBlockOffset !== null));
    const syncBlocked = mesh.origin === "embedded"
      ? "This piece only exists inside the car PCKs — there is no loose mesh.pck to sync from."
      : !plan.hasRow ? "No HLOD/MLOD/LLOD row in any loaded PCK, so there is no slot to sync it into."
      : !plan.targets.length ? "No loaded PCK to sync this piece into." : null;
    setContextMenu({ x, y, heading: mesh.name.replace(/\.mesh\.pck$/i, ""), items: [
      { label: plan.inserting ? "Sync piece (insert)" : "Sync piece", disabled: syncBlocked !== null, title: syncBlocked ?? `Bring the copy baked into ${where} in line with the loose mesh.pck. Stays in memory until you save.`, onSelect: () => onUpdateEmbedded(mesh.name) },
      { label: "Remove embedded copy", disabled: !embeddedIn.length, title: embeddedIn.length ? `Take the copy baked into ${embeddedIn.map((role) => roleLabels[role]).join(", ")} out, so the game loads the loose mesh.pck of this name again (or shows nothing if there is none). The table row and its ID stay. The space a tool used is reclaimed when you save; until then it stays in memory and can be undone.` : "This piece isn't embedded in any loaded PCK, so there is nothing to remove.", onSelect: () => onRemoveEmbedded(mesh.name) },
      { label: "Export as OBJ…", title: "Write this piece to an OBJ the OBJ converter reads back as-is: piece ID in the filename, one material per group named by shader ID, normals and UVs.", onSelect: () => onExportObj(mesh) },
    ] });
  };
  const setVisible = (names: string[], visible: boolean) => {
    setVisibleNames((current) => { const next = new Set(current); for (const name of names) visible ? next.add(name) : next.delete(name); return next; });
  };
  const editSelectedPieceId = (newId: number) => {
    if (!document || !selection) return;
    onEditPieceId(selection.meshName, matchLodEntries(selection.meshName, document), newId);
    setSelection({ ...selection, meshId: newId });
  };
  const editSelectedGroupShader = (group: number, newId: number) => {
    if (!selection) return;
    onEditGroupShader(selection.meshName, group, newId);
    setSelection({ ...selection, shaderId: newId });
  };

  if (!document) {
    return (
      <main className="welcome mesh-editor-welcome">
        <div className="drop-card">
          <div className="file-glyph"><span>{tr("MESH")}</span></div>
          <p className="eyebrow">{tr("MESH EDITOR")}</p>
          <h1><Tx t="Open the vehicle folder.{0}See it colored by shader." v={[<br />]} /></h1>
          <p className="welcome-copy">
            {tr("Uses the same vehicle folder as the Anchors tab — the three car PCKs and the loose mesh.pck files. Click any triangle to identify its piece and shader.")}</p>
          <div className="welcome-actions"><button className="primary" onClick={onOpenFolder}>{tr("Open vehicle folder")}</button></div>
          {recentVehicleFolders.length > 0 && <div className="recent-folders"><div className="recent-folders-heading"><span>{tr("Recent folders")}</span><button className="link-button" onClick={onClearRecentFolders}>{tr("Clear list")}</button></div><div className="recent-folders-list">{recentVehicleFolders.map((path) => <button key={path} className="recent-folder-item" title={path} onClick={() => onOpenRecentFolder(path)}>{path.replace(/^.*[\\/]/, "")}</button>)}</div></div>}
          <ul className="mesh-editor-feature-list">
            {plannedFeatures.map((feature) => (
              <li key={tr(feature.title)}>
                <strong>{tr(feature.title)}</strong>
                <span>{feature.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      </main>
    );
  }

  return (
    <main className="mesh-editor-loaded">
      <section className="vehicle-set-bar">
        <div className="set-summary"><p className="eyebrow">{tr("VEHICLE SET")}</p><strong>{vehicleBase}</strong><span><Tx t="{0}/3 files ready · shared with Anchors" v={[loadedCount]} /></span>{embeddedUnreadable.length > 0 && <span className="warn" title={embeddedUnreadable.join("\n")}><Tx t="{0} embedded piece{1} couldn't be read" v={[embeddedUnreadable.length, embeddedUnreadable.length === 1 ? "" : "s"]} /></span>}{embeddedEmpty.length > 0 && <span title={embeddedEmpty.join("\n")}><Tx t="{0} empty placeholder piece{1}" v={[embeddedEmpty.length, embeddedEmpty.length === 1 ? "" : "s"]} /></span>}</div>
        <div className="mesh-role-tabs">{roles.filter((role) => slots[role]).map((role) => {
          const roleDocument = slots[role]!.document;
          const pending = roleDocument.dirty;
          return <button key={role} className={role === activeRole ? "active" : ""} onClick={() => onSelectRole(role)} title={`${roleLabels[role]} · ${sizeLabel(roleDocument.projectedSize)}${pending ? " once saved (disk still has the old contents)" : ""}`}>
            {tr(roleLabels[role])}
            <small className={pending ? "size-pending" : ""}>{sizeLabel(roleDocument.projectedSize)}{pending ? " *" : ""}</small>
          </button>;
        })}</div>
        <button className="folder-button" onClick={onConvertObjs} title={objFolder ? tr(`Convert the OBJs in ${objFolder} into mesh.pck pieces and embed them. Last used folder is remembered; nothing is written until you save.`) : tr("Pick a folder of OBJs to convert into mesh.pck pieces and embed in one pass. Nothing is written until you save.")}>{tr("Convert OBJs…")}</button>
        <button className="folder-button" disabled={!loadedCount} onClick={onUpdateAtlas} title={tr("Replace the car's atlas with a PNG in Player, Garage and Opponent at once, each in the format it already has (256 or 128, with or without mips). Nothing is written until you save.")}>{tr("Update atlas…")}</button>
        <button className="folder-button" onClick={onUpdateAllEmbedded} title={tr("Bring every loose mesh.pck in line at once: update the ones already baked in, and insert the ones that only have an empty table row waiting. Stays in memory until you save.")}>{tr("Sync all")}</button>
        <label className="sync-option" title={tr("When syncing or converting OBJs, pieces with 'shell' in their name get ID 0 in every loaded PCK and in the embedded copy. Clears an ID a shell borrowed to preview.")}>
          <input type="checkbox" checked={zeroShellId} onChange={(event) => onSetZeroShellId(event.target.checked)} />
          <span>{tr("Zero shell ID")}</span>
        </label>
        <label className="sync-option" title={tr("Convert OBJs into ~16% smaller pieces with the same geometry: the constant damage stream is written the way the game writes it for its own bikes, with no per-vertex data, and UVs as small steps where that is shorter. Tested in game on loose and embedded pieces.")}>
          <input type="checkbox" checked={compactStreams} onChange={(event) => onSetCompactStreams(event.target.checked)} />
          <span>{tr("Compact")}</span>
        </label>
        <button className="folder-button" onClick={onOpenFolder}>{tr("Open folder…")}</button>
      </section>
      <div className="mesh-editor-body">
        <MeshPieceList key={vehicleBase} meshes={meshes} document={document} visibleNames={visibleNames} onSetVisible={setVisible} selection={selection} onSelect={setSelection} onEditPieceId={onEditPieceId} onEditGroupShader={onEditGroupShader} onUpdateEmbedded={onUpdateEmbedded} describeEmbedTarget={describeEmbedTarget} describePieceSize={describePieceSize} onPieceContextMenu={openPieceMenu} revealRequest={revealRequest} width={listWidth} describeTriangles={describeTriangles} />
        <ResizeHandle variant="resize-mesh-list" onDrag={onResizeList} />
        <MeshEditorViewer meshes={meshes} visibleNames={visibleNames} document={document} selection={selection} onSelect={setSelection} onPieceContextMenu={openPieceMenu} onRevealPiece={(meshName) => setRevealRequest({ meshName })} onEditPieceId={editSelectedPieceId} onEditGroupShader={editSelectedGroupShader} onUndo={onUndo} onRedo={onRedo} canUndo={canUndo} canRedo={canRedo} selectedTriangles={triangles.selected} hiddenTriangles={triangles.hidden} onTriangleCommand={runTriangleCommand} shaderBank={shaderBank} onAssignShader={assignSelectionShader} onTransformSelection={transformSelection} onLookNote={onLookNote} assetsRoot={assetsRoot} textureVersion={textureVersion} onExportMaterials={onExportMaterials} />
      </div>
      {contextMenu && <ContextMenu menu={contextMenu} onClose={closeContextMenu} />}
    </main>
  );
}
