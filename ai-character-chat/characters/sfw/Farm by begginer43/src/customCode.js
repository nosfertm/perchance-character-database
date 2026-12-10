// Example characters used for the cards.
const milkfarm = {
  name: 'Female',
  colors: ['#FFDD7F', '#E55BE5', '#3D60CC'],
  message: 'you wake up early in the morning and stretch as you get out of bed. you get dressed in your standard work clothes before you look at yourself in the mirror to tidy up. you smile at your reflection, a beautiful farm girl with unkempt hair before you head to the kitchen to start your day. ',
};
const meatfarm = {
  name: 'Male',
  colors: ['#FFDD7F', '#E55BE5', '#3D60CC'],
  message: 'you wake up early in the morning and stretch as you get out of bed. you get dressed in your standard work clothes before you look at yourself in the mirror to tidy up. you smile at your reflection, a handsome farm boy with unkempt hair before you head to the kitchen to start your day. ',
};
const cropfarm = {
  name: 'Nsfw Male',
  colors: ['#CCFFFF', '#ffff35', '#ff3300'],
  message: 'you wake up early in the morning and stretch as you get out of bed. you look at yourself in the mirror to tidy up and smile at your reflection. a handsome farm boy with a muscular chest, a tight virgin anus, a large girthy cock between your legs, and a muscular butt stares back from your reflection. you wink at yourself teasingly before getting dressed in your usual work clothes and heading to the kitchen to start your day.',
};
const NSFWfarm = {
  name: 'Nsfw Female',
  colors: ['#FFDD7F', '#ffff35', '#ff3300'],
  message: 'you wake up early in the morning and stretch as you get out of bed. you look at yourself in the mirror to tidy up and smile at your reflection. a beautiful farm girl with supple breasts, a tight virgin pussy and anus, and a supple butt stares back from your reflection. you wink at yourself teasingly before getting dressed in your usual work clothes and heading to the kitchen to start your day.',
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
  return `<div style="flex: 1; min-width: 50px; max-width: calc(30% - 8px); max-height: 40px; padding: 1px; border-radius: 12px; background: linear-gradient(135deg, ${character.colors.join(', ')}); box-shadow: 0 0 4px #0000007F; cursor: pointer;" onclick="${removeMessageAction}">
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
  const promptText = `This bot was mostly a proof of concept, created by begginer43. Please select the correct gender of your farmer and whether you wish for nsfw or not. Be aware that choosing nsfw might still end up with nsfw situations if you try hard enough. you also may want to change your characters description in the chat bot settings. all code was modified, and stolen, from darrenuk0. the description was copied and modified from blonde-ghost-lady's narrator bot and the image creating function was stolen and again modified from pellicanman.  all rights reserved. <br>`;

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
