import { useEffect, useState } from "react";
import { tr } from "./i18n";

/**
 * Help ▸ Tool guide: what each tab and each tool of the Tools tab is for, in a few lines. The
 * details stay on each tool's own page; this is the map.
 */
type GuideEntry = { title: string; text: string[] };

const TABS: GuideEntry[] = [
  { title: "How editing works", text: [
    "The Anchors, Meshes, Performance and Audio tabs share one vehicle set: the car's folder with its Player, Garage and Opponent PCKs and the loose mesh.pck files. Every change stays in memory until you save; Undo and Redo walk back through it.",
    "On save every file is written, read back and compared byte for byte. Tools, Textures and ISO Install open their own files instead and save over the file they opened.",
  ] },
  { title: "Tools", text: ["Eleven standalone tools for the steps around a car mod: cleaning a PCK, embedding pieces, menus, opponents, DAT and ISO packing. Each one is described below."] },
  { title: "Anchors", text: [
    "The tree of the car's anchors: where each piece, wheel, exhaust and light sits. Pick one to edit its position and rotation, in the fields or with the gizmo in the 3D view. A2 is the value that moves the piece in game.",
    "Copy, paste and mirror values between anchors, and set the light anchors as groups. The Cameras page edits the shop cameras of the car's .mcgarage file.",
  ] },
  { title: "Meshes", text: [
    "Every piece colored by its shader. Click a triangle to see its piece, piece ID and shader, and edit both IDs; Sync puts loose pieces back into the PCKs that carry them.",
    "Select triangles (click, box, brush, linked, same shader) and hide or isolate them; Assign shader moves them to another material.",
    "G, R and S move, rotate and scale the selection with the mouse: X, Y or Z locks an axis, Shift with the axis locks the plane of the other two, Ctrl snaps, a click confirms and Esc cancels. Corners the selection shares with other triangles move too, so the surface stays closed, and the file keeps its size.",
    "Convert OBJs turns a folder of OBJ files into pieces; File ▸ Export saves the whole car as OBJ or GLB.",
  ] },
  { title: "Performance", text: ["The car's physics and handling values (VehSim, VehGyro, VehZone), for the stock car and with mods. Values can be copied from another car."] },
  { title: "Textures", text: ["Finds the textures inside a PCK and shows them with their palette and mip levels. Export a texture as PNG, edit it, and import it back in place."] },
  { title: "Audio", text: ["The engine and exhaust sounds of a car: its sound banks, the curves that shape them with the RPM, a player to listen, and moving a car's sound to another."] },
  { title: "ISO Install", text: ["Installs finished cars into the game's ISO: pick the slot each car replaces, edit its name, short name and dealership, and write it into ASSETS.DAT. Make a backup of the ISO first."] },
];

const TOOLS: GuideEntry[] = [
  { title: "01 · Flash Parts Mapper", text: ["Lists the Visual Shop parts in menu order, with the piece ID and mesh name behind each entry, and exports the list as a TXT."] },
  { title: "02 · Car PCK Cleaner", text: ["Removes the embedded meshes from a car PCK to leave a clean base; suspension, shadow and LLOD stay, loose files are never touched."] },
  { title: "03 · Carcfg Randomizer", text: ["Gives the opponent setups in a .carcfg new part indexes, from a range or from the parts the garage PCK really has."] },
  { title: "04 · Flash Menu Editor", text: ["Edits the Visual Shop menus of a vs_*.pck: names, status, price and brand, keeping the display order."] },
  { title: "05 · Car PCK Mesh Injector", text: ["Embeds loose mesh.pck files into the matching HLOD, MLOD and LLOD rows of a car PCK, in bulk."] },
  { title: "06 · Mesh ID Sync", text: ["Writes each piece's ID from the car PCK's LOD tables into the loose mesh.pck of the same name."] },
  { title: "07 · Vehicle DAT · Build / Extract", text: ["Packs a car folder into its vp_*.dat, or unpacks one."] },
  { title: "08 · Compact ISO", text: ["Writes the original dual-layer ISO as one layer without its padding, leaving room for ASSETS.DAT to grow."] },
  { title: "09 · Exhaust Tips", text: ["Turns the left and right exhaust tips of each rear bumper on or off, in the three PCKs at once."] },
  { title: "10 · Neon & Shadow", text: ["Resizes the colored neon (the BodyBounds cage) and the dark ground shadow, without growing the files."] },
  { title: "11 · Slot Retarget", text: ["Moves a downloaded car mod onto another car's slot and converts its menus and .carcfg files for the original MC3, ready for ISO Install."] },
];

export function GuideDialog({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState("How editing works");
  useEffect(() => { const close = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); }; window.addEventListener("keydown", close); return () => window.removeEventListener("keydown", close); }, [onClose]);
  const section = (entry: GuideEntry) => <section key={entry.title} className={`guide-entry ${open === entry.title ? "open" : ""}`}>
    <button type="button" onClick={() => setOpen(open === entry.title ? "" : entry.title)}><span>{open === entry.title ? "−" : "+"}</span>{tr(entry.title)}</button>
    {open === entry.title && entry.text.map((paragraph) => <p key={paragraph}>{tr(paragraph)}</p>)}
  </section>;
  return <div className="modal-backdrop" onMouseDown={onClose}>
    <div className="modal guide-dialog" onMouseDown={(event) => event.stopPropagation()}>
      <button className="modal-close" onClick={onClose}>×</button>
      <p className="eyebrow">{tr("HELP")}</p>
      <h2>{tr("Tool guide")}</h2>
      <div className="guide-list">
        <h3>{tr("Tabs")}</h3>
        {TABS.map(section)}
        <h3>{tr("Tools tab")}</h3>
        {TOOLS.map(section)}
      </div>
    </div>
  </div>;
}
