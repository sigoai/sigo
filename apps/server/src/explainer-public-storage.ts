import {
  publicExplainerCopySchema,
  publicRemovalKey,
  publicRoutingKey,
  type PublicExplainerCopy,
} from "@sigo/explainers/contract";

function removalId(id: string): Promise<string> {
  return crypto.subtle
    .digest("SHA-256", new TextEncoder().encode(`sigo-explainer-removal:${id}`))
    .then((hash) =>
      Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    );
}

export function publicExplainerStorage(
  publicBucket: R2Bucket,
  privateBucket: R2Bucket,
  accountId: () => string,
) {
  return {
    async get(slug: string) {
      const parsed = publicExplainerCopySchema.safeParse(
        await (await publicBucket.get(slug))?.json(),
      );
      return parsed.success ? parsed.data : undefined;
    },
    async put(slug: string, copy: PublicExplainerCopy, explainerId: string) {
      await privateBucket.put(
        publicRoutingKey(slug),
        JSON.stringify({ accountId: accountId(), explainerId }),
      );
      await publicBucket.put(
        slug,
        JSON.stringify({
          ...copy,
          projection: crypto.randomUUID(),
          removalKey: await removalId(explainerId),
        }),
      );
    },
    async delete(slug: string) {
      await publicBucket.delete(slug);
      await privateBucket.delete(publicRoutingKey(slug));
    },
    async remove(id: string, slugs: string[]) {
      await publicBucket.put(publicRemovalKey(await removalId(id)), "");
      for (const slug of slugs) {
        await publicBucket.put(slug, JSON.stringify({ removed: true }));
        await privateBucket.delete(publicRoutingKey(slug));
      }
    },
  };
}
