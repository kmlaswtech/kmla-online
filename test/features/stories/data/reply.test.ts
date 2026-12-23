import { beforeEach, describe, expect, it, vi } from "vitest";

import { sendStoryReply } from "~/features/stories/data/mutations";

const rpc = vi.fn();
vi.mock("~/shared/supabase/client", () => ({
  getSupabase: () => ({ rpc }),
}));

beforeEach(() => rpc.mockReset());

describe("sendStoryReply", () => {
  const input = {
    storyId: 123,
    authorPubId: "author",
    body: "  사진 멋지다!  ",
    origin: "https://kmla.online",
    messageId: "e0000000-0000-0000-0000-000000000001",
  };

  it("sends the reply and the exact story link to the author's direct conversation", async () => {
    rpc
      .mockResolvedValueOnce({ data: [{ id: 7 }], error: null })
      .mockResolvedValueOnce({ data: "direct-7", error: null })
      .mockResolvedValueOnce({ data: [{ id: input.messageId }], error: null });

    await expect(sendStoryReply(input)).resolves.toBe("direct-7");
    expect(rpc.mock.calls).toEqual([
      ["get_accepted_profile", { p_pub_id: "author" }],
      ["open_direct_conversation", { p_profile_id: 7 }],
      [
        "send_message",
        {
          p_conversation_id: "direct-7",
          p_message_id: input.messageId,
          p_body: "사진 멋지다!\n\nhttps://kmla.online/?story=123",
          p_mark_read: false,
        },
      ],
    ]);
  });

  it("does not open a conversation for an unavailable author", async () => {
    rpc.mockResolvedValueOnce({ data: [], error: null });
    await expect(sendStoryReply(input)).rejects.toThrow();
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("rejects whitespace before making any requests", async () => {
    await expect(sendStoryReply({ ...input, body: " \n " })).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects a body that exceeds the message limit after adding the story link", async () => {
    await expect(
      sendStoryReply({ ...input, body: "가".repeat(10_000) }),
    ).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });
});
