import { HailError } from "./errors.mjs";
import { getRoomPolicy, normalizeLabels } from "./store.mjs";

export const VALID_ROLES = new Set(["peer", "writer"]);

export function validateRole(role) {
  const normalized = String(role || "peer").trim().toLowerCase() || "peer";
  if (!VALID_ROLES.has(normalized)) {
    throw new HailError(`Invalid role: ${role}. Expected peer or writer.`, {
      code: "invalid_args",
      retryable: false,
    });
  }
  return normalized;
}

export function normalizeDelegation({ parentSession, allowRooms, maxHops, noPeek } = {}) {
  const hasParent = Boolean(String(parentSession || "").trim());
  const rooms = normalizeLabels(allowRooms);
  const parsedHops = maxHops != null && maxHops !== "" ? Number(maxHops) : null;
  const validHops = parsedHops != null && Number.isFinite(parsedHops) && parsedHops > 0 ? Math.floor(parsedHops) : null;
  const hasNoPeek = Boolean(noPeek);

  if (!hasParent && rooms.length === 0 && validHops === null && !hasNoPeek) {
    return null;
  }
  return {
    parent_session: String(parentSession || "").trim(),
    allow_rooms: rooms,
    max_hops: validHops,
    no_peek: hasNoPeek,
  };
}

export function assertCanRead(session, operation = "read") {
  if (session?.role === "writer") {
    throw new HailError(`Session ${session.name || session.session_id} has role=writer and cannot execute ${operation}.`, {
      code: "forbidden_role",
      retryable: false,
      details: { role: "writer", operation },
    });
  }
}

export function assertCanPeek(callerSession) {
  assertCanRead(callerSession, "peek");
  if (callerSession?.delegation?.no_peek === true) {
    throw new HailError(
      `Session ${callerSession.name || callerSession.session_id} is restricted by parent delegation (--no-peek).`,
      {
        code: "delegation_peek_denied",
        retryable: false,
        details: { parent_session: callerSession.delegation.parent_session || "" },
      }
    );
  }
}

export function getEffectiveRoomLabels(db, room) {
  const roomName = String(room || "").trim() || "global";
  const policy = db ? getRoomPolicy(db, roomName) : null;
  if (!policy) return [];
  const labels = [...(policy.sensitivity_labels || [])];
  if (policy.restricted) {
    if (labels.length === 0) labels.push("restricted");
    labels.push(`room:${roomName}`);
  }
  return normalizeLabels(labels);
}

export function collectTargetSensitivityLabels(db, targetSession) {
  if (!targetSession) return [];
  return normalizeLabels([
    ...(targetSession.sensitivity_labels || []),
    ...(targetSession.taint_labels || []),
    ...getEffectiveRoomLabels(db, targetSession.room || "global"),
  ]);
}

export function evaluateRoomPolicy({ sender, targetSession, requestedRoom, crossRoom = false, isBroadcast = false }) {
  const senderRoom = sender?.room || "global";
  const targetRoom = targetSession?.room || "global";

  if (isBroadcast) {
    const effectiveRoom = requestedRoom || senderRoom;
    if (!crossRoom && requestedRoom && requestedRoom !== senderRoom) {
      return {
        allowed: false,
        reason: "room_isolation_blocked",
        detail: `Broadcast room ${requestedRoom} does not match sender room ${senderRoom} (pass --cross-room to override).`,
      };
    }
    return { allowed: true, effectiveRoom };
  }

  if (targetSession) {
    if (!crossRoom) {
      if (senderRoom !== targetRoom) {
        return {
          allowed: false,
          reason: "room_isolation_blocked",
          detail: `Sender room ${senderRoom} cannot message target in room ${targetRoom} without --cross-room.`,
        };
      }
      if (requestedRoom && requestedRoom !== targetRoom) {
        return {
          allowed: false,
          reason: "room_isolation_blocked",
          detail: `Requested room ${requestedRoom} does not match target room ${targetRoom} without --cross-room.`,
        };
      }
    }
    return { allowed: true, effectiveRoom: requestedRoom || targetRoom };
  }

  const effectiveRoom = requestedRoom || senderRoom;
  if (!crossRoom && requestedRoom && requestedRoom !== senderRoom) {
    return {
      allowed: false,
      reason: "room_isolation_blocked",
      detail: `Sender room ${senderRoom} cannot target room ${requestedRoom} without --cross-room.`,
    };
  }
  return { allowed: true, effectiveRoom };
}

export function evaluateDelegationPolicy({ sender, effectiveRoom, targetRoom, requestedMaxHops }) {
  const delegation = sender?.delegation;
  if (!delegation) {
    return { allowed: true, maxHops: requestedMaxHops };
  }
  if (Array.isArray(delegation.allow_rooms) && delegation.allow_rooms.length > 0) {
    const allowedSet = new Set(delegation.allow_rooms);
    if (!allowedSet.has(effectiveRoom) || (targetRoom && !allowedSet.has(targetRoom))) {
      return {
        allowed: false,
        reason: "delegation_room_denied",
        detail: `Delegation allows rooms [${delegation.allow_rooms.join(", ")}], denied room ${targetRoom || effectiveRoom}.`,
      };
    }
  }
  let maxHops = requestedMaxHops;
  if (delegation.max_hops != null && delegation.max_hops > 0) {
    const req = Number(requestedMaxHops);
    maxHops = Number.isFinite(req) && req > 0 ? Math.min(req, delegation.max_hops) : delegation.max_hops;
  }
  return { allowed: true, maxHops };
}

export function evaluateIfcFlow({
  db,
  sender,
  targetSession,
  effectiveRoom,
  isBroadcast = false,
  allowIfcOverride = false,
}) {
  const senderRoomLabels = getEffectiveRoomLabels(db, sender?.room || "global");
  const outboundLabels = normalizeLabels([
    ...(sender?.taint_labels || []),
    ...(sender?.sensitivity_labels || []),
    ...senderRoomLabels,
  ]);
  if (outboundLabels.length === 0) {
    return { allowed: true, outboundLabels: [] };
  }
  if (allowIfcOverride) {
    return { allowed: true, outboundLabels, overridden: true };
  }

  if (isBroadcast) {
    const targetRoomLabels = new Set(getEffectiveRoomLabels(db, effectiveRoom || sender?.room || "global"));
    const hasTaint = Array.isArray(sender?.taint_labels) && sender.taint_labels.length > 0;
    const uncleared = outboundLabels.filter((l) => !targetRoomLabels.has(l));
    if (hasTaint || uncleared.length > 0) {
      return {
        allowed: false,
        reason: "ifc_flow_blocked",
        detail: `DIFC blocked @all broadcast from tainted/restricted session (labels: ${outboundLabels.join(", ")})`,
        missing_labels: uncleared.length > 0 ? uncleared : outboundLabels,
      };
    }
    return { allowed: true, outboundLabels };
  }

  const clearanceRoom = targetSession?.room || effectiveRoom || "global";
  const targetClearance = new Set([
    ...(targetSession?.sensitivity_labels || []),
    ...getEffectiveRoomLabels(db, clearanceRoom),
  ]);
  const missing = outboundLabels.filter((l) => !targetClearance.has(l));
  if (missing.length > 0) {
    return {
      allowed: false,
      reason: "ifc_flow_blocked",
      detail: `DIFC blocked flow to ${targetSession?.name || targetSession?.session_id || clearanceRoom}: missing clearance [${missing.join(", ")}]`,
      missing_labels: missing,
    };
  }
  return { allowed: true, outboundLabels };
}
