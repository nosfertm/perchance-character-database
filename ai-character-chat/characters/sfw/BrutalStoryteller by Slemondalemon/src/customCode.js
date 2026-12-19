let numMessagesInContext = 4;

oc.thread.on("MessageAdded", async function() {
  if(oc.thread.messages.filter(m => m.author==="ai").length < 2) return;
  let lastMessage = oc.thread.messages.at(-1);
  if(lastMessage.author !== "ai") return;

  let summarySystemMessage = oc.thread.messages.findLast(m => m.customData.isSystemSummaryMessage);

  let questionText = `Here's the recent chat logs of the Player who is taking actions, and the "BrutalStoryteller" who is setting the stage, describing the world, and presenting the NPCs:

---
${oc.thread.messages.slice(-numMessagesInContext, -1).filter(m => m.author!=="system").map(m => (m.author=="ai" ? "[BrutalStoryteller]:" : "[Player]:") + m.content).join("\n\n")}
---

Here's a summary of the player's inventory/skills/attributes/location/etc:

---
${summarySystemMessage?.content || "**Player Character Details:**\n- No summary yet."}
---

Now, based on this latest development in the story, update the summary:

---
${lastMessage.content}
---

Your response should integrate any new information about the player's inventory/skills/location/etc. into the new summary. If nothing has changed about the summary, simply respond with the same summary, unchanged.

Reply with this template:

**Player Character Details:**
 - Inventory: <write a comma-separated list of any items currently in the player's inventory>
 - Skills: <write a comma-separated list of skills that the player has>
 - Location: <player's current location>;
`;

  console.log("questionText:", questionText);

  let response = await oc.getInstructCompletion({
    instruction: `Your task is to keep track of the Player's inventory/skills/attributes/location/etc. based on the messages of the Player and the BrutalStoryteller.\n\n${questionText}`,
    startWith: "**Player Character Details:**\n - Inventory:",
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
