import crypto from "crypto"
import Redis from "ioredis"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"

type OtpRecord = {
  hash: string
  expiresAt: number
  attempts: number
  lastSentAt: number
}

const g = globalThis as unknown as {
  __whimsyOtpMem?: Map<string, OtpRecord>
  __whimsyOtpRedis?: Redis | null
}
if (!g.__whimsyOtpMem) g.__whimsyOtpMem = new Map<string, OtpRecord>()

function getRedis(): Redis | null {
  if (!process.env.REDIS_URL) return null
  if (g.__whimsyOtpRedis === undefined) {
    const client = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    })
    client.on("error", () => {})
    g.__whimsyOtpRedis = client
  }
  return g.__whimsyOtpRedis
}

const SESSION_SECRET =
  process.env.JWT_SECRET || "whimsy_otp_session_fallback_secret"

function signPhoneToken(phone10: string): string {
  return crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(`whimsy-phone:${phone10}`)
    .digest("hex")
}

export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  const body = (req.body || {}) as {
    phone?: string
    otp?: string
    session_token?: string
  }
  const phone10 = String(body.phone || "").replace(/\D/g, "").slice(-10)
  const otp = String(body.otp || "").replace(/\D/g, "").trim()
  const sessionToken = String(body.session_token || "").trim()

  if (phone10.length !== 10) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Please enter a valid 10-digit mobile number."
    )
  }

  const expectedToken = signPhoneToken(phone10)
  const isSilentRefresh =
    Boolean(sessionToken) && sessionToken === expectedToken

  if (!isSilentRefresh) {
    if (otp.length !== 4) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Please enter the 4-digit OTP sent to your phone."
      )
    }

    const redis = getRedis()
    const key = `whimsy:otp:${phone10}`

    let record: OtpRecord | null = null
    if (redis) {
      try {
        const raw = await redis.get(key)
        if (raw) record = JSON.parse(raw) as OtpRecord
      } catch {}
    }
    if (!record) record = g.__whimsyOtpMem!.get(phone10) ?? null

    const clearRecord = async () => {
      if (redis) {
        try {
          await redis.del(key)
        } catch {}
      }
      g.__whimsyOtpMem!.delete(phone10)
    }

    if (!record || Date.now() > record.expiresAt) {
      await clearRecord()
      throw new MedusaError(
        MedusaError.Types.UNAUTHORIZED,
        "OTP expired. Please request a new verification code."
      )
    }

    if (record.attempts >= 5) {
      await clearRecord()
      throw new MedusaError(
        MedusaError.Types.UNAUTHORIZED,
        "Too many invalid attempts. Please request a new OTP."
      )
    }

    const candidateHash = crypto
      .createHash("sha256")
      .update(`${phone10}:${otp}`)
      .digest("hex")

    if (candidateHash !== record.hash) {
      const updated = { ...record, attempts: record.attempts + 1 }
      if (redis) {
        try {
          await redis.set(
            key,
            JSON.stringify(updated),
            "EX",
            Math.max(30, Math.ceil((record.expiresAt - Date.now()) / 1000))
          )
        } catch {}
      }
      g.__whimsyOtpMem!.set(phone10, updated)

      throw new MedusaError(
        MedusaError.Types.UNAUTHORIZED,
        "Incorrect OTP. Please try again."
      )
    }

    await clearRecord()
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data: allOrders } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "display_id",
      "status",
      "fulfillment_status",
      "payment_status",
      "email",
      "currency_code",
      "total",
      "subtotal",
      "item_subtotal",
      "shipping_total",
      "discount_total",
      "created_at",
      "metadata",
      "items.*",
      "shipping_address.*",
      "fulfillments.*",
      "fulfillments.labels.*",
    ],
  })

  const orders = (allOrders || [])
    .filter((o) => {
      const orderPhone = (o.shipping_address?.phone || "")
        .replace(/\D/g, "")
        .slice(-10)
      return orderPhone === phone10
    })
    .sort(
      (a, b) =>
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    )

  return res.status(200).json({
    verified: true,
    phone: phone10,
    session_token: expectedToken,
    orders,
  })
}