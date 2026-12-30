export type Side = "tasks" | "conversation";
export type Choice = { width: number | null; hidden: boolean };
export type Sides = Record<Side, Choice>;
/** The conversation can have all the page doesn't need. */
export const limits = { tasks: [170, 360], conversation: [220, Infinity] } as const;
export const pageMinimum = 440;

/** Past its limit an edge follows the hand less and less. */
export const resist = (over: number) => 70 * (1 - Math.exp(-over / 140));

/** The conversation's edge, for a hand that would make it `size` wide beside
 * tasks that are `left` wide. With less than half its smallest size left, the
 * page goes aside. It comes back a little later than it went, so it doesn't
 * flicker under a hand that's right there. */
export function pull(windowWidth: number, left: number, size: number, aside: boolean): { aside: boolean; size: number } {
  const most = Math.max(limits.conversation[0], windowWidth - pageMinimum - left);
  if (windowWidth - left - size < pageMinimum / 2 + (aside ? 40 : 0)) return { aside: true, size: most };
  return { aside: false, size: size > most ? most + resist(size - most) : size };
}

/** Whether a page that was aside is out again, once pulled `by` from its edge. */
export const pulledOut = (by: number, aside: boolean) => by > (aside ? 72 : 40);

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readSides(values: unknown): Sides {
  function read(key: string): Choice {
    const entry = object(values) && values[key];
    const { width, hidden } = object(entry) ? entry : {};
    return { width: typeof width === "number" && width > 0 && width < 1 ? width : null, hidden: hidden === true };
  }
  return { tasks: read("layout.tasks"), conversation: read("layout.conversation") };
}

// Only the displayed sizes give way in a smaller window, tasks first. Never
// write the squeezed widths back to the agent.
export function fit(windowWidth: number, { tasks, conversation }: Sides): [number, number] {
  const room = windowWidth - pageMinimum;
  const left = tasks.hidden ? 16 : Math.max(170, Math.min(360, tasks.width === null ? Math.min(216, windowWidth * .15) : tasks.width * windowWidth));
  const right = conversation.hidden ? 16 : Math.max(220, conversation.width === null ? Math.min(288, windowWidth * .2) : conversation.width * windowWidth);
  const talk = Math.min(right, room - (tasks.hidden ? 16 : 170));
  return [Math.min(left, room - talk), talk];
}

interface Preferences {
  readPreferences(): Promise<{revision: number; values: unknown}>;
  replacePreferences(revision: number, values: Record<string, unknown>): Promise<{revision: number; values: unknown}>;
}

export type Edits = Partial<Record<Side, Partial<Choice>>>;
export function applyEdits(values: unknown, edits: Edits) {
  const saved = readSides(values);
  return {
    tasks: { ...saved.tasks, ...edits.tasks },
    conversation: { ...saved.conversation, ...edits.conversation },
  };
}

export async function saveLayout(client: Preferences, edits: Edits, snapshot?: {revision: number; values: unknown}, current = () => true) {
  // A newer gesture supersedes this whole write, including its retry.
  for (let attempt = 0; ; attempt++) {
    // Send immediately on release, including just before quit. Only a
    // missing snapshot or a stale write needs a separate round trip.
    const { revision, values } = snapshot ?? await client.readPreferences();
    if (!object(values) || !Number.isSafeInteger(revision)) throw new Error("Invalid layout snapshot");
    if (!current()) return null;
    const layout = applyEdits(values, edits);
    try {
      return await client.replacePreferences(revision, { ...values,
        ...(edits.tasks && { 'layout.tasks': layout.tasks }),
        ...(edits.conversation && { 'layout.conversation': layout.conversation }),
      });
    } catch (error) {
      if (attempt) throw error;
      snapshot = undefined;
    }
  }
}
