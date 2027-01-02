/** The question before old messages are answered after all. */
export interface StillWanted {
  readonly title: string;
  readonly text: string;
  readonly cancel: string;
  readonly answer: string;
}

function longTime(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  return hours < 48 ? `${hours} hours` : `${Math.floor(hours / 24)} days`;
}

/** `waited` is unset when the clock of the device does not tell. */
export function stillWantedWords(
  count: number,
  waited: number | undefined,
  what: string,
): StillWanted {
  const time = waited === undefined ? "" : `${longTime(waited)} `;
  return count === 1
    ? {
        title: "Do you still need this answered?",
        text: `Your message waited ${time}for ${what}.`,
        cancel: "Cancel message",
        answer: "Answer it",
      }
    : {
        title: `Do you still need these ${count} answered?`,
        text: `Your messages waited ${time && `up to ${time}`}for ${what}.`,
        cancel: "Cancel all",
        answer: "Answer them",
      };
}
