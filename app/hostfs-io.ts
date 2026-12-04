import { exists, mkdir, readDir, readFile, remove, rename, writeFile } from "@tauri-apps/plugin-fs";
import type { HostFsDisk } from "../src/hostfs-install";

/**
 * Tauri-side file access for HostFS Install (src/hostfs-install.ts): the engine's root-relative,
 * "/"-separated paths resolved under the chosen HostFS folder.
 */

const under = (root: string, path: string) => path ? `${root.replace(/[\\/]+$/, "")}\\${path.replace(/\//g, "\\")}` : root;
const parentOf = (path: string) => path.replace(/[\\/][^\\/]*$/, "");

export function tauriHostFsDisk(root: string): HostFsDisk {
  const at = (path: string) => under(root, path);
  return {
    list: async (path) => (await readDir(at(path))).map((entry) => ({ name: entry.name, isDir: entry.isDirectory })),
    read: (path) => readFile(at(path)),
    async write(path, bytes) {
      await mkdir(parentOf(at(path)), { recursive: true });
      await writeFile(at(path), bytes);
    },
    async move(from, to) {
      if (await exists(at(to))) throw new Error(`${to} already exists.`);
      await mkdir(parentOf(at(to)), { recursive: true });
      await rename(at(from), at(to));
    },
    remove: (path) => remove(at(path)),
    exists: (path) => exists(at(path)),
  };
}

/** The HostFS root for a chosen folder: the folder itself when it holds ASSETS, or its parent when
 *  the ASSETS folder itself was chosen. Null when neither is a Midnight Club 3 HostFS. */
export async function resolveHostFsRoot(folder: string): Promise<string | null> {
  const clean = folder.replace(/[\\/]+$/, "");
  if (await exists(under(clean, "ASSETS/tune/vehicle/vehicle.lst")).catch(() => false)) return clean;
  if (/[\\/]assets$/i.test(clean) && await exists(under(clean, "tune/vehicle/vehicle.lst")).catch(() => false)) return parentOf(clean);
  return null;
}

/** Windows' "file in use" and "access denied" errors, reworded for a HostFS install. */
export function explainHostFsError(message: string) {
  if (/os error 32|being used by another process/i.test(message)) return `A game file is open in another program — most likely PCSX2 running the game. Close the game and press Install again. (${message})`;
  if (/os error 5|access is denied/i.test(message)) return `Windows refused to change a file of the HostFS (access denied). Check that the folder can be written. (${message})`;
  return message;
}

/** A backup folder name for now: 2026-12-01_14-05-09. */
export function backupStamp(date = new Date()) {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}_${two(date.getHours())}-${two(date.getMinutes())}-${two(date.getSeconds())}`;
}
