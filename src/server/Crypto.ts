import { createHash, createHmac, randomBytes, scrypt, type ScryptOptions, timingSafeEqual } from "node:crypto"
import { Effect } from "effect"

export const token = (bytes = 32): string => randomBytes(bytes).toString("base64url")
export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex")
export const hmac = (secret: string, text: string): string => createHmac("sha256", secret).update(text).digest("base64url")
export const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Counts tries over five minutes. Nothing waits between reading the count and writing it, or a thousand guesses at once would all pass. */
export const attempts = (max: number) => {
  const WINDOW = 5 * 60 * 1000
  const all = new Map<string, { readonly count: number; readonly since: number }>()
  return {
    take: (key: string, now: number): boolean => {
      if (all.size > 5000) for (const [k, v] of all) if (now - v.since >= WINDOW) all.delete(k)
      const known = all.get(key)
      const { count, since } = known !== undefined && now - known.since < WINDOW ? known : { count: 0, since: now }
      if (count >= max) return false
      all.set(key, { count: count + 1, since })
      return true
    },
    forget: (key: string) => void all.delete(key)
  }
}

/** What OWASP recommends for scrypt with 32 MB. Hashes made before carry no cost and used the defaults of Node. */
const COST = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const MARK = "s1"

const derive = (password: string, salt: Buffer, cost: ScryptOptions) =>
  Effect.callback<Buffer>((resume) => {
    scrypt(password, salt, 32, cost, (error, key) => resume(error ? Effect.die(error) : Effect.succeed(key)))
  })

export const hashPassword = Effect.fnUntraced(function*(password: string) {
  const salt = randomBytes(16)
  const key = yield* derive(password, salt, COST)
  return `${MARK}.${salt.toString("base64url")}.${key.toString("base64url")}`
})

export const checkPassword = Effect.fnUntraced(function*(password: string, stored: string) {
  const parts = stored.split(".")
  const [salt = "", key = ""] = parts.slice(-2)
  const got = yield* derive(password, Buffer.from(salt, "base64url"), parts[0] === MARK && parts.length === 3 ? COST : {})
  return same(got.toString("base64url"), key)
})
