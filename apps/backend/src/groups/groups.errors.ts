/**
 * Errors GroupsService throws, mapped to HTTP statuses by GroupsController.
 * Each message reaches the Consumer as written.
 */
export type GroupErrorCode =
  | 'GROUP_NOT_FOUND'
  | 'GROUP_NOT_CREATOR'
  | 'GROUP_NEEDS_ACCOUNT'
  | 'GROUP_MEMBER_UNKNOWN'
  | 'GROUP_MEMBER_REPEATED'
  | 'GROUP_LIMIT'
  | 'GROUP_NOT_ACTIVE'
  | 'GROUP_RECIPIENT_UNKNOWN'
  | 'GROUP_BALANCE_SHORT'
  | 'GROUP_PAYMENT_NOT_FOUND'
  | 'GROUP_PAYMENT_NOT_WAITING'
  | 'GROUP_OWN_PAYMENT'
  | 'GROUP_ALREADY_DECIDED'
  | 'GROUP_NOT_PREPARED'
  | 'GROUP_SETUP_INVALID'
  | 'GROUP_CHANGED'
  | 'GROUP_LEAVE_PENDING'
  | 'GROUP_LEAVE_LIMIT'
  | 'GROUP_LEAVE_NOT_EMPTY'
  | 'GROUP_LEAVE_NOT_FOUND'
  | 'GROUP_LEAVE_NOT_READY'
  | 'GROUP_OWN_LEAVE'
  | 'GROUP_CHAIN_FAILED'
  | 'GROUP_STILL_CONFIRMING';

export class GroupError extends Error {
  constructor(
    readonly code: GroupErrorCode,
    message: string,
    /** Extra fields for the response body, such as the name that failed. */
    readonly detail: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'GroupError';
  }
}
