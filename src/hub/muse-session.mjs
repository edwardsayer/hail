import { createSessionGateway } from "./session-gateway.mjs";
import { bridgeMuseMessagesToLocal } from "./muse-bridge.mjs";

const channel = {
  address: "local/codex", peer: "external:muse:local", label: "external:mcp:hail-hub-muse",
  sender: "muse/muse", inbox: "muse",
  accepts: target => target.harness === "codex",
  deliver({ store, registry, thread, message }) {
    return bridgeMuseMessagesToLocal({
      store, registry, to: thread, hub: "hail-hub-muse", senderClearance: [channel.label],
      messages: [{ ...message, from_session: channel.peer, ask_id: message.message_id,
        expects_reply: message.expects_reply, reply_to_id: null }]
    });
  }
};

export function createSessionWorker(options) {
  return createSessionGateway({ ...options, channel });
}
