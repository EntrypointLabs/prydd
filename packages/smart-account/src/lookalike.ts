/** How many characters at each end make two addresses look the same. */
const MATCHING_ENDS = 3;

/**
 * Whether two different addresses would pass for each other when shortened.
 *
 * Apps show an address by its first and last few characters, so scammers
 * generate ones that match a victim's usual recipient at both ends and wait to
 * be copied out of the history. Two honest addresses agreeing on six
 * characters by chance is about one in 38 billion.
 */
export function looksLikeAddress(address: string, other: string): boolean {
  return (
    address !== other &&
    address.slice(0, MATCHING_ENDS) === other.slice(0, MATCHING_ENDS) &&
    address.slice(-MATCHING_ENDS) === other.slice(-MATCHING_ENDS)
  );
}
