/** What a push is about, by the names the server gives them. */
export const NOTICE_KIND = {
  arrival: "arrival",
  securityAlert: "security_alert",
  pendingChange: "pending_change",
  paymentApproval: "payment_approval",
  deviceLink: "device_link",
  scheduled: "scheduled",
  held: "held_payment",
  campaign: "campaign",
} as const;
