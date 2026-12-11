import { router } from "expo-router";

import { apiClient } from "@/utils/apiClient";
import { referralAskShown } from "@/utils/referrals";

export const INVITE_STEP = "/welcome/invite";

let offering = false;

/** True while the invite step is being decided, so nothing else prompts over it. */
export function isOfferingInvite(): boolean {
  return offering;
}

/**
 * Whether a new Account should be asked for a friend's invite code: not asked
 * before, and the server still takes one.
 */
async function shouldOfferInvite(): Promise<boolean> {
  try {
    if (await referralAskShown()) return false;
    return (await apiClient.getMyReferrals()).canClaim;
  } catch {
    // Still reachable from Invite friends in Settings.
    return false;
  }
}

/**
 * Leaves sign-up for its last step, the invite question, or for Home when
 * there is nothing to ask. A replace, so Home is never drawn first and the
 * question never lands on top of it.
 */
export async function finishSignupAt(home: () => void): Promise<void> {
  offering = true;
  try {
    if (await shouldOfferInvite()) router.replace(INVITE_STEP);
    else home();
  } finally {
    offering = false;
  }
}

/** The same question for an Account finished later, from Home. */
export async function offerInviteFromHome(): Promise<void> {
  offering = true;
  try {
    if (await shouldOfferInvite()) router.push(INVITE_STEP);
  } finally {
    offering = false;
  }
}
