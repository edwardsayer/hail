import { createSessionGateway } from "./session-gateway.mjs";
import { bridgeMuseMessagesToLocal } from "./muse-bridge.mjs";

// hub 名稱同時決定外部資訊流標籤，回覆只能帶這個標籤送回 inbox。
export function createSessionChannel({ address, sender, inbox, peer, hub }) {
  const label = "external:mcp:" + hub;
  return {
    address, sender, inbox, peer, label,
    accepts: target => target.harness === "codex",
    deliver({ store, registry, thread, message }) {
      return bridgeMuseMessagesToLocal({
        store, registry, to: thread, hub, senderClearance: [label],
        messages: [{ ...message, from_session: peer, ask_id: message.message_id,
          expects_reply: message.expects_reply, reply_to_id: null }]
      });
    }
  };
}

const local = createSessionChannel({
  address: "local/codex", sender: "muse/muse", inbox: "muse",
  peer: "external:muse:local", hub: "hail-hub-muse"
});

export function createSessionWorker(options) {
  return createSessionGateway({ channel: local, ...options });
}
