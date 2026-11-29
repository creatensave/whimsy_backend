import {
  defineMiddlewares,
  validateAndTransformBody,
} from "@medusajs/framework/http"
import { PostStoreTrackOrder } from "./store/track-order/validators"

export default defineMiddlewares({
  routes: [
    {
      matcher: "/store/track-order",
      method: "POST",
      middlewares: [validateAndTransformBody(PostStoreTrackOrder)],
    },
  ],
})