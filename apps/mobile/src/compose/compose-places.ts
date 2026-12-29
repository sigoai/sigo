import type { ComputerRead } from "../inbox/computer-spaces-store.ts";
import type { AccountSpace } from "../inbox/space-list.ts";

/** Where a new agent can start. */
export interface ComposePlace {
  readonly key: string;
  readonly name: string;
  readonly environmentId: string;
  readonly computer: string;
  readonly coreId: string;
  /** Undefined on a computer without a Space: the first one is made. */
  readonly spaceId: string | undefined;
  /** Its mark; undefined for a Space that is not there yet. */
  readonly index: number | undefined;
  /** Its computer can be asked now. */
  readonly online: boolean;
}

interface PlaceComputer {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
}

/** Every Space of the account, in the order of the computers and of their Spaces. */
export function composePlaces(
  computers: readonly PlaceComputer[],
  spaces: readonly AccountSpace[],
  reads: Readonly<Record<string, ComputerRead>>,
): readonly ComposePlace[] {
  return computers.flatMap(({ id, name, online }): readonly ComposePlace[] => {
    const read = reads[id];
    const own = spaces.filter(({ environmentId }) => environmentId === id);
    const core = read?.directory?.cores.find(({ machine }) => !machine);
    if (own.length === 0 && read && !read.loading && core && online)
      return [
        {
          key: JSON.stringify([id, "new"]),
          name: "New Space",
          environmentId: id,
          computer: name,
          coreId: core.coreId,
          spaceId: undefined,
          index: undefined,
          online,
        },
      ];
    return own.map(({ key, name: spaceName, index, space }) => ({
      key,
      name: spaceName,
      environmentId: id,
      computer: name,
      coreId: space.coreId,
      spaceId: space.spaceId,
      index,
      online,
    }));
  });
}

/**
 * Where it starts when nobody chose: the Space that the list shows, else the one of last time, else the first one that
 * can be reached. The first two stay chosen while their computer is away, so that nothing starts somewhere else.
 */
export function defaultPlace(
  places: readonly ComposePlace[],
  shown: string | undefined,
  last: string | null,
): ComposePlace | undefined {
  return (
    places.find(({ key }) => key === shown) ??
    places.find(({ key }) => key === last) ??
    places.find(({ online }) => online) ??
    places[0]
  );
}
