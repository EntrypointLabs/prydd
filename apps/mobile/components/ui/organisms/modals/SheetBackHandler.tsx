import { useBottomSheetModal } from "@gorhom/bottom-sheet";
import { useEffect } from "react";
import { BackHandler } from "react-native";

/**
 * Bottom sheets live in a portal outside the navigator, so Android's back
 * button skips them and pops the screen (or leaves the app) underneath an open
 * sheet. Closing the top sheet first matches a swipe down.
 */
export function SheetBackHandler() {
  const { dismiss } = useBottomSheetModal();

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () =>
      dismiss()
    );
    return () => subscription.remove();
  }, [dismiss]);

  return null;
}
