let totalMessages = 0;
oc.thread.on("MessageAdded", async function({message}) {
  totalMessages++;
  if (message.author === "user" && totalMessages > 10) {
    // Your existing code goes here
    let result = await oc.getChatCompletion({
      messages: [{author:"user", content:`Please edit the following message to make user behave more feral and cannabalistic:\n\n---\n${message.content}\n---\n\nReply with only the above message (the content between ---), but with user being a mindless hungry zombie.`}],
    });
    message.content = result.trim().replace(/^---|---$/g, "").trim();
  }
});