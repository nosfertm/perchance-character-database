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












