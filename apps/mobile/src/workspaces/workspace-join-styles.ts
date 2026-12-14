import { StyleSheet } from "react-native";

/** Layout values for the Workspace join sheet. */
export const workspaceJoinStyles = StyleSheet.create({
  sheet: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  grabber: {
    alignSelf: "center",
    width: 36,
    height: 5,
    borderRadius: 999,
  },
  closeRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingTop: 6,
  },
  closeButton: {
    width: 32,
    height: 32,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  body: {
    flexGrow: 1,
    alignItems: "center",
    gap: 22,
    paddingTop: 28,
    paddingBottom: 24,
  },
  errorBody: {
    flex: 1,
    justifyContent: "center",
  },
  heroGroup: {
    alignItems: "center",
    gap: 14,
    width: "100%",
  },
  workspaceIdentity: {
    alignItems: "center",
    gap: 8,
  },
  workspaceTile: {
    width: 64,
    height: 64,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  glyphCircle: {
    width: 60,
    height: 60,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  headingBlock: {
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    width: "100%",
  },
  peopleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  avatarStack: {
    flexDirection: "row",
    alignItems: "center",
  },
  avatar: {
    width: 30,
    height: 30,
    borderRadius: 999,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarOverlap: {
    marginLeft: -7,
  },
  noticeBox: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 16,
  },
  noticeIcon: {
    marginTop: 1,
  },
  feedbackWrap: {
    alignSelf: "stretch",
  },
  actions: {
    gap: 6,
    paddingTop: 8,
  },
});
