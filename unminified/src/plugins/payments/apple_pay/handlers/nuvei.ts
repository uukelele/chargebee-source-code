import DirectApplePayHandler from '@/plugins/payments/apple_pay/handlers/common';
import type {ApplePaymentEvent} from '@/plugins/payments/apple_pay/types';
import type {ValidateApplePaySessionPayload} from '@/internal/payment-intent/types';

/**
 * Nuvei expects the full Apple Pay payment token (paymentData, paymentMethod,
 * transactionIdentifier) as paymentOption.card.externalToken.mobileToken in /payment.
 *
 * Nuvei's getAppleValidationApiFlow wraps Apple's merchant session in
 * `{status, appleResponse}`. completeMerchantValidation needs appleResponse.
 */
export default class NuveiApplePayHandler extends DirectApplePayHandler {
  protected validateApplePaySession(data: ValidateApplePaySessionPayload): Promise<any> {
    return super.validateApplePaySession(data).then((response) => {
      if (response && (response.error || (response.status && response.status !== 'OK'))) {
        return Promise.reject(response.error || response.errorCode || 'Error validating Apple Pay session');
      }
      if (response && response.appleResponse) {
        return response.appleResponse;
      }
      return response;
    });
  }

  protected getApplePayToken(event: ApplePaymentEvent): any {
    const token = event.payment.token;
    return {
      paymentData: token.paymentData,
      paymentMethod: token.paymentMethod,
      transactionIdentifier: token.transactionIdentifier,
    };
  }
}
