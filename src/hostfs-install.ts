import { daveKey, readDave, readEntry } from "./dave";
import { hostFsGameFiles, type GameFiles } from "./game-files";
import type { ModFile } from "./iso-install";
import { memoryReader } from "./iso9660";

/**
 * HostFS Install — the loose-file twin of ISO Install (src/iso-install.ts): the same packages, slots
 * and conversions, written into the ASSETS folder PCSX2 runs through HostFS instead of into a disc.
 *
 * Where each kind lands is the same path an ISO uses (`targetFor`), with one difference: a car's
 * DAT is not a file here. Its contents (player PCK, opponent PCK and every part) are written loose
 * into `resources/vehicle/<car>/`, next to the garage PCK.
 *
 * Replacing a car empties its vehicle folder first. On HostFS the game picks parts up by name from
 * that folder, so a part the old car had and the mod doesn't would stay on the new car; everything
 * in the folder the mod doesn't bring is removed (the garage PCK only when the mod's own is
 * installed). Other kinds are replaced file by file, like on a disc: a flash or carcfg file the
 * package doesn't have keeps the slot's own.
 *
 * Nothing is deleted. Every file that is replaced or removed is first moved into
 * `_mc3pae_backup/<time>/ASSETS/…` next to ASSETS, with a note saying what the install did, so the
 * slot can be put back by hand. If anything fails while writing, the new files are removed and the
 * moved ones put back.
 */

/** File access relative to the HostFS root (the folder holding ASSETS), "/" separated. */
export interface HostFsDisk {
  list(path: string): Promise<{ name: string; isDir: boolean }[]>;
  read(path: string): Promise<Uint8Array>;
  /** Writes a file, creating its folders. */
  write(path: string, bytes: Uint8Array): Promise<void>;
  /** Moves a file, creating the folders of `to`. Fails when `to` exists. */
  move(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
}

export type HostFsSession = {
  /** The name of the ASSETS folder under the root, as it is on disk. */
  assets: string;
  /** daveKey of every file under ASSETS → its path under ASSETS as it is on disk. */
  files: Map<string, string>;
  game: GameFiles;
  /** Files of the game already read while planning, by path under ASSETS — a plan is rebuilt on
   *  every edit, and the folder only changes through an install (which opens a new session). */
  readCache: Map<string, Promise<Uint8Array>>;
};

export const BACKUP_FOLDER = "_mc3pae_backup";
const VEHICLE_LIST = "tune/vehicle/vehicle.lst";

/** Indexes the ASSETS folder of a HostFS root. */
export async function openHostFsSession(disk: HostFsDisk): Promise<HostFsSession> {
  const top = await disk.list("");
  const assets = top.find((entry) => entry.isDir && entry.name.toLowerCase() === "assets")?.name;
  if (!assets) throw new Error("This folder has no ASSETS folder — choose the HostFS folder (the one with ASSETS and the game's ELF).");
  const files = new Map<string, string>();
  const walk = async (relative: string): Promise<void> => {
    const entries = await disk.list(relative ? `${assets}/${relative}` : assets);
    const folders: Promise<void>[] = [];
    for (const entry of entries) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDir) folders.push(walk(path));
      else files.set(daveKey(path), path);
    }
    await Promise.all(folders);
  };
  await walk("");
  if (!files.has(VEHICLE_LIST)) throw new Error(`${assets}/${VEHICLE_LIST} is missing — this isn't a Midnight Club 3 HostFS folder.`);
  return { assets, files, game: hostFsGameFiles(files, (path) => disk.read(`${assets}/${path}`)), readCache: new Map() };
}

// ---------------------------------------------------------------------------------------------
// Planning

export type HostFsAction = "unchanged" | "replace" | "new" | "remove";
export type HostFsItem = {
  car: string;
  /** Path under ASSETS: the existing file's own spelling, or the new file's. */
  path: string;
  action: HostFsAction;
  oldSize: number | null;
  /** The bytes to write; null for a removal. */
  bytes: Uint8Array | null;
  /** The package file it comes from (the DAT for the files unpacked from it). */
  source: ModFile | null;
};
export type HostFsPlan = { items: HostFsItem[]; changed: number };

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, index) => value === b[index]);

/** Unpacked DATs, per package file: a package's files stay the same objects while it is loaded. */
const unpacked = new WeakMap<ModFile, Promise<{ key: string; bytes: Uint8Array }[]>>();

/** The files a mod file becomes on HostFS: itself, or the contents of a vehicle DAT. */
function looseFiles(car: string, file: ModFile): Promise<{ key: string; bytes: Uint8Array }[]> {
  let pending = unpacked.get(file);
  if (!pending) {
    pending = unpackFile(car, file);
    pending.catch(() => unpacked.delete(file));
    unpacked.set(file, pending);
  }
  return pending;
}

async function unpackFile(car: string, file: ModFile): Promise<{ key: string; bytes: Uint8Array }[]> {
  const bytes = await file.read();
  if (file.category !== "dat") return [{ key: daveKey(file.target), bytes }];
  const dat = await readDave(memoryReader(bytes), file.name);
  const folder = `resources/vehicle/${car}/`;
  const out: { key: string; bytes: Uint8Array }[] = [];
  for (const entry of dat.entries) {
    if (entry.isDir) continue;
    const key = daveKey(entry.name);
    if (!key.startsWith(folder) || key.slice(folder.length).includes("/")) throw new Error(`${file.name} holds ${entry.name}, outside ${folder} — it can't be unpacked into the car's folder.`);
    out.push({ key, bytes: await readEntry(dat, entry) });
  }
  if (!out.length) throw new Error(`${file.name} is empty.`);
  return out;
}

export async function buildHostFsPlan(session: HostFsSession, disk: HostFsDisk, selections: { car: string; files: ModFile[] }[]): Promise<HostFsPlan> {
  const items: HostFsItem[] = [];
  const claimed = new Map<string, string>();
  const claim = (key: string, owner: string) => {
    const previous = claimed.get(key);
    if (previous) throw new Error(`${key} would be written twice (${previous} and ${owner}).`);
    claimed.set(key, owner);
  };
  for (const { car, files } of selections) {
    const writes = new Map<string, { bytes: Uint8Array; source: ModFile }>();
    for (const file of files) {
      for (const loose of await looseFiles(car, file)) {
        claim(loose.key, `${car}: ${file.name}`);
        writes.set(loose.key, { bytes: loose.bytes, source: file });
      }
    }
    for (const [key, { bytes, source }] of writes) {
      const existing = session.files.get(key);
      if (existing === undefined) { items.push({ car, path: key, action: "new", oldSize: null, bytes, source }); continue; }
      let cached = session.readCache.get(existing);
      if (!cached) {
        cached = disk.read(`${session.assets}/${existing}`);
        cached.catch(() => session.readCache.delete(existing));
        session.readCache.set(existing, cached);
      }
      const old = await cached;
      items.push({ car, path: existing, action: sameBytes(old, bytes) ? "unchanged" : "replace", oldSize: old.length, bytes, source });
    }
    // A new vehicle DAT replaces the whole vehicle folder: whatever the mod doesn't bring goes.
    if (files.some((file) => file.category === "dat")) {
      const folder = `resources/vehicle/${car}/`;
      const keepGarage = !files.some((file) => file.category === "garage");
      for (const [key, path] of session.files) {
        if (!key.startsWith(folder) || writes.has(key)) continue;
        if (keepGarage && key === `${folder}${car}_g.pck`) continue;
        claim(key, `${car}: removed`);
        items.push({ car, path, action: "remove", oldSize: null, bytes: null, source: null });
      }
    }
  }
  return { items, changed: items.filter((item) => item.action !== "unchanged").length };
}

// ---------------------------------------------------------------------------------------------
// Applying

export type Progress = (phase: string, done: number, total: number) => void;

/** `stamp` names the backup folder (e.g. 2026-12-01_14-05-09). Returns the backup folder, relative
 *  to the root, or null when nothing had to be moved there. */
export async function applyHostFsPlan(disk: HostFsDisk, session: HostFsSession, plan: HostFsPlan, stamp: string, progress: Progress = () => undefined) {
  const backup = `${BACKUP_FOLDER}/${stamp}`;
  if (await disk.exists(backup)) throw new Error(`${backup} already exists.`);
  const inAssets = (path: string) => `${session.assets}/${path}`;
  const inBackup = (path: string) => `${backup}/${session.assets}/${path}`;
  const toMove = plan.items.filter((item) => item.action === "replace" || item.action === "remove");
  const toWrite = plan.items.filter((item) => item.action === "replace" || item.action === "new");
  const moved: HostFsItem[] = [];
  const written: HostFsItem[] = [];
  try {
    for (const item of toMove) {
      progress("Moving the old files to the backup", moved.length, toMove.length);
      await disk.move(inAssets(item.path), inBackup(item.path));
      moved.push(item);
    }
    for (const item of toWrite) {
      progress("Writing", written.length, toWrite.length);
      await disk.write(inAssets(item.path), item.bytes!);
      written.push(item);
    }
    progress("Verifying", 0, 1);
    for (const item of toWrite) {
      if (!sameBytes(await disk.read(inAssets(item.path)), item.bytes!)) throw new Error(`${item.path} doesn't read back as the mod's file.`);
    }
    for (const item of plan.items) {
      if (item.action === "remove" && await disk.exists(inAssets(item.path))) throw new Error(`${item.path} is still there after being moved to the backup.`);
    }
  } catch (caught) {
    const failures: string[] = [];
    for (const item of [...written].reverse()) await disk.remove(inAssets(item.path)).catch(() => failures.push(item.path));
    for (const item of [...moved].reverse()) await disk.move(inBackup(item.path), inAssets(item.path)).catch(() => failures.push(item.path));
    const reason = caught instanceof Error ? caught.message : String(caught);
    throw new Error(failures.length
      ? `${reason} Putting the old files back failed for ${failures.length} file(s) (${failures.slice(0, 3).join(", ")}${failures.length > 3 ? "…" : ""}); their old copies are in ${backup}.`
      : `${reason} Every file was put back as it was.`);
  }
  if (!moved.length) return null;
  const cars = [...new Set(plan.items.map((item) => item.car))];
  const note = [
    `MC3 Modding Toolkit — HostFS Install, ${stamp}`,
    `Cars: ${cars.join(", ")}`,
    "",
    `The files below were replaced or removed in ${session.assets}. Their old copies are here, at the same paths.`,
    `To undo the install, delete the new files of these slots and move this folder's ${session.assets} back over the HostFS's.`,
    "",
    ...plan.items.filter((item) => item.action !== "unchanged").map((item) => `${item.action.padEnd(8)} ${item.path}`),
    "",
  ].join("\r\n");
  await disk.write(`${backup}/MC3PAE-INSTALL.txt`, new TextEncoder().encode(note));
  return backup;
}
