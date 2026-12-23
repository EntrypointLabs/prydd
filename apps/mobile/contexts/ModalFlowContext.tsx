import React, {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
} from "react";
import type { BottomSheetModal } from "@gorhom/bottom-sheet";

interface ModalFlowContextType {
  isReceiveModalVisible: boolean;
  isSendModalVisible: boolean;
  showReceiveModal: () => void;
  showSendModal: () => void;
  hideAllModals: () => void;
  /** One sheet for the whole app, so a flow can end on it from any screen. */
  accountDetailsRef: React.RefObject<BottomSheetModal | null>;
  showAccountDetails: () => void;
}

const ModalFlowContext = createContext<ModalFlowContextType | undefined>(
  undefined
);

/**
 * Holds visibility only, except for Account details, which the root layout
 * renders once. For the others, the screen that is open renders the modals, so a
 * Send tapped from the tab bar shows on whatever screen the Consumer is on.
 */
export function ModalFlowProvider({ children }: { children: React.ReactNode }) {
  const [isReceiveModalVisible, setIsReceiveModalVisible] = useState(false);
  const [isSendModalVisible, setIsSendModalVisible] = useState(false);

  const showReceiveModal = useCallback(() => {
    setIsReceiveModalVisible(true);
  }, []);

  const showSendModal = useCallback(() => {
    setIsSendModalVisible(true);
  }, []);

  const accountDetailsRef = useRef<BottomSheetModal>(null);
  const showAccountDetails = useCallback(() => {
    accountDetailsRef.current?.present();
  }, []);

  const hideAllModals = useCallback(() => {
    setIsReceiveModalVisible(false);
    setIsSendModalVisible(false);
  }, []);

  return (
    <ModalFlowContext.Provider
      value={{
        isReceiveModalVisible,
        isSendModalVisible,
        showReceiveModal,
        showSendModal,
        hideAllModals,
        accountDetailsRef,
        showAccountDetails,
      }}
    >
      {children}
    </ModalFlowContext.Provider>
  );
}

export function useModalFlow() {
  const context = useContext(ModalFlowContext);
  if (context === undefined) {
    throw new Error("useModalFlow must be used within a ModalFlowProvider");
  }
  return context;
}
