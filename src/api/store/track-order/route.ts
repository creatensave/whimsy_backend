import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import type { PostStoreTrackOrderType } from "./validators"

export const POST = async (
  req: MedusaRequest<PostStoreTrackOrderType>,
  res: MedusaResponse
) => {
  const numericDisplayId = Number(
    String(req.validatedBody.display_id).replace(/^#/, "").trim()
  )
  const rawContact = req.validatedBody.contact.trim()

  if (!Number.isInteger(numericDisplayId) || numericDisplayId <= 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Please enter a valid numeric order number (e.g. 14)."
    )
  }

  const isEmail = rawContact.includes("@")
  const normalizedContact = isEmail
    ? rawContact.toLowerCase()
    : rawContact.replace(/\D/g, "").slice(-10)

  if (!isEmail && normalizedContact.length < 10) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Please enter a valid 10-digit phone number or email address."
    )
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data: orders } = await query.graph({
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
    filters: {
      display_id: String(numericDisplayId),
    },
  })

  const order = orders?.[0]
  const orderEmail = (order?.email || "").toLowerCase()
  const orderPhone = (order?.shipping_address?.phone || "")
    .replace(/\D/g, "")
    .slice(-10)

  const isAuthorized =
    Boolean(order) &&
    (isEmail
      ? orderEmail === normalizedContact
      : orderPhone.length >= 10 && orderPhone === normalizedContact)

  if (!isAuthorized) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      "No matching order found. Please check your Order # and email or phone number."
    )
  }

  return res.status(200).json({ order })
}