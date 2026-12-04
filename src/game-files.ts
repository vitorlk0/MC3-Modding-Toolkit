import { daveKey, entriesByName, readDave, readEntry } from "./dave";
import type { IsoSession } from "./iso-install";
import { memoryReader } from "./iso9660";

/**
 * The game's files, wherever they live: inside ASSETS.DAT of a compiled ISO, or loose in a HostFS
 * ASSETS folder. ISO Install reads slots, catalogues and slot details through this, so both install
 * targets share one reader. Paths are ASSETS-relative and compared as `daveKey` (lower case, "/").
 *
 * The one real difference between the two: a car's player and opponent PCKs (and its parts) sit in
 * `vp_x.dat` on a disc, and loose in `resources/vehicle/vp_x/` on HostFS.
 */
export type GameFiles = {
  kind: "iso" | "hostfs";
  /** How notes name it: "this ISO", "this HostFS". */
  where: string;
  has(path: string): boolean;
  keys(): Iterable<string>;
  /** A file's bytes, or null when the game doesn't have it. */
  read(path: string): Promise<Uint8Array | null>;
  /** The file that proves a car slot exists: its DAT on a disc, its player PCK on HostFS. */
  slotKey(car: string): string;
  /** The slot's player PCK. */
  playerPck(car: string): Promise<Uint8Array | null>;
};

export function isoGameFiles(session: IsoSession): GameFiles {
  const read = async (path: string) => {
    const entry = session.byName.get(daveKey(path))?.[0];
    return entry ? readEntry(session.archive, entry) : null;
  };
  return {
    kind: "iso",
    where: "this ISO",
    has: (path) => session.byName.has(daveKey(path)),
    keys: () => session.byName.keys(),
    read,
    slotKey: (car) => `${car}.dat`,
    async playerPck(car) {
      const datBytes = await read(`${car}.dat`);
      if (!datBytes) return null;
      const dat = await readDave(memoryReader(datBytes), `${car}.dat`);
      const entry = entriesByName(dat).get(`resources/vehicle/${car}/${car}.pck`)?.[0];
      return entry ? readEntry(dat, entry) : null;
    },
  };
}

/** A HostFS ASSETS folder, indexed once: `files` maps each daveKey to its path as it is on disk
 *  (relative to ASSETS, real case), and `readFile` reads one by that on-disk path. */
export function hostFsGameFiles(files: Map<string, string>, readFile: (relative: string) => Promise<Uint8Array>): GameFiles {
  const read = async (path: string) => {
    const actual = files.get(daveKey(path));
    return actual === undefined ? null : readFile(actual);
  };
  return {
    kind: "hostfs",
    where: "this HostFS",
    has: (path) => files.has(daveKey(path)),
    keys: () => files.keys(),
    read,
    slotKey: (car) => `resources/vehicle/${car}/${car}.pck`,
    playerPck: (car) => read(`resources/vehicle/${car}/${car}.pck`),
  };
}

/** The game's file, or an error naming where it was looked for. */
export async function requiredGameFile(files: GameFiles, path: string) {
  const bytes = await files.read(path);
  if (!bytes) throw new Error(`${path} is not in ${files.where}${files.kind === "iso" ? "'s ASSETS.DAT" : ""}.`);
  return bytes;
}
