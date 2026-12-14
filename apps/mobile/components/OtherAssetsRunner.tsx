import { useFinishOtherAssets } from "@/hooks/useOtherAssets";

/**
 * Finishes turning on paying with other assets once its security delay has
 * run out: the last step is signed by the key on this phone.
 */
export function OtherAssetsRunner() {
  useFinishOtherAssets();
  return null;
}
