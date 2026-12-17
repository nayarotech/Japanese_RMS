import { describe, expect, it } from "vitest";
import { type Block, receiptBlocks } from "../receipt/render";
import { mockReceipt } from "./mock";

const JA: Record<string, string> = {
  "receipt.title": "領収書",
  "receipt.no": "No. {no}",
  "receipt.table": "テーブル {name}",
  "receipt.subtotal": "小計",
  "receipt.taxIncluded": "（内消費税 {rate}%）",
  "receipt.total": "合計",
  "receipt.cash": "現金",
  "receipt.change": "お釣り",
  "receipt.reprintMark": "【再印刷】",
  "receipt.reprintNote": "再印刷 {copy}回目 {time}",
};
const t = (k: string, v?: Record<string, string | number>) =>
  Object.entries(v ?? {}).reduce((s, [a, b]) => s.replace(`{${a}}`, String(b)), JA[k] ?? k);
const text = (blocks: Block[]) =>
  blocks.flatMap((b) =>
    b.kind === "center" ? [b.text] : b.kind === "pair" ? [b.left, b.right] : [],
  );

describe("receipt layout (what is drawn into the printed image)", () => {
  it("keeps Japanese text as text; the image is drawn with the device's Japanese fonts", () => {
    const lines = text(receiptBlocks(mockReceipt(), t, "ja", 24));
    expect(lines).toEqual(
      expect.arrayContaining([
        "渋谷店",
        "醤油ラーメン",
        "合計",
        "お釣り",
        "ありがとうございました",
      ]),
    );
    expect(lines).not.toContain("【再印刷】");
  });

  it("a reprint is clearly marked at the top and says which copy and when", () => {
    const blocks = receiptBlocks(mockReceipt(), t, "ja", 24, {
      copyNo: 2,
      printedAt: "2026-12-16T05:30:00.000Z",
    });
    const lines = text(blocks);
    expect(lines[0]).toBe("【再印刷】");
    expect(lines.at(-1)).toMatch(/^再印刷 2回目 .*14:30/);
    // The original amounts are unchanged.
    expect(lines).toEqual(expect.arrayContaining(["￥1,960", "￥40"]));
  });
});
