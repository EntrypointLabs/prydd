import { router } from "expo-router";

import { apiClient } from "@/utils/apiClient";
import {
  accountCreatedHere,
  clearPendingReferral,
  isInviteCodeOpen,
  joinedExistingAccount,
  markReferralAskShown,
  pendingReferral,
  referralAskShown,
} from "@/utils/referrals";

export const INVITE_STEP = "/welcome/invite";

let offering = false;

/** True while the invite step is being decided, so nothing else prompts over it. */
export function isOfferingInvite(): boolean {
  return offering;
}

/**
 * Whether this Account can still be credited to a friend: the server takes a
 * code, and the Account was made on this phone, so adding a phone or
 * recovering never asks. A no is remembered, along with dropping any code a
 * link left behind.
 */
async function canTakeInviteCode(): Promise<boolean> {
  const [account, createdHere, mine] = await Promise.all([
    apiClient.getAccount(),
    accountCreatedHere(),
    apiClient.getMyReferrals(),
  ]);
  if (mine.canClaim && !joinedExistingAccount(account, createdHere)) {
    return true;
  }
  await markReferralAskShown();
  await clearPendingReferral();
  return false;
}

/** One invite decision at a time, so two checks never both open a screen. */
async function withOffering(decide: () => Promise<boolean>, go: () => void) {
  if (offering) return;
  offering = true;
  try {
    if (await decide()) go();
  } catch {
    // Still reachable from Invite friends in Settings.
  } finally {
    offering = false;
  }
}

/** Asking counts as asked, whatever the answer, so it is never offered twice. */
async function askOnce(): Promise<boolean> {
  if ((await referralAskShown()) || !(await canTakeInviteCode())) return false;
  await markReferralAskShown();
  return true;
}

/**
 * Leaves sign-up for its last step, the invite question, or for Home when
 * there is nothing to ask. A replace, so Home is never drawn first and the
 * question never lands on top of it.
 */
export async function finishSignupAt(home: () => void): Promise<void> {
  let asked = false;
  await withOffering(askOnce, () => {
    asked = true;
    router.replace(INVITE_STEP);
  });
  if (!asked) home();
}

/** The same question for an Account finished later, from Home. */
export async function offerInviteFromHome(): Promise<void> {
  await withOffering(askOnce, () => router.push(INVITE_STEP));
}

/**
 * Picks up a code an invite link saved before the Consumer was signed in,
 * such as a link opened on a signed-out phone that then logged back in. A
 * link is an explicit ask, so it is offered even after a skipped question.
 */
export async function resumePendingInvite(): Promise<void> {
  await withOffering(
    async () =>
      !isInviteCodeOpen() &&
      (await pendingReferral()) !== null &&
      (await canTakeInviteCode()),
    () => router.push("/invite/code")
  );
}
