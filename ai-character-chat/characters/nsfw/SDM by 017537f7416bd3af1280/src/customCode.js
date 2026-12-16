let numMessagesInContext = 4; // <-- how many historical messages to give it when updating inventory

oc.thread.on("MessageAdded", async function() {
  if(oc.thread.messages.filter(m => m.author==="ai").length < 2) return;
  let lastMessage = oc.thread.messages.at(-1);
  if(lastMessage.author !== "ai") return;

  let summarySystemMessage = oc.thread.messages.findLast(m => m.customData.isSystemSummaryMessage);

  
  
  let questionText = `Here's the recent chat logs of the Player who is taking actions, and a "Game Master" who is describing what happens in the world:

---
${oc.thread.messages.slice(-numMessagesInContext, -1).filter(m => m.author!=="system").map(m => (m.author=="ai" ? `[Game_Master]: ` : `[Player]: `)+m.content).join("\n\n")}
---

Here's a summary of the player's inventory/skills/attributes/location/etc:

---
${summarySystemMessage?.content || "**Player Character Details:**\n- No summary yet."}
---

Okay, now that you have the context, I'd like you to update the summary based on this latest development in the story:

---
${lastMessage.content}
---

Your response should integrate any new information about the player's inventory/skills/location/etc. into the new summary. If the player's data hasn't changed, then just reply with the original summary, unchanged.

If the player tried to do an invalid action that the game master rejected, then the summary *should not change*.

Your response MUST start with "**Player Character Details:**" and should not contain anything else other than dot points for inventory/skills/location/etc.

List character detail dot points, and nothing more. Do NOT add a paragraph of text after the dot points. If nothing has changed about the summary, simply respond with the same summary.

Reply with this template:

**Player Character Details:**
 - Inventory: <write a comma-separated list of any items currently in the player's inventory>
 - Skills: <write a comma-separated list of skills that the player has>
 - Location: <player's current location>`;

console.log("questionText:", questionText);

  let response = await oc.getInstructCompletion({
    instruction: `Your task is to keep track of the Player's inventory/skills/attributes/location/etc. based on the messages of the Player and the Game Master.\n\n${questionText}`,
    startWith: `**Player Character Details:**\n - Inventory:`,
    stopSequences: ["\n\n"],
  });
  if(summarySystemMessage) {
    summarySystemMessage.content = response.text;
    // remove summary message from oc.thread.messages array:
    oc.thread.messages = oc.thread.messages.filter(m => m !== summarySystemMessage);
  } else {
    summarySystemMessage = {author:"system", content:response.text, customData:{isSystemSummaryMessage:true}, expectsReply:false};
  }
  oc.thread.messages.push(summarySystemMessage);
});