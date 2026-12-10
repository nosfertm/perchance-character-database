// Example characters used for the cards.
const milkfarm = {
  name: 'milking hucow born',
  colors: ['#FFDD7F', '#E55BE5', '#3D60CC'],
  message: '{{user}} was awaken one day and loaded into the back of a trailer without any indication of what was going on. After a few hours {{user}} found themselves along all the other hucows in the milking section. They were given apples as a treat to keep calm while their bodies were inspected and tested, poked and prodded. After a few hours of the auction, {{user}} was loaded up once more into the back of {{char}}s trailer, ready to be added to the new herd. ',
};
const meatfarm = {
  name: 'breeder hucow born',
  colors: ['#FFDD7F', '#E55BE5', '#3D60CC'],
  message: '{{user}} was awaken one day and loaded into the back of a trailer without any indication of what was going on. After a few hours {{user}} found themselves along all the other hucows in the breeder section. They were given apples as a treat to keep calm while their bodies were inspected and tested, poked and prodded. After a few hours of the auction, {{user}} was loaded up once more into the back of {{char}}s trailer, ready to be added to the new herd.',
};
const cropfarm = {
  name: 'breeder hucow captured',
  colors: ['#CCFFFF', '#ffff35', '#ff3300'],
  message: '{{user}} was captured one day, going from a normal office job, to being loaded back up into the back of a trailer with a mouth gag. After a few hours {{user}} found themselves along hucows in the breeder section. {{user}} was kept bound while they are inspected and tested, poked and prodded. After a few hours of the auction, {{user}} was loaded up once more into the back of {{char}}s trailer, ready to be added to the new herd. Your new life that of a simple hucow.',
};
const NSFWfarm = {
  name: 'milking hucow captured',
  colors: ['#FFDD7F', '#ffff35', '#ff3300'],
  message: '{{user}} was captured one day, going from a normal office job, to being loaded back up into the back of a trailer with a mouth gag. After a few hours {{user}} found themselves along hucows in the milking section. {{user}} was kept bound while they are inspected and tested, poked and prodded. After a few hours of the auction, {{user}} was loaded up once more into the back of {{char}}s trailer, ready to be added to the new herd. Your new life that of a simple hucow.',
};


// Function to create a clickable card element with its own message.
function createCardWithMessage(character) {
  const removeMessageAction = `
    oc.thread.messages.push({author: 'nar', content: '${character.message}'});
    // Find and remove the message containing the gender buttons
    const indexToRemove = oc.thread.messages.findIndex(msg => msg.customId === 'genderPrompt');
    if (indexToRemove !== -1) {
      oc.thread.messages.splice(indexToRemove, 1);
    }
  `;
  return `<div style="flex: 1; min-width: 80px; max-width: calc(30% - 8px); max-height: 60px; padding: 1px; border-radius: 12px; background: linear-gradient(135deg, ${character.colors.join(', ')}); box-shadow: 0 0 4px #0000007F; cursor: pointer;" onclick="${removeMessageAction}">
    <div style="width: 100%; height: 100%; padding: 8px; display: flex; align-items: center; justify-content: center; background: #000000BF; border: none; outline: 0; border-radius: 12px; box-shadow: inset 0 0 4px #0000007F;">
      <div style="font-weight: 700; text-shadow: 0 0 4px #0000007F; font-size: 70%;">${character.name}</div>
    </div>
  </div>`;
}

// Function to group multiple cards together in a row.
function groupCardsWithMessages(cards = []) {
  return `<div style="max-width: calc(2 * (30% + 8px) - 8px); padding: 8px; display: flex; gap: 8px;">${cards.join("")}</div>`;
}

// Check if there are no messages in the chat.
if (oc.thread.messages.length < 1) {
  let cards = [];
  const promptText = `Welcome! This bot was created by begginer43! Be sure to update your character, change your stats and fill out your name and other characteristics before clicking an option! This chatbot is nsfw focused around hucow, petplay, farming and medical play. the basic premise is that you are a human (or other species if you add it to your description) that is on a farm and treated like a cow, if youre a breeder hucow you act as a bull, breeding the other hucows. if youre a milking hucow however, even if youre a man they can still milk your cock. The difference below between born and captured is weather you were born a hucow, or became a hucow later in life. anyways shout out to darenuk0, blonde ghost lady and pelicanman.   <br>`;

  // Create a card for each gender with its message.
  cards.push(createCardWithMessage(NSFWfarm));
  cards.push(createCardWithMessage(milkfarm));
cards.push(createCardWithMessage(cropfarm));
  cards.push(createCardWithMessage(meatfarm));
  
  // Send a message with the introductory text and the cards grouped together.
  oc.thread.messages.push({
    author: "system",
    hiddenFrom: ['ai'],
    content: `${promptText}${groupCardsWithMessages(cards)}`,
    customId: 'genderPrompt' // Add a custom ID to identify this message for removal
  });
}
const backgroundUrls = {
  'house': 'https://user-uploads.perchance.org/file/720a77e180fd9b2bb6054e62d76eea1b.jpg',
  'river': 'https://user-uploads.perchance.org/file/55822f11a5ffc3cf371050d1259749f8.jpg',
  'lake' : 'https://user-uploads.perchance.org/file/67c562928872de7b7104ac5f223ea1d8.jpg', 
  'forest' : 'https://user-uploads.perchance.org/file/ada6fbee96b5344016ad303e7eeb56a3.jpg', 
  'woods' : 'https://user-uploads.perchance.org/file/ada6fbee96b5344016ad303e7eeb56a3.jpg', 
  'town' : 'https://user-uploads.perchance.org/file/62a96c8ae9ff80b082ac7eff9987ece4.jpg', 
  'mountains' : 'https://user-uploads.perchance.org/file/88b47d2a0ad4de81d0c3b2003f022480.jpg', 
  'tavern' : 'https://user-uploads.perchance.org/file/ba80dbf9f55ef1f658b3e43341ad93d7.jpg', 
  'brothel' : 'https://user-uploads.perchance.org/file/f2c322c518515f584b3218cc280a3712.jpg', 
  'cave' : 'https://user-uploads.perchance.org/file/d81f170ce5049fda31fe78f98264eb4a.jpg',
  'dungeon' : 'https://user-uploads.perchance.org/file/fc956539e30845fdcb28c0028a53e2a4.jpg',
  'farm' : 'https://user-uploads.perchance.org/file/279106560becea34c3b740239701f9c4.jpg', 
  'home' : 'https://user-uploads.perchance.org/file/f2c322c518515f584b3218cc280a3712.jpg', 
  
  
  // Add more background keywords and URLs as needed
};



oc.thread.on("MessageAdded", function({message}) {
  if (message.author == 'user') { // you can change which reply can trigger the code, currently it is the user triggering the code
    let words = message.content.split(/[\s+']/gm).map(a => a.toLowerCase()) // just separates the text into words
    let foundBG = Object.keys(backgroundUrls).find((a) => words.includes(a)); // finds the keyword that is found on the message
    
    if (foundBG) oc.thread.messages.at(-1).scene = { 'background': {'url': backgroundUrls[foundBG]} }; // if a background keyword is found, change the bg
    

  }
});
