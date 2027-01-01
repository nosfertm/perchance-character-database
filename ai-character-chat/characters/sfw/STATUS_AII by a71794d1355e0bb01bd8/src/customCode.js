// Make messages look more like a social media feed

oc.thread.on("MessageAdded", function(message){

  

  let text = message.content;

  // Add random like counts if a post appears

  if(text.includes("@")){

    let likes = Math.floor(Math.random()*9000)+100;

    let reposts = Math.floor(Math.random()*2000)+20;

    message.content += "\n\n❤️ Likes: " + likes +

                       "\n🔁 Reposts: " + reposts;

  }

  // Add trending tag occasionally

  if(Math.random() < 0.25){

    let trends = ["#DramaAlert","#ViralPost","#MainCharacter","#InternetTea","#TrendingNow","#FandomWar"];

    let tag = trends[Math.floor(Math.random()*trends.length)];

    message.content += "\n\n🔥 Trending: " + tag;

  }

});