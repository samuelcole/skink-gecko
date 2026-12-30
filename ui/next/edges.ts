export type Side = "tasks" | "conversation";
export type Choice = { width: number | null; hidden: boolean };
export type Sides = Record<Side, Choice>;
export const limits = { tasks: [170, 360], conversation: [220, 560] } as const;
export const pageMinimum = 440;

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
  const right = conversation.hidden ? 16 : Math.max(220, Math.min(560, conversation.width === null ? Math.min(288, windowWidth * .2) : conversation.width * windowWidth));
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
