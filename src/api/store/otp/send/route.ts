import crypto from "crypto"
import Redis from "ioredis"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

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

function normalizeIndianPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(-10)
  if (digits.length !== 10 || !/^[6-9]\d{9}$/.test(digits)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Please enter a valid 10-digit Indian mobile number."
    )
  }
  return digits
}

async function dispatchOtp(phone10: string, otp: string) {
  const provider = (process.env.OTP_PROVIDER || "mock").toLowerCase()

  if (
    provider === "whatsapp" &&
    process.env.WHATSAPP_ACCESS_TOKEN &&
    process.env.WHATSAPP_PHONE_NUMBER_ID
  ) {
    const templateName =
      process.env.WHATSAPP_OTP_TEMPLATE || "whimsy_login_otp"
    const templateLang = process.env.WHATSAPP_OTP_LANG || "en_US"

    const waRes = await fetch(
      `https://graph.facebook.com/v26.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: `91${phone10}`,
          type: "template",
          template: {
            name: templateName,
            language: { code: templateLang },
            components: [
              {
                type: "body",
                parameters: [{ type: "text", text: otp }],
              },
              {
                type: "button",
                sub_type: "url",
                index: "0",
                parameters: [{ type: "text", text: otp }],
              },
            ],
          },
        }),
      }
    )

    if (!waRes.ok) {
      const errText = await waRes.text()
      console.error("[Whimsy WhatsApp OTP Error]", errText)
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        "Could not send WhatsApp OTP right now. Please try again."
      )
    }

    return { mode: "whatsapp" as const }
  }

  if (
    provider === "msg91" &&
    process.env.MSG91_AUTH_KEY &&
    process.env.MSG91_TEMPLATE_ID
  ) {
    await fetch("https://control.msg91.com/api/v5/otp", {
      method: "POST",
      headers: {
        authkey: process.env.MSG91_AUTH_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        template_id: process.env.MSG91_TEMPLATE_ID,
        mobile: `91${phone10}`,
        otp,
      }),
    })
    return { mode: "msg91" as const }
  }

  if (provider === "fast2sms" && process.env.FAST2SMS_API_KEY) {
    await fetch("https://www.fast2sms.com/dev/bulkV2", {
      method: "POST",
      headers: {
        authorization: process.env.FAST2SMS_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        route: "otp",
        variables_values: otp,
        numbers: phone10,
      }),
    })
    return { mode: "fast2sms" as const }
  }

  console.log(`[Whimsy OTP] +91 ${phone10} -> ${otp}`)
  return { mode: "mock" as const }
}

export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  const body = (req.body || {}) as { phone?: string }
  const phone10 = normalizeIndianPhone(String(body.phone || ""))
  const redis = getRedis()
  const key = `whimsy:otp:${phone10}`

  // Check 28-second resend cooldown
  let existing: OtpRecord | null = null
  if (redis) {
    try {
      const raw = await redis.get(key)
      if (raw) existing = JSON.parse(raw) as OtpRecord
    } catch {}
  }
  if (!existing) existing = g.__whimsyOtpMem!.get(phone10) ?? null

  if (existing && Date.now() - existing.lastSentAt < 28 * 1000) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "Please wait 30 seconds before requesting a new code."
    )
  }

  const otp = String(crypto.randomInt(1000, 10000))
  const hash = crypto
    .createHash("sha256")
    .update(`${phone10}:${otp}`)
    .digest("hex")

  const record: OtpRecord = {
    hash,
    expiresAt: Date.now() + 5 * 60 * 1000,
    attempts: 0,
    lastSentAt: Date.now(),
  }

  let storedInRedis = false
  if (redis) {
    try {
      await redis.set(key, JSON.stringify(record), "EX", 300)
      storedInRedis = true
    } catch {}
  }
  if (!storedInRedis) {
    g.__whimsyOtpMem!.set(phone10, record)
  }

  await dispatchOtp(phone10, otp)

  return res.status(200).json({
    success: true,
    phone: phone10,
  })
}