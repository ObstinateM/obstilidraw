import { Effect, FileSystem, Path } from "effect"
import { createRequire } from "node:module"
import { decompress } from "wawoff2"

interface Metrics {
  readonly unitsPerEm: number
  readonly ascender: number
  readonly descender: number
  readonly lineHeight: number
}

interface Family {
  readonly folder: string
  readonly css: string
  readonly metrics: Metrics
}

/** Searched in this order for what a family lacks. The last one is large and only loaded on demand. */
const FALLBACKS = ["Liberation", "Cascadia", "Xiaolai"]

/** Font ids and vertical metrics as declared by the editor (FONT_METADATA). */
const FAMILIES: Record<number, Family> = {
  1: { folder: "Virgil", css: "Virgil", metrics: { unitsPerEm: 1000, ascender: 886, descender: -374, lineHeight: 1.25 } },
  2: { folder: "Liberation", css: "Liberation Sans", metrics: { unitsPerEm: 2048, ascender: 1577, descender: -471, lineHeight: 1.15 } },
  3: { folder: "Cascadia", css: "Cascadia", metrics: { unitsPerEm: 2048, ascender: 1900, descender: -480, lineHeight: 1.2 } },
  5: { folder: "Excalifont", css: "Excalifont", metrics: { unitsPerEm: 1000, ascender: 886, descender: -374, lineHeight: 1.25 } },
  6: { folder: "Nunito", css: "Nunito", metrics: { unitsPerEm: 1000, ascender: 1011, descender: -353, lineHeight: 1.35 } },
  7: { folder: "Lilita", css: "Lilita One", metrics: { unitsPerEm: 1000, ascender: 923, descender: -220, lineHeight: 1.15 } },
  8: { folder: "ComicShanns", css: "Comic Shanns", metrics: { unitsPerEm: 1000, ascender: 750, descender: -250, lineHeight: 1.25 } },
  9: { folder: "Liberation", css: "Liberation Sans", metrics: { unitsPerEm: 2048, ascender: 1854, descender: -434, lineHeight: 1.15 } }
}
const CSS_NAMES: Record<string, string> = {
  Xiaolai: "Xiaolai",
  ...Object.fromEntries(Object.values(FAMILIES).map((f) => [f.folder, f.css]))
}

export const HELVETICA = 2
export const family = (id: number): Family => FAMILIES[id] ?? FAMILIES[5]!

/** Distance from the top of a line to its baseline, computed like the editor does. */
export const baseline = (id: number, fontSize: number, lineHeightPx: number): number => {
  const { ascender, descender, unitsPerEm } = family(id).metrics
  const em = fontSize / unitsPerEm
  return em * ascender + (lineHeightPx - em * ascender + em * descender) / 2
}

/** One subset file. Its unique name is what makes the choice of glyphs ours and not that of resvg. */
export interface Face {
  readonly name: string
  readonly css: string
  /** The decompressed file, renamed. */
  readonly file: string
  readonly woff2: string
  readonly glyphs: ReadonlyMap<number, number>
  advance(codePoint: number): number
}

export interface Run {
  readonly text: string
  readonly face: Face
}

const tables = (font: DataView): Map<string, { offset: number; length: number }> => {
  const out = new Map<string, { offset: number; length: number }>()
  for (let i = 0; i < font.getUint16(4); i++) {
    const at = 12 + i * 16
    const tag = String.fromCharCode(font.getUint8(at), font.getUint8(at + 1), font.getUint8(at + 2), font.getUint8(at + 3))
    out.set(tag, { offset: font.getUint32(at + 8), length: font.getUint32(at + 12) })
  }
  return out
}

/** Reads the format 4 table, which every font shipped with the editor has. */
const characterMap = (font: DataView, cmap: number): Map<number, number> => {
  const out = new Map<number, number>()
  for (let i = 0; i < font.getUint16(cmap + 2); i++) {
    const at = cmap + font.getUint32(cmap + 8 + i * 8)
    if (font.getUint16(at) !== 4) continue
    const bytes = font.getUint16(at + 6)
    for (let s = 0; s < bytes; s += 2) {
      const end = font.getUint16(at + 14 + s)
      const start = font.getUint16(at + 16 + bytes + s)
      const delta = font.getUint16(at + 16 + bytes * 2 + s)
      const rangeAt = at + 16 + bytes * 3 + s
      const range = font.getUint16(rangeAt)
      for (let c = start; c <= end && c < 0xffff; c++) {
        const raw = range === 0 ? c : font.getUint16(rangeAt + range + (c - start) * 2)
        const glyph = raw === 0 ? 0 : (raw + delta) & 0xffff
        if (glyph !== 0) out.set(c, glyph)
      }
    }
    break
  }
  return out
}

/** Same font with `name` as its only family name; the new table goes at the end of the file. */
const rename = (bytes: Uint8Array, name: string): Uint8Array => {
  const ids = [1, 4, 6]
  const table = new Uint8Array(6 + ids.length * 12 + name.length * 2)
  const t = new DataView(table.buffer)
  t.setUint16(2, ids.length)
  t.setUint16(4, 6 + ids.length * 12)
  ids.forEach((id, i) => {
    ;[3, 1, 0x409, id, name.length * 2, 0].forEach((v, k) => { t.setUint16(6 + i * 12 + k * 2, v) })
  })
  for (let i = 0; i < name.length; i++) t.setUint16(6 + ids.length * 12 + i * 2, name.charCodeAt(i))

  const start = Math.ceil(bytes.length / 4) * 4
  const out = new Uint8Array(start + table.length)
  out.set(bytes)
  out.set(table, start)
  const view = new DataView(out.buffer)
  for (let i = 0; i < view.getUint16(4); i++) {
    const at = 12 + i * 16
    if (String.fromCharCode(...out.subarray(at, at + 4)) !== "name") continue
    view.setUint32(at + 8, start)
    view.setUint32(at + 12, table.length)
  }
  return out
}

export interface Fonts {
  /** Loads the large hand drawn fallback (CJK, arrows, symbols) if one of the texts needs it. */
  prepare(texts: Iterable<{ readonly text: string; readonly font: number }>): Effect.Effect<void>
  /** Cuts a line in pieces that each fit in one font file. Characters no font has become spaces. */
  runs(text: string, font: number): ReadonlyArray<Run>
  /** Width of a run for a font size of 1, without the kerning. */
  width(run: Run): number
  measure(text: string, font: number, fontSize: number): number
  /** The @font-face rules for these characters only, with the files inlined. */
  css(used: ReadonlyMap<Face, ReadonlySet<number>>): Effect.Effect<string>
}

/** The fonts of the editor, decompressed in a folder that lives as long as the scope. */
export const makeFonts = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  // The build carries them along with the web application; before a build they are still in the package.
  const built = new URL("../../../dist/web/excalidraw/fonts", import.meta.url).pathname
  const source = (yield* fs.exists(built))
    ? built
    : path.join(path.dirname(createRequire(import.meta.url).resolve("@excalidraw/excalidraw")), "fonts")
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: "obstilidraw-fonts-" })
  const faces = new Map<string, Array<Face>>()

  const load = Effect.fnUntraced(function*(name: string) {
    const files = (yield* fs.readDirectory(path.join(source, name))).filter((f) => f.endsWith(".woff2")).sort()
    const loaded = yield* Effect.forEach(files, Effect.fnUntraced(function*(file, i) {
      const woff2 = path.join(source, name, file)
      const compressed = yield* fs.readFile(woff2)
      const bytes = yield* Effect.promise(() => decompress(compressed))
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      const at = tables(view)
      const glyphs = characterMap(view, at.get("cmap")!.offset)
      const scale = 1 / view.getUint16(at.get("head")!.offset + 18)
      const wide = view.getUint16(at.get("hhea")!.offset + 34)
      const hmtx = at.get("hmtx")!
      const widths = new DataView(bytes.slice(hmtx.offset, hmtx.offset + hmtx.length).buffer)
      const id = `Obstilidraw${name}${i}`
      const target = path.join(folder, `${id}.ttf`)
      yield* fs.writeFile(target, rename(bytes, id))
      const face: Face = {
        name: id,
        css: CSS_NAMES[name]!,
        file: target,
        woff2,
        glyphs,
        advance: (c) => widths.getUint16(Math.min(glyphs.get(c) ?? 0, wide - 1) * 4) * scale
      }
      return face
    }), { concurrency: 4 })
    // Subsets overlap (the Vietnamese one has a few plain letters): the one with the most of ASCII wins.
    const ascii = ({ glyphs }: Face): number => {
      let count = 0
      for (let c = 0x20; c < 0x7f; c++) if (glyphs.has(c)) count++
      return count
    }
    faces.set(name, loaded.sort((a, b) => ascii(b) - ascii(a) || b.glyphs.size - a.glyphs.size))
  })

  yield* Effect.forEach(new Set(Object.values(FAMILIES).map((f) => f.folder)), load, { discard: true })
  const loadXiaolai = yield* Effect.cached(load("Xiaolai").pipe(Effect.orDie))

  const pick = (codePoint: number, font: number): Face | null => {
    for (const name of [family(font).folder, ...FALLBACKS]) {
      const face = faces.get(name)?.find((f) => f.glyphs.has(codePoint))
      if (face !== undefined) return face
    }
    return null
  }

  const runs = (text: string, font: number): ReadonlyArray<Run> => {
    const out: Array<{ text: string; face: Face }> = []
    for (const char of text.normalize("NFC")) {
      const found = pick(char.codePointAt(0)!, font)
      const last = out[out.length - 1]
      // Marks and selectors with no glyph of their own must not leave a hole.
      if (found === null && /[\p{M}\p{Cf}]/u.test(char)) continue
      const face = found ?? pick(0x20, font)!
      const drawn = found === null ? " " : char
      if (last !== undefined && last.face === face) last.text += drawn
      else out.push({ text: drawn, face })
    }
    return out
  }

  const width = (run: Run): number => {
    let total = 0
    for (const char of run.text) total += run.face.advance(char.codePointAt(0)!)
    return total
  }

  const fonts: Fonts = {
    prepare: Effect.fnUntraced(function*(texts) {
      if (faces.has("Xiaolai")) return
      for (const { font, text } of texts) {
        for (const char of text.normalize("NFC")) {
          if (char > " " && pick(char.codePointAt(0)!, font) === null) return yield* loadXiaolai
        }
      }
    }),
    runs,
    width,
    measure: (text, font, fontSize) => runs(text, font).reduce((total, run) => total + width(run), 0) * fontSize,
    css: Effect.fnUntraced(function*(used) {
      const rules = yield* Effect.forEach(used, Effect.fnUntraced(function*([face, characters]) {
        const data = yield* fs.readFile(face.woff2)
        const range = [...characters].sort((a, b) => a - b).map((c) => `U+${c.toString(16)}`).join(",")
        return `@font-face{font-family:"${face.css}";src:url(data:font/woff2;base64,${Buffer.from(data).toString("base64")}) format("woff2");unicode-range:${range}}`
      }))
      return rules.join("\n")
    }, Effect.orDie)
  }
  return fonts
})
