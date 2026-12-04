import { useEffect, useState } from "react";
import { tr } from "./i18n";
import { clearShortcut, comboFromEvent, FIXED_SHORTCUTS, isShortcutDefault, resetAllShortcuts, resetShortcut, setShortcut, SHORTCUT_SCOPES, SHORTCUTS, shortcutConflicts, shortcutKeys, subscribeShortcuts, suspendShortcuts, type ShortcutId } from "./shortcuts";

const SCOPE_LABELS: Record<string, string> = { Global: "Everywhere", Anchors: "Anchors", Meshes: "Meshes", Textures: "Textures" };

/**
 * Help ▸ Keyboard shortcuts: every shortcut of the app by tab. Click Change and press the new keys;
 * a combo another action of the same tab already uses moves to this one. Keys with a fixed meaning
 * (inside a move, mouse modifiers) are listed below each tab and can't be changed.
 */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const [, setTick] = useState(0);
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => subscribeShortcuts(() => setTick((value) => value + 1)), []);
  // Nothing fires behind the dialog while it is open.
  useEffect(() => suspendShortcuts(), []);
  useEffect(() => {
    if (!recording) return;
    const capture = (event: KeyboardEvent) => {
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.key === "Escape") { setRecording(null); return; }
      const combo = comboFromEvent(event);
      if (!combo) return;
      const taken = shortcutConflicts(recording, combo).map((id) => tr(SHORTCUTS.find((item) => item.id === id)!.label));
      setShortcut(recording, combo);
      setNote(taken.length ? `${combo}: ${tr("taken from")} ${taken.join(", ")}` : "");
      setRecording(null);
    };
    window.addEventListener("keydown", capture, { capture: true });
    return () => window.removeEventListener("keydown", capture, { capture: true });
  }, [recording]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === "Escape" && !recording) onClose(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose, recording]);

  return <div className="modal-backdrop" onMouseDown={onClose}>
    <div className="modal shortcuts-dialog" onMouseDown={(event) => event.stopPropagation()}>
      <button className="modal-close" onClick={onClose}>×</button>
      <p className="eyebrow">{tr("HELP")}</p>
      <h2>{tr("Keyboard shortcuts")}</h2>
      <p>{tr("Click Change and press the new keys (Esc cancels). A combo already used in the same tab moves to the new action.")}</p>
      {note && <p className="shortcuts-note">{note}</p>}
      <div className="shortcuts-list">
        {SHORTCUT_SCOPES.map((scope) => <section key={scope}>
          <h3>{tr(SCOPE_LABELS[scope])}</h3>
          {SHORTCUTS.filter((item) => item.scope === scope).map((item) => {
            const id = item.id as ShortcutId;
            const keys = shortcutKeys(id);
            return <div key={id} className={`shortcut-row ${recording === id ? "recording" : ""}`}>
              <span>{tr(item.label)}</span>
              <span className="shortcut-keys">{recording === id ? <kbd className="waiting">{tr("Press the keys…")}</kbd> : keys.length ? keys.map((combo) => <kbd key={combo}>{combo}</kbd>) : <em>{tr("none")}</em>}</span>
              <span className="shortcut-actions">
                <button type="button" onClick={() => { setNote(""); setRecording(recording === id ? null : id); }}>{recording === id ? tr("Cancel") : tr("Change")}</button>
                <button type="button" disabled={!keys.length} onClick={() => clearShortcut(id)} title={tr("Remove the shortcut")}>{tr("Clear")}</button>
                <button type="button" disabled={isShortcutDefault(id)} onClick={() => resetShortcut(id)} title={tr("Back to the default")}>↺</button>
              </span>
            </div>;
          })}
          {FIXED_SHORTCUTS.filter((item) => item.scope === scope).map((item) => <div key={item.keys + item.label} className="shortcut-row fixed">
            <span>{tr(item.label)}</span>
            <span className="shortcut-keys"><kbd>{tr(item.keys)}</kbd></span>
            <span className="shortcut-actions"><small>{tr("fixed")}</small></span>
          </div>)}
        </section>)}
      </div>
      <div className="shortcuts-footer"><button type="button" onClick={() => { resetAllShortcuts(); setNote(""); }}>{tr("Restore all defaults")}</button><button type="button" onClick={onClose}>{tr("Close")}</button></div>
    </div>
  </div>;
}
