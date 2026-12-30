import {
  COLLAB_ATTACHMENT_MAX_BYTES,
  isInlineAttachmentType,
  readWorkspaceAttachmentRoute,
  workspaceAttachmentPath,
} from "@sigo/collab/attachments";
import { useQuery } from "@tanstack/react-query";
import { fromMarkdown } from "mdast-util-from-markdown";
import { useState, type ReactNode } from "react";
import { Image, Text, View } from "react-native";
import { fromByteArray } from "react-native-quick-base64";

import { readStoredBearer } from "../account/account-client.ts";
import { openLink } from "../platform/open-link.ts";
import { bearerReceipt } from "../security/access-scopes.ts";
import { linkTarget } from "../ui/patterns/chat-thread/linkTarget.ts";
import type { Scope } from "./task-storage.ts";

type Node = ReturnType<typeof fromMarkdown>["children"][number];

function label(node: Node): string {
  if ("value" in node) return node.value;
  if ("alt" in node) return node.alt ?? "";
  return "children" in node ? node.children.map(label).join("") : "";
}

async function readImage(scope: Scope, path: string, signal: AbortSignal) {
  const token = readStoredBearer(new URL(scope.origin));
  if (!token || bearerReceipt(token) !== scope.session) return null;
  const response = await fetch(scope.origin + path, {
    headers: { Authorization: "Bearer " + token },
    redirect: "error",
    signal,
  });
  const mime = response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
  if (!response.ok || !mime || !isInlineAttachmentType(mime)) return null;
  if (Number(response.headers.get("Content-Length")) > COLLAB_ATTACHMENT_MAX_BYTES) return null;
  const bytes = await response.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > COLLAB_ATTACHMENT_MAX_BYTES || signal.aborted)
    return null;
  return "data:" + mime + ";base64," + fromByteArray(new Uint8Array(bytes));
}

function Picture({ scope, path, name }: { scope: Scope; path: string; name: string }) {
  const [failed, setFailed] = useState(false);
  const image = useQuery({
    queryKey: ["comment-image", scope.origin, scope.session, path],
    queryFn: ({ signal }) => readImage(scope, path, signal),
    gcTime: 0,
    retry: false,
    staleTime: Infinity,
  });
  if (!image.data || failed) return <Text className="text-body text-fg-muted">{name}</Text>;
  return (
    <Image
      className="aspect-video w-full rounded-card"
      accessibilityLabel={name}
      accessibilityRole="image"
      resizeMode="contain"
      source={{ uri: image.data }}
      onError={() => setFailed(true)}
    />
  );
}

function renderComment(body: string, workspaceId: string, scope: Scope | undefined) {
  try {
    return parseComment(body, workspaceId, scope);
  } catch (error) {
    // Deeply nested untrusted Markdown can exhaust the parser's stack.
    if (!(error instanceof RangeError)) throw error;
    return <Text className="text-body text-fg">{body}</Text>;
  }
}

function parseComment(body: string, workspaceId: string, scope: Scope | undefined) {
  const root = fromMarkdown(body);
  const definitions = new Map<string, string>();
  for (const node of root.children)
    if (node.type === "definition") definitions.set(node.identifier, node.url);
  const blocks: ReactNode[] = [];
  let text: ReactNode[] = [];
  let position = 0;
  function flush() {
    if (text.length)
      blocks.push(
        <Text className="text-body text-fg" key={position}>
          {text}
        </Text>,
      );
    text = [];
  }
  function visit(node: Node) {
    if (
      node.type !== "image" &&
      node.type !== "link" &&
      node.type !== "imageReference" &&
      node.type !== "linkReference"
    ) {
      if ("children" in node) node.children.forEach(visit);
      return;
    }
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    text.push(body.slice(position, start));
    position = end;
    const target = "url" in node ? node.url : (definitions.get(node.identifier) ?? "");
    const name =
      label(node) || (node.type === "image" || node.type === "imageReference" ? "Image" : target);
    const route = readWorkspaceAttachmentRoute(target);
    const href = linkTarget(target);
    if (scope && "alt" in node && route?.mode === "get" && route.workspaceId === workspaceId) {
      const path = workspaceAttachmentPath(workspaceId, route.attachmentId);
      flush();
      blocks.push(<Picture key={start + path} scope={scope} path={path} name={name} />);
    } else if (href) {
      // External pictures are links. Reading a comment never contacts an outside host.
      text.push(
        <Text
          key={start}
          className="text-accent underline"
          accessibilityRole="link"
          onPress={() => void openLink(href)}
        >
          {name}
        </Text>,
      );
    } else {
      text.push(name);
    }
  }
  root.children.forEach(visit);
  if (position < body.length) text.push(body.slice(position));
  flush();
  return blocks;
}

export function CommentBody({
  body,
  workspaceId,
  scope,
}: {
  body: string;
  workspaceId: string;
  scope: Scope | undefined;
}) {
  return <View className="mt-1">{renderComment(body, workspaceId, scope)}</View>;
}
