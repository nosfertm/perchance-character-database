let phrasesToReplace = ["secret", "alive", "in this together", "eager", "had been so long since", "For the first time", "like an eternity", "in years", "in a long time", "strange sense of belonging", "a stark contrast"];
let fulldelete = ["But,", "But remember,", "But let's not get ahead of ourselves.", "But let's not get ahead of ourselves", "Remember,", "Maybe, just maybe,", "maybe, just maybe,"];
oc.thread.on("MessageAdded", async function({message}) {
  
  if (message.author != "ai") 
    return;
  
  let msg = message.content;
  console.log("message added", msg);

  // Extract image block from message
  if (!msg)
    return console.log("message is only an image, no other text");
  
  if (fulldelete.some(word => msg.includes(word))) {
  for(let i=0;i<fulldelete.length;i++) {
    msg=msg.replaceAll("\""+fulldelete[i]+"\" ","");
    msg=msg.replaceAll("\""+fulldelete[i]+"\"","");
    msg=msg.replaceAll(fulldelete[i]+"\"","");
    msg=msg.replaceAll(fulldelete[i]+" ","");
    msg=msg.replaceAll(fulldelete[i],"");
  };
    message.content = msg;
  };

  phrasesToReplace = phrasesToReplace.map(phrase => phrase.toLowerCase());
  if (!phrasesToReplace.some(word => msg.toLowerCase().includes(word)))
    return console.log("message does not contain any banned phrases");
  
  let prompt = `
                Here is a message (in between ---):
                ---
                ${msg}
                ---
                Please strip it off any of the following phrases without deleting the rest of the words in the message: ["${phrasesToReplace.join('","')}"]
                Respond with only the rewritten message - nothing more, nothing less.
              `;

  let result = await oc.getInstructCompletion({
    instruction: prompt
  });
  result = result.trim().replace(/^---|---$/g, "").trim();
  message.content = result;
});p