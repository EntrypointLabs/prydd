import React, { useRef, useState } from "react";
import { Image, Platform, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { router } from "expo-router";
import { ActionModal } from "../ActionModal";
import {
  ModalOptionsList,
  ActionOption,
} from "../../molecules/ModalOptionsList";
import { useModalFlow } from "@/contexts/ModalFlowContext";
import { useNamedAccount } from "@/hooks/useNamedAccount";
import { usePalette } from "@/hooks/usePalette";
import { useWalletAddress } from "@/hooks/useWalletAddress";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { Rise } from "@/components/ui/motion/Rise";
import { namedAccountOffered } from "@/utils/named-account";

const bankIcon = require("@/assets/icons/bank.png");
const walletIcon = require("@/assets/icons/wallet.png");
const receiveIcon = require("@/assets/icons/recieve.png");
const addOnceIcon = require("@/assets/icons/money-added.png");

interface ReceiveModalProps {
  visible: boolean;
  onClose: () => void;
  onOpenQRCode: () => void;
  /**
   * Hides the fiat option. Investments holds non-USDC assets, which a bank
   * transfer cannot deliver, so offering fiat there would dead-end.
   */
  cryptoOnly?: boolean;
}

export function ReceiveModal({
  visible,
  onClose,
  onOpenQRCode,
  cryptoOnly = false,
}: ReceiveModalProps) {
  const { hideAllModals, showAccountDetails } = useModalFlow();
  const palette = usePalette();
  const namedAccount = useNamedAccount();
  const [choosingFiat, setChoosingFiat] = useState(false);
  // Reset as it opens rather than as it closes, so the card does not change
  // under the closing fade.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) setChoosingFiat(false);
  }
  // Null until the backend has answered with the Account. The option waits
  // rather than falling back to a signer's address, which is not where the
  // Consumer's money belongs.
  const address = useWalletAddress();

  const handleReceiveToWallet = () => {
    hideAllModals();
    onOpenQRCode();
  };

  const pendingRoute = useRef<"/add-naira" | null>(null);

  const handleOwnAccount = () => {
    hideAllModals();
    onClose();
    showAccountDetails();
  };

  const handleAddOnce = () => {
    hideAllModals();
    onClose();
    if (Platform.OS === "ios") pendingRoute.current = "/add-naira";
    else router.push("/add-naira");
  };

  const handleDismissed = () => {
    const route = pendingRoute.current;
    pendingRoute.current = null;
    if (route) router.push(route);
  };

  const fiatOption: ActionOption = {
    key: "fiat",
    title: "Fiat",
    description: "Add naira by bank transfer",
    icon: bankIcon,
    onPress: () =>
      namedAccountOffered(namedAccount.data)
        ? setChoosingFiat(true)
        : handleAddOnce(),
  };

  const fiatOptions: ActionOption[] = [
    {
      key: "once",
      title: "Add once",
      description: "Exact amount, arrives as dollars",
      icon: addOnceIcon,
      onPress: handleAddOnce,
    },
    {
      key: "own-account",
      title: "Your own account",
      description: "Get paid by anyone, any time",
      icon: bankIcon,
      onPress: handleOwnAccount,
    },
  ];

  const cryptoOption: ActionOption = {
    key: "crypto",
    title: "Crypto",
    description: "Receive assets via wallet address",
    icon: walletIcon,
    onPress: handleReceiveToWallet,
    disabled: !address,
  };

  const receiveOptions: ActionOption[] = cryptoOnly
    ? [cryptoOption]
    : [fiatOption, cryptoOption];

  return (
    <>
      <ActionModal
        visible={visible}
        onClose={onClose}
        onDismissed={handleDismissed}
      >
        <Rise key={choosingFiat ? "fiat" : "receive"}>
          <View className="mb-5 flex-col items-center justify-center">
            <Image
              source={choosingFiat ? bankIcon : receiveIcon}
              className="mb-5 h-8 w-8"
              resizeMode="contain"
            />
            <Typography weight="600" className="mb-1 text-base text-foreground">
              {choosingFiat ? "Fiat" : "Receive"}
            </Typography>
            <Typography
              weight="500"
              className="max-w-[192px] text-center text-sm text-foreground/40"
            >
              {choosingFiat
                ? "Choose how you want to add naira"
                : "Choose how you want to receive money"}
            </Typography>
          </View>
          <ModalOptionsList
            options={choosingFiat ? fiatOptions : receiveOptions}
          />
          {choosingFiat ? (
            <HapticPressable
              accessibilityRole="button"
              accessibilityLabel="Back"
              onPress={() => setChoosingFiat(false)}
              hitSlop={8}
              className="absolute -left-2 -top-1 size-9 items-center justify-center rounded-full bg-foreground/5"
            >
              <Ionicons
                name="arrow-back"
                size={18}
                color={palette.foreground}
              />
            </HapticPressable>
          ) : null}
        </Rise>
      </ActionModal>
    </>
  );
}
