import { useFinishGroupLeaves } from "@/hooks/useGroups";

/**
 * Finishes a group member's leave once its 24 hour wait has run out. The last
 * step is signed by a member's key, so nothing on the server can land it.
 */
export function GroupLeaveRunner() {
  useFinishGroupLeaves();
  return null;
}
