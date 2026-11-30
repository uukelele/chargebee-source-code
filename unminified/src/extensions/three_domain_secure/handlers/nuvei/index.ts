import ThreeDSecureHandler from '@/extensions/three_domain_secure/index';
import AbstractThreeDSecureHandler from '@/extensions/three_domain_secure/handlers/abstract';
import Errors, {CbError} from '@/hosted_fields/common/errors';
import {validateRawCardDetails} from '@/extensions/three_domain_secure/common/utils';
import {
  PaymentAttempt,
  PaymentAttemptStatus,
  PaymentIntentResponse,
  PaymentMethodType,
} from '@/extensions/three_domain_secure/common/types';
import Utils from '@/utils/payments/utils';
import {Nuvei3DSActionPayload, NuveiChallengeWindowSize} from '@/extensions/three_domain_secure/handlers/nuvei/types';

/** Nuvei Direct 3DS: fingerprint on requires_identification, then creq challenge on requires_challenge.
 *  Nuvei via PayFurl is routed to Payfurl3DSHandler instead. */
export default class Nuvei3DSHandler extends AbstractThreeDSecureHandler {
  constructor(parent: ThreeDSecureHandler) {
    super(parent);
  }

  validate(): boolean {
    const hasRawCard = !!this.paymentInfo.card;
    const hasReferenceId = !!this.getReferenceId();
    const hasPaymentComponent = !!this.paymentInfo.paymentComponent;

    if (!hasRawCard && !hasReferenceId && !hasPaymentComponent) {
      throw new CbError(Errors.missingCardDetails);
    }
    if (hasRawCard) {
      validateRawCardDetails(this.paymentInfo.card);
    }
    return true;
  }

  handlePayment(): void {
    this.handlePaymentFlow()
      .catch((err) => {
        this.callError(err instanceof CbError ? err : new CbError(err));
      })
      .finally(() => {
        this.removeIframe();
      });
  }

  private handlePaymentFlow(): Promise<any> {
    if (this.paymentInfo.card) {
      return this.confirmPayment(this.getConfirmPayload({card: this.paymentInfo.card}));
    }
    if (this.getReferenceId()) {
      return this.confirmPayment(this.getConfirmPayload({}));
    }
    return this.confirmPayment(this.getConfirmPayload({paymentComponent: this.paymentInfo.paymentComponent}));
  }

  getConfirmPayload(paymentData: any): any {
    const custBillingAddress = this.getCustomerBillingAddress() || {};
    const pmBillingAddress = this.getCardBillingAddress() || {};

    return {
      paymentMethodType: PaymentMethodType.CARD,
      ...Utils.getBrowserFingerprint(),
      customer: {
        ...(this.getCustomerInfo() ? this.getCustomerInfo() : {}),
        firstName: custBillingAddress.firstName,
        lastName: custBillingAddress.lastName,
        billingAddress: custBillingAddress,
      },
      shippingAddress: this.getShippingAddress(),
      paymentMethodDetails: {
        ...paymentData,
        firstName: pmBillingAddress.firstName,
        lastName: pmBillingAddress.lastName,
        billingAddress: pmBillingAddress,
      },
    };
  }

  protected handlePaymentAttempt(paymentAttempt: PaymentAttempt): Promise<any> {
    switch (paymentAttempt.status) {
      case PaymentAttemptStatus.AUTHORIZED:
        this.kvl({action: 'nuvei_3ds_completed', status: paymentAttempt.status});
        this.removeIframe();
        this.callSuccess();
        return Promise.resolve(true);

      case PaymentAttemptStatus.REQUIRES_IDENTIFICATION:
        this.callChange();
        return this.runFingerprint(paymentAttempt).then(() => this.handlePaymentAttempt(this.getPaymentAttempt()));

      case PaymentAttemptStatus.REQUIRES_CHALLENGE:
        this.callChange();
        return this.runChallenge(paymentAttempt).then(() => this.handlePaymentAttempt(this.getPaymentAttempt()));

      case PaymentAttemptStatus.PENDING_AUTHORIZATION:
        return this.pollFor3DSCompletionForPendingAuthorization().then((data: PaymentIntentResponse) => {
          this.updatePaymentIntent(data);
          return this.handlePaymentAttempt(this.getPaymentAttempt());
        });

      case PaymentAttemptStatus.REFUSED:
      default:
        this.kvl({action: 'nuvei_3ds_completed', status: paymentAttempt.status});
        this.removeIframe();
        throw this.intentError() || new CbError(Errors.unknownPaymentAttemptStatus);
    }
  }

  private runFingerprint(paymentAttempt: PaymentAttempt): Promise<void> {
    const payload = (paymentAttempt.action_payload || {}) as Nuvei3DSActionPayload;

    if (payload.method_url && payload.method_request) {
      this.kvl({action: 'nuvei_3ds_identification_started'});
      this.openMethodInHiddenIframe(payload.method_url, payload.method_request);
    } else {
      this.kvl({action: 'nuvei_3ds_identification_skipped'});
    }

    return this.pollFor3DSCompletionForPendingAuthorization()
      .then((data: PaymentIntentResponse) => {
        if (!data || !data.payment_intent) return;
        const attempt = data.payment_intent.active_payment_attempt;
        if (attempt) {
          attempt.action_payload = data.openpay_action_payload;
        }
        this.setPaymentIntent(data.payment_intent);
      })
      .finally(() => this.removeIframe());
  }

  private runChallenge(paymentAttempt: PaymentAttempt): Promise<void> {
    const payload = (paymentAttempt.action_payload || {}) as Nuvei3DSActionPayload;

    if (!payload.acs_url || !payload.creq) {
      return Promise.reject(new CbError(Errors.unknownPaymentAttemptStatus));
    }

    this.kvl({action: 'nuvei_3ds_challenge_started'});
    this.openChallengeInIframe(payload.acs_url, payload.creq, payload.challengeWindowSize);

    return this.pollFor3DSCompletion()
      .then((data: PaymentIntentResponse) => this.updatePaymentIntent(data))
      .finally(() => this.removeIframe());
  }

  private updatePaymentIntent(data: PaymentIntentResponse) {
    if (!data || !data.payment_intent) return;
    const attempt = data.payment_intent.active_payment_attempt;
    if (attempt && data.action_payload) {
      attempt.action_payload = data.action_payload;
    }
    this.setPaymentIntent(data.payment_intent);
  }

  private openMethodInHiddenIframe(methodUrl: string, methodRequest: string) {
    const iframe = this.createIframe();
    iframe.width = '0';
    iframe.height = '0';
    iframe.style.display = 'none';
    if (!iframe.name) iframe.name = `nuvei_tds_method_${Date.now()}`;
    this.postFormToIframe(iframe, methodUrl, {threeDSMethodData: methodRequest}, true);
  }

  private openChallengeInIframe(acsUrl: string, creq: string, challengeWindowSize?: NuveiChallengeWindowSize) {
    const iframe = this.createIframe();
    if (!iframe.name) iframe.name = `nuvei_acs_${Date.now()}`;
    if (challengeWindowSize) {
      this.setChallengeWindowSize(iframe, challengeWindowSize);
    }
    this.openIframe();
    // Nuvei's ACS expects the field name `creq` (case-sensitive).
    this.postFormToIframe(iframe, acsUrl, {creq}, false);
  }

  private postFormToIframe(
    iframe: HTMLIFrameElement,
    actionUrl: string,
    fields: Record<string, string>,
    hidden: boolean
  ) {
    const form = document.createElement('form');
    if (hidden) form.style.display = 'none';
    form.method = 'POST';
    form.action = actionUrl;
    form.target = iframe.name;

    Object.keys(fields).forEach((key) => {
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = key;
      input.value = fields[key];
      form.appendChild(input);
    });

    document.body.appendChild(form);
    form.submit();
    form.remove();
  }
}
