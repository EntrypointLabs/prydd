/** The shopper picked an asset that cannot pay this order. */
export class PayWithUnavailableError extends Error {
  readonly code = 'PAY_WITH_UNAVAILABLE';
  constructor(message: string) {
    super(message);
    this.name = 'PayWithUnavailableError';
  }
}

/**
 * The asset can pay on paper, but no route could be built that sells it for
 * the order's dollars right now. Nothing has been authorized.
 */
export class CheckoutSwapUnavailableError extends Error {
  readonly code = 'CHECKOUT_SWAP_UNAVAILABLE';
  constructor(message: string) {
    super(message);
    this.name = 'CheckoutSwapUnavailableError';
  }
}
