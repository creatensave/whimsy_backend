import crypto from "crypto"
import Razorpay from "razorpay"
import {
  AbstractPaymentProvider,
  MedusaError,
  PaymentActions,
  PaymentSessionStatus,
} from "@medusajs/framework/utils"
import type {
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  BigNumberInput,
  CancelPaymentInput,
  CancelPaymentOutput,
  CapturePaymentInput,
  CapturePaymentOutput,
  DeletePaymentInput,
  DeletePaymentOutput,
  GetPaymentStatusInput,
  GetPaymentStatusOutput,
  InitiatePaymentInput,
  InitiatePaymentOutput,
  Logger,
  ProviderWebhookPayload,
  RefundPaymentInput,
  RefundPaymentOutput,
  RetrievePaymentInput,
  RetrievePaymentOutput,
  UpdatePaymentInput,
  UpdatePaymentOutput,
  WebhookActionResult,
} from "@medusajs/framework/types"

type RazorpayOptions = {
  key_id: string
  key_secret: string
  webhook_secret: string
  razorpay_account?: string
  automatic_capture?: boolean
}

type InjectedDependencies = {
  logger: Logger
}

class RazorpayProviderService extends AbstractPaymentProvider<RazorpayOptions> {
  static identifier = "razorpay"

  protected logger_: Logger
  protected options_: RazorpayOptions
  protected client_: Razorpay

  constructor(container: InjectedDependencies, options: RazorpayOptions) {
    super(container, options)

    this.logger_ = container.logger
    this.options_ = options

    if (!options.key_id || !options.key_secret) {
      throw new MedusaError(
        MedusaError.Types.INVALID_ARGUMENT,
        "RAZORPAY_ID and RAZORPAY_SECRET are required to initialize RazorpayProviderService."
      )
    }

    this.client_ = new Razorpay({
      key_id: options.key_id,
      key_secret: options.key_secret,
    })
  }

  private toSubunits(amount: BigNumberInput): number {
    const raw =
      typeof amount === "object" && amount !== null && "valueOf" in amount
        ? (amount as { valueOf(): unknown }).valueOf()
        : amount
    const numeric = Number(raw)
    if (!Number.isFinite(numeric) || numeric <= 0) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Invalid payment amount: ${amount}`
      )
    }
    return Math.round(numeric * 100)
  }

  async initiatePayment(
    input: InitiatePaymentInput
  ): Promise<InitiatePaymentOutput> {
    const { amount, currency_code, context } = input
    const currency = (currency_code || "INR").toUpperCase()
    const amountInPaise = this.toSubunits(amount)

    try {
      const order = await this.client_.orders.create({
        amount: amountInPaise,
        currency,
        receipt: `rcpt_${Date.now()}`,
        payment_capture: this.options_.automatic_capture !== false,
        notes: {
          customer_id: context?.customer?.id ?? "guest",
          session_id: (input.data?.session_id as string) ?? "",
        },
      })

      return {
        id: order.id,
        data: {
          ...order,
          order_id: order.id,
        },
      }
    } catch (error: any) {
      this.logger_.error(
        `Razorpay initiatePayment failed: ${error?.error?.description || error?.message}`
      )
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        `Failed to create Razorpay order: ${error?.error?.description || error?.message}`
      )
    }
  }

  async authorizePayment(
    input: AuthorizePaymentInput
  ): Promise<AuthorizePaymentOutput> {
    const orderId = (input.data?.order_id || input.data?.id) as string | undefined

    if (!orderId) {
      return {
        status: PaymentSessionStatus.ERROR,
        data: input.data,
      }
    }

    try {
      const payments = await this.client_.orders.fetchPayments(orderId)
      const items = payments?.items ?? []

      const capturedPayment = items.find((p: any) => p.status === "captured")
      if (capturedPayment) {
        return {
          status: PaymentSessionStatus.CAPTURED,
          data: {
            ...input.data,
            payment_id: capturedPayment.id,
            razorpay_payment: capturedPayment,
          },
        }
      }

      const authorizedPayment = items.find((p: any) => p.status === "authorized")
      if (authorizedPayment) {
        return {
          status: PaymentSessionStatus.AUTHORIZED,
          data: {
            ...input.data,
            payment_id: authorizedPayment.id,
            razorpay_payment: authorizedPayment,
          },
        }
      }

      return {
        status: PaymentSessionStatus.PENDING,
        data: input.data,
      }
    } catch (error: any) {
      this.logger_.error(`Razorpay authorizePayment error: ${error?.message}`)
      return {
        status: PaymentSessionStatus.ERROR,
        data: input.data,
      }
    }
  }

  async capturePayment(
    input: CapturePaymentInput
  ): Promise<CapturePaymentOutput> {
    const paymentId = input.data?.payment_id as string | undefined

    if (!paymentId) {
      return { data: input.data }
    }

    try {
      const payment = await this.client_.payments.fetch(paymentId)

      if (payment.status === "captured") {
        return {
          data: {
            ...input.data,
            razorpay_payment: payment,
          },
        }
      }

      const captured = await this.client_.payments.capture(
        paymentId,
        Number(payment.amount),
        payment.currency
      )

      return {
        data: {
          ...input.data,
          razorpay_payment: captured,
        },
      }
    } catch (error: any) {
      this.logger_.error(`Razorpay capturePayment error: ${error?.message}`)
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        `Failed to capture Razorpay payment: ${error?.error?.description || error?.message}`
      )
    }
  }

  async refundPayment(
    input: RefundPaymentInput
  ): Promise<RefundPaymentOutput> {
    const paymentId = input.data?.payment_id as string | undefined

    if (!paymentId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Cannot refund Razorpay payment without payment_id."
      )
    }

    try {
      const refund = await this.client_.payments.refund(paymentId, {
        amount: this.toSubunits(input.amount),
      })

      return {
        data: {
          ...input.data,
          last_refund: refund,
        },
      }
    } catch (error: any) {
      this.logger_.error(`Razorpay refundPayment error: ${error?.message}`)
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        `Failed to refund Razorpay payment: ${error?.error?.description || error?.message}`
      )
    }
  }

  async cancelPayment(
    input: CancelPaymentInput
  ): Promise<CancelPaymentOutput> {
    return { data: input.data }
  }

  async deletePayment(
    input: DeletePaymentInput
  ): Promise<DeletePaymentOutput> {
    return { data: input.data }
  }

  async getPaymentStatus(
    input: GetPaymentStatusInput
  ): Promise<GetPaymentStatusOutput> {
    const orderId = (input.data?.order_id || input.data?.id) as string | undefined

    if (!orderId) {
      return { status: PaymentSessionStatus.PENDING }
    }

    try {
      const order = await this.client_.orders.fetch(orderId)

      if (order.status === "paid") {
        return { status: PaymentSessionStatus.CAPTURED }
      }
      return { status: PaymentSessionStatus.PENDING }
    } catch {
      return { status: PaymentSessionStatus.PENDING }
    }
  }

  async retrievePayment(
    input: RetrievePaymentInput
  ): Promise<RetrievePaymentOutput> {
    const orderId = (input.data?.order_id || input.data?.id) as string | undefined

    if (!orderId) {
      return { data: input.data }
    }

    try {
      const order = await this.client_.orders.fetch(orderId)
      return {
        data: {
          ...input.data,
          ...order,
        },
      }
    } catch {
      return { data: input.data }
    }
  }

  async updatePayment(
    input: UpdatePaymentInput
  ): Promise<UpdatePaymentOutput> {
    const existingAmount = Number(input.data?.amount ?? 0)
    const nextAmountInPaise = this.toSubunits(input.amount)

    if (existingAmount === nextAmountInPaise && input.data?.order_id) {
      return { data: input.data }
    }

    return this.initiatePayment({
      amount: input.amount,
      currency_code: input.currency_code,
      context: input.context,
      data: input.data,
    })
  }

  async getWebhookActionAndData(
    payload: ProviderWebhookPayload["payload"]
  ): Promise<WebhookActionResult> {
    const { data, rawData, headers } = payload
    const signature =
      (headers?.["x-razorpay-signature"] as string) ||
      (headers?.["X-Razorpay-Signature"] as string)

    if (!signature || !this.options_.webhook_secret) {
      this.logger_.warn("Razorpay webhook missing signature or webhook_secret.")
      return { action: PaymentActions.NOT_SUPPORTED }
    }

    const bodyBuffer = Buffer.isBuffer(rawData)
      ? rawData
      : Buffer.from(
          typeof rawData === "string" ? rawData : JSON.stringify(data ?? {})
        )

    const expectedSignature = crypto
      .createHmac("sha256", this.options_.webhook_secret)
      .update(bodyBuffer)
      .digest("hex")

    const sigBuffer = Buffer.from(signature)
    const expectedBuffer = Buffer.from(expectedSignature)

    if (
      sigBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(sigBuffer, expectedBuffer)
    ) {
      this.logger_.warn("Razorpay webhook HMAC signature verification failed.")
      return { action: PaymentActions.NOT_SUPPORTED }
    }

    const event = (data as any)?.event as string | undefined
    const paymentEntity = (data as any)?.payload?.payment?.entity
    const orderEntity = (data as any)?.payload?.order?.entity
    const sessionId =
      paymentEntity?.notes?.session_id ||
      orderEntity?.notes?.session_id ||
      ""
    const amount = Number(paymentEntity?.amount ?? orderEntity?.amount ?? 0) / 100

    switch (event) {
      case "payment.captured":
      case "order.paid":
        return {
          action: PaymentActions.SUCCESSFUL,
          data: {
            session_id: sessionId,
            amount,
          },
        }
      case "payment.authorized":
        return {
          action: PaymentActions.AUTHORIZED,
          data: {
            session_id: sessionId,
            amount,
          },
        }
      case "payment.failed":
        return {
          action: PaymentActions.FAILED,
          data: {
            session_id: sessionId,
            amount,
          },
        }
      default:
        return { action: PaymentActions.NOT_SUPPORTED }
    }
  }
}

export default RazorpayProviderService