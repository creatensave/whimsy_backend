import { z } from "zod"

export const PostStoreTrackOrder = z.object({
  display_id: z.union([z.string().min(1), z.number().int().positive()]),
  contact: z.string().min(5, "Email or 10-digit phone number is required"),
})

export type PostStoreTrackOrderType = z.infer<typeof PostStoreTrackOrder>