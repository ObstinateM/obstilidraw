import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto"
import { Effect } from "effect"

export const token = (bytes = 32): string => randomBytes(bytes).toString("base64url")
export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex")
export const hmac = (secret: string, text: string): string => createHmac("sha256", secret).update(text).digest("base64url")
export const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

const derive = (password: string, salt: Buffer) =>
  Effect.callback<Buffer>((resume) => {
    scrypt(password, salt, 32, (error, key) => resume(error ? Effect.die(error) : Effect.succeed(key)))
  })

export const hashPassword = Effect.fnUntraced(function*(password: string) {
  const salt = randomBytes(16)
  const key = yield* derive(password, salt)
  return `${salt.toString("base64url")}.${key.toString("base64url")}`
})

export const checkPassword = Effect.fnUntraced(function*(password: string, stored: string) {
  const [salt = "", key = ""] = stored.split(".")
  const got = yield* derive(password, Buffer.from(salt, "base64url"))
  return same(got.toString("base64url"), key)
})
