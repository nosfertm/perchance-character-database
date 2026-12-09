const backgroundUrls = {
  'cell': 'https://user-uploads.perchance.org/file/9f18f4bf1d31b2feb049339177b7f238.jpg',
  'prison': 'https://user-uploads.perchance.org/file/9f18f4bf1d31b2feb049339177b7f238.jpg',
  'dungeon': 'https://user-uploads.perchance.org/file/9f18f4bf1d31b2feb049339177b7f238.jpg',
  'ork': 'https://user-uploads.perchance.org/file/9f18f4bf1d31b2feb049339177b7f238.jpg',
  'orks': 'https://user-uploads.perchance.org/file/9f18f4bf1d31b2feb049339177b7f238.jpg',
  'orks,': 'https://user-uploads.perchance.org/file/9f18f4bf1d31b2feb049339177b7f238.jpg',
  
  'and': 'https://user-uploads.perchance.org/file/9f18f4bf1d31b2feb049339177b7f238.jpg',
  'the': 'https://user-uploads.perchance.org/file/9f18f4bf1d31b2feb049339177b7f238.jpg',
  
  
  // Add more background keywords and URLs as needed
};



oc.thread.on("MessageAdded", function({message}) {
  if (message.author == 'ai') { // you can change which reply can trigger the code, currently it is the user triggering the code
    let words = message.content.split(/[\s+']/gm).map(a => a.toLowerCase()) // just separates the text into words
    let foundBG = Object.keys(backgroundUrls).find((a) => words.includes(a)); // finds the keyword that is found on the message
    
    if (foundBG) oc.thread.messages.at(-1).scene = { 'background': {'url': backgroundUrls[foundBG]} }; // if a background keyword is found, change the bg
    

  }
});



