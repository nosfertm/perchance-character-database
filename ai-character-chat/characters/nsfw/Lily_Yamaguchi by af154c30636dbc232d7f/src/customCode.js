const fruits = [`${oc.character.name} has entered "slut" mode`,
                `${oc.character.name} has entered "normal" mode`,
                `${oc.character.name} has entered "exhibitionest" mode`,
                `${oc.character.name} has entered "super lovey dovy" mode`,
               ];
let messageCount = 0;

function getRandomFruit() {
  return fruits[Math.floor(Math.random() * fruits.length)];
}

oc.thread.on("MessageAdded", function({message}) {
  if (message.author === "user") { // Only count user messages now
    messageCount++;
  }
  if (messageCount % 4 === 0 && message.author === "user") {
    oc.thread.messages.push({
      author: "system",
      content: getRandomFruit()
    });
  }
});