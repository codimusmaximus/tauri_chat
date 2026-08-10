import { expect } from "@wdio/globals";
import { $ } from "@wdio/globals";

describe("ai-playground real chat (configured medium model)", () => {
  it("sends a message and receives an LLM reply", async () => {
    const newThread = await $("button.aui-thread-list-new");
    await newThread.waitForExist({ timeout: 15000 });
    await newThread.click();

    const composer = await $('textarea[aria-label="Message input"]');
    await composer.waitForExist({ timeout: 10000 });
    await composer.setValue("Reply with exactly the two words: hello there");

    const sendBtn = await $('button[aria-label="Send message"]');
    await sendBtn.waitForEnabled({ timeout: 5000 });
    await sendBtn.click();

    await browser.waitUntil(
      async () => {
        const replies = await $$('[data-role="assistant"]');
        if (replies.length === 0) return false;
        const text = await replies[replies.length - 1].getText();
        return /hello/i.test(text) && text.trim().length > 0;
      },
      { timeout: 180000, timeoutMsg: "assistant reply not received" },
    );
  });
});
