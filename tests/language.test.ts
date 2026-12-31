import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { assert, describe, it } from "vitest"
import { SERVER, says } from "../src/shared/messages.ts"
import { renamed } from "../src/web/addresses.ts"
import { FRENCH } from "../src/web/french.ts"

const root = new URL("../src", import.meta.url).pathname
const files = readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter((f) => /\.tsx?$/.test(f) && !["web/french.ts", "shared/messages.ts"].includes(f))
  .map((file) => ({ file, text: readFileSync(join(root, file), "utf8") }))
const holes = (text: string) => Array.from(text.matchAll(/\{(\w+)\}/g), (m) => m[1]!).toSorted()
/** Lines that hold something which should not be there, outside comments. */
const offenders = (wrong: RegExp, folder = "") =>
  files.filter((f) => f.file.startsWith(folder)).flatMap(({ file, text }) =>
    text.split("\n").filter((line) => !/^\s*(\/\/|\/?\*)/.test(line) && wrong.test(line)).map((line) => `${file}: ${line.trim()}`))

describe("the two languages", () => {
  it("fill the same holes", () => {
    for (const [english, french] of [...Object.entries(FRENCH), ...Object.entries(SERVER)]) {
      assert.deepStrictEqual(holes(french), holes(english), english)
    }
  })
  it("keep no sentence that nobody says", () => {
    const code = files.map((f) => f.text).join("\n")
    const unused = [...Object.keys(FRENCH), ...Object.keys(SERVER)]
      // The only one an admin writes: the label of the sign-in button.
      .filter((key) => key !== "Continue with {name}" && !code.includes(JSON.stringify(key)))
    assert.deepStrictEqual(unused, [])
  })
  it("leave no French in the code", () => {
    // The letters asked for when the fonts load, the name of the language, the old words that the migration looks for, and the letters the search folds.
    const expected = (line: string) => /document\.fonts\.load|const LANGUAGES|^server\/Db\.ts|^server\/render\//.test(line)
    assert.deepStrictEqual(offenders(/[àâçéèêëîïôûùüœÀÉÈÊÔ«»]/).filter((line) => !expected(line)), [])
  })
  it("cover every refusal of the server", () => {
    // The tools for assistants explain themselves in English only.
    assert.deepStrictEqual(offenders(/new \w+\(\{ message: ["`]/, "server/").filter((line) => !line.startsWith("server/Mcp.ts")), [])
  })
  it("say what the caller gives, whatever it contains", () => {
    assert.strictEqual(says("Incomplete backup: {name} is missing", { name: "$& {name}" }), "Incomplete backup: $& {name} is missing")
  })
})

describe("the addresses of version 0.3", () => {
  it("lead to the same pages", () => {
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ["/partages", "", "/shared"], ["/reglages/api", "", "/settings/api"], ["/reglages/ia", "", "/settings/ai"], ["/reglages", "", "/settings"],
      ["/mot-de-passe/abc", "", "/password/abc"], ["/d/1/presenter", "", "/d/1/present"], ["/d/1/direct", "", "/d/1/live"],
      ["/d/1/suivre", "", "/d/1/follow"], ["/l/t/suivre", "", "/l/t/follow"],
      ["/d/1", "?panneau=commentaires&fil=2", "/d/1?panel=comments&thread=2"],
      ["/recherche", "?q=plan&ou=commentaires&personne=3&jours=7", "/search?q=plan&where=comment&person=3&days=7"],
      ["/recherche", "?q=formes", "/search?q=formes"], ["/connexion", "?refus=expired", "/sign-in?refused=expired"]
    ]
    for (const [path, search, next] of cases) assert.strictEqual(renamed(path, search), next)
  })
  it("leave the current ones alone", () => {
    for (const [path, search] of [["/", ""], ["/search", "?q=ou"], ["/d/1", "?panel=comments"], ["/shapes", ""]] as const) assert.isNull(renamed(path, search))
  })
})
