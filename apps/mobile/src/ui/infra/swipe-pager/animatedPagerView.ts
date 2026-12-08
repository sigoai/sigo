// Reanimated wrapper around `PagerView`: shared across swipe layouts so the same native component does not have two identities in the tree.
import PagerView from "react-native-pager-view";
import Animated from "react-native-reanimated";

export const AnimatedPagerView = Animated.createAnimatedComponent(PagerView);
