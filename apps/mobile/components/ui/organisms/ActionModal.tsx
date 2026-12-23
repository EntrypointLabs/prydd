import React, { ReactElement, useEffect } from "react";
import {
  Modal,
  View,
  TouchableOpacity,
  Dimensions,
  Pressable,
} from "react-native";
import { Typography } from "@/components/ui/atoms/Typography";
import { FrostBlurView } from "@/components/ui/atoms/FrostBlurView";
import { ThemedText } from "@/components/ui/atoms/ThemedText";
import { usePalette } from "@/hooks/usePalette";
import { OnPhotoProvider } from "@/components/ui/glass";
import Animated, {
  useSharedValue,
  // useAnimatedStyle,
  withSpring,
} from "react-native-reanimated";
import { runOnJS } from "react-native-worklets";
import {
  GestureDetector,
  Gesture,
  GestureHandlerRootView,
} from "react-native-gesture-handler";

interface ActionModalProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  /**
   * iOS only: runs once the modal has fully left the screen. A route pushed
   * while the native modal is still up is dropped, so navigation waits here.
   */
  onDismissed?: () => void;
}

const { height: SCREEN_HEIGHT } = Dimensions.get("window");
const SWIPE_THRESHOLD = 150;

export function ActionModal({
  visible,
  onClose,
  title = "",
  children,
  onDismissed,
}: ActionModalProps): ReactElement {
  const palette = usePalette();

  const translateY = useSharedValue(0);

  useEffect(() => {
    if (visible) {
      translateY.set(withSpring(0, { damping: 15 }));
    } else {
      translateY.set(SCREEN_HEIGHT);
    }
  }, [visible, translateY]);

  const handleClose = () => {
    translateY.set(0);
    onClose();
  };

  const pan = Gesture.Pan()
    .onChange((event) => {
      if (event.translationY > 0) {
        translateY.set(event.translationY);
      }
    })
    .onEnd((event) => {
      if (event.translationY > SWIPE_THRESHOLD || event.velocityY > 500) {
        runOnJS(handleClose)();
      } else {
        translateY.set(withSpring(0));
      }
    });

  // const animatedStyle = useAnimatedStyle(() => {
  //   return {
  //     transform: [{ translateY: translateY.value }],
  //   };
  // });

  return (
    <Modal
      visible={visible}
      transparent={true}
      animationType="fade"
      onRequestClose={onClose}
      onDismiss={onDismissed}
      statusBarTranslucent
    >
      <GestureHandlerRootView style={{ flex: 1 }}>
        <FrostBlurView className="absolute inset-0 items-center justify-end">
          {/* A sibling behind the card, not its parent: as a parent, any tap
              on the card that no child claimed bubbled up and closed it. */}
          <Pressable
            className="absolute inset-0"
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
          />
          <GestureDetector gesture={pan}>
            <Animated.View
              className="relative m-[21px] w-[93%] overflow-hidden rounded-[32px] bg-card px-[24px] py-[20px]"
              // style={animatedStyle}
            >
              {title ? (
                <View className="z-[1] mb-[8px] flex-row items-center justify-between">
                  <ThemedText
                    type="subtitle"
                    // DYNAMIC-COLOR (ThemedText follows the screen's theme; this card does not)
                    style={{ color: palette.foreground }}
                  >
                    {title}
                  </ThemedText>
                  <TouchableOpacity onPress={onClose} className="opacity-25">
                    <Typography weight="300" className="text-[28px]">
                      ×
                    </Typography>
                  </TouchableOpacity>
                </View>
              ) : null}

              {/* A solid card, so nothing in it is on the photo even when
                      the screen that opened it is. */}
              <OnPhotoProvider value={false}>
                <View className="z-[1]">{children}</View>
              </OnPhotoProvider>
            </Animated.View>
          </GestureDetector>
        </FrostBlurView>
      </GestureHandlerRootView>
    </Modal>
  );
}
