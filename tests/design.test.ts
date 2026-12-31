import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { assert, describe, it } from "vitest"

const root = new URL("../src/web", import.meta.url).pathname
const files = readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter((f) => !f.startsWith("public") && !f.startsWith("dev-dist"))
const css = files.filter((f) => f.endsWith(".css") && f !== "design/tokens.css")
const tokens = readFileSync(join(root, "design/tokens.css"), "utf8")
const every = css.flatMap((file) =>
  readFileSync(join(root, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").split(/[{};]/).map((text) => ({ file, text: text.trim() })))
const offenders = (wrong: (text: string) => boolean) => every.filter((d) => wrong(d.text)).map((d) => `${d.file}: ${d.text}`)

describe("the design system", () => {
  it("keeps every colour in the tokens", () => {
    assert.deepStrictEqual(offenders((t) => !t.startsWith("@") && /:.*(#[0-9a-f]{3,8}\b|rgba?\(|hsl)/i.test(t)), [])
  })
  it("keeps every text size in the tokens", () => {
    assert.deepStrictEqual(offenders((t) => /^font(-size)?:.*\d(px|rem|em)\b/.test(t)), [])
  })
  it("spaces things with the scale", () => {
    // Geometry goes through calc(), min() or clamp(), where it says what it is made of. The laser is centred on its point.
    assert.deepStrictEqual(offenders((t) => /^(gap|padding|margin)[a-z-]*:/.test(t) && !/calc|min\(|clamp|-7px 0 0 -7px/.test(t) && /\dpx/.test(t)), [])
  })
  it("moves at the speeds of the tokens", () => {
    assert.deepStrictEqual(offenders((t) => /^transition[a-z-]*:/.test(t) && /[\d.]+m?s\b/.test(t) && !/!important|60ms linear/.test(t)), [])
  })
  it("defines every token that the interface uses", () => {
    const known = new Set(Array.from(tokens.matchAll(/(--[\w-]+):/g), (m) => m[1]))
    // Set by a component on its own element.
    for (const own of ["--ratio", "--from", "--color-primary"]) known.add(own)
    const used = files.filter((f) => /\.(css|tsx)$/.test(f)).flatMap((f) => Array.from(readFileSync(join(root, f), "utf8").matchAll(/var\((--[\w-]+)/g), (m) => m[1]!))
    assert.deepStrictEqual(Array.from(new Set(used)).filter((t) => !known.has(t)), [])
  })
})
