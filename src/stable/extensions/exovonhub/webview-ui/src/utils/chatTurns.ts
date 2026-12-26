import type { Message } from '../types';

export interface IndexedChatMessage {
  msg: Message;
  idx: number;
}

export type ChatTurnGroup =
  | { kind: 'marker'; key: string; msg: Message; idx: number }
  | { kind: 'orphan'; key: string; items: IndexedChatMessage[] }
  | { kind: 'turn'; key: string; user: IndexedChatMessage; following: IndexedChatMessage[]; isLatestUserTurn: boolean };

/**
 * Groups flat chat messages into sticky-header turns so each user prompt stays
 * softly pinned (`position: sticky`) only while its own agent output scrolls beneath it.
 */
export function groupMessagesIntoTurns(messages: Message[]): ChatTurnGroup[] {
  const groups: ChatTurnGroup[] = [];
  let currentTurn: Extract<ChatTurnGroup, { kind: 'turn' }> | null = null;
  let lastTurnIdx = -1;

  for (let idx = 0; idx < messages.length; idx++) {
    const msg = messages[idx];
    if (msg.contextMarkerType === 'cleared') {
      currentTurn = null;
      groups.push({ kind: 'marker', key: msg.id, msg, idx });
      continue;
    }
    if (msg.sender === 'user') {
      currentTurn = {
        kind: 'turn',
        key: `turn-${msg.id}`,
        user: { msg, idx },
        following: [],
        isLatestUserTurn: false,
      };
      lastTurnIdx = groups.length;
      groups.push(currentTurn);
      continue;
    }
    if (currentTurn) {
      currentTurn.following.push({ msg, idx });
    } else {
      const prev = groups[groups.length - 1];
      if (prev && prev.kind === 'orphan') {
        prev.items.push({ msg, idx });
      } else {
        groups.push({ kind: 'orphan', key: `orphan-${msg.id}`, items: [{ msg, idx }] });
      }
    }
  }

  if (lastTurnIdx !== -1) {
    const target = groups[lastTurnIdx];
    if (target.kind === 'turn') {
      target.isLatestUserTurn = true;
    }
  }
  return groups;
}
