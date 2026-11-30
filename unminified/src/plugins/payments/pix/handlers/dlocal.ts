import PixHandler from '@/plugins/payments/pix/handlers/index';
import {PaymentAttempt, PaymentAttemptStatus} from '@/internal/payment-intent/types';
import {CbError} from '@/hosted_fields/common/errors';
import Helpers from '@/helpers';

/**
 * DLocal gateway-specific PIX handler
 * DLocal is the primary gateway for PIX payments
 */
export default class DLocalPixHandler extends PixHandler {
  constructor(handler: PixHandler, ...args) {
    super(...args);
    // Copy properties from parent handler
    this.windowManager = handler.windowManager;
    this.isRedirectMode = handler.isRedirectMode;
    this.isIframeMode = handler.isIframeMode;
  }

  // Sends paymentInfo.lineItems as the confirm's top-level lineItems: chargebee-app reads the plan line's name for
  // the statement descriptor's {{plan.name}}, which dLocal sends as the Pix Automático enrollment description.
  initPayment(): Promise<any> {
    const lineItems = this.paymentInfo && this.paymentInfo.lineItems;
    return super
      .initPayment()
      .then((data) =>
        Array.isArray(lineItems) && lineItems.length
          ? {...data, lineItems: lineItems.map((lineItem) => ({...(lineItem as Record<string, unknown>)}))}
          : data
      );
  }

  protected handlePaymentAttempt(paymentAttempt: PaymentAttempt): Promise<any> {
    switch (paymentAttempt.status) {
      case PaymentAttemptStatus.REQUIRES_REDIRECTION:
      case PaymentAttemptStatus.REQUIRES_CHALLENGE: {
        this.markPaymentAttemptsAsAuthorized();
        return this.redirectToProvider(paymentAttempt).then((data) => {
          this.setPaymentIntent(data.payment_intent);
          return this.handlePaymentAttempt(this.getPaymentAttempt());
        });
      }
      case PaymentAttemptStatus.AUTHORIZED: {
        this.callbackHandler.triggerSuccessCallback();
        return Promise.resolve(this.getPaymentIntent());
      }
      case PaymentAttemptStatus.REFUSED: {
        const error = this.callbackHandler.intentError();
        this.callbackHandler.triggerErrorCallback(error);
        return Promise.reject(error);
      }
      default:
        return Promise.reject(new CbError('UNHANDLED_PAYMENT_STATUS'));
    }
  }

  private markPaymentAttemptsAsAuthorized(): void {
    if (Helpers.isTestSite(Helpers.getCbInstance().site)) {
      setTimeout(() => {
        this.confirmPayment();
      }, 5000);
    }
  }
}
