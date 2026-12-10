let currentCharIndex = 0;
const split = oc.character.roleInstruction.split(/---/);
const firstCharRole = split[0];
const chars = split.slice(1).map(str => {
  let char = null;
  let match = str.match(/([^;]+); *(?:img *= *"([^\"]+)";)? *(?:reminder *= *"([^\"]+)";)?(.+)/s)
  if(match) 
    char = new Object({
      name: match[1],
      url: match[2] || oc.character.avatar.url,
      reminder: match[3] || "",
      role: match[4],
    })
  return char
})
.filter(char => char !== null);

console.log("Chars@@", chars);

swapRole();

oc.thread.messages.push({
  hiddenFrom: ['ai'],
  content: `${oc.character.name} role: ${firstCharRole}\n\n---\n\n${chars.map(char => Object.entries(char)
                                   .map(([key, value]) => `${key}: ${value}`).join("\n\n"))
                                   .join("\n\n---\n\n")}`,
});


function swapRole(index = "default"){
  if(typeof index === "number" && index >= 0 && index < chars.length){
    //swap roles to narrator
    let char = chars[index];
    oc.thread.character.name = char.name;
    oc.thread.character.roleInstruction = char.role;
    oc.thread.character.reminderMessage = char.reminder ?? "";
    oc.thread.character.avatar = {
      url: char.url,
      size: oc.character.avatar.size,
      shape: oc.character.avatar.shape,
    };
  }
  else if(index === "default"){
    oc.thread.character.name = oc.character.name;
    oc.thread.character.roleInstruction = firstCharRole;
    oc.thread.character.reminderMessage = oc.character.reminderMessage;
    oc.thread.character.avatar = oc.character.avatar;
  }
}

oc.thread.on("MessageAdded", async function({message}){
  if(message.author === "ai"){
    message.name = `${oc.thread.character.name} `;
    message.avatar.url = oc.thread.character.avatar.url;
    if(currentCharIndex === 0){
      swapRole();
    }
    else{
      swapRole(--currentCharIndex);
      message.expectsReply = true;
    }
  }
  else if(message.author === "user"){
    currentCharIndex = chars.length;
  }
});