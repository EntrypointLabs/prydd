export class DeviceLinkError extends Error {
  constructor(
    readonly code:
      | 'NO_ACCOUNT'
      | 'ALREADY_LINKED'
      | 'REQUEST_NOT_FOUND'
      | 'REQUEST_CLOSED'
      | 'KEY_NOT_ADDED'
      | 'DEVICE_NOT_FOUND'
      | 'KEY_STILL_PRESENT'
      | 'LAST_DEVICE',
    message: string,
  ) {
    super(message);
    this.name = 'DeviceLinkError';
  }
}
