import type { ChatPart } from "../model";

const MESSAGING_URI = "https://docs.aion.to/a2a/extensions/aion/distribution/messaging/1.0.0";
const MESSAGE_ACTION_SCHEMA = `${MESSAGING_URI}#MessageActionPayload`;

/** Identifies a distribution delivery instruction attached beside the output it routes. */
export function isMessageActionPart(part: ChatPart): boolean {
  const marker = part.metadata?.[MESSAGING_URI];
  return part.type === "data" && typeof marker === "object" && marker !== null &&
    "schema" in marker && marker.schema === MESSAGE_ACTION_SCHEMA;
}
