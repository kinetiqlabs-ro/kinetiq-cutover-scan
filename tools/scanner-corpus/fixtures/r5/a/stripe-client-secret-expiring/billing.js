export async function checkout(req) {
  const intent = await stripe.paymentIntents.create({ amount: 100 });
  const coupon = { code: 'WELCOME', expiring: true, days: 30 };
  return { client_secret: intent.client_secret, coupon };
}
