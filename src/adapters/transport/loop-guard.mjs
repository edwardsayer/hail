/**
 * 跨機／跨網 Loop Guard 單一實作。
 *
 * Router（本機送出與遠端收件兩端）與 Transport Adapter（送出、relay 推送與拉回）
 * 都呼叫此函式，確保「hop_count >= max_hops 時強制將 expects_reply 降為 false」
 * 在雙邊一致生效，防止本機 Agent 與遠端 Agent 互敲無限迴圈。
 */
export function applyLoopGuard({ hopCount, maxHops, expectsReply } = {}) {
  const hopNum = Number(hopCount);
  const maxNum = Number(maxHops);
  const hop = Number.isFinite(hopNum) && hopNum > 0 ? hopNum : 1;
  const max = Number.isFinite(maxNum) && maxNum > 0 ? maxNum : 5;
  const wantsReply = Boolean(expectsReply);
  const capped = wantsReply && hop >= max;
  return {
    hopCount: hop,
    maxHops: max,
    expectsReply: capped ? false : wantsReply,
    loop_guard_capped: capped,
  };
}
