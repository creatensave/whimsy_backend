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

  const orderFields = [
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
  ]

  // 1. Verify ownership using display_id + phone/email
  const { data: matchedOrders } = await query.graph({
    entity: "order",
    fields: orderFields,
    filters: {
      display_id: String(numericDisplayId),
    },
  })

  const anchorOrder = matchedOrders?.[0]
  const orderEmail = (anchorOrder?.email || "").toLowerCase()
  const orderPhone = (anchorOrder?.shipping_address?.phone || "")
    .replace(/\D/g, "")
    .slice(-10)

  const isAuthorized =
    Boolean(anchorOrder) &&
    (isEmail
      ? orderEmail === normalizedContact
      : orderPhone.length >= 10 && orderPhone === normalizedContact)

  if (!isAuthorized || !anchorOrder) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      "No matching order found. Please check your phone number and Order #."
    )
  }

  // 2. Fetch all orders linked to this verified customer's email/phone
  const { data: relatedOrders } = await query.graph({
    entity: "order",
    fields: orderFields,
    filters: orderEmail ? { email: orderEmail } : { id: anchorOrder.id },
  })

  const orders = (relatedOrders?.length ? relatedOrders : [anchorOrder])
    .filter((o) => {
      const e = (o.email || "").toLowerCase()
      const p = (o.shipping_address?.phone || "").replace(/\D/g, "").slice(-10)
      return (
        (orderEmail && e === orderEmail) ||
        (orderPhone.length >= 10 && p === orderPhone)
      )
    })
    .sort(
      (a, b) =>
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    )

  return res.status(200).json({
    order: anchorOrder,
    orders,
  })
}