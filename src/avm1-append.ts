import {
  ACTION_LIST_PREFIX, FLASH_HEADER_SIZE, MAIN_SCRIPT_POINTER, flashFileOffset, flashVirtualAddress, readMainScript,
  runFlashArrays, sameScalars, scriptStatements, type AvmScalar,
} from "./avm1-run";

/**
 * Redefines menu arrays in an MC3 flash `.pck` — the VIP's technique, as its author's `mc3edit`
 * (EditSession with allow_growth, relocate mode) does it:
 *
 *   1. the main script is copied, with `_global.<Array> = new Array(items...)` statements added
 *      before its End, to the end of the file (aligned to 4 with 0xCD, its 2-byte list prefix kept);
 *   2. every pointer to the old list is repointed at the copy — found by walking the movie's object
 *      graph (frame commands, clip events, button actions), never by scanning for values;
 *   3. the header size field (+0x0C) is updated. The old script stays in the file, orphaned.
 *
 * Nothing already in the file moves, so every other baked pointer stays valid. Each statement has
 * the shape of the original menu scripts (items stacked in reverse, an i32 count, NewObject,
 * SetMember), so the result runs the same way the shipped arrays do. This is the write path the
 * slot-retarget test (Roadmap 08) used and that was approved in game.
 *
 * Big scripts — the VIP's, which build arrays item by item — are compacted on the way: the copied
 * script leaves out the old statements that only built the arrays being redefined, so saving again
 * and again doesn't grow it. Shorter scripts (every Remix menu) keep the append-only form above,
 * byte for byte. Either way the result is run and every array checked.
 */

/** From the VIP author's manual: more arguments per NewObject corrupt the player. Longer arrays are
 *  built the VIP's way, `new Array()` then one assignment per item. */
export const MAX_ARRAY_ITEMS = 120;
/** The largest main script known to run in game: the VIP's own vs_ menus, up to 17,262 actions (131
 *  of its 146 vs_ are over the 9,999 the manual gives, so that figure isn't the player's limit). A
 *  rewrite never produces a bigger one. */
export const MAX_SCRIPT_ACTIONS = 17262;
/** Scripts at least this long are compacted when rewritten (see above). The Remix's longest menu
 *  script has 885 actions; the VIP's toplevel.pck 9,797, its vs_ up to 17,262. */
export const COMPACT_FROM_ACTIONS = 5000;
/** Actions that do nothing in a linear menu script: PushDuplicate+Pop pairs, 0x28 and 0x01 fillers. */
const FILLER_OPCODES = new Set([0x4c, 0x17, 0x28, 0x01]);

const u8 = (bytes: Uint8Array, offset: number) => bytes[offset];
const u16 = (bytes: Uint8Array, offset: number) => bytes[offset] | (bytes[offset + 1] << 8);
const u32 = (bytes: Uint8Array, offset: number) => (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
const i32 = (bytes: Uint8Array, offset: number) => u32(bytes, offset) | 0;

/** Pointer fields that lead to each action list, by the list's file offset (its prefix). A port of
 *  mc3pck's `actionlist_refs`: the only things pointing at an action list are these fields. */
export function actionListRefs(bytes: Uint8Array): Map<number, number[]> {
  const pointer = (field: number) => {
    if (field < 0 || field + 4 > bytes.length) return null;
    const value = u32(bytes, field);
    if (value === 0) return null;
    const offset = flashFileOffset(bytes, value);
    return offset >= 0 && offset < bytes.length ? offset : null;
  };
  const objects: { offset: number; type: number }[] = [];
  const table = pointer(FLASH_HEADER_SIZE + 0x10);
  const count = u16(bytes, FLASH_HEADER_SIZE + 0x2a);
  if (table !== null) {
    for (let i = 1; i < count; i++) {
      const offset = pointer(table + i * 4);
      if (offset !== null) objects.push({ offset, type: u8(bytes, offset) });
    }
  }
  const refs = new Map<number, number[]>();
  const add = (field: number) => {
    const target = pointer(field);
    if (target === null) return;
    const list = refs.get(target);
    if (list) { if (!list.includes(field)) list.push(field); } else refs.set(target, [field]);
  };
  const sprites = [FLASH_HEADER_SIZE, ...objects.filter((object) => object.type === 2).map((object) => object.offset)];
  for (const sprite of sprites) {
    const frames = pointer(sprite + 0x0c);
    if (frames === null) continue;
    const frameCount = u16(bytes, sprite + 8);
    for (let frame = 0; frame < frameCount; frame++) {
      const seen = new Set<number>();
      let command = pointer(frames + frame * 8 + 4);
      while (command !== null && !seen.has(command)) {
        seen.add(command);
        const type = u8(bytes, command);
        if (type === 3 || type === 4) add(command + 0x0c);
        else if (type === 1) {
          const events = pointer(command + 0x20);
          const eventCount = i32(bytes, command + 0x1c);
          if (events !== null && eventCount > 0 && eventCount < 4096) for (let k = 0; k < eventCount; k++) add(events + k * 0x0c + 4);
        }
        command = pointer(command + 4);
      }
    }
  }
  for (const object of objects) {
    if (object.type !== 3) continue;
    const conditions = pointer(object.offset + 0x10);
    if (conditions === null) continue;
    for (let k = 0; k < u8(bytes, object.offset + 0x0a); k++) add(conditions + k * 8 + 4);
  }
  return refs;
}

const latin1Bytes = (text: string) => {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0xff) throw new Error(`"${text}" has a character a flash string can't store.`);
    out[i] = code;
  }
  return out;
};

function encodeScalar(value: AvmScalar): number[] {
  const out: number[] = [];
  const view = new DataView(new ArrayBuffer(8));
  switch (value.kind) {
    case "string": out.push(0, ...latin1Bytes(value.value), 0); break;
    case "int": view.setInt32(0, value.value, true); out.push(7, ...new Uint8Array(view.buffer, 0, 4)); break;
    case "float": view.setFloat32(0, value.value, true); out.push(1, ...new Uint8Array(view.buffer, 0, 4)); break;
    case "double": {
      view.setFloat64(0, value.value, true);
      const raw = new Uint8Array(view.buffer);
      out.push(6, ...raw.subarray(4, 8), ...raw.subarray(0, 4));
      break;
    }
    case "bool": out.push(5, value.value ? 1 : 0); break;
    case "null": out.push(2); break;
    case "undefined": out.push(3); break;
  }
  return out;
}

function pushAction(values: AvmScalar[]) {
  const payload = values.flatMap(encodeScalar);
  if (payload.length > 0xffff) throw new Error("An array is too large for one Push action.");
  return [0x96, payload.length & 0xff, payload.length >> 8, ...payload];
}

/** `_global.<name> = new Array(items...)` in the shape of the shipped menu scripts — 5 actions. */
function arrayStatement(name: string, items: AvmScalar[]) {
  if (items.length > MAX_ARRAY_ITEMS) throw new Error(`${name} would have ${items.length} items; a flash array can be built with at most ${MAX_ARRAY_ITEMS}.`);
  return [
    ...pushAction([{ kind: "string", value: "_global" }]),
    0x1c, // GetVariable
    ...pushAction([{ kind: "string", value: name }, ...[...items].reverse(), { kind: "int", value: items.length }, { kind: "string", value: "Array" }]),
    0x40, // NewObject
    0x4f, // SetMember
  ];
}

/** `_global.<name>["<index>"] = value` — 6 actions, the form the VIP itself uses to fill its
 *  dealership arrays past 120 items (toplevel.pck: `new Array(0)`, then one of these per item; the
 *  index is pushed as a string, as there). */
function itemStatement(name: string, index: number, value: AvmScalar) {
  return [
    ...pushAction([{ kind: "string", value: "_global" }]),
    0x1c, // GetVariable
    ...pushAction([{ kind: "string", value: name }]),
    0x4e, // GetMember
    ...pushAction([{ kind: "string", value: String(index) }, value]),
    0x4f, // SetMember
  ];
}
const ITEM_STATEMENT_ACTIONS = 6;
const ARRAY_STATEMENT_ACTIONS = 5;

/**
 * The statements that give `name` the items `items`. Up to MAX_ARRAY_ITEMS the array is redefined
 * whole (the form approved in game for menus and the original dealership). A longer array — the
 * VIP's dealership has 145 cars — can't be built in one NewObject, and the VIP's script is too close
 * to MAX_SCRIPT_ACTIONS to rebuild it item by item, so only the items that change are set, on the
 * array the script already built. Its length must stay the same then.
 */
function statementsFor(name: string, items: AvmScalar[], before: AvmScalar[] | undefined, whole: boolean) {
  if (items.length <= MAX_ARRAY_ITEMS) return { code: arrayStatement(name, items), actions: ARRAY_STATEMENT_ACTIONS };
  if (whole || !before || before.length !== items.length) {
    // Built from scratch, as the VIP builds its long arrays: `new Array()`, then every item.
    const code = [...arrayStatement(name, [])];
    items.forEach((item, index) => code.push(...itemStatement(name, index, item)));
    return { code, actions: ARRAY_STATEMENT_ACTIONS + items.length * ITEM_STATEMENT_ACTIONS };
  }
  const code: number[] = [];
  let actions = 0;
  items.forEach((item, index) => {
    if (sameScalars([item], [before[index]])) return;
    code.push(...itemStatement(name, index, item));
    actions += ITEM_STATEMENT_ACTIONS;
  });
  return { code, actions };
}

export type FlashRewrite = { bytes: Uint8Array; actions: number; arrays: string[] };

/**
 * Returns a copy of `source` whose main script also (re)defines `arrays`, in the order given, and
 * proves it: the result is run again and every array must come out as asked, every other array as
 * it was. Throws — with nothing returned — if anything doesn't hold.
 */
export function rewriteFlashArrays(source: Uint8Array, arrays: [string, AvmScalar[]][], label = "flash file"): FlashRewrite {
  const before = runFlashArrays(source, label);
  const script = readMainScript(source, label);
  const end = script.actions[script.actions.length - 1];
  if (end.opcode !== 0x00) throw new Error(`${label}: the main script doesn't end with End.`);
  if (script.actions.some((action) => action.opcode === 0x99 || action.opcode === 0x9d)) throw new Error(`${label}: the main script branches; only linear menu scripts can be rewritten.`);
  const refs = actionListRefs(source).get(script.listOffset) ?? [];
  if (!refs.includes(MAIN_SCRIPT_POINTER)) throw new Error(`${label}: the object graph doesn't reach the main script through +0xDC; the file isn't laid out like a menu flash.`);

  // A big script loses the statements that only built the arrays being redefined (they are built
  // whole again below); a short one is copied as it is.
  const compact = script.actions.length >= COMPACT_FROM_ACTIONS;
  let body = source.subarray(script.listOffset + ACTION_LIST_PREFIX, end.offset);
  let keptActions = script.actions.length;
  if (compact) {
    const redefined = new Set(arrays.map(([name]) => name));
    const drop = new Set<number>();
    for (const statement of scriptStatements(source, label).statements) {
      const actions = script.actions.slice(statement.start, statement.end);
      // The no-op pairs an in-place patch leaves (Dup/Pop, lone 0x28, the VIP's 0x01) only padded
      // bytes that no longer exist in the copy.
      const filler = !statement.writes.length && !statement.unknown && actions.every((action) => FILLER_OPCODES.has(action.opcode));
      const rebuilt = !statement.unknown && statement.writes.length > 0 && statement.writes.every((name) => redefined.has(name));
      if (!filler && !rebuilt) continue;
      for (let i = statement.start; i < statement.end; i++) drop.add(i);
    }
    const remaining = script.actions.filter((action, index) => action.opcode !== 0x00 && !drop.has(index));
    // No-op fillers inside the statements that stay: lone 0x01 / 0x28, and a Dup directly followed by Pop.
    const kept: typeof remaining = [];
    for (let i = 0; i < remaining.length; i++) {
      const opcode = remaining[i].opcode;
      if (opcode === 0x01 || opcode === 0x28) continue;
      if (opcode === 0x4c && remaining[i + 1]?.opcode === 0x17) { i++; continue; }
      kept.push(remaining[i]);
    }
    const parts = new Uint8Array(kept.reduce((sum, action) => sum + action.size, 0));
    let at = 0;
    for (const action of kept) { parts.set(source.subarray(action.offset, action.offset + action.size), at); at += action.size; }
    body = parts;
    keptActions = kept.length + 1;
  }
  const built = arrays.map(([name, items]) => statementsFor(name, items, before.get(name), compact));
  const statements = built.flatMap((item) => item.code);
  const actionCount = keptActions + built.reduce((sum, item) => sum + item.actions, 0);
  if (actionCount > MAX_SCRIPT_ACTIONS) throw new Error(`${label}: the main script would have ${actionCount} actions — more than the largest one known to run in the game (${MAX_SCRIPT_ACTIONS}, a VIP menu).`);

  const padding = (4 - (source.length % 4)) % 4;
  const listOffset = source.length + padding;
  const size = listOffset + ACTION_LIST_PREFIX + body.length + statements.length + 1;
  const out = new Uint8Array(size);
  out.set(source);
  out.fill(0xcd, source.length, listOffset);
  out.set(source.subarray(script.listOffset, script.listOffset + ACTION_LIST_PREFIX), listOffset);
  out.set(body, listOffset + ACTION_LIST_PREFIX);
  out.set(statements, listOffset + ACTION_LIST_PREFIX + body.length);
  out[size - 1] = 0x00;
  const view = new DataView(out.buffer);
  const va = flashVirtualAddress(out, listOffset);
  for (const field of refs) view.setUint32(field, va, true);
  view.setUint32(0x0c, out.length - FLASH_HEADER_SIZE, true);

  // Prove it.
  const after = runFlashArrays(out, label);
  const wanted = new Map(arrays);
  if (after.size !== new Set([...before.keys(), ...wanted.keys()]).size) throw new Error(`${label}: the set of arrays changed after the rewrite.`);
  for (const [name, items] of after) {
    const expected = wanted.get(name) ?? before.get(name);
    if (!expected || !sameScalars(items, expected)) throw new Error(`${label}: ${name} didn't come out as expected after the rewrite.`);
  }
  if (readMainScript(out, label).actions.length !== actionCount) throw new Error(`${label}: the rewritten script has an unexpected number of actions.`);
  return { bytes: out, actions: actionCount, arrays: arrays.map(([name]) => name) };
}
