/**
 * Every rebindable keyboard shortcut of the app, in one place: the handlers ask `shortcutMatches`
 * instead of testing keys themselves, Help ▸ Keyboard shortcuts lists them and lets the user change
 * them. Overrides are kept in localStorage; anything not overridden uses its default.
 *
 * A combo is written like "Ctrl+Shift+Z": modifiers in the order Ctrl, Shift, Alt, then the key.
 * Letters, digits, numpad keys, F-keys and arrows are named by their physical key (event.code), so
 * a combo means the same key whatever the keyboard layout. Other printable keys (/, -, …) are named by
 * the character they type, which is what the user sees on the key: "/" works on a US keyboard and on
 * an ABNT2 one, where it sits on a different key.
 */

export type ShortcutScope = "Global" | "Anchors" | "Meshes" | "Textures";

type ShortcutDef = { id: string; scope: ShortcutScope; label: string; keys: string[] };

const DEFS = [
  { id: "global.open", scope: "Global", label: "Open vehicle files", keys: ["Ctrl+O"] },
  { id: "global.save", scope: "Global", label: "Save", keys: ["Ctrl+S"] },
  { id: "global.saveAs", scope: "Global", label: "Save as…", keys: ["Ctrl+Shift+S"] },
  { id: "global.undo", scope: "Global", label: "Undo", keys: ["Ctrl+Z"] },
  { id: "global.redo", scope: "Global", label: "Redo", keys: ["Ctrl+Y", "Ctrl+Shift+Z"] },

  { id: "anchors.copy", scope: "Anchors", label: "Copy the selected anchor's values", keys: ["Ctrl+Shift+C"] },
  { id: "anchors.paste", scope: "Anchors", label: "Paste values into the selected anchors", keys: ["Ctrl+Shift+V"] },
  { id: "anchors.mirror", scope: "Anchors", label: "Mirror the selected anchors", keys: ["Ctrl+Shift+M"] },
  { id: "anchors.viewFront", scope: "Anchors", label: "View from the front", keys: ["Numpad 1"] },
  { id: "anchors.viewBack", scope: "Anchors", label: "View from the back", keys: ["Ctrl+Numpad 1"] },
  { id: "anchors.viewLeft", scope: "Anchors", label: "View from the left", keys: ["Numpad 3"] },
  { id: "anchors.viewRight", scope: "Anchors", label: "View from the right", keys: ["Ctrl+Numpad 3"] },
  { id: "anchors.viewTop", scope: "Anchors", label: "View from the top", keys: ["Numpad 7"] },
  { id: "anchors.viewBottom", scope: "Anchors", label: "View from below", keys: ["Numpad 9"] },
  { id: "anchors.projection", scope: "Anchors", label: "Perspective / orthographic", keys: ["Numpad 5"] },
  { id: "anchors.gizmo", scope: "Anchors", label: "Show or hide the gizmo", keys: ["Ctrl+G"] },
  { id: "anchors.gizmoSpace", scope: "Anchors", label: "Gizmo axes: world / local", keys: ["Ctrl+L"] },
  { id: "anchors.gizmoMode", scope: "Anchors", label: "Gizmo: move / rotate", keys: ["R"] },
  { id: "anchors.lookThrough", scope: "Anchors", label: "Shop cameras: look through the camera", keys: ["Numpad 0"] },
  { id: "anchors.cameraHandle", scope: "Anchors", label: "Shop cameras: edit the camera point", keys: ["C"] },
  { id: "anchors.targetHandle", scope: "Anchors", label: "Shop cameras: edit the target point", keys: ["T"] },

  { id: "meshes.move", scope: "Meshes", label: "Move the selection (follows the mouse)", keys: ["G"] },
  { id: "meshes.rotate", scope: "Meshes", label: "Rotate the selection (follows the mouse)", keys: ["R"] },
  { id: "meshes.scale", scope: "Meshes", label: "Scale the selection (follows the mouse)", keys: ["S"] },
  { id: "meshes.selectAll", scope: "Meshes", label: "Select every visible triangle", keys: ["A"] },
  { id: "meshes.selectNone", scope: "Meshes", label: "Clear the selection", keys: ["Alt+A"] },
  { id: "meshes.invert", scope: "Meshes", label: "Invert the selection", keys: ["Ctrl+I"] },
  { id: "meshes.linked", scope: "Meshes", label: "Select the connected triangles under the cursor", keys: ["L"] },
  { id: "meshes.unlinked", scope: "Meshes", label: "Deselect the connected triangles under the cursor", keys: ["Shift+L"] },
  { id: "meshes.grow", scope: "Meshes", label: "Grow the selection to everything connected", keys: ["Ctrl+L"] },
  { id: "meshes.sameShader", scope: "Meshes", label: "Select the same shader", keys: ["Shift+G"] },
  { id: "meshes.hide", scope: "Meshes", label: "Hide the selection", keys: ["H"] },
  { id: "meshes.isolate", scope: "Meshes", label: "Hide everything but the selection", keys: ["Shift+H"] },
  { id: "meshes.reveal", scope: "Meshes", label: "Show every hidden triangle", keys: ["Alt+H"] },
  { id: "meshes.localView", scope: "Meshes", label: "Isolate the selection / show everything again", keys: ["/", "Numpad /"] },
  { id: "meshes.box", scope: "Meshes", label: "Box select tool", keys: ["B"] },
  { id: "meshes.brush", scope: "Meshes", label: "Brush select tool", keys: ["C"] },

  { id: "textures.rescan", scope: "Textures", label: "Scan again", keys: ["F5"] },
  { id: "textures.exportAll", scope: "Textures", label: "Export every mip level", keys: ["Ctrl+E"] },
  { id: "textures.exportCurrent", scope: "Textures", label: "Export the level shown", keys: ["Ctrl+Shift+E"] },
  { id: "textures.importAll", scope: "Textures", label: "Import every mip level", keys: ["Ctrl+I"] },
  { id: "textures.importLevel", scope: "Textures", label: "Import the level shown", keys: ["Ctrl+Shift+I"] },
] as const satisfies readonly ShortcutDef[];

export type ShortcutId = (typeof DEFS)[number]["id"];
export const SHORTCUTS: readonly ShortcutDef[] = DEFS;
export const SHORTCUT_SCOPES: ShortcutScope[] = ["Global", "Anchors", "Meshes", "Textures"];

/** Keys with a fixed meaning, listed in the dialog but not rebindable. */
export const FIXED_SHORTCUTS: { scope: ShortcutScope; keys: string; label: string }[] = [
  { scope: "Global", keys: "Enter / Esc", label: "In a number field: apply / cancel the value" },
  { scope: "Anchors", keys: "Shift (dragging)", label: "Rotate gizmo snaps to 15°" },
  { scope: "Anchors", keys: "Ctrl / Shift-click", label: "Add to the selection / select a range in the anchor list" },
  { scope: "Meshes", keys: "X / Y / Z", label: "While moving, rotating or scaling: lock to that axis (again: unlock)" },
  { scope: "Meshes", keys: "Shift+X / Y / Z", label: "While moving or scaling: lock to the plane, leaving that axis out" },
  { scope: "Meshes", keys: "Ctrl (held)", label: "While moving, rotating or scaling: snap to 1 cm, 15° or 10% steps" },
  { scope: "Meshes", keys: "Left click / Enter", label: "Confirm the move, rotation or scale" },
  { scope: "Meshes", keys: "Right click / Esc", label: "Cancel the move, rotation or scale" },
  { scope: "Meshes", keys: "Shift-click", label: "Add a triangle to the selection (again: remove it)" },
  { scope: "Meshes", keys: "Shift / Ctrl + box", label: "Box select: add / remove" },
  { scope: "Meshes", keys: "Ctrl + brush", label: "Brush select: remove" },
  { scope: "Meshes", keys: "Shift+wheel", label: "Brush select: resize the circle" },
  { scope: "Meshes", keys: "Shift (dragging the gizmo)", label: "Snap to 1 cm, 15° or 10% steps" },
  { scope: "Meshes", keys: "Esc", label: "Leave the box or brush tool" },
  { scope: "Textures", keys: "← / →", label: "Step the offset (Shift: 16 at a time)" },
  { scope: "Textures", keys: "1 – 4", label: "Show mip level 1 to 4" },
];

const STORAGE_KEY = "mc3pae.shortcuts";
let overrides: Record<string, string[]> = (() => { try { return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") ?? {}; } catch { return {}; } })();
const listeners = new Set<() => void>();
let suspended = 0;

export function shortcutKeys(id: ShortcutId): readonly string[] {
  return overrides[id] ?? SHORTCUTS.find((item) => item.id === id)!.keys;
}
export function isShortcutDefault(id: ShortcutId) { return !overrides[id]; }
/** The first combo of an action, for menus and tooltips ("" when it has none). */
export function shortcutLabel(id: ShortcutId) { return shortcutKeys(id)[0] ?? ""; }

const NAMED_CODES: Record<string, string> = { Escape: "Esc", Enter: "Enter", NumpadEnter: "Numpad Enter", Space: "Space", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Insert: "Insert", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", NumpadDivide: "Numpad /", NumpadMultiply: "Numpad *", NumpadSubtract: "Numpad -", NumpadAdd: "Numpad +", NumpadDecimal: "Numpad ." };
const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock"]);

/** The combo a key press makes, or null for a lone modifier. */
export function comboFromEvent(event: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(event.key)) return null;
  const code = event.code;
  let key: string | null = null;
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit\d$/.test(code)) key = code.slice(5);
  else if (/^Numpad\d$/.test(code)) key = `Numpad ${code.slice(6)}`;
  else if (/^F\d{1,2}$/.test(code)) key = code;
  else if (NAMED_CODES[code]) key = NAMED_CODES[code];
  else if (event.key.length === 1 && event.key !== " ") key = event.key.toUpperCase();
  if (!key) return null;
  // A character that only Shift (or AltGr) types, like "/" on an ABNT2 key or "?", keeps its own
  // name without Shift, so "/" matches however the layout reaches it.
  const shiftTyped = !/^(Key|Digit|Numpad|F\d|Arrow)/.test(code) && !NAMED_CODES[code] && event.key.length === 1;
  // AltGr reaches as Ctrl+Alt on Windows; a character typed with it is just that character.
  const altGraph = event.getModifierState?.("AltGraph") && shiftTyped;
  const parts: string[] = [];
  if ((event.ctrlKey || event.metaKey) && !altGraph) parts.push("Ctrl");
  if (event.shiftKey && !shiftTyped) parts.push("Shift");
  if (event.altKey && !altGraph) parts.push("Alt");
  parts.push(key);
  return parts.join("+");
}

/** True when the key press is one of the action's combos (always false while the dialog records keys). */
export function shortcutMatches(id: ShortcutId, event: KeyboardEvent) {
  if (suspended) return false;
  const combo = comboFromEvent(event);
  return combo !== null && shortcutKeys(id).includes(combo);
}

/** Actions of the same scope (or Global, which is everywhere) that already use the combo. */
export function shortcutConflicts(id: ShortcutId, combo: string): ShortcutId[] {
  const scope = SHORTCUTS.find((item) => item.id === id)!.scope;
  return SHORTCUTS.filter((item) => item.id !== id && (item.scope === scope || item.scope === "Global" || scope === "Global") && shortcutKeys(item.id as ShortcutId).includes(combo)).map((item) => item.id as ShortcutId);
}

function store() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides)); } catch { /* storage unavailable */ }
  for (const listener of listeners) listener();
}
/** Gives the action this one combo, taking it away from any action it conflicts with. */
export function setShortcut(id: ShortcutId, combo: string) {
  const next = { ...overrides };
  for (const other of shortcutConflicts(id, combo)) next[other] = shortcutKeys(other).filter((item) => item !== combo);
  next[id] = [combo];
  overrides = next; store();
}
export function clearShortcut(id: ShortcutId) { overrides = { ...overrides, [id]: [] }; store(); }
export function resetShortcut(id: ShortcutId) { const next = { ...overrides }; delete next[id]; overrides = next; store(); }
export function resetAllShortcuts() { overrides = {}; store(); }
export function subscribeShortcuts(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** While the dialog records a combo, no action fires. */
export function suspendShortcuts() { suspended += 1; return () => { suspended -= 1; }; }
