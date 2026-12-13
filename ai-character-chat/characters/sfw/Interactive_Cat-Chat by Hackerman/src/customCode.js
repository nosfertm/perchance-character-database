let winOpened = false;
const DEBUG = true;
let hideButton = document.createElement("button");
hideButton.textContent = "hide";
hideButton.onclick = () => {oc.window.hide();}
document.body.appendChild(hideButton);
function log(){
  return console.log(arguments);
  if (!DEBUG) {return;}
  let msg = "";
  var args = Array.prototype.slice.call(arguments);
  for (let index = 0; index < args.length; index++) {
    const element = args[index];
    if (element) {
      msg += " " + element.toString();
    }
  }
  let para = document.createElement("p");
  para.style.marginTop = '1px';
  para.style.marginBottom = '1px';
  para.innerText = msg;
  document.body.appendChild(para);
  if (!winOpened) {oc.window.show(); winOpened = true}
}
function specificLog(id) {
  if (!DEBUG) {return;}
  var args = Array.prototype.slice.call(arguments);
  let el = document.getElementById(id);
  if (!el) {
    console.log("didnt find element with id", id);
    el = document.createElement("p");
    el.setAttribute("id", id);
    el.style.marginTop = '1px';
    el.style.marginBottom = '1px';
    if (id == "current-char") {
      el.style.color = 'green';
    }
    document.body.appendChild(el);
  }
  let msg = "";
  for (let index = 1; index < args.length; index++) {
    const element = args[index];
    if (element) {
      msg += " " + element.toString();
    }
  }
  el.innerText = msg;
  if (!winOpened) {oc.window.show(); winOpened = true}
}

class Char {
    name;url;reminder;role;isAi;isAll;
    constructor(name,url="",short="",role="", isAi = true) {
        this.name = name; this.url = url; this.short = short; this.role = role; this.isAi = isAi;
    }
}

class Chars {
    chars = [];
    #current = null;
    get_current = () => this.#current;
    set_current = (curr) => {
      if (typeof curr === "string") {
        this.#current = this.chars.find(x => x.name == curr);
      }
      this.#current = curr;
      log("next char:", this.#current.name);
      specificLog("current-char", "current:", this.#current.name);
    };
    add(char) {
      if (Array.isArray(char))
        this.chars.push(...char);
      else
        this.chars.push(char);
    }
    getRelevant() { return this.chars.filter(x => x.name != this.get_current().name); }
    getRelevantNames() { return this.getRelevant().map(x => x.name); }
    getNames() { return this.chars.map(x => x.name); }
    getRandomCharFromSelection(selectedCharNames) {
        selectedCharNames = selectedCharNames.filter(x => x != this.get_current().name); // don't let char write twice in a row
        var relevantChars = this.chars.filter(x => selectedCharNames.includes(x.name)); // get actual character objects
        const randomIndex = Math.floor(Math.random() * relevantChars.length);
        return relevantChars[randomIndex]; // return one randomly choosen character
    }
    async getNextChar(message) {
      log("getNextChar...");
        var relevantNames = [];
        if (message) {
            // get directly addressed chars (e.g. @Anon...)
            var rgx = new RegExp(`@(${this.getRelevantNames().join("|")})`, 'gm');
            relevantNames = message.matchAll(rgx).toArray()
                                            .map(match => match[1]);

            log(" found", relevantNames.join(","), "in message");
            if (relevantNames && relevantNames.length) {
                var nextChar = this.getRandomCharFromSelection(relevantNames);
                if (!nextChar) {return;}
                log("  randomly chose", nextChar.name);
                // if next char is all, let AI decide
                if (nextChar.name != "All") {
                  this.set_current(nextChar);
                  return nextChar;
                } else {
                  relevantNames = null; // let ai select from all chars
                }
            }
        }
        log(" letting ai decide...");
        return this.getAIGenNextChar(message, relevantNames);
    }
    async getAIGenNextChar(message, relevantNames) {
      var nextChar;
      var res;
      if (!relevantNames || (Array.isArray(relevantNames) && !relevantNames.length)) {
        relevantNames = this.getRelevantNames();
        log("names for ai to choose from", relevantNames.join(","));
      }
      for (let I = 0; I <= 10; I++) {
        console.log("eval next char...");
        let namesWithShortDescription = this.getRelevant().map(x => `${x.name}: ${x.short}\n`);
        res = await oc.getInstructCompletion({
            instruction: `You are going to declare the next person to talk from given message (between ---). Only respond with the name of the person.`+
            `The persons in question are (written in <name>: <personality>) \n{${namesWithShortDescription}}. You only return one of the names [${relevantNames.join("|")}] You are going to decide based on firstly, was anyone mentioned? to secondly who fits best from given message \n\n`+
            "---\n"+
            message +
            "---\n",
            stopSequences: relevantNames // stop when any name mentioned
        });
        res = res.generatedText
        console.log("  ai chose:", res);
        if (res && res != this.get_current().name) {
            nextChar = this.chars.find(x => x.name === res)
        }

        if (nextChar) {
          break;
        }
      }
      if (!nextChar) {
        nextChar = this.chars[0];
      }
      if (nextChar.name == "All") {
        nextChar = this.getRandomCharFromSelection(this.getRelevantNames());
      }
      this.set_current(nextChar);
      return nextChar;
    }
}

window.Characters = new Chars();
let firstCharRole = "";

// Process role instructions only once when the script starts
if (oc.character.roleInstruction) {
  let roleInstruction = oc.character.roleInstruction;

  const generalSplit = roleInstruction.split(/-----/);
  let genRoleDescription = "";
  if (generalSplit) {
    genRoleDescription = generalSplit[0];
    roleInstruction = generalSplit[1];
    log("found general role description", genRoleDescription);
  }
  let split = roleInstruction.split(/---/)
  split = split.splice(1); // remove first which is empty
  firstCharRole = split[0];
  log("characters in role desc.", split.length);
  
  let characters = split.map(str => {
    let char = null;
    let match = str.match(/([^;]+); *(?:img *= *"([^\"]+)";)? *(?:short *= *"([^\"]+)";)?(.+)/s)
    if (match) {
      char = new Char(match[1], (match[2] || oc.character.avatar.url), (match[3] || ""), match[4], true);
      char.role = genRoleDescription + "\n\n" + char.role;
    }
    return char;
  }).filter(char => char !== null);

  Characters.add(characters);

  let user = oc.thread.userCharacter || oc.character.userCharacter || oc.userCharacter;
  console.log("user is:", user);
  let userChar = new Char(user.name || "{{user}}");
  log(user.name);
  userChar.isAi = false;
  userChar.short = "He is the main speak to character. Most of the time, characters speak to him directly";
  Characters.chars.push(userChar);
  Characters.chars.push(new Char("All"));

  
  setNextChar(Characters.chars[0]);
  specificLog("all-chars", "all characters:", Characters.getNames().join(", "));
  Characters.set_current(Characters.chars[0]);
}

function setNextChar(char) {
  if (char.name) {
    oc.thread.character.name = char.name;
  }
  if (char.role) {
    oc.thread.character.roleInstruction = char.role;
  }
  // oc.thread.character.reminderMessage = char.reminder ?? ""; // don't like that
  if (char.url) {
    oc.thread.character.avatar = {
      url: char.url,
      size: oc.thread.character.avatar ? oc.thread.character.avatar.size : undefined,
      shape: oc.thread.character.avatar ? oc.thread.character.avatar.shape : undefined,
    };
  } else if (oc.character && oc.character.avatar && oc.character.avatar.url) {
    oc.thread.character.avatar = {
      url: oc.character.avatar.url,
      size: oc.thread.character.avatar ? oc.thread.character.avatar.size : undefined,
      shape: oc.thread.character.avatar ? oc.thread.character.avatar.shape : undefined,
    };
  }
}

async function swapRole(message) {
  if (!oc || !oc.thread || !oc.thread.character) { log("Error: oc or oc.thread or oc.thread.character is not initialized."); return; }
  if (Characters.chars.length === 0) { log("No characters defined."); return; }

  let char = await Characters.getNextChar(message);
  if (!char) { log("no char found"); return; }
  if (char.name == (oc.thread.userCharacter.name || oc.character.userCharacter.name || oc.userCharacter.name)) { log("User should answer, no need to switch ai"); return false; }

  log("Inside swapRole, char:", char.name); // Added log

  if (!char) { log("no char found?"); return false}
  setNextChar(char);
  return true;
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function randomDelay(minMs, maxMs) {
  const randTime = Math.random() * (maxMs - minMs) + minMs;
  return new Promise(resolve => setTimeout(resolve, randTime));
}

oc.thread.on("MessageAdded", async function({ message }) {
  // update if user changed name
  let userName = oc.thread.userCharacter.name || oc.character.userCharacter.name || oc.userCharacter.name
  if (!Characters.getNames().includes(userName)) {
    let userChar = Characters.chars.filter(x => !x.isAi)[0];
    if (userChar) {
      userChar.name = userName;
      specificLog("all-chars", "all characters:", Characters.getNames().join(", "));
    }
  }
  if (message.content == "<stop>") {
    message.hiddenFrom = ["ai", "user"];
    message.expectsReply = false;
    return;
  }
  if (message.content == "<continue>") {
    message.hiddenFrom = ["ai", "user"];
    message.expectsReply = true;
    return;
  }

  if (message.author === "ai") {
    // Add checks before accessing oc.thread.character
    if (oc && oc.thread && oc.thread.character) {
      message.name = `${oc.thread.character.name} `;
      message.avatar.url = oc.thread.character.avatar.url;
    } else {
      console.error("Error: oc.thread.character is undefined when trying to set message name/avatar.");
      // Optionally set default values to prevent further errors
      message.name = "AI";
      message.avatar.url = "";
    }
    console.log("swapRole('random') called");
    message.expectsReply = await swapRole(message.content);

    await randomDelay(3000, 6000) // wait for 5 - 10 seconds
  } else if (message.author === "user") {
    swapRole(message.content);
  }
});
